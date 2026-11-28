'use strict';
// Wspólne narzędzie do testów ekranów: serwer z gotową grą, sterowanie jako prowadzący, boty-telefony.
// Użycie w skrypcie:
//   const h = await require('./test/e2e/harness').startDemo({ port: 3201 });
//   await h.host.action('pair', { code: 'ABC123' });
//   const bots = await h.addBots(10);
//   await h.host.action('startFff'); await h.answerFff(bots); ...
//   await h.close();
// Z wiersza poleceń (serwer zostaje włączony):  node test/e2e/harness.js --port 3201 --bots 8
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { io: ioClient } = require('socket.io-client');

const SAMPLE = require('../../data/sets/przyklad.json');

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

function connectClient(url, joinPayload) {
  return new Promise((resolve, reject) => {
    const socket = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    const client = {
      socket, state: null, states: [], fx: [], ack: null,
      emit(event, data) {
        return new Promise((res) => socket.timeout(8000).emit(event, data || {}, (err, r) => res(err ? { ok: false, error: 'TIMEOUT' } : r)));
      },
      action(type, data) { return client.emit('host:action', Object.assign({ type }, data || {})); },
      // czeka na stan spełniający warunek
      waitFor(pred, timeoutMs = 8000) {
        if (client.state && pred(client.state)) return Promise.resolve(client.state);
        return new Promise((res, rej) => {
          const t = setTimeout(() => { socket.off('state', on); rej(new Error('waitFor: timeout, faza ' + (client.state && client.state.phase))); }, timeoutMs);
          function on(s) { if (pred(s)) { clearTimeout(t); socket.off('state', on); res(s); } }
          socket.on('state', on);
        });
      },
      close() { socket.close(); },
    };
    socket.on('state', (s) => { client.state = s; client.states.push(s); });
    socket.on('fx', (f) => client.fx.push(f));
    socket.on('rtt:ping', (d, ack) => { if (typeof ack === 'function') ack({ t: d && d.t }); });
    socket.on('connect', async () => {
      client.ack = await client.emit('join', joinPayload);
      if (!client.ack || !client.ack.ok) { reject(new Error('join: ' + JSON.stringify(client.ack))); return; }
      resolve(client);
    });
    socket.on('connect_error', reject);
  });
}

// Szuka poprawnej odpowiedzi w zestawie przykładowym po treści pytania (tylko do testów!).
function correctFor(text) {
  const q = SAMPLE.questions.find((x) => x.text === text);
  return q ? q.correct : null;
}
function fffCorrect(text) {
  const q = SAMPLE.fff.find((x) => x.text === text);
  if (!q) return null;
  return q.type === 'order' ? q.order : q.correct;
}

async function startDemo(opts = {}) {
  const port = opts.port || 0;
  const dbFile = opts.dbFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'milion-')), 'app.db');
  const { createServer } = require('../../server/index');
  const publicUrl = opts.publicUrl || `http://localhost:${port || 3000}`;
  const s = createServer({ dbFile, port, publicUrl, adminLogin: 'admin', adminPassword: 'admin1234', trustProxy: false, secureCookies: false });
  await new Promise((r) => s.server.listen(port, '127.0.0.1', r));
  const realPort = s.server.address().port;
  const url = `http://localhost:${realPort}`;
  s.ctx.config.publicUrl = opts.publicUrl || url;

  const { db } = s.ctx;
  let user = db.users.byLogin('admin');
  for (let i = 0; !user && i < 50; i++) { await wait(50); user = db.users.byLogin('admin'); }
  if (!user) user = { id: db.users.create('admin', 'x') };
  const setId = db.sets.create(user.id, SAMPLE.name, { questions: SAMPLE.questions, fff: SAMPLE.fff });
  const settings = Object.assign({ revealDelayMs: 1500, fffSeconds: 15, audienceSeconds: 12, phoneSeconds: 20 }, opts.settings || {});
  const game = s.ctx.games.create({ ownerId: user.id, setId, settings });
  const host = await connectClient(url, { role: 'host', hostToken: game.hostToken });

  let botNo = 0;
  const h = {
    url, port: realPort, pin: game.pin, gameId: game.id, hostToken: game.hostToken,
    hostUrl: `${url}/host?t=${encodeURIComponent(game.hostToken)}`,
    joinUrl: `${url}/play?pin=${game.pin}`,
    server: s, host, correctFor, fffCorrect,
    async addBots(n, prefix = 'Bot') {
      const names = ['Ola', 'Kuba', 'Zuzia', 'Antek', 'Maja', 'Filip', 'Lena', 'Szymon', 'Hania', 'Igor', 'Wiktoria', 'Bartek', 'Nina', 'Tymek', 'Julka', 'Oskar', 'Ania', 'Michał', 'Kasia', 'Staś'];
      const out = [];
      for (let i = 0; i < n; i++) {
        const name = prefix === 'Bot' ? (names[botNo % names.length] + (botNo >= names.length ? ' ' + Math.floor(botNo / names.length + 1) : '')) : `${prefix} ${botNo + 1}`;
        botNo++;
        out.push(await connectClient(url, { role: 'play', pin: game.pin, name }));
      }
      return out;
    },
    // boty odpowiadają w eliminacjach; `good` = ile ma odpowiedzieć poprawnie
    async answerFff(bots, { good = bots.length, delayMs = [300, 2500] } = {}) {
      const st = host.state;
      const correct = fffCorrect(st.fff.text);
      await Promise.all(bots.map(async (b, i) => {
        await wait(delayMs[0] + Math.random() * (delayMs[1] - delayMs[0]));
        let answer = correct;
        if (i >= good) answer = Array.isArray(correct) ? correct.slice().reverse() : (correct === 'A' ? 'B' : 'A');
        await b.emit('play:fff', { answer });
      }));
    },
    async vote(bots, dist = { A: 1, B: 5, C: 2, D: 1 }) {
      const letters = Object.entries(dist).flatMap(([l, w]) => Array(w).fill(l));
      await Promise.all(bots.map(async (b) => {
        await wait(200 + Math.random() * 3000);
        await b.emit('play:vote', { letter: letters[Math.floor(Math.random() * letters.length)] });
      }));
    },
    // poprawna litera bieżącego pytania (z zestawu, nie ze stanu – host jej nie zna)
    currentCorrect() { const q = host.state && host.state.round && host.state.round.question; return q ? correctFor(q.text) : null; },
    // przejście pytania krok po kroku; answer: 'correct' | 'wrong' | litera
    async playQuestion(answer = 'correct') {
      await host.waitFor((s) => s.phase === 'Q_READY');
      await host.action('showQuestion');
      await host.action('showAllAnswers');
      const c = h.currentCorrect();
      const letter = answer === 'correct' ? c : answer === 'wrong' ? ['A', 'B', 'C', 'D'].find((l) => l !== c && !(host.state.round.question.removed || []).includes(l)) : answer;
      await host.action('select', { letter });
      await host.action('lock');
      await host.action('reveal');
      await host.waitFor((s) => s.phase === 'Q_REVEAL', 15000);
      return letter;
    },
    async close() { for (const c of h._clients || []) c.close(); host.close(); await s.close(); },
    connectClient: (payload) => connectClient(url, payload),
  };
  return h;
}

module.exports = { startDemo, connectClient, correctFor, fffCorrect, wait };

if (require.main === module) {
  const args = process.argv.slice(2);
  const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
  (async () => {
    const h = await startDemo({ port: Number(arg('port', 3201)) });
    const n = Number(arg('bots', 0));
    if (n) await h.addBots(n);
    console.log(JSON.stringify({ url: h.url, pin: h.pin, hostUrl: h.hostUrl, joinUrl: h.joinUrl, screen: h.url + '/screen', seat: h.url + '/seat', admin: h.url + '/admin (admin / admin1234)' }, null, 2));
  })().catch((e) => { console.error(e); process.exit(1); });
}
