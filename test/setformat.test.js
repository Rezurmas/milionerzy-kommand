'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sf = require('../server/setformat');

const ans = { A: 'a', B: 'b', C: 'c', D: 'd' };

test('przykładowy zestaw jest poprawny i dostaje id', () => {
  const r = sf.validateSet(require('../data/sets/przyklad.json'));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const ids = [...r.data.questions, ...r.data.fff].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(sf.playable(r.data).ok);
});

test('normalizacja: liczby jako tekst, małe litery, 50:50 jako tekst, białe znaki, nieznane pola', () => {
  const r = sf.validateSet({ name: ' X ', questions: [{ level: '3', text: '  a   b ', answers: { A: 1, B: 'b', C: 'c', D: 'd' }, correct: ' c ', fiftyRemove: 'da', hack: 1 }] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.data.questions[0], { id: 'q1', level: 3, text: 'a b', answers: { A: '1', B: 'b', C: 'c', D: 'd' }, correct: 'C', fiftyRemove: ['A', 'D'] });
  assert.equal(r.data.name, 'X');
});

test('id: zachowuje poprawne i unikalne, nadaje brakujące bez kolizji', () => {
  const r = sf.validateSet({ name: 'x', questions: [
    { id: 'q2', level: 1, text: 't', answers: ans, correct: 'A' },
    { id: 'q2', level: 1, text: 't', answers: ans, correct: 'A' },
    { id: 'zły id!', level: 1, text: 't', answers: ans, correct: 'A' },
  ] });
  assert.deepEqual(r.data.questions.map((q) => q.id), ['q2', 'q1', 'q3']);
});

test('limity długości', () => {
  const r = sf.validateSet({ name: 'x', questions: [{ level: 1, text: 'x'.repeat(301), answers: { ...ans, A: 'y'.repeat(121) }, correct: 'B', note: 'z'.repeat(401) }] });
  assert.deepEqual(r.errors.map((e) => e.path), ['questions[0].text', 'questions[0].answers.A', 'questions[0].note']);
  assert.match(r.errors[0].message, /najwyżej 300 znaków/);
});

test('50:50: dwie różne błędne litery albo brak', () => {
  const bad = (fiftyRemove, correct = 'A') => sf.validateSet({ name: 'x', questions: [{ level: 1, text: 't', answers: ans, correct, fiftyRemove }] }).errors.map((e) => e.path);
  assert.deepEqual(bad(['B']), ['questions[0].fiftyRemove']);
  assert.deepEqual(bad(['B', 'B']), ['questions[0].fiftyRemove']);
  assert.deepEqual(bad(['A', 'B']), ['questions[0].fiftyRemove']);
  assert.deepEqual(bad(['B', 'C', 'D']), ['questions[0].fiftyRemove']);
  assert.deepEqual(bad('XY'), ['questions[0].fiftyRemove']);
  assert.deepEqual(bad(null), []);
  assert.deepEqual(bad([]), []);
  assert.deepEqual(bad(['D', 'B']), []);
});

test('eliminacje: order = permutacja ABCD, single = poprawna litera, typ', () => {
  const errs = (f) => sf.validateSet({ name: 'x', fff: [{ text: 't', answers: ans, ...f }] }).errors.map((e) => e.path);
  assert.deepEqual(errs({ type: 'order', order: ['A', 'B', 'C', 'D'] }), []);
  assert.deepEqual(errs({ type: 'order', order: 'DCBA' }), []);
  assert.deepEqual(errs({ type: 'order', order: ['A', 'B', 'C'] }), ['fff[0].order']);
  assert.deepEqual(errs({ type: 'order', order: ['A', 'B', 'C', 'C'] }), ['fff[0].order']);
  assert.deepEqual(errs({ type: 'single', correct: 'd' }), []);
  assert.deepEqual(errs({ type: 'single' }), ['fff[0].correct']);
  assert.deepEqual(errs({ type: 'inne', order: 'ABCD' }), ['fff[0].type']);
});

test('powtórzone odpowiedzi i zły obrazek to błąd', () => {
  const r = sf.validateSet({ name: 'x', questions: [{ level: 1, text: 't', answers: { A: 'x', B: 'X', C: 'c', D: 'd' }, correct: 'A', image: 'javascript:alert(1)' }] });
  assert.deepEqual(r.errors.map((e) => e.path), ['questions[0].answers', 'questions[0].image']);
});

test('zły kształt danych', () => {
  assert.equal(sf.validateSet(null).ok, false);
  assert.equal(sf.validateSet([]).ok, false);
  assert.deepEqual(sf.validateSet({ name: 'x', questions: {} }).errors.map((e) => e.path), ['questions']);
  assert.deepEqual(sf.validateSet({ name: 'x', questions: ['tekst'] }).errors.map((e) => e.path), ['questions[0]']);
});

test('playable: ≥ 12 pytań (lub tyle co szczebli) i ≥ 1 eliminacja', () => {
  const qs = Array.from({ length: 12 }, () => ({}));
  assert.equal(sf.playable({ questions: qs, fff: [{}] }).ok, true);
  assert.equal(sf.playable({ questions: qs.slice(1), fff: [{}] }).ok, false);
  assert.equal(sf.playable({ questions: qs, fff: [] }).ok, false);
  assert.equal(sf.playable({ questions: qs, fff: [{}] }, 15).ok, false);
});

test('validateGameConfig: domyślne wartości i błędy', () => {
  const d = sf.validateGameConfig({});
  assert.equal(d.ok, true);
  assert.equal(d.ladder.length, 12);
  assert.deepEqual(d.settings, sf.DEFAULT_SETTINGS);
  assert.notEqual(d.ladder, sf.DEFAULT_LADDER);
  const r = sf.validateGameConfig({ settings: { currency: 'x'.repeat(11), sounds: 'tak', revealDelayMs: 20000 } });
  assert.deepEqual(r.errors.map((e) => e.path), ['settings.currency', 'settings.revealDelayMs', 'settings.sounds']);
});
