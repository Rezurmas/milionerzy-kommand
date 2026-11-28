'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dbModule = require('../server/db');
const { createManager } = require('../server/games');
const { makeSet, fakeClock } = require('./helpers');

function setup({ clock = fakeClock(), idleHours = 12 } = {}) {
  const db = dbModule.open(':memory:');
  const config = { publicUrl: 'https://milion.example.pl/', gameIdleHours: idleHours };
  const userId = db.users.create('org', 'hash');
  const setId = db.sets.create(userId, 'Zestaw', makeSet());
  const ctx = { db, config, clock };
  const games = createManager(ctx);
  return { db, config, clock, userId, setId, ctx, games };
}

test('create: PIN, token prowadzącego (w bazie tylko hash), QR, blokada zestawu, kopia zestawu', () => {
  const { db, games, userId, setId } = setup();
  const g = games.create({ ownerId: userId, setId });
  assert.match(g.pin, /^\d{6}$/);
  assert.match(g.hostToken, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(Buffer.from(g.hostToken, 'base64url').length, 24);
  assert.equal(g.joinUrl, `https://milion.example.pl/play?pin=${g.pin}`);
  const row = db.games.get(g.id);
  assert.equal(row.hostTokenHash, db.sha256(g.hostToken));
  assert.ok(!JSON.stringify(row).includes(g.hostToken), 'token jawnym tekstem w bazie');
  assert.equal(row.status, 'live');
  assert.equal(db.sets.get(setId).lockedByGameId, g.id);
  const entry = games.byId(g.id);
  assert.equal(games.byPin(g.pin), entry);
  assert.equal(games.byHostToken(g.hostToken), entry);
  assert.equal(games.byHostToken('zly'), null);
  assert.match(entry.game.state.qr, /^data:image\/svg\+xml;base64,/);
  assert.ok(Buffer.from(entry.game.state.qr.split(',')[1], 'base64').toString().startsWith('<svg'));
  assert.equal(entry.game.state.ladder.length, 12);
  assert.deepEqual(entry.game.state.ladder.filter((r) => r.safe).map((r) => r.amount), [1000, 40000]);
  // edycja zestawu nie zmienia gry
  db.sets.update(setId, 'Zmieniony', { questions: [], fff: [] });
  assert.equal(entry.game.state.questions.length, 24);
  assert.equal(games.count(), 1);
  games.shutdown();
});

test('create: błędy SET_NOT_FOUND, SET_LOCKED, SET_TOO_SMALL, BAD_LADDER', () => {
  const { db, games, userId, setId } = setup();
  const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };
  assert.equal(code(() => games.create({ ownerId: userId, setId: 'nie_ma' })), 'SET_NOT_FOUND');
  assert.equal(code(() => games.create({ ownerId: 999, setId })), 'SET_NOT_FOUND');
  const small = makeSet({ perLevel: 1 });
  small.questions.pop();
  const smallId = db.sets.create(userId, 'Mały', small);
  assert.equal(code(() => games.create({ ownerId: userId, setId: smallId })), 'SET_TOO_SMALL');
  const noFff = makeSet({ fffCount: 0 });
  assert.equal(code(() => games.create({ ownerId: userId, setId: db.sets.create(userId, 'Bez elim.', noFff) })), 'SET_TOO_SMALL');
  assert.equal(code(() => games.create({ ownerId: userId, setId, ladder: [{ amount: 'x' }] })), 'BAD_LADDER');
  games.create({ ownerId: userId, setId });
  assert.equal(code(() => games.create({ ownerId: userId, setId })), 'SET_LOCKED');
  games.shutdown();
});

test('create: ustawienia łączone z domyślnymi i przycinane', () => {
  const { games, userId, setId } = setup();
  const g = games.create({ ownerId: userId, setId, settings: { phoneSeconds: 9999, lifelines: ['phone', 'xx'], currency: 'pkt' } });
  const st = games.byId(g.id).game.state.settings;
  assert.equal(st.phoneSeconds, 180);
  assert.deepEqual(st.lifelines, ['phone']);
  assert.equal(st.currency, 'pkt');
  assert.equal(st.revealDelayMs, 2500);
  games.shutdown();
});

test('end: ENDED, zdjęta blokada, status w bazie, historia w summary', () => {
  const { db, games, userId, setId } = setup();
  const g = games.create({ ownerId: userId, setId });
  const entry = games.byId(g.id);
  const p = entry.game.addPlayer('Ola', 'h').player;
  entry.game.host({ type: 'assignPlayer', playerId: p.id });
  entry.game.host({ type: 'startRound' });
  entry.game.host({ type: 'walkAway' });
  let ended = 0;
  games.events.on('ended', () => ended++);
  assert.equal(games.end(g.id), true);
  assert.equal(ended, 1);
  assert.equal(games.byId(g.id), null);
  assert.equal(games.count(), 0);
  assert.equal(db.sets.get(setId).lockedByGameId, null);
  const row = db.games.get(g.id);
  assert.equal(row.status, 'ended');
  assert.equal(row.state.phase, 'ENDED');
  const sum = games.summary(g.id);
  assert.equal(sum.status, 'ended');
  assert.equal(sum.phase, 'ENDED');
  assert.equal(sum.players, 1);
  assert.deepEqual(sum.rounds.map((r) => [r.name, r.amount, r.reason]), [['Ola', 0, 'walkAway']]);
  assert.equal(games.end(g.id), false);
  assert.equal(games.summary('g_nie_ma'), null);
  // zestaw znów do użycia
  games.create({ ownerId: userId, setId });
  games.shutdown();
});

test('endGame od prowadzącego też kończy grę w menedżerze', () => {
  const { db, games, userId, setId } = setup();
  const g = games.create({ ownerId: userId, setId });
  games.byId(g.id).game.host({ type: 'endGame' });
  assert.equal(games.byId(g.id), null);
  assert.equal(db.sets.get(setId).lockedByGameId, null);
  assert.equal(db.games.get(g.id).status, 'ended');
});

test('summary gry na żywo', () => {
  const { games, userId, setId } = setup();
  const g = games.create({ ownerId: userId, setId });
  games.byId(g.id).game.addPlayer('A', 'h1');
  const s = games.summary(g.id);
  assert.deepEqual([s.id, s.pin, s.status, s.phase, s.players, s.rounds.length, s.ownerId], [g.id, g.pin, 'live', 'LOBBY', 1, 0, userId]);
  assert.equal(typeof s.createdAt, 'number');
  games.shutdown();
});

test('regenerateHostToken: stary przestaje działać', () => {
  const { db, games, userId, setId } = setup();
  const g = games.create({ ownerId: userId, setId });
  let fired = 0;
  games.events.on('hostToken', () => fired++);
  const t2 = games.regenerateHostToken(g.id);
  assert.notEqual(t2, g.hostToken);
  assert.equal(games.byHostToken(g.hostToken), null);
  assert.equal(games.byHostToken(t2).id, g.id);
  assert.equal(db.games.get(g.id).hostTokenHash, db.sha256(t2));
  assert.equal(fired, 1);
  assert.equal(games.regenerateHostToken('g_nie_ma'), null);
  games.shutdown();
});

test('zapis stanu: najwyżej co 500 ms, zmiana fazy od razu', () => {
  const { db, games, userId, setId, clock } = setup();
  const g = games.create({ ownerId: userId, setId });
  const game = games.byId(g.id).game;
  const saved = () => db.games.get(g.id).state;
  clock.advance(1000);
  game.addPlayer('A', 'h1'); // pierwsza zmiana po przerwie – zapis od razu
  assert.equal(saved().players.length, 1);
  game.addPlayer('B', 'h2');
  game.addPlayer('C', 'h3');
  assert.equal(saved().players.length, 1, 'kolejne zmiany czekają');
  clock.advance(500);
  assert.equal(saved().players.length, 3);
  game.addPlayer('D', 'h4');
  game.host({ type: 'startFff' }); // zmiana fazy – od razu
  assert.equal(saved().phase, 'FFF_QUESTION');
  assert.equal(saved().players.length, 4);
  games.shutdown();
});

test('restart: gry live wczytane z bazy, liczniki odtworzone, PIN i token działają', () => {
  const clock = fakeClock();
  const { db, games, userId, setId, config } = setup({ clock });
  const g = games.create({ ownerId: userId, setId, settings: { audienceSeconds: 20, revealDelayMs: 0 } });
  const game = games.byId(g.id).game;
  const ps = [game.addPlayer('A', 'h1').player, game.addPlayer('B', 'h2').player, game.addPlayer('C', 'h3').player];
  for (const t of ['startRound', 'showQuestion', 'showAllAnswers', 'audienceStart']) {
    if (t === 'startRound') game.host({ type: 'assignPlayer', playerId: ps[0].id });
    assert.equal(game.host({ type: t }).ok, true, t);
  }
  game.playVote(ps[1].id, 'A');
  games.shutdown();

  clock.advance(5000);
  const games2 = createManager({ db, config, clock });
  const e2 = games2.byPin(g.pin);
  assert.ok(e2, 'gra wczytana');
  assert.equal(games2.byHostToken(g.hostToken).id, g.id);
  assert.equal(e2.game.phase, 'Q_ANSWERS');
  assert.equal(e2.game.state.round.audience.status, 'voting');
  assert.equal(e2.game.playerByTokenHash('h2').id, ps[1].id);
  assert.equal(db.sets.get(setId).lockedByGameId, g.id);
  clock.advance(15000);
  assert.equal(e2.game.state.round.audience.status, 'closed');
  games2.shutdown();

  // restart po czasie dłuższym niż deadline → zamknięte od razu; po 12 h bezczynności → koniec
  clock.advance(13 * 3600 * 1000);
  const games3 = createManager({ db, config, clock });
  assert.equal(games3.count(), 0);
  assert.equal(db.games.get(g.id).status, 'ended');
  assert.equal(db.sets.get(setId).lockedByGameId, null);
});

test('auto-zakończenie po bezczynności', () => {
  const clock = fakeClock();
  const { db, games, userId, setId } = setup({ clock, idleHours: 1 });
  const g = games.create({ ownerId: userId, setId });
  clock.advance(30 * 60 * 1000);
  games.checkIdle();
  assert.equal(games.count(), 1);
  clock.advance(31 * 60 * 1000);
  games.checkIdle();
  assert.equal(games.count(), 0);
  assert.equal(db.games.get(g.id).status, 'ended');
  games.shutdown();
});

test('blokada po nieistniejącej grze nie blokuje zestawu', () => {
  const { db, games, userId, setId } = setup();
  db.sets.lock(setId, 'g_widmo');
  const g = games.create({ ownerId: userId, setId });
  assert.equal(db.sets.get(setId).lockedByGameId, g.id);
  games.shutdown();
});

test('changeSet: zmiana zestawu między graczami – blokady, faza, lista zestawów, restart', () => {
  const { db, games, userId, setId, ctx } = setup();
  const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };
  const g = games.create({ ownerId: userId, setId });
  const entry = games.byId(g.id);
  const other = makeSet();
  other.name = 'Drugi';
  other.questions.forEach((q) => { q.text = 'Inne ' + q.text; });
  const otherId = db.sets.create(userId, 'Drugi', other);
  const small = makeSet({ perLevel: 1 });
  small.questions.pop();
  const smallId = db.sets.create(userId, 'Mały', small);
  const foreignId = db.sets.create(db.users.create('inny', 'hash'), 'Cudzy', makeSet());

  const list = games.setsFor(g.id);
  const byName = Object.fromEntries(list.map((s) => [s.name, s]));
  assert.equal(byName.Zestaw.current, true);
  assert.equal(byName.Zestaw.available, false);
  assert.equal(byName.Drugi.available, true);
  assert.equal(byName['Mały'].available, false);
  assert.equal(byName['Mały'].reason, 'za mało pytań');
  assert.ok(!list.some((s) => s.name === 'Cudzy'), 'cudzy zestaw na liście');
  assert.ok(!JSON.stringify(list).includes('Pytanie numer'), 'treść pytań na liście');

  assert.equal(code(() => games.changeSet(g.id, setId)), 'SAME_SET');
  assert.equal(code(() => games.changeSet(g.id, smallId)), 'SET_TOO_SMALL');
  assert.equal(code(() => games.changeSet(g.id, foreignId)), 'SET_NOT_FOUND');
  assert.equal(code(() => games.changeSet(g.id, 'nie_ma')), 'SET_NOT_FOUND');

  // w trakcie rundy nie wolno
  entry.game.state.phase = 'Q_READY';
  assert.equal(code(() => games.changeSet(g.id, otherId)), 'WRONG_PHASE');
  entry.game.state.phase = 'GAME_OVER';
  entry.game.state.usedQuestions = ['q1', 'q2'];

  const r = games.changeSet(g.id, otherId);
  assert.equal(r.setName, 'Drugi');
  assert.equal(entry.game.state.setName, 'Drugi');
  assert.equal(games.byId(g.id).game.state.setName, 'Drugi');
  assert.equal(entry.game.phase, 'LOBBY');
  assert.equal(entry.game.state.round, null);
  assert.deepEqual(entry.game.state.usedQuestions, []);
  assert.ok(entry.game.state.questions.every((q) => q.text.startsWith('Inne ')));
  assert.equal(db.sets.get(otherId).lockedByGameId, g.id);
  assert.equal(db.sets.get(setId).lockedByGameId, null);
  assert.equal(db.games.get(g.id).setId, otherId);
  assert.equal(db.games.get(g.id).config.setName, 'Drugi');
  assert.equal(games.summary(g.id).setName, 'Drugi');
  // stary zestaw wolny dla nowej gry
  const g2 = games.create({ ownerId: userId, setId });
  assert.equal(games.setsFor(g.id).find((s) => s.id === setId).reason, 'używany w innej grze');
  assert.equal(code(() => games.changeSet(g.id, setId)), 'SET_LOCKED');
  games.end(g2.id);

  // po restarcie gra ma nowy zestaw i blokadę
  games.shutdown();
  const again = createManager(ctx);
  const e2 = again.byId(g.id);
  assert.ok(e2.game.state.questions.every((q) => q.text.startsWith('Inne ')));
  assert.equal(e2.setName, 'Drugi');
  assert.equal(db.sets.get(otherId).lockedByGameId, g.id);
  again.shutdown();
});
