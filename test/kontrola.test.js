'use strict';
// Poprawki po recenzji kontrolnej: wyniki eliminacji na telefonach od revealAt, ruletka remisu, plansza zasad.
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterState } = require('../server/filter');
const { newGame, makeSet, must, doAct, addPlayers } = require('./helpers');

function tieGame() {
  const h = newGame({ seed: 3, setData: makeSet({ fffCount: 1 }) });
  const ps = addPlayers(h.game, 3);
  doAct(h.game, 'startFff');
  const t0 = h.game.state.fff.t0;
  const order = ['B', 'D', 'A', 'C'];
  must(h.game.playFff(ps[0].id, order, t0 + 1000));
  must(h.game.playFff(ps[1].id, order, t0 + 1050));
  must(h.game.playFff(ps[2].id, ['A', 'B', 'C', 'D'], t0 + 900));
  return { h, ps };
}

test('telefon nie dostaje wyników eliminacji przed revealAt (także w ramkach)', () => {
  const { h, ps } = tieGame();
  const s = h.game.state;
  assert.equal(s.phase, 'FFF_RESULTS');
  const now = h.clock.now();
  assert.ok(s.fff.revealAt > now);
  const early = filterState(s, { role: 'play', playerId: ps[0].id, now }).fff;
  assert.equal(early.results, null);
  assert.equal(early.winnerId, null);
  assert.equal('correct' in early, false);
  assert.equal(early.tie, true); // że jest remis – wolno wiedzieć, kto wygrał – nie
  // projektor i prowadzący widzą od razu
  assert.ok(filterState(s, { role: 'screen', now }).fff.results.length > 0);
  const late = filterState(s, { role: 'play', playerId: ps[0].id, now: s.fff.revealAt }).fff;
  assert.ok(Array.isArray(late.results));
  assert.ok(Array.isArray(late.correct));
});

test('po drawTie telefony czekają na koniec ruletki, a o czasie dostają stan', () => {
  const { h, ps } = tieGame();
  const s = h.game.state;
  h.clock.advance(s.fff.revealAt - h.clock.now() + 10); // minął pierwotny revealAt
  const changesBefore = h.changes ? h.changes.length : 0;
  doAct(h.game, 'drawTie');
  const now = h.clock.now();
  assert.ok(s.fff.revealAt >= now + 2800 - 1, 'revealAt przesunięty o czas ruletki');
  const p = filterState(s, { role: 'play', playerId: ps[0].id, now }).fff;
  assert.equal(p.winnerId, null, 'zwycięzca losowania ukryty na telefonie');
  h.clock.advance(3000);
  const after = filterState(s, { role: 'play', playerId: ps[0].id, now: h.clock.now() }).fff;
  assert.ok([ps[0].id, ps[1].id].includes(after.winnerId));
  if (h.changes) assert.ok(h.changes.length > changesBefore, 'stan wysłany w chwili revealAt');
});

test('plansza zasad gaśnie przy starcie eliminacji, wyborze gracza i starcie rundy', () => {
  const h = newGame({ setData: makeSet({ fffCount: 2 }) });
  const ps = addPlayers(h.game, 3);
  doAct(h.game, 'rules', { on: true });
  assert.equal(h.game.state.showRules, true);
  doAct(h.game, 'startFff');
  assert.equal(h.game.state.showRules, false);
  doAct(h.game, 'closeFff');
  doAct(h.game, 'rules', { on: true });
  doAct(h.game, 'assignPlayer', { playerId: ps[0].id });
  assert.equal(h.game.state.showRules, false);
  doAct(h.game, 'rules', { on: true });
  doAct(h.game, 'startRound');
  assert.equal(h.game.state.showRules, false);
});
