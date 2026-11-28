'use strict';
// CSV zestawu pytań (PROTOKOL 2): typ;poziom;pytanie;A;B;C;D;poprawna;usun5050;notatka
// Import: separator ; lub , wykrywany z nagłówka, cudzysłowy, BOM, CRLF/LF, nagłówki bez względu na
// wielkość liter i polskie znaki. Eksport: separator ; + BOM + CRLF (Excel w polskiej wersji).
const setformat = require('./setformat');

const HEADER = ['typ', 'poziom', 'pytanie', 'A', 'B', 'C', 'D', 'poprawna', 'usun5050', 'notatka'];
const MAX_ROWS = 2000;

// „Usuń 50:50” → „usun5050”, „Kolejność” → „kolejnosc”
function fold(s) {
  return String(s || '')
    .replace(/[łŁ]/g, 'l')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

// Nagłówek → klucz kolumny.
const HEADER_ALIASES = {
  typ: 'typ', rodzaj: 'typ', type: 'typ',
  poziom: 'poziom', level: 'poziom', trudnosc: 'poziom',
  pytanie: 'pytanie', tresc: 'pytanie', trescpytania: 'pytanie', text: 'pytanie', question: 'pytanie',
  a: 'A', b: 'B', c: 'C', d: 'D',
  odpa: 'A', odpb: 'B', odpc: 'C', odpd: 'D',
  odpowiedza: 'A', odpowiedzb: 'B', odpowiedzc: 'C', odpowiedzd: 'D',
  poprawna: 'poprawna', poprawnaodpowiedz: 'poprawna', odpowiedz: 'poprawna', correct: 'poprawna', kolejnosc: 'poprawna',
  usun5050: 'usun5050', '5050': 'usun5050', fifty: 'usun5050', fiftyremove: 'usun5050',
  notatka: 'notatka', ciekawostka: 'notatka', note: 'notatka', uwagi: 'notatka',
};

const TYPES = {
  pytanie: 'pytanie', p: 'pytanie', question: 'pytanie', '': 'pytanie',
  kolejnosc: 'kolejnosc', k: 'kolejnosc', order: 'kolejnosc',
  eliminacja: 'eliminacja', e: 'eliminacja', single: 'eliminacja', jednapoprawna: 'eliminacja',
};

// Separator z pierwszej linii (poza cudzysłowami): więcej średników niż przecinków → ';'.
function detectDelimiter(text) {
  let semi = 0; let comma = 0; let tab = 0; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ && (ch === '\n' || ch === '\r')) break;
    else if (!inQ && ch === ';') semi++;
    else if (!inQ && ch === ',') comma++;
    else if (!inQ && ch === '\t') tab++;
  }
  if (tab > semi && tab > comma) return '\t';
  return comma > semi ? ',' : ';';
}

// Tekst CSV → lista wierszy (tablic pól) z numerami linii.
function parse(text, delimiter) {
  let s = String(text == null ? '' : text);
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const sep = delimiter || detectDelimiter(s);
  const rows = [];
  let row = []; let field = ''; let inQ = false; let line = 1; let rowLine = 1; let quotedField = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && (field === '' || /^\s*$/.test(field)) && !quotedField) { inQ = true; quotedField = true; field = ''; continue; }
    if (ch === sep) { row.push(field); field = ''; quotedField = false; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push({ line: rowLine, cells: row });
      row = []; field = ''; quotedField = false; line++; rowLine = line;
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length || quotedField) { row.push(field); rows.push({ line: rowLine, cells: row }); }
  // wiersze zupełnie puste pomijamy
  return { delimiter: sep, rows: rows.filter((r) => r.cells.some((c) => c.trim() !== '')) };
}

function quote(v, sep) {
  const s = v === undefined || v === null ? '' : String(v);
  if (s.includes(sep) || /["\r\n]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

// Lista wierszy → tekst CSV (CRLF; opcjonalnie BOM).
function serialize(rows, { sep = ';', bom = true } = {}) {
  const body = rows.map((r) => r.map((c) => quote(c, sep)).join(sep)).join('\r\n') + '\r\n';
  return (bom ? '﻿' : '') + body;
}

// Zestaw (rozdz. 2) → CSV.
function setToCsv(data, opts) {
  const rows = [HEADER];
  for (const q of (data && data.questions) || []) {
    rows.push(['pytanie', q.level, q.text, q.answers.A, q.answers.B, q.answers.C, q.answers.D,
      q.correct || '', (q.fiftyRemove || []).join(''), q.note || '']);
  }
  for (const f of (data && data.fff) || []) {
    const ans = f.answers || {};
    if (f.type === 'single') rows.push(['eliminacja', '', f.text, ans.A, ans.B, ans.C, ans.D, f.correct || '', '', '']);
    else rows.push(['kolejnosc', '', f.text, ans.A, ans.B, ans.C, ans.D, (f.order || []).join(''), '', '']);
  }
  return serialize(rows, opts);
}

// Szablon do pobrania: nagłówek + przykładowe wiersze każdego typu.
function template() {
  return serialize([
    HEADER,
    ['pytanie', 1, 'Ile nóg ma pająk?', '6', '8', '10', '4', 'B', 'CD', 'Pająki to pajęczaki, nie owady.'],
    ['pytanie', 2, 'Stolica Polski to:', 'Kraków', 'Gdańsk', 'Warszawa', 'Poznań', 'C', '', ''],
    ['kolejnosc', '', 'Ułóż od najmniejszego:', 'Tkanka', 'Atom', 'Narząd', 'Komórka', 'BDAC', '', ''],
    ['eliminacja', '', 'Która planeta jest największa?', 'Mars', 'Jowisz', 'Ziemia', 'Wenus', 'B', '', ''],
  ]);
}

// CSV → surowy zestaw (do validateSet) + mapa ścieżka→nr wiersza.
function csvToRaw(text) {
  const errors = [];
  const { rows } = parse(text);
  if (!rows.length) return { raw: null, rowOf: {}, errors: [{ path: '', message: 'Plik CSV jest pusty.' }] };
  const head = rows[0].cells.map((h) => HEADER_ALIASES[fold(h)] || null);
  const col = {};
  head.forEach((k, i) => { if (k && col[k] === undefined) col[k] = i; });
  const missing = ['pytanie', 'A', 'B', 'C', 'D', 'poprawna'].filter((k) => col[k] === undefined);
  if (missing.length) {
    return { raw: null, rowOf: {}, errors: [{ path: 'wiersz 1', message: 'Brak kolumn w nagłówku: ' + missing.join(', ') + '. Oczekiwany nagłówek: ' + HEADER.join(';') }] };
  }
  if (rows.length - 1 > MAX_ROWS) {
    return { raw: null, rowOf: {}, errors: [{ path: '', message: `Plik ma za dużo wierszy (najwyżej ${MAX_ROWS}).` }] };
  }
  const get = (cells, k) => (col[k] === undefined ? '' : (cells[col[k]] || '').trim());
  const questions = []; const fff = []; const rowOf = {};
  for (const { line, cells } of rows.slice(1)) {
    const t = TYPES[fold(get(cells, 'typ'))];
    const answers = { A: get(cells, 'A'), B: get(cells, 'B'), C: get(cells, 'C'), D: get(cells, 'D') };
    const text = get(cells, 'pytanie');
    if (!t) { errors.push({ path: `wiersz ${line}`, message: 'Nieznany typ – użyj: pytanie, kolejnosc albo eliminacja.' }); continue; }
    if (t === 'pytanie') {
      const lvl = get(cells, 'poziom');
      rowOf[`questions[${questions.length}]`] = line;
      questions.push({
        level: lvl === '' ? null : Number(lvl.replace(',', '.')),
        text, answers,
        correct: get(cells, 'poprawna'),
        fiftyRemove: get(cells, 'usun5050'),
        note: get(cells, 'notatka'),
      });
    } else if (t === 'kolejnosc') {
      rowOf[`fff[${fff.length}]`] = line;
      fff.push({ type: 'order', text, answers, order: get(cells, 'poprawna') });
    } else {
      rowOf[`fff[${fff.length}]`] = line;
      fff.push({ type: 'single', text, answers, correct: get(cells, 'poprawna') });
    }
  }
  return { raw: { questions, fff }, rowOf, errors };
}

const FIELD_LABELS = {
  level: 'poziom', text: 'pytanie', correct: 'poprawna', order: 'poprawna', fiftyRemove: 'usun5050',
  note: 'notatka', answers: 'odpowiedzi', 'answers.A': 'A', 'answers.B': 'B', 'answers.C': 'C', 'answers.D': 'D', type: 'typ',
};

// CSV → wynik walidacji jak setformat.validateSet; ścieżki błędów jako „wiersz N, kolumna X”.
function csvToSet(text, { name } = {}) {
  const parsed = csvToRaw(text);
  if (!parsed.raw) return { ok: false, data: null, errors: parsed.errors };
  const res = setformat.validateSet({ name, ...parsed.raw }, { defaultName: 'Zaimportowany zestaw' });
  const errors = parsed.errors.concat(res.errors.map((e) => {
    const m = /^((?:questions|fff)\[\d+\])(?:\.(.+))?$/.exec(e.path);
    if (!m || parsed.rowOf[m[1]] === undefined) return e;
    const colName = m[2] ? FIELD_LABELS[m[2]] : null;
    return { path: `wiersz ${parsed.rowOf[m[1]]}` + (colName ? `, kolumna ${colName}` : ''), message: e.message };
  }));
  return { ok: errors.length === 0, data: errors.length ? null : res.data, errors };
}

module.exports = { HEADER, detectDelimiter, parse, serialize, setToCsv, csvToRaw, csvToSet, template, fold };
