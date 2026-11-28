'use strict';
// Test filtra: każda rola × każda faza. Nic tajnego nie może wyjść przed czasem.
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterState, pairingState } = require('../server/filter');
const { newGame, makeSet, must, doAct, addPlayers, currentQuestion, wrongLetter, L } = require('./helpers');

const RESULT_PHASES = ['Q_REVEAL', 'GAME_OVER', 'WIN'];
const TIPS_PERCENT_PHASES = ['Q_LOCKED', 'Q_REVEAL', 'GAME_OVER', 'WIN'];
const LEADERBOARD_PHASES = ['LOBBY', 'INTRO_PLAYER', 'GAME_OVER', 'WIN', 'ENDED'];
const BEFORE_REVEAL = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED'];
// Klucze stanu wewnętrznego, które nigdy nie mogą się pojawić w stanie wysłanym.
const NEVER_KEYS = ['fiftyRemove', 'tokenHash', 'rtt', 'votes', 'kickedTokens', 'selectStack', 'questionId', 'usedQuestions',
  'usedFff', 'questions', 'fffQuestions', 'order', 'receivedAt', 't0', 'friendId', 'questionShown', 'lastActivity', 'playerName',
  'revealedQuestions', 'revealedFff', 'closeAt', 'scored'];

// Wszystkie ścieżki kluczy w obiekcie: ['round.result.correct', ...]
function keyPaths(obj, prefix = '', out = []) {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const p = Array.isArray(obj) ? `${prefix}[]` : (prefix ? `${prefix}.${k}` : k);
      if (!Array.isArray(obj)) out.push(p);
      keyPaths(v, p, out);
    }
  }
  return out;
}

// Widoki: rola + gracz. hot = gracz w fotelu, friend = przyjaciel z telefonu, plain = zwykły widz.
function views(ids) {
  return [
    { name: 'host', role: 'host' },
    { name: 'screen', role: 'screen' },
    { name: 'seat', role: 'seat' },
    { name: 'play-zwykły', role: 'play', playerId: ids.plain },
    { name: 'play-przyjaciel', role: 'play', playerId: ids.friend },
    { name: 'play-fotel', role: 'play', playerId: ids.hot },
  ];
}

function checkView(s, v, out, label) {
  const where = `${label} / ${v.name} / ${s.phase}`;
  const json = JSON.stringify(out);
  const paths = keyPaths(out);
  const phase = s.phase;
  const r = s.round;
  const q = r && r.questionId ? s.questions.find((x) => x.id === r.questionId) : null;

  // 1. Klucze wewnętrzne nigdy.
  for (const p of paths) {
    const last = p.split('.').pop().replace('[]', '');
    assert.ok(!NEVER_KEYS.includes(last), `${where}: niedozwolony klucz ${p}`);
  }
  // 2. `correct` tylko w fff.correct (po zamknięciu eliminacji) i round.result.correct (od Q_REVEAL / po rezygnacji).
  for (const p of paths.filter((x) => /(^|\.)correct$/.test(x))) {
    if (p === 'fff.correct') {
      assert.ok(['FFF_RESULTS', 'INTRO_PLAYER'].includes(phase), `${where}: fff.correct w złej fazie`);
    } else {
      assert.equal(p, 'round.result.correct', `${where}: correct pod ${p}`);
      assert.ok(RESULT_PHASES.includes(phase), `${where}: result.correct przed odkryciem`);
    }
  }
  // 3. `note` tylko u prowadzącego, w wyniku.
  for (const p of paths.filter((x) => /(^|\.)note$/.test(x))) {
    assert.equal(p, 'round.result.note', `${where}: note pod ${p}`);
    assert.equal(v.role, 'host', `${where}: note dla roli ${v.role}`);
    assert.ok(RESULT_PHASES.includes(phase), `${where}: note przed odkryciem`);
  }
  if (q && q.note && !(v.role === 'host' && RESULT_PHASES.includes(phase) && r.result)) {
    assert.ok(!json.includes(q.note), `${where}: tekst notatki w stanie`);
  }
  // 4. Przed odkryciem: brak wyniku; litera poprawna nie siedzi w żadnym polu wyniku.
  if (BEFORE_REVEAL.includes(phase) || s.revealing) {
    assert.equal(out.round.result, null, `${where}: result przed odkryciem`);
    assert.ok(!/"correct"/.test(json), `${where}: "correct" w JSON przed odkryciem`);
  }
  // 5. 50:50 – usunięte dopiero po użyciu koła; nigdy poprawna.
  if (out.round && out.round.question) {
    if (r.lifelines.fifty !== 'used') assert.deepEqual(out.round.question.removed, [], `${where}: removed przed 50:50`);
    assert.ok(!out.round.question.removed.includes(q.correct), `${where}: 50:50 usunęło poprawną`);
  }
  // 6. Pytania innych szczebli / nieużyte – ich treść nie występuje nigdzie.
  for (const other of s.questions) {
    if (q && other.id === q.id) continue;
    assert.ok(!json.includes(`"${other.text}"`), `${where}: treść innego pytania (${other.id})`);
  }
  // 7. Pytanie i odpowiedzi dla sali dopiero po pokazaniu.
  if (q && v.role !== 'host') {
    if (!r.questionShown) assert.ok(!json.includes(q.text), `${where}: pytanie przed pokazaniem`);
    L.forEach((l, i) => {
      if (i >= r.shownCount) assert.ok(!json.includes(`"${q.answers[l]}"`), `${where}: odpowiedź ${l} przed pokazaniem`);
    });
  }
  if (v.role === 'host' && q && phase !== 'INTRO_PLAYER' && out.round) {
    assert.ok(out.round.question, `${where}: prowadzący powinien widzieć pytanie`);
  }
  // 8. Eliminacje: kolejność i wyniki dopiero po zamknięciu.
  if (out.fff) {
    if (phase === 'FFF_QUESTION') {
      assert.equal(out.fff.correct, undefined, `${where}: fff.correct w trakcie`);
      assert.equal(out.fff.results, null, `${where}: wyniki w trakcie`);
      assert.equal(out.fff.winnerId, null);
      assert.equal(typeof out.fff.deadline, 'number');
    } else {
      assert.equal(out.fff.deadline, undefined, `${where}: deadline po zamknięciu`);
    }
    if (v.role === 'play') assert.ok('myAnswer' in out.fff); else assert.ok(!('myAnswer' in out.fff), `${where}: myAnswer`);
  }
  // 9. Pola tylko dla wybranych ról.
  if (out.round) {
    if (['host', 'seat'].includes(v.role)) assert.ok('request' in out.round, `${where}: brak request`);
    else assert.ok(!('request' in out.round), `${where}: request dla ${v.role}`);
    if (out.round.question) {
      if (['host', 'seat'].includes(v.role)) assert.ok('proposal' in out.round.question);
      else assert.ok(!('proposal' in out.round.question), `${where}: proposal dla ${v.role}`);
    }
    if (out.round.phone && out.round.phone.answer) {
      assert.ok(v.role !== 'play' || v.playerId === r.phone.friendId, `${where}: odpowiedź przyjaciela dla widza`);
    }
    if (out.round.audience) {
      if (v.role === 'play') {
        assert.ok('myVote' in out.round.audience);
        if (out.round.audience.status === 'voting') assert.equal(out.round.audience.percent, null, `${where}: procenty w trakcie dla telefonu`);
      } else assert.ok(!('myVote' in out.round.audience));
    }
  }
  // 10. Typowanie: rozkład dopiero od blokady, własny typ tylko dla telefonu.
  if (out.round && out.round.tips) {
    if (!TIPS_PERCENT_PHASES.includes(phase)) assert.equal(out.round.tips.percent, null, `${where}: rozkład typów przed blokadą`);
    assert.equal('myTip' in out.round.tips, v.role === 'play', `${where}: myTip`);
    if (out.round.tips.open) assert.ok(['Q_ANSWERS', 'Q_SELECTED'].includes(phase) && !r.selectStack.length, `${where}: typowanie otwarte po zaznaczeniu`);
  }
  if (out.round) assert.equal('questionRepeated' in out.round, v.role === 'host', `${where}: questionRepeated`);
  // 11. Ranking typerów tylko dla hosta i projektora w fazach między pytaniami.
  if (['host', 'screen'].includes(v.role) && LEADERBOARD_PHASES.includes(phase)) assert.ok(Array.isArray(out.leaderboard), `${where}: leaderboard`);
  else assert.equal(out.leaderboard, null, `${where}: leaderboard poza fazami/rolami`);
  if (out.me) assert.deepEqual(Object.keys(out.me.tip).sort(), ['bestStreak', 'hits', 'of', 'points', 'rank', 'streak']);
  if (v.role === 'host') for (const p of out.players) assert.equal(typeof p.noDevice, 'boolean');
  assert.equal(typeof out.showRules, 'boolean');
  if (!s.revealing) assert.equal(out.revealAt, null, `${where}: revealAt poza suspensem`);
  else assert.equal(typeof out.revealAt, 'number');
  assert.equal('me' in out, v.role === 'play', `${where}: me`);
  assert.equal('devices' in out, v.role === 'host', `${where}: devices`);
  if (v.role === 'seat' || v.role === 'play') assert.ok(!('players' in out), `${where}: lista graczy`);
  if (out.game.qr !== undefined) assert.ok(['host', 'screen'].includes(v.role) && phase === 'LOBBY', `${where}: qr`);
  if (phase === 'ENDED') { assert.equal(out.fff, null); assert.equal(out.round, null); }
}

// Prowadzi pełną grę i po każdym kroku sprawdza wszystkie widoki.
function scriptedGame({ onStep, revealDelayMs = 1000 } = {}) {
  const h = newGame({ settings: { revealDelayMs, audienceLive: false } });
  const { game, clock } = h;
  const ids = {};
  const step = (label) => onStep(game, ids, label);
  step('start');
  const ps = addPlayers(game, 6);
  const [p1, p2, p3, p4, p5] = ps;
  Object.assign(ids, { hot: p1.id, friend: p2.id, plain: p3.id });
  step('lobby');
  doAct(game, 'addPlayer', { name: 'Bez Telefonu' }); step('bez telefonu');
  doAct(game, 'rules', { on: true }); step('zasady');
  doAct(game, 'rules', { on: false });
  const fffAnswer = () => {
    const q = game.state.fffQuestions.find((x) => x.id === game.state.fff.questionId);
    return q.type === 'order' ? q.order.slice() : q.correct;
  };

  // Runda 1: eliminacje → p1, koła, dobra odpowiedź, potem zła.
  doAct(game, 'startFff'); step('fff start');
  must(game.playFff(p1.id, fffAnswer(), game.state.fff.t0 + 900)); step('fff p1');
  must(game.playFff(p3.id, fffAnswer(), game.state.fff.t0 + 1500)); step('fff p3');
  const bad = Array.isArray(fffAnswer()) ? ['A', 'B', 'C', 'D'] : 'A'; // błędna, najszybsza
  must(game.playFff(p4.id, bad, game.state.fff.t0 + 400)); step('fff p4');
  doAct(game, 'closeFff'); step('fff results');
  doAct(game, 'confirmWinner'); step('intro');
  assert.equal(game.state.round.playerId, p1.id);
  doAct(game, 'startRound'); step('q ready');
  doAct(game, 'showQuestion'); step('q shown');
  doAct(game, 'showAnswer'); step('answer A');
  doAct(game, 'showAnswer'); step('answer B');
  doAct(game, 'showAllAnswers'); step('all answers');
  must(game.playTip(p3.id, currentQuestion(game).correct)); step('tip1');
  must(game.playTip(p4.id, wrongLetter(currentQuestion(game)))); step('tip2');
  must(game.playTip(p5.id, 'A')); step('tip3');
  must(game.seatPropose('A')); step('proposal');
  must(game.seatLifeline('fifty')); step('request');
  doAct(game, 'fifty'); step('fifty');
  doAct(game, 'audienceStart'); step('audience');
  must(game.playVote(p3.id, currentQuestion(game).correct)); step('vote1');
  must(game.playVote(p4.id, L.find((l) => !game.state.round.removed.includes(l)))); step('vote2');
  doAct(game, 'audienceClose'); step('audience closed');
  ids.friend = p2.id;
  doAct(game, 'phoneStart', { friendId: p2.id }); step('phone ringing');
  must(game.playPhone(p2.id, currentQuestion(game).correct, 90)); step('phone answered');
  doAct(game, 'select', { letter: currentQuestion(game).correct }); step('selected');
  doAct(game, 'lock'); step('locked');
  doAct(game, 'reveal'); step('revealing');
  clock.advance(game.state.revealAt - clock.now()); step('revealed');
  doAct(game, 'next'); step('level 2');
  doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); step('level 2 answers');
  doAct(game, 'select', { letter: wrongLetter(currentQuestion(game)) }); step('level 2 selected');
  doAct(game, 'lock'); doAct(game, 'reveal'); step('level 2 revealing');
  clock.advance(game.state.revealAt - clock.now()); step('level 2 revealed');
  doAct(game, 'next'); step('game over wrong');

  // Runda 2: eliminacje → p2, rezygnacja po pokazaniu odpowiedzi.
  Object.assign(ids, { hot: p2.id, friend: p3.id, plain: p4.id });
  doAct(game, 'startFff'); step('fff2');
  must(game.playFff(p2.id, fffAnswer(), game.state.fff.t0 + 500));
  must(game.playFff(p5.id, fffAnswer(), game.state.fff.t0 + 520)); step('fff2 answers');
  doAct(game, 'closeFff'); step('fff2 results (remis)');
  assert.equal(game.state.fff.tie, true);
  doAct(game, 'drawTie'); step('fff2 losowanie');
  doAct(game, 'confirmWinner', { playerId: p2.id }); step('intro2');
  doAct(game, 'startRound'); doAct(game, 'showQuestion'); doAct(game, 'showAnswer'); step('r2 partial');
  doAct(game, 'showAllAnswers');
  doAct(game, 'phoneStart', { friendId: p3.id }); step('r2 phone');
  clock.advance(60000); step('r2 phone timeout');
  doAct(game, 'walkAway'); step('walkAway');

  // Runda 3: ręczny wybór p3, rezygnacja zanim pytanie pokazano sali.
  Object.assign(ids, { hot: p3.id, friend: p4.id, plain: p5.id });
  doAct(game, 'assignPlayer', { playerId: p3.id }); step('intro3');
  doAct(game, 'startRound'); step('r3 ready');
  doAct(game, 'replaceQuestion'); step('r3 replaced');
  doAct(game, 'walkAway'); step('r3 walkAway unseen');

  // Runda 4: p4 do miliona.
  Object.assign(ids, { hot: p4.id, friend: p5.id, plain: p1.id });
  doAct(game, 'assignPlayer', { playerId: p4.id });
  doAct(game, 'startRound');
  for (let l = 1; l <= 12; l++) {
    step(`r4 L${l} ready`);
    doAct(game, 'showQuestion'); step(`r4 L${l} shown`);
    doAct(game, 'showAllAnswers'); step(`r4 L${l} answers`);
    must(game.playTip(p5.id, l % 2 ? currentQuestion(game).correct : wrongLetter(currentQuestion(game))));
    must(game.playTip(p1.id, currentQuestion(game).correct)); step(`r4 L${l} tips`);
    if (l === 3) { doAct(game, 'audienceStart'); must(game.playVote(p5.id, 'A')); step('r4 voting'); clock.advance(30000); step('r4 voted'); }
    doAct(game, 'select', { letter: currentQuestion(game).correct }); step(`r4 L${l} selected`);
    doAct(game, 'lock'); step(`r4 L${l} locked`);
    doAct(game, 'reveal'); step(`r4 L${l} revealing`);
    clock.advance(game.state.revealAt - clock.now()); step(`r4 L${l} revealed`);
    doAct(game, 'next');
  }
  step('win');
  assert.equal(game.phase, 'WIN');
  doAct(game, 'toLobby'); step('lobby again');
  assert.ok(game.state.players.find((p) => p.id === p1.id).tip.points > 0);
  game.setPlayerConnected(ps[5].id, false);
  assert.equal(doAct(game, 'removeDisconnected').removed, 1); step('usunięci rozłączeni');
  doAct(game, 'endGame'); step('ended');
  return game;
}

test('filtr: każda rola w każdej fazie pełnej gry – brak wycieków', () => {
  const phasesSeen = new Set();
  let checks = 0;
  scriptedGame({
    onStep(game, ids, label) {
      const s = game.state;
      phasesSeen.add(s.phase + (s.revealing ? '+revealing' : ''));
      for (const v of views(ids)) {
        if (v.role === 'play' && !v.playerId) continue;
        const out = filterState(s, { role: v.role, playerId: v.playerId, now: 1 });
        checkView(s, v, out, label);
        checks++;
      }
    },
  });
  for (const ph of ['LOBBY', 'FFF_QUESTION', 'FFF_RESULTS', 'INTRO_PLAYER', 'Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED',
    'Q_LOCKED', 'Q_LOCKED+revealing', 'Q_REVEAL', 'GAME_OVER', 'WIN', 'ENDED']) {
    assert.ok(phasesSeen.has(ph), `scenariusz nie objął fazy ${ph}`);
  }
  assert.ok(checks > 500);
});

test('filtr: stan przed odkryciem nie zależy od poprawnej litery (test różnicowy)', () => {
  // Dwie gry różniące się tylko poprawnymi literami – widoki przed odkryciem muszą być identyczne.
  function run(shift) {
    const h = newGame({ settings: { revealDelayMs: 2000, audienceLive: true }, setData: makeSet({ fifty: false, correctFor: (i) => L[(i + shift) % 4] }) });
    const { game, clock } = h;
    const snaps = [];
    const ps = addPlayers(game, 4);
    const ids = { hot: ps[0].id, friend: ps[1].id, plain: ps[2].id };
    const snap = () => { for (const v of views(ids)) snaps.push(JSON.stringify(filterState(game.state, { role: v.role, playerId: v.playerId, now: clock.now() }))); };
    doAct(game, 'assignPlayer', { playerId: ps[0].id }); snap();
    doAct(game, 'startRound'); snap();
    doAct(game, 'showQuestion'); snap();
    doAct(game, 'showAnswer'); snap();
    doAct(game, 'showAllAnswers'); snap();
    must(game.playTip(ps[1].id, 'A')); snap();
    must(game.playTip(ps[2].id, 'C')); snap();
    must(game.playTip(ps[3].id, 'C')); snap();
    must(game.seatPropose('B')); snap();
    must(game.seatLifeline('audience')); snap();
    doAct(game, 'audienceStart'); snap();
    must(game.playVote(ps[2].id, 'C')); snap();
    must(game.playVote(ps[3].id, 'D')); snap();
    doAct(game, 'audienceClose'); snap();
    doAct(game, 'phoneStart', { friendId: ps[1].id }); snap();
    must(game.playPhone(ps[1].id, 'A', 40)); snap();
    doAct(game, 'select', { letter: 'D' }); snap();
    doAct(game, 'lock'); snap();
    doAct(game, 'reveal'); snap();
    clock.advance(1000); snap();
    return snaps;
  }
  const a = run(0);
  const b = run(1);
  const c = run(2);
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i], b[i], `widok ${i} zależy od poprawnej odpowiedzi`);
    assert.equal(a[i], c[i], `widok ${i} zależy od poprawnej odpowiedzi`);
  }
});

test('filtr: po rezygnacji result.correct dla wszystkich, note tylko prowadzący', () => {
  const { game } = newGame();
  const ps = addPlayers(game, 3);
  doAct(game, 'assignPlayer', { playerId: ps[0].id });
  doAct(game, 'startRound');
  doAct(game, 'showQuestion');
  doAct(game, 'showAllAnswers');
  const q = currentQuestion(game);
  doAct(game, 'walkAway');
  for (const role of ['host', 'screen', 'seat', 'play']) {
    const out = filterState(game.state, { role, playerId: ps[1].id });
    assert.equal(out.round.result.correct, q.correct, role);
    assert.equal(out.round.result.ok, null);
    assert.equal(out.round.final.reason, 'walkAway');
    if (role === 'host') assert.equal(out.round.result.note, q.note); else assert.ok(!('note' in out.round.result));
  }
});

test('filtr: procenty publiczności – na żywo dla ekranów (audienceLive), po zamknięciu dla telefonów', () => {
  for (const live of [true, false]) {
    const { game } = newGame({ settings: { audienceLive: live } });
    const ps = addPlayers(game, 4);
    doAct(game, 'assignPlayer', { playerId: ps[0].id });
    doAct(game, 'startRound'); doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers');
    doAct(game, 'audienceStart');
    must(game.playVote(ps[1].id, 'A'));
    const scr = filterState(game.state, { role: 'screen' });
    const ply = filterState(game.state, { role: 'play', playerId: ps[1].id });
    assert.equal(scr.round.audience.percent !== null, live);
    assert.equal(ply.round.audience.percent, null);
    assert.equal(ply.round.audience.myVote, 'A');
    assert.equal(scr.round.audience.voted, 1);
    assert.equal(scr.round.audience.eligible, 3);
    doAct(game, 'audienceClose');
    assert.deepEqual(filterState(game.state, { role: 'play', playerId: ps[2].id }).round.audience.percent, { A: 100, B: 0, C: 0, D: 0 });
  }
});

test('filtr: me, isHotSeat, isFriend', () => {
  const { game } = newGame();
  const ps = addPlayers(game, 3);
  doAct(game, 'assignPlayer', { playerId: ps[0].id });
  doAct(game, 'startRound'); doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers');
  doAct(game, 'phoneStart', { friendId: ps[1].id });
  const hot = filterState(game.state, { role: 'play', playerId: ps[0].id }).me;
  const fr = filterState(game.state, { role: 'play', playerId: ps[1].id }).me;
  const pl = filterState(game.state, { role: 'play', playerId: ps[2].id }).me;
  assert.deepEqual([hot.isHotSeat, hot.isFriend], [true, false]);
  assert.deepEqual([fr.isHotSeat, fr.isFriend], [false, true]);
  assert.deepEqual([pl.isHotSeat, pl.isFriend], [false, false]);
  assert.equal(filterState(game.state, { role: 'play', playerId: 'p999' }).me, null);
});

test('filtr: nieznana rola → wyjątek; stan parowania', () => {
  const { game } = newGame();
  assert.throws(() => filterState(game.state, { role: 'admin' }));
  assert.deepEqual(pairingState('screen', 'ABC234', 5), { role: 'screen', serverNow: 5, phase: 'PAIRING', pairCode: 'ABC234' });
});

// ---------- E7 ----------

test('filtr: tips – liczba zawsze, rozkład dopiero od Q_LOCKED, myTip tylko telefon', () => {
  const { game, clock } = newGame({ settings: { revealDelayMs: 1000, suspenseByLevel: false } });
  const ps = addPlayers(game, 5);
  doAct(game, 'assignPlayer', { playerId: ps[0].id });
  doAct(game, 'startRound'); doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers');
  must(game.playTip(ps[1].id, 'A'));
  must(game.playTip(ps[2].id, 'A'));
  must(game.playTip(ps[3].id, 'B'));
  const view = (role, pid) => filterState(game.state, { role, playerId: pid }).round.tips;
  for (const role of ['host', 'screen', 'seat']) {
    assert.deepEqual(view(role), { open: true, count: 3, eligible: 4, percent: null }, role);
  }
  assert.deepEqual(view('play', ps[1].id), { open: true, count: 3, eligible: 4, percent: null, myTip: 'A' });
  assert.equal(view('play', ps[4].id).myTip, null);
  doAct(game, 'select', { letter: 'C' });
  assert.equal(view('host').percent, null, 'Q_SELECTED – jeszcze nie');
  assert.equal(view('host').open, false);
  doAct(game, 'lock');
  assert.deepEqual(view('screen').percent, { A: 67, B: 33, C: 0, D: 0 });
  assert.deepEqual(view('play', ps[4].id).percent, { A: 67, B: 33, C: 0, D: 0 });
  doAct(game, 'reveal');
  assert.ok(view('host').percent, 'w suspensie');
  clock.advance(1000);
  assert.ok(view('seat').percent, 'po odkryciu');
});

test('filtr: leaderboard (host/screen, między pytaniami) i me.tip z miejscem', () => {
  const { game, clock } = newGame();
  const [hot, a, b, c] = addPlayers(game, 4);
  toAnswersLocal(game, hot.id);
  let q = currentQuestion(game);
  must(game.playTip(a.id, q.correct));
  must(game.playTip(b.id, q.correct));
  must(game.playTip(c.id, wrongLetter(q)));
  doAct(game, 'select', { letter: q.correct }); doAct(game, 'lock'); doAct(game, 'reveal'); clock.advance(1);
  doAct(game, 'next'); doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers');
  q = currentQuestion(game);
  must(game.playTip(b.id, q.correct));
  assert.equal(filterState(game.state, { role: 'host' }).leaderboard, null, 'w trakcie pytania – brak');
  doAct(game, 'walkAway');
  for (const role of ['host', 'screen']) {
    assert.deepEqual(filterState(game.state, { role }).leaderboard, [
      { id: b.id, name: b.name, points: 30, hits: 2, bestStreak: 2 },
      { id: a.id, name: a.name, points: 10, hits: 1, bestStreak: 1 },
    ], role);
  }
  assert.equal(filterState(game.state, { role: 'seat' }).leaderboard, null);
  assert.equal(filterState(game.state, { role: 'play', playerId: a.id }).leaderboard, null);
  assert.deepEqual(filterState(game.state, { role: 'play', playerId: a.id }).me.tip, { points: 10, hits: 1, streak: 1, bestStreak: 1, rank: 2, of: 2 });
  assert.deepEqual(filterState(game.state, { role: 'play', playerId: c.id }).me.tip, { points: 0, hits: 0, streak: 0, bestStreak: 0, rank: null, of: 2 });
  doAct(game, 'endGame');
  assert.equal(filterState(game.state, { role: 'screen' }).leaderboard.length, 2, 'także w ENDED');
});

test('filtr: winnings w GAME_OVER/WIN = final.amount', () => {
  // błąd na 5. pytaniu: zabiera 1000
  const { game, clock } = newGame();
  const [p] = addPlayers(game, 1);
  toAnswersLocal(game, p.id);
  for (let l = 1; l <= 5; l++) {
    if (l > 1) { doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
    const q = currentQuestion(game);
    doAct(game, 'select', { letter: l === 5 ? wrongLetter(q) : q.correct }); doAct(game, 'lock'); doAct(game, 'reveal'); clock.advance(1);
    doAct(game, 'next');
  }
  const out = filterState(game.state, { role: 'seat' }).round;
  assert.equal(out.final.amount, 1000);
  assert.equal(out.winnings.current, 1000);
});

test('filtr: eliminacje – connected w wynikach, revealAt, tieCandidates; questionRepeated tylko host', () => {
  const { game, clock } = newGame({ setData: makeSet({ fffCount: 1 }) });
  const ps = addPlayers(game, 3);
  doAct(game, 'startFff');
  const t0 = game.state.fff.t0;
  must(game.playFff(ps[0].id, ['B', 'D', 'A', 'C'], t0 + 1000));
  must(game.playFff(ps[1].id, ['B', 'D', 'A', 'C'], t0 + 1050));
  game.setPlayerConnected(ps[0].id, false);
  let f = filterState(game.state, { role: 'play', playerId: ps[2].id }).fff;
  assert.equal(f.revealAt, null);
  assert.deepEqual(f.tieCandidates, []);
  doAct(game, 'closeFff');
  f = filterState(game.state, { role: 'play', playerId: ps[2].id }).fff;
  assert.equal(f.revealAt, clock.now() + 6000);
  assert.deepEqual(f.results.map((r) => [r.playerId, r.connected]), [[ps[0].id, false], [ps[1].id, true]]);
  assert.equal(f.tie, true);
  assert.deepEqual(f.tieCandidates, [ps[0].id, ps[1].id]);

  doAct(game, 'confirmWinner', { playerId: ps[1].id });
  doAct(game, 'startRound');
  assert.equal(filterState(game.state, { role: 'host' }).round.questionRepeated, false);
  game.state.round.questionRepeated = true;
  assert.equal(filterState(game.state, { role: 'host' }).round.questionRepeated, true);
  for (const role of ['screen', 'seat', 'play']) assert.ok(!('questionRepeated' in filterState(game.state, { role, playerId: ps[2].id }).round));
});

test('filtr: noDevice i showRules', () => {
  const { game } = newGame();
  doAct(game, 'addPlayer', { name: 'Jaś' });
  doAct(game, 'rules', { on: true });
  const h = filterState(game.state, { role: 'host' });
  assert.deepEqual(h.players[0], { id: 'p1', name: 'Jaś', connected: false, played: false, noDevice: true });
  assert.equal(h.showRules, true);
  assert.equal(filterState(game.state, { role: 'screen' }).players[0].noDevice, true);
  assert.equal(filterState(game.state, { role: 'play' }).showRules, true);
});

function toAnswersLocal(game, pid) {
  doAct(game, 'assignPlayer', { playerId: pid });
  doAct(game, 'startRound');
  doAct(game, 'showQuestion');
  doAct(game, 'showAllAnswers');
}
