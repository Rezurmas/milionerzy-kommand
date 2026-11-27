'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const csv = require('../server/csv');
const setformat = require('../server/setformat');

test('wykrywanie separatora z nagłówka (poza cudzysłowami)', () => {
  assert.equal(csv.detectDelimiter('a;b;c\n1,2,3'), ';');
  assert.equal(csv.detectDelimiter('a,b,c\n1;2;3'), ',');
  assert.equal(csv.detectDelimiter('"a;b;c",d,e\n'), ',');
});

test('parse: cudzysłowy, podwójne cudzysłowy, nowe linie w polu, BOM, CRLF, puste wiersze', () => {
  const { rows, delimiter } = csv.parse('﻿x;y\r\n"a;1";"b ""c"""\r\n\r\n"wiele\r\nlinii";\n');
  assert.equal(delimiter, ';');
  assert.deepEqual(rows.map((r) => r.cells), [['x', 'y'], ['a;1', 'b "c"'], ['wiele\r\nlinii', '']]);
  assert.deepEqual(rows.map((r) => r.line), [1, 2, 4]);
});

test('parse: ostatni wiersz bez końca linii', () => {
  assert.deepEqual(csv.parse('a,b\n1,2').rows.map((r) => r.cells), [['a', 'b'], ['1', '2']]);
});

test('serialize: BOM, CRLF, cytowanie tylko gdy trzeba', () => {
  const out = csv.serialize([['a', 'b;c', 'd"e', ' f', 'g\nh', 5, null]]);
  assert.equal(out, '﻿a;"b;c";"d""e";" f";"g\nh";5;\r\n');
});

test('nagłówki bez względu na wielkość liter i polskie znaki', () => {
  assert.equal(csv.fold('Usuń 50:50'), 'usun5050');
  assert.equal(csv.fold('KOLEJNOŚĆ'), 'kolejnosc');
  assert.equal(csv.fold('Treść'), 'tresc');
});

test('eksport → import daje ten sam zestaw', () => {
  const data = setformat.validateSet(require('../data/sets/przyklad.json')).data;
  const back = csv.csvToSet(csv.setToCsv(data), { name: data.name });
  assert.equal(back.ok, true, JSON.stringify(back.errors));
  const strip = (d) => ({
    questions: d.questions.map(({ id, ...q }) => q),
    fff: d.fff.map(({ id, ...f }) => f),
  });
  assert.deepEqual(strip(back.data), strip(data));
});

test('szablon CSV przechodzi walidację', () => {
  const r = csv.csvToSet(csv.template());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.data.questions.length, 2);
  assert.equal(r.data.fff.length, 2);
});

test('pusty plik i brak kolumn', () => {
  assert.equal(csv.csvToSet('').ok, false);
  const r = csv.csvToSet('typ;pytanie\npytanie;x');
  assert.equal(r.ok, false);
  assert.match(r.errors[0].message, /Brak kolumn w nagłówku: A, B, C, D, poprawna/);
});
