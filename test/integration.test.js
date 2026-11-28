'use strict';
// Test integracyjny: prawdziwy serwer (port 0) + klienci socket.io-client.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioc } = require('socket.io-client');
const { createServer } = require('../server/index');
const { makeSet } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(url, { rtt = true } = {}) {
  const s = ioc(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  const c = { s, states: [], fx: [], kicked: [], last: null };
  s.on('state', (st) => { c.states.push(st); c.last = st; });
  s.on('fx', (f) => c.fx.push(f));
  s.on('kicked', (m) => c.kicked.push(m));
  if (rtt) s.on('rtt:ping', (d, ack) => { if (typeof ack === 'function') ack({ t: d && d.t }); });
  c.emit = (ev, data) => new Promise((res) => s.timeout(4000).emit(ev, data, (err, r) => res(err ? { ok: false, error: 'TIMEOUT' } : r)));
  c.action = (type, data) => c.emit('host:action', { type, ...(data || {}) });
  c.waitState = (pred, ms = 4000) => new Promise((res, rej) => {
    if (c.last && pred(c.last)) { res(c.last); return; }
    const h = (st) => { if (pred(st)) { clearTimeout(t); s.off('state', h); res(st); } };
    const t = setTimeout(() => { s.off('state', h); rej(new Error('Nie doczekano się stanu; ostatni: ' + (c.last && c.last.phase))); }, ms);
    s.on('state', h);
  });
  c.waitFx = (type, ms = 4000) => new Promise((res, rej) => {
    const found = c.fx.find((f) => f.type === type);
    if (found) { res(found); return; }
    const h = (f) => { if (f.type === type) { clearTimeout(t); s.off('fx', h); res(f); } };
    const t = setTimeout(() => { s.off('fx', h); rej(new Error('Brak fx ' + type)); }, ms);
    s.on('fx', h);
  });
  c.ready = () => new Promise((res) => (s.connected ? res() : s.once('connect', res)));
  c.close = () => s.close();
  return c;
}

async function startServer(overrides = {}) {
  const srv = createServer({ dbFile: ':memory:', port: 0, publicUrl: 'http://localhost', ...overrides });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.server.address().port}`;
  const { db, games } = srv.ctx;
  const userId = db.users.create('organizator', 'x');
  const setData = makeSet();
  const setId = db.sets.create(userId, 'Integracja', setData);
  return { srv, url, db, games, userId, setId, setData };
}

const BEFORE_REVEAL = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED'];

test('integracja: parowanie, eliminacje, koła, odkrycie – bez wycieku odpowiedzi do prowadzącego', async (t) => {
  const { srv, url, db, games, userId, setId, setData } = await startServer();
  const clients = [];
  const mk = (opts) => { const c = client(url, opts); clients.push(c); return c; };
  t.after(async () => { for (const c of clients) c.close(); await srv.close(); });

  const g = games.create({ ownerId: userId, setId, settings: { revealDelayMs: 150, fffSeconds: 10, audienceSeconds: 10, phoneSeconds: 10 } });
  assert.equal(db.sets.get(setId).lockedByGameId, g.id);
  const correctOf = (text) => setData.questions.find((q) => q.text === text).correct;

  // Czas serwera
  const tp = mk();
  await tp.ready();
  const pong = await tp.emit('time:ping', { t: 123 });
  assert.equal(pong.ok, true);
  assert.equal(pong.t, 123);
  assert.equal(typeof pong.server, 'number');

  // Prowadzący
  const host = mk();
  await host.ready();
  assert.equal((await host.emit('join', { role: 'host', hostToken: 'zly-token' })).error, 'BAD_TOKEN');
  const hj = await host.emit('join', { role: 'host', hostToken: g.hostToken });
  assert.deepEqual(hj, { ok: true, gameId: g.id });
  await host.waitState((s) => s.phase === 'LOBBY');
  assert.match(host.last.game.qr, /^data:image\/svg\+xml;base64,/);
  assert.equal(host.last.devices.screen, false);

  // Projektor i tablet: kod parowania
  const screen = mk();
  await screen.ready();
  const sj = await screen.emit('join', { role: 'screen' });
  assert.equal(sj.ok, true);
  assert.match(sj.pairCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  assert.ok(sj.token);
  await screen.waitState((s) => s.phase === 'PAIRING' && s.pairCode === sj.pairCode);
  assert.equal((await host.action('pair', { code: 'ZZZZZZ' })).error, 'BAD_CODE');
  assert.deepEqual(await host.action('pair', { code: sj.pairCode.toLowerCase() }), { ok: true, role: 'screen' });
  await screen.waitState((s) => s.phase === 'LOBBY' && s.role === 'screen');
  assert.ok(screen.last.game.qr);
  await host.waitState((s) => s.devices.screen === true);

  const seat = mk();
  await seat.ready();
  const tj = await seat.emit('join', { role: 'seat' });
  assert.equal((await host.action('pair', { code: tj.pairCode })).role, 'seat');
  await seat.waitState((s) => s.phase === 'LOBBY' && s.role === 'seat');
  assert.equal(seat.last.game.qr, undefined);

  // Projektor po odświeżeniu wraca tokenem
  screen.close();
  await host.waitState((s) => s.devices.screen === false);
  const screen2 = mk();
  await screen2.ready();
  const sj2 = await screen2.emit('join', { role: 'screen', token: sj.token });
  assert.deepEqual(sj2, { ok: true, token: sj.token, gameId: g.id });
  await host.waitState((s) => s.devices.screen === true);

  // 5 telefonów
  const bad = mk();
  await bad.ready();
  assert.equal((await bad.emit('join', { role: 'play', pin: '000000', name: 'X' })).error, 'BAD_PIN');
  assert.equal((await bad.emit('join', { role: 'play', pin: g.pin, name: '' })).error, 'BAD_NAME');
  assert.equal((await bad.emit('host:action', { type: 'startFff' })).error, 'NOT_JOINED');
  const phones = [];
  for (let i = 0; i < 5; i++) {
    const p = mk();
    await p.ready();
    const r = await p.emit('join', { role: 'play', pin: g.pin, name: i === 4 ? 'Gracz 1' : `Gracz ${i + 1}` });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.token && r.playerId);
    p.join = r;
    phones.push(p);
  }
  assert.equal(phones[4].last.me.name, 'Gracz 1 (2)');
  await host.waitState((s) => s.players.length === 5);
  assert.equal((await phones[0].emit('host:action', { type: 'startFff' })).error, 'NOT_ALLOWED');
  assert.ok(screen2.fx.some((f) => f.type === 'joined'));

  // Telefon po odświeżeniu wraca tokenem na to samo miejsce
  phones[3].close();
  await host.waitState((s) => s.players.find((p) => p.id === phones[3].join.playerId).connected === false);
  const back = mk();
  await back.ready();
  const bj = await back.emit('join', { role: 'play', pin: g.pin, token: phones[3].join.token });
  assert.equal(bj.playerId, phones[3].join.playerId);
  back.join = bj;
  phones[3] = back;
  await host.waitState((s) => s.players.every((p) => p.connected));

  // Zablokowane dołączanie
  assert.equal((await host.action('lockJoin', { locked: true })).ok, true);
  assert.equal((await bad.emit('join', { role: 'play', pin: g.pin, name: 'Spóźniony' })).error, 'LOCKED');
  await host.action('lockJoin', { locked: false });

  // Daj czas na kilka pomiarów RTT
  await sleep(300);

  // Eliminacje
  assert.equal((await host.action('startFff')).ok, true);
  const fq = await phones[0].waitState((s) => s.phase === 'FFF_QUESTION');
  assert.equal(fq.fff.correct, undefined);
  assert.equal(typeof fq.fff.deadline, 'number');
  const fffQ = setData.fff.find((f) => f.text === fq.fff.text);
  const good = fffQ.type === 'order' ? fffQ.order : fffQ.correct;
  const wrong = fffQ.type === 'order' ? ['A', 'B', 'C', 'D'] : 'A';
  assert.equal((await phones[0].emit('play:fff', { answer: ['X'] })).ok, false);
  assert.equal((await phones[0].emit('play:fff', { answer: good })).ok, true);
  assert.equal((await phones[0].emit('play:fff', { answer: good })).error, 'ALREADY_ANSWERED');
  await sleep(250);
  assert.equal((await phones[1].emit('play:fff', { answer: good })).ok, true);
  await sleep(250);
  assert.equal((await phones[2].emit('play:fff', { answer: wrong })).ok, true);
  await phones[3].emit('play:fff', { answer: good });
  await phones[4].emit('play:fff', { answer: good });
  // wszyscy odpowiedzieli → zamknięcie automatyczne
  const fr = await host.waitState((s) => s.phase === 'FFF_RESULTS');
  assert.deepEqual(fr.fff.correct, good);
  assert.equal(fr.fff.results.length, 5);
  assert.equal(fr.fff.winnerId, phones[0].join.playerId);
  assert.equal(fr.fff.results.find((r) => r.playerId === phones[2].join.playerId).ok, false);
  assert.equal(fr.fff.results[4].ok, false, 'błędne na końcu');

  assert.equal((await host.action('confirmWinner')).ok, true);
  const hot = phones[0];
  await hot.waitState((s) => s.phase === 'INTRO_PLAYER' && s.me.isHotSeat === true);
  await host.action('startRound');
  const ready = await host.waitState((s) => s.phase === 'Q_READY');
  assert.ok(ready.round.question.text);
  await screen2.waitState((s) => s.phase === 'Q_READY');
  assert.equal(screen2.last.round.question, null, 'projektor nie widzi pytania przed pokazaniem');
  const correct = correctOf(ready.round.question.text);
  const wrongL = ['A', 'B', 'C', 'D'].find((l) => l !== correct);

  await host.action('showQuestion');
  await host.action('showAllAnswers');
  await seat.waitState((s) => s.phase === 'Q_ANSWERS' && s.round.question.shownCount === 4);
  assert.equal((await seat.emit('seat:propose', { letter: 'Z' })).error, 'BAD_LETTER');
  assert.equal((await seat.emit('seat:propose', { letter: wrongL })).ok, true);
  await host.waitState((s) => s.round.question.proposal === wrongL);
  assert.equal(screen2.last.round.question.proposal, undefined);
  assert.equal((await seat.emit('seat:lifeline', { type: 'fifty' })).ok, true);
  await host.waitFx('lifelineRequest');
  assert.ok(!screen2.fx.some((f) => f.type === 'lifelineRequest' || f.type === 'proposal'), 'prośby tabletu nie idą na projektor');

  // 50:50
  assert.equal((await host.action('fifty')).ok, true);
  const ff = await host.waitFx('fifty');
  assert.equal(ff.removed.length, 2);
  assert.ok(!ff.removed.includes(correct));

  // Publiczność
  assert.equal((await host.action('audienceStart')).ok, true);
  await phones[1].waitState((s) => s.round && s.round.audience && s.round.audience.status === 'voting');
  assert.equal((await hot.emit('play:vote', { letter: correct })).error, 'NOT_ALLOWED');
  const allowed = ['A', 'B', 'C', 'D'].filter((l) => !ff.removed.includes(l));
  for (let i = 1; i < 5; i++) {
    assert.equal((await phones[i].emit('play:vote', { letter: allowed[i % 2] })).ok, true);
  }
  assert.equal((await phones[1].emit('play:vote', { letter: allowed[0] })).ok, false, 'po zamknięciu nie można głosować');
  const closed = await host.waitState((s) => s.round.audience && s.round.audience.status === 'closed');
  const pc = closed.round.audience.percent;
  assert.equal(pc.A + pc.B + pc.C + pc.D, 100);
  assert.equal(closed.round.audience.voted, 4);

  // Telefon do przyjaciela
  const friend = phones[2];
  assert.equal((await host.action('phoneStart', { friendId: friend.join.playerId })).ok, true);
  await friend.waitState((s) => s.me.isFriend && s.round.phone.status === 'ringing');
  assert.equal((await phones[3].emit('play:phone', { letter: correct, confidence: 50 })).error, 'NOT_FRIEND');
  assert.equal((await friend.emit('play:phone', { letter: correct, confidence: 70 })).ok, true);
  const ans = await host.waitState((s) => s.round.phone && s.round.phone.status === 'answered');
  assert.deepEqual(ans.round.phone.answer, { letter: correct, confidence: 70 });
  await phones[3].waitState((s) => s.round.phone && s.round.phone.status === 'answered');
  assert.equal(phones[3].last.round.phone.answer, null, 'zwykły widz nie widzi odpowiedzi przyjaciela');

  // Zaznaczenie, blokada, odkrycie
  assert.equal((await host.action('select', { letter: correct })).ok, true);
  assert.equal((await host.action('lock')).ok, true);
  assert.equal((await host.action('reveal')).ok, true);
  await host.waitFx('revealing');
  assert.equal((await host.action('next')).error, 'REVEALING');
  const rev = await host.waitState((s) => s.phase === 'Q_REVEAL');
  assert.deepEqual([rev.round.result.ok, rev.round.result.correct], [true, correct]);
  assert.equal(typeof rev.round.result.note, 'string');
  const fxReveal = await screen2.waitFx('reveal');
  assert.deepEqual([fxReveal.ok, fxReveal.correct], [true, correct]);
  assert.equal(screen2.last.round.result.note, undefined);

  // Następne pytanie i rezygnacja
  await host.action('next');
  const l2 = await host.waitState((s) => s.phase === 'Q_READY' && s.round.level === 2);
  assert.equal(l2.round.winnings.current, 500);
  await host.action('showQuestion');
  await host.action('walkAway');
  const over = await hot.waitState((s) => s.phase === 'GAME_OVER');
  assert.deepEqual(over.round.final, { amount: 500, reason: 'walkAway' });
  assert.equal(over.round.result.correct, correctOf(l2.round.question.text));
  assert.equal(over.me.played, true);

  // KONTROLA TAJNOŚCI: żaden stan prowadzącego przed odkryciem nie zawierał poprawnej odpowiedzi
  const hostBefore = host.states.filter((s) => BEFORE_REVEAL.includes(s.phase) || s.revealing);
  assert.ok(hostBefore.length > 10);
  for (const s of hostBefore) {
    const json = JSON.stringify(s);
    assert.ok(!json.includes('"correct"'), `host w ${s.phase}: correct`);
    assert.ok(!json.includes('fiftyRemove'), `host w ${s.phase}: fiftyRemove`);
    assert.ok(!json.includes('"note"'), `host w ${s.phase}: note`);
    assert.equal(s.round.result, null);
  }
  for (const c of [screen2, seat, ...phones]) {
    for (const s of c.states) {
      if (!BEFORE_REVEAL.includes(s.phase)) continue;
      assert.ok(!JSON.stringify(s).includes('"correct"'), `${s.role} w ${s.phase}: correct`);
    }
  }

  // Wyrzucenie uczestnika: kicked i token przestaje działać
  const victim = phones[4];
  assert.equal((await host.action('kick', { playerId: victim.join.playerId })).ok, true);
  await sleep(100);
  assert.equal(victim.kicked.length, 1);
  assert.equal(typeof victim.kicked[0].message, 'string');
  assert.equal((await victim.emit('play:vote', { letter: 'A' })).error, 'NOT_JOINED');
  const again = await victim.emit('join', { role: 'play', pin: g.pin, token: victim.join.token });
  assert.equal(again.error, 'BAD_TOKEN');
  await host.waitState((s) => s.players.length === 4);

  // Nowe urządzenie zastępuje stary tablet
  const seat2 = mk();
  await seat2.ready();
  const s2 = await seat2.emit('join', { role: 'seat' });
  await host.action('pair', { code: s2.pairCode });
  await sleep(100);
  assert.equal(seat.kicked.length, 1);
  await seat2.waitState((s) => s.phase === 'GAME_OVER');
  assert.equal((await seat.emit('join', { role: 'seat', token: tj.token })).pairCode !== undefined, true, 'stary token tabletu nie działa');

  // Odłączenie projektora
  assert.equal((await host.action('unpair', { role: 'screen' })).ok, true);
  await sleep(100);
  assert.equal(screen2.kicked.length, 1);
  await host.waitState((s) => s.devices.screen === false);

  // Nowy link prowadzącego
  const newHost = games.regenerateHostToken(g.id);
  await sleep(100);
  assert.equal(host.kicked.length, 1);
  assert.equal((await host.action('toLobby')).error, 'NOT_JOINED');
  const h2 = mk();
  await h2.ready();
  assert.equal((await h2.emit('join', { role: 'host', hostToken: g.hostToken })).error, 'BAD_TOKEN');
  assert.equal((await h2.emit('join', { role: 'host', hostToken: newHost })).ok, true);

  // Koniec gry: wszyscy dostają ENDED, zestaw odblokowany
  assert.equal((await h2.action('endGame')).ok, true);
  await phones[1].waitState((s) => s.phase === 'ENDED');
  await seat2.waitState((s) => s.phase === 'ENDED');
  assert.equal(db.sets.get(setId).lockedByGameId, null);
  assert.equal(db.games.get(g.id).status, 'ended');
  assert.equal(games.count(), 0);
  assert.equal((await phones[1].emit('play:vote', { letter: 'A' })).error, 'NOT_JOINED');
  assert.equal((await phones[1].emit('join', { role: 'play', pin: g.pin, token: phones[1].join.token })).error, 'BAD_PIN');
});

test('integracja: limit prób dołączenia z IP i odporność na złe dane', async (t) => {
  const { srv, url, games, userId, setId } = await startServer();
  const clients = [];
  t.after(async () => { for (const c of clients) c.close(); await srv.close(); });
  const g = games.create({ ownerId: userId, setId });

  const c = client(url);
  clients.push(c);
  await c.ready();
  // Śmieciowe dane nie wywracają serwera i zawsze dostają ack
  assert.equal((await c.emit('join', null)).error, 'BAD_REQUEST');
  assert.equal((await c.emit('join', 'tekst')).error, 'BAD_REQUEST');
  assert.equal((await c.emit('join', { role: 'admin' })).error, 'BAD_ROLE');
  assert.equal((await c.emit('host:action', { type: 'x'.repeat(100) })).error, 'BAD_REQUEST');
  assert.equal((await c.emit('play:fff', { answer: { a: 1 } })).ok, false);
  assert.equal((await c.emit('seat:propose', [])).ok, false);

  // Udane wejścia (cała klasa za jednym IP) nie są limitowane
  for (let i = 0; i < 12; i++) {
    const p = client(url);
    clients.push(p);
    await p.ready();
    assert.equal((await p.emit('join', { role: 'play', pin: g.pin, name: `Uczeń ${i}` })).ok, true);
  }
  // Nieudane wznowienia z tokenem (stary PIN w telefonie) nie liczą się do limitu 40/min
  const stale = [];
  for (let i = 0; i < 45; i++) stale.push((await c.emit('join', { role: 'play', pin: '222222', token: 'staryTokenZPoprzedniejLekcji' })).error);
  assert.deepEqual([...new Set(stale)], ['BAD_PIN']);
  // 40 nieudanych prób bez tokenu na minutę, potem RATE_LIMIT – także dla poprawnego PIN-u
  const results = [];
  for (let i = 0; i < 42; i++) results.push((await c.emit('join', { role: 'play', pin: '111111', name: 'Zgadywacz' })).error);
  assert.deepEqual(results.slice(0, 40), Array(40).fill('BAD_PIN'));
  assert.equal(results[40], 'RATE_LIMIT');
  assert.equal(results[41], 'RATE_LIMIT');
  const r = await c.emit('join', { role: 'play', pin: g.pin, name: 'Teraz dobry PIN' });
  assert.equal(r.error, 'RATE_LIMIT');
  assert.equal(typeof r.message, 'string');
});

test('integracja: najwyżej 60 nowych uczestników na minutę z jednego IP w grze', async (t) => {
  const { srv, url, games, userId, setId } = await startServer();
  const clients = [];
  t.after(async () => { for (const c of clients) c.close(); await srv.close(); });
  const g = games.create({ ownerId: userId, setId });
  const acks = [];
  for (let i = 0; i < 61; i++) {
    const p = client(url, { rtt: false });
    clients.push(p);
    await p.ready();
    acks.push(await p.emit('join', { role: 'play', pin: g.pin, name: `Uczeń ${i}` }));
  }
  assert.equal(acks.filter((a) => a.ok).length, 60);
  assert.equal(acks[60].error, 'RATE_LIMIT');
  // wznowienie tokenem nie jest „nowym uczestnikiem”
  const back = client(url, { rtt: false });
  clients.push(back);
  await back.ready();
  assert.equal((await back.emit('join', { role: 'play', pin: g.pin, token: acks[0].token })).playerId, acks[0].playerId);
});

test('integracja: własny token klienta (idempotencja), jedno gniazdo = jeden uczestnik, typowanie, nowe akcje', async (t) => {
  const { srv, url, games, userId, setId, setData } = await startServer();
  const clients = [];
  const mk = () => { const c = client(url); clients.push(c); return c; };
  t.after(async () => { for (const c of clients) c.close(); await srv.close(); });
  const g = games.create({ ownerId: userId, setId, settings: { revealDelayMs: 50 } });
  const host = mk();
  await host.ready();
  await host.emit('join', { role: 'host', hostToken: g.hostToken });

  const own = 'Abc_def-0123456789xyzQ'; // 22 znaki base64url
  const s1 = mk();
  await s1.ready();
  const j1 = await s1.emit('join', { role: 'play', pin: g.pin, name: 'Kuba', token: own });
  assert.deepEqual([j1.ok, j1.token], [true, own], 'serwer przyjmuje token klienta');
  // powtórzony join (np. po timeout ack) – ten sam uczestnik
  const j2 = await s1.emit('join', { role: 'play', pin: g.pin, name: 'Kuba', token: own });
  assert.equal(j2.playerId, j1.playerId);
  const s2 = mk();
  await s2.ready();
  assert.equal((await s2.emit('join', { role: 'play', pin: g.pin, name: 'Kuba', token: own })).playerId, j1.playerId, 'inne gniazdo, ten sam token');
  // to samo gniazdo bez tokenu / z innym imieniem – dalej ten sam uczestnik
  const j3 = await s1.emit('join', { role: 'play', pin: g.pin, name: 'Klon' });
  assert.deepEqual([j3.ok, j3.playerId, j3.token], [true, j1.playerId, own]);
  assert.equal((await s1.emit('join', { role: 'play', pin: g.pin, name: 'Klon', token: 'Inny_token_klienta_0123456' })).error, 'ALREADY_JOINED');
  await host.waitState((s) => s.players.length === 1);
  // za krótki token klienta → serwer nadaje własny
  const s3 = mk();
  await s3.ready();
  const j4 = await s3.emit('join', { role: 'play', pin: g.pin, name: 'Ola', token: 'krotki123' });
  assert.equal(j4.ok, true);
  assert.notEqual(j4.token, 'krotki123');
  // filtr imion
  const s4 = mk();
  await s4.ready();
  const bad = await s4.emit('join', { role: 'play', pin: g.pin, name: 'Kurwa Mać' });
  assert.deepEqual([bad.error, bad.message], ['BAD_NAME', 'Wybierz inne imię.']);
  const j5 = await s4.emit('join', { role: 'play', pin: g.pin, name: 'Zuzia' });
  assert.equal(j5.ok, true);

  // Uczestnik bez telefonu, plansza zasad
  const added = await host.action('addPlayer', { name: 'Jaś' });
  assert.equal(added.ok, true);
  assert.equal((await host.action('rules', { on: true })).ok, true);
  await s3.waitState((s) => s.showRules === true && s.playerCount === 4);

  // Typowanie przez gniazda
  await host.action('assignPlayer', { playerId: added.playerId });
  await host.action('startRound');
  await host.action('showQuestion');
  assert.equal((await s3.emit('play:tip', { letter: 'A' })).error, 'NOT_ACTIVE');
  await host.action('showAllAnswers');
  const text = (await host.waitState((s) => s.phase === 'Q_ANSWERS')).round.question.text;
  const correct = setData.questions.find((q) => q.text === text).correct;
  assert.equal((await s1.emit('play:tip', { letter: correct })).ok, true);
  assert.equal((await s3.emit('play:tip', { letter: 'Z' })).error, 'BAD_LETTER');
  assert.equal((await s3.emit('play:tip', { letter: correct })).ok, true);
  assert.equal((await s4.emit('play:tip', { letter: correct === 'A' ? 'B' : 'A' })).ok, true);
  const tipState = await s1.waitState((s) => s.round.tips && s.round.tips.count === 3);
  assert.deepEqual([tipState.round.tips.myTip, tipState.round.tips.percent], [correct, null]);
  await host.action('select', { letter: correct });
  assert.equal((await s4.emit('play:tip', { letter: correct })).error, 'NOT_ACTIVE');
  await host.action('lock');
  const locked = await host.waitState((s) => s.phase === 'Q_LOCKED');
  assert.equal(locked.round.tips.percent[correct], 67);
  assert.ok(!JSON.stringify(locked).includes('"correct"'), 'rozkład typów nie zdradza poprawnej');
  await host.action('reveal');
  await s1.waitState((s) => s.phase === 'Q_REVEAL' && s.me.tip.points === 10 && s.me.tip.rank === 1 && s.me.tip.of === 2);
  await host.action('walkAway').then((r) => assert.equal(r.ok, false)); // po odkryciu już nie
  await host.action('next');
  await host.action('walkAway');
  const over = await host.waitState((s) => s.phase === 'GAME_OVER');
  assert.equal(over.leaderboard.length, 2);
  assert.equal(over.round.winnings.current, over.round.final.amount);

  // Usunięcie rozłączonych
  s4.close();
  await host.waitState((s) => s.players.some((p) => p.name === 'Zuzia' && !p.connected));
  const rem = await host.action('removeDisconnected');
  assert.deepEqual(rem, { ok: true, removed: 1 });
});

test('integracja: kody parowania – jeden na gniazdo, kasowany przy rozłączeniu, limit z IP, BUSY', async (t) => {
  const { srv, url, games, userId, setId } = await startServer();
  const clients = [];
  const mk = () => { const c = client(url, { rtt: false }); clients.push(c); return c; };
  t.after(async () => { for (const c of clients) c.close(); await srv.close(); });
  const g = games.create({ ownerId: userId, setId });
  const host = mk();
  await host.ready();
  await host.emit('join', { role: 'host', hostToken: g.hostToken });

  const a = mk();
  await a.ready();
  const c1 = await a.emit('join', { role: 'screen' });
  const c1b = await a.emit('join', { role: 'screen' });
  assert.equal(c1b.pairCode, c1.pairCode, 'to samo gniazdo – ten sam kod');
  assert.equal(c1b.token, c1.token);
  a.close();
  await sleep(100);
  assert.equal((await host.action('pair', { code: c1.pairCode })).error, 'BAD_CODE', 'kod kasowany przy rozłączeniu');

  // limit 20 nowych kodów na minutę z IP (zmiana roli na tym samym gnieździe = nowy kod)
  const b = mk();
  await b.ready();
  const codes = [];
  for (let i = 0; i < 20; i++) codes.push(await b.emit('join', { role: i % 2 ? 'seat' : 'screen' }));
  assert.equal(codes.filter((x) => x.ok).length, 19, 'z kodem gniazda a – razem 20');
  assert.equal(codes[19].error, 'RATE_LIMIT');
  // poprzedni kod tego gniazda nie działa (jeden kod na gniazdo), bieżący tak
  assert.equal((await host.action('pair', { code: codes[0].pairCode })).error, 'BAD_CODE');
  assert.equal((await host.action('pair', { code: codes[18].pairCode })).ok, true);

  const busy = await startServer({ pairMaxPending: 2 });
  t.after(() => busy.srv.close());
  const out = [];
  for (let i = 0; i < 3; i++) {
    const d = client(busy.url, { rtt: false });
    clients.push(d);
    await d.ready();
    out.push(await d.emit('join', { role: 'seat' }));
  }
  assert.deepEqual(out.map((x) => x.ok), [true, true, false]);
  assert.equal(out[2].error, 'BUSY');
});
