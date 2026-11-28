'use strict';
// Symulacja telefonów uczniów: npm run sim -- --url http://localhost:3000 --pin 123456 --players 30 [--duration 600]
// Telefony dołączają, odpowiadają w eliminacjach z losowym opóźnieniem, głosują przy publiczności
// typują odpowiedź (głos sali) i odbierają telefon do przyjaciela. Wypisuje czasy (ack) i błędy.
const crypto = require('node:crypto');
const { io } = require('socket.io-client');

function args(argv) {
  const out = { url: 'http://localhost:3000', pin: '', players: 30, duration: 0, prefix: 'Sym' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--url') { out.url = v; i++; } else if (k === '--pin') { out.pin = String(v); i++; } else if (k === '--players') { out.players = Number(v); i++; } else if (k === '--duration') { out.duration = Number(v); i++; } else if (k === '--prefix') { out.prefix = v; i++; } else if (k === '--help' || k === '-h') { out.help = true; }
  }
  return out;
}

const opt = args(process.argv.slice(2));
if (opt.help || !/^\d{6}$/.test(opt.pin) || !(opt.players > 0)) {
  console.log('Użycie: npm run sim -- --url http://localhost:3000 --pin 123456 --players 30 [--duration 600]');
  process.exit(opt.help ? 0 : 1);
}

const LETTERS = ['A', 'B', 'C', 'D'];
const rand = (a, b) => a + Math.random() * (b - a);
const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const t0 = Date.now();
const ts = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's';

const stats = { joins: 0, fff: 0, votes: 0, tips: 0, phone: 0, errors: 0, disconnects: 0, lat: { join: [], fff: [], vote: [], tip: [], phone: [] }, errorCodes: {} };

function pct(arr, p) {
  if (!arr.length) return '-';
  const s = arr.slice().sort((a, b) => a - b);
  return String(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
}
function summary() {
  const line = (k) => `${k}: n=${stats.lat[k].length} med=${pct(stats.lat[k], 50)} ms p95=${pct(stats.lat[k], 95)} ms max=${pct(stats.lat[k], 100)} ms`;
  console.log(`\n=== Podsumowanie (${ts()}) ===`);
  console.log(`dołączyło: ${stats.joins}/${opt.players}, odpowiedzi w eliminacjach: ${stats.fff}, głosy: ${stats.votes}, typy: ${stats.tips}, telefony: ${stats.phone}, rozłączenia: ${stats.disconnects}`);
  for (const k of ['join', 'fff', 'vote', 'tip', 'phone']) console.log('  ' + line(k));
  console.log(`błędy: ${stats.errors}` + (stats.errors ? ' ' + JSON.stringify(stats.errorCodes) : ''));
}

function sim(i) {
  const name = `${opt.prefix} ${String(i + 1).padStart(2, '0')}`;
  const socket = io(opt.url, { transports: ['websocket', 'polling'], reconnectionDelayMax: 4000 });
  // Token generowany przez klienta przed pierwszym join (PROTOKOL 10.4) – powtórzony join trafia w tego samego uczestnika.
  const me = { name, token: crypto.randomBytes(16).toString('base64url'), joined: false, playerId: null, fffKey: null, voteKey: null, tipKey: null, phoneKey: null, state: null };

  function emit(kind, event, payload) {
    const start = Date.now();
    return new Promise((resolve) => {
      socket.timeout(8000).emit(event, payload, (err, res) => {
        const ms = Date.now() - start;
        if (err || !res || !res.ok) {
          stats.errors++;
          const code = err ? 'TIMEOUT' : (res && res.error) || 'NO_RESPONSE';
          stats.errorCodes[code] = (stats.errorCodes[code] || 0) + 1;
          console.log(`${ts()} ${name}: ${event} BŁĄD ${code}${res && res.message ? ' – ' + res.message : ''}`);
        } else stats.lat[kind].push(ms);
        resolve(err ? null : res);
      });
    });
  }

  async function join() {
    const r = await emit('join', 'join', { role: 'play', pin: opt.pin, name, token: me.token });
    if (r && r.ok) {
      if (!me.joined) stats.joins++;
      me.joined = true;
      me.token = r.token;
      me.playerId = r.playerId;
    }
  }

  socket.on('connect', () => { setTimeout(join, rand(0, 1500)); });
  socket.on('disconnect', () => { stats.disconnects++; });
  socket.on('rtt:ping', (d, ack) => { if (typeof ack === 'function') ack({ t: d && d.t }); });
  socket.on('kicked', (m) => { console.log(`${ts()} ${name}: wyrzucony (${m && m.message})`); me.token = crypto.randomBytes(16).toString('base64url'); me.joined = false; });

  socket.on('state', (s) => {
    me.state = s;
    // Eliminacje: losowa kolejność / litera po 0,8–6 s.
    if (s.phase === 'FFF_QUESTION' && s.fff && s.me && !s.me.played && !s.fff.myAnswer) {
      const key = s.fff.text + s.fff.deadline;
      if (me.fffKey !== key) {
        me.fffKey = key;
        const answer = s.fff.type === 'order' ? shuffle(LETTERS) : LETTERS[Math.floor(Math.random() * 4)];
        setTimeout(async () => { const r = await emit('fff', 'play:fff', { answer }); if (r && r.ok) stats.fff++; }, rand(800, 6000));
      }
    }
    const r = s.round;
    // Publiczność: jeden głos po 1–8 s (czasem zmiana zdania).
    if (r && r.audience && r.audience.status === 'voting' && s.me && !s.me.isHotSeat) {
      const key = r.level + ':' + r.audience.deadline;
      if (me.voteKey !== key) {
        me.voteKey = key;
        const allowed = LETTERS.filter((l) => !(r.question && r.question.removed || []).includes(l));
        const vote = async () => {
          // głosujemy tylko, jeśli to samo głosowanie wciąż trwa
          const cur = me.state && me.state.round && me.state.round.audience;
          if (!cur || cur.status !== 'voting' || me.state.round.level + ':' + cur.deadline !== key) return;
          const res = await emit('vote', 'play:vote', { letter: allowed[Math.floor(Math.random() * allowed.length)] });
          if (res && res.ok) stats.votes++;
        };
        setTimeout(vote, rand(1000, 8000));
        if (Math.random() < 0.2) setTimeout(vote, rand(8000, 12000));
      }
    }
    // Typowanie: 70% telefonów typuje po 0,5–6 s, dopóki typowanie jest otwarte.
    if (r && r.tips && r.tips.open && s.me && !s.me.isHotSeat && !r.tips.myTip) {
      const key = r.level + ':' + (r.question && r.question.text);
      if (me.tipKey !== key && Math.random() < 0.7) {
        me.tipKey = key;
        const allowed = LETTERS.filter((l) => !(r.question && r.question.removed || []).includes(l));
        setTimeout(async () => {
          const cur = me.state && me.state.round && me.state.round.tips;
          if (!cur || !cur.open) return;
          const res = await emit('tip', 'play:tip', { letter: allowed[Math.floor(Math.random() * allowed.length)] });
          if (res && res.ok) stats.tips++;
        }, rand(500, 6000));
      } else me.tipKey = key;
    }
    // Telefon do przyjaciela.
    if (r && r.phone && r.phone.status === 'ringing' && s.me && s.me.isFriend) {
      const key = r.level + ':' + r.phone.deadline;
      if (me.phoneKey !== key) {
        me.phoneKey = key;
        console.log(`${ts()} ${name}: dzwoni gracz – odpowiadam`);
        setTimeout(async () => {
          const res = await emit('phone', 'play:phone', { letter: LETTERS[Math.floor(Math.random() * 4)], confidence: Math.round(rand(30, 100)) });
          if (res && res.ok) stats.phone++;
        }, rand(3000, 10000));
      }
    }
    if (s.phase === 'ENDED') { console.log(`${ts()} ${name}: gra zakończona`); socket.close(); }
  });

  socket.on('fx', (fx) => {
    if (i !== 0) return; // efekty loguje tylko pierwszy telefon
    if (['fffStart', 'fffResults', 'winner', 'audienceStart', 'audienceClosed', 'phoneStart', 'reveal', 'gameOver', 'win', 'walkAway'].includes(fx.type)) {
      const extra = { ...fx };
      delete extra.type;
      delete extra.at;
      console.log(`${ts()} fx ${fx.type} ${Object.keys(extra).length ? JSON.stringify(extra) : ''}`);
    }
  });
  return socket;
}

console.log(`Symulacja: ${opt.players} telefonów → ${opt.url}, PIN ${opt.pin}. Ctrl+C kończy.`);
const sockets = [];
for (let i = 0; i < opt.players; i++) sockets.push(sim(i));

const tick = setInterval(summary, 30000);
function stop() {
  clearInterval(tick);
  summary();
  for (const s of sockets) s.close();
  setTimeout(() => process.exit(stats.errors ? 1 : 0), 200);
}
process.on('SIGINT', stop);
if (opt.duration > 0) setTimeout(stop, opt.duration * 1000);
