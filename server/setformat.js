'use strict';
// Walidacja i normalizacja zestawu pytań (PROTOKOL 2) oraz ustawień gry (PROTOKOL 3).
// Wynik zawsze: { ok, data, errors: [ { path, message } ] }. Komunikaty nie zawierają treści pytań
// (import „na ślepo” może je pokazać bez zdradzania zestawu).

const LETTERS = ['A', 'B', 'C', 'D'];
const LEVEL_MIN = 1;
const LEVEL_MAX = 12;
const LIMITS = {
  name: 100,
  question: 300,
  answer: 120,
  note: 400,
  image: 500,
  questions: 1000,
  fff: 200,
};
// Gra wymaga co najmniej tylu pytań i eliminacji (PROTOKOL 2).
const MIN_QUESTIONS = 12;
const MIN_FFF = 1;

const LIFELINES = ['fifty', 'audience', 'phone'];
const DEFAULT_LADDER = [
  { amount: 500, safe: false },
  { amount: 1000, safe: true },
  { amount: 2000, safe: false },
  { amount: 5000, safe: false },
  { amount: 10000, safe: false },
  { amount: 20000, safe: false },
  { amount: 40000, safe: true },
  { amount: 75000, safe: false },
  { amount: 125000, safe: false },
  { amount: 250000, safe: false },
  { amount: 500000, safe: false },
  { amount: 1000000, safe: false },
];
const DEFAULT_SETTINGS = {
  currency: 'zł',
  lifelines: ['fifty', 'audience', 'phone'],
  fffSeconds: 20,
  audienceSeconds: 20,
  phoneSeconds: 30,
  audienceLive: true,
  revealDelayMs: 2500,
  sounds: true,
};
const LADDER_MIN = 3;
const LADDER_MAX = 20;
const AMOUNT_MAX = 1e9;

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

// Tekst: przycięty, białe znaki sklejone (nowe linie zostają w notatce).
function cleanText(v, keepNewlines) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') return null; // zły typ
  let s = v.replace(/\r\n?/g, '\n');
  s = keepNewlines ? s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  return s.trim();
}

function letter(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  return LETTERS.includes(s) ? s : null;
}

// "AD", "A,D", ["A","D"] → ["A","D"]; null/""/[] → []
function letterList(v) {
  if (v === undefined || v === null || v === '') return [];
  let arr;
  if (Array.isArray(v)) arr = v;
  else if (typeof v === 'string') arr = v.toUpperCase().replace(/[^A-Z]/g, '').split('');
  else return null;
  const out = [];
  for (const x of arr) {
    const l = letter(typeof x === 'string' ? x : '');
    if (!l) return null;
    out.push(l);
  }
  return out;
}

function intIn(v, min, max) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function makeIdGen(prefix, used) {
  let n = 1;
  return () => {
    while (used.has(prefix + n)) n++;
    const id = prefix + n;
    used.add(id);
    return id;
  };
}

function checkText(errors, path, raw, { label, max, required, keepNewlines }) {
  const s = cleanText(raw, keepNewlines);
  if (s === null) { errors.push({ path, message: `${label}: niepoprawny typ danych.` }); return ''; }
  if (required && !s) errors.push({ path, message: `${label}: pole nie może być puste.` });
  else if (s.length > max) errors.push({ path, message: `${label}: najwyżej ${max} znaków (jest ${s.length}).` });
  return s;
}

function checkAnswers(errors, path, raw) {
  const answers = {};
  if (!isObj(raw)) {
    errors.push({ path: `${path}.answers`, message: 'Brak odpowiedzi A–D.' });
    for (const l of LETTERS) answers[l] = '';
    return answers;
  }
  for (const l of LETTERS) {
    answers[l] = checkText(errors, `${path}.answers.${l}`, raw[l], { label: `Odpowiedź ${l}`, max: LIMITS.answer, required: true });
  }
  const filled = LETTERS.map((l) => answers[l].toLowerCase()).filter(Boolean);
  if (new Set(filled).size !== filled.length) {
    errors.push({ path: `${path}.answers`, message: 'Odpowiedzi nie mogą się powtarzać.' });
  }
  return answers;
}

function takeId(raw, used) {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (ID_RE.test(id) && !used.has(id)) { used.add(id); return id; }
  return null; // nadamy później, żeby nie zająć cudzego id
}

function normalizeQuestion(raw, path, errors) {
  if (!isObj(raw)) { errors.push({ path, message: 'Pytanie ma niepoprawny format.' }); return null; }
  const q = { id: null, level: 1, text: '', answers: null, correct: null };
  const level = intIn(raw.level, LEVEL_MIN, LEVEL_MAX);
  if (level === null) errors.push({ path: `${path}.level`, message: `Poziom musi być liczbą całkowitą od ${LEVEL_MIN} do ${LEVEL_MAX}.` });
  else q.level = level;
  q.text = checkText(errors, `${path}.text`, raw.text, { label: 'Treść pytania', max: LIMITS.question, required: true });
  q.answers = checkAnswers(errors, path, raw.answers);

  const correct = letter(raw.correct);
  if (!correct) errors.push({ path: `${path}.correct`, message: 'Wybierz poprawną odpowiedź (A, B, C lub D).' });
  q.correct = correct;

  const fifty = letterList(raw.fiftyRemove);
  if (fifty === null) {
    errors.push({ path: `${path}.fiftyRemove`, message: '50:50: podaj dwie litery A–D albo zostaw puste.' });
  } else if (fifty.length) {
    if (fifty.length !== 2 || fifty[0] === fifty[1]) {
      errors.push({ path: `${path}.fiftyRemove`, message: '50:50: trzeba wskazać dokładnie dwie różne odpowiedzi.' });
    } else if (correct && fifty.includes(correct)) {
      errors.push({ path: `${path}.fiftyRemove`, message: '50:50 nie może usuwać poprawnej odpowiedzi.' });
    } else {
      q.fiftyRemove = LETTERS.filter((l) => fifty.includes(l));
    }
  }

  const note = checkText(errors, `${path}.note`, raw.note, { label: 'Notatka', max: LIMITS.note, keepNewlines: true });
  if (note) q.note = note;

  if (raw.image !== undefined && raw.image !== null && raw.image !== '') {
    const img = typeof raw.image === 'string' ? raw.image.trim() : '';
    if (!img || img.length > LIMITS.image || !/^(https?:\/\/|\/)[^\s"'<>]+$/i.test(img)) {
      errors.push({ path: `${path}.image`, message: 'Obrazek: podaj adres http(s):// albo ścieżkę zaczynającą się od /.' });
    } else q.image = img;
  }
  return q;
}

function normalizeFff(raw, path, errors) {
  if (!isObj(raw)) { errors.push({ path, message: 'Pytanie eliminacyjne ma niepoprawny format.' }); return null; }
  const type = raw.type === undefined || raw.type === null || raw.type === '' ? 'order' : raw.type;
  const f = { id: null, type: 'order', text: '', answers: null };
  if (type !== 'order' && type !== 'single') {
    errors.push({ path: `${path}.type`, message: 'Typ eliminacji: „order” (kolejność) albo „single” (jedna poprawna).' });
  } else f.type = type;
  f.text = checkText(errors, `${path}.text`, raw.text, { label: 'Treść pytania', max: LIMITS.question, required: true });
  f.answers = checkAnswers(errors, path, raw.answers);
  if (f.type === 'order') {
    const order = letterList(raw.order);
    if (!order || order.length !== 4 || new Set(order).size !== 4) {
      errors.push({ path: `${path}.order`, message: 'Kolejność musi zawierać każdą literę A, B, C, D dokładnie raz.' });
      f.order = null;
    } else f.order = order;
  } else {
    const c = letter(raw.correct);
    if (!c) errors.push({ path: `${path}.correct`, message: 'Wybierz poprawną odpowiedź (A, B, C lub D).' });
    f.correct = c;
  }
  return f;
}

// Główna funkcja: zestaw z rozdz. 2 → znormalizowana kopia (tylko znane pola) + błędy.
// opts.defaultName – nazwa, gdy w danych jej brak (np. przy imporcie).
function validateSet(input, opts = {}) {
  const errors = [];
  if (!isObj(input)) {
    return { ok: false, data: null, errors: [{ path: '', message: 'Zestaw musi być obiektem JSON z polami name, questions, fff.' }] };
  }
  let nameRaw = input.name;
  if ((nameRaw === undefined || nameRaw === null || nameRaw === '') && opts.defaultName) nameRaw = opts.defaultName;
  const name = checkText(errors, 'name', nameRaw, { label: 'Nazwa zestawu', max: LIMITS.name, required: true });

  const qIn = input.questions === undefined || input.questions === null ? [] : input.questions;
  const fIn = input.fff === undefined || input.fff === null ? [] : input.fff;
  if (!Array.isArray(qIn)) errors.push({ path: 'questions', message: 'Pole questions musi być listą.' });
  if (!Array.isArray(fIn)) errors.push({ path: 'fff', message: 'Pole fff musi być listą.' });
  const qArr = Array.isArray(qIn) ? qIn : [];
  const fArr = Array.isArray(fIn) ? fIn : [];
  if (qArr.length > LIMITS.questions) errors.push({ path: 'questions', message: `Najwyżej ${LIMITS.questions} pytań w zestawie.` });
  if (fArr.length > LIMITS.fff) errors.push({ path: 'fff', message: `Najwyżej ${LIMITS.fff} pytań eliminacyjnych w zestawie.` });

  const used = new Set();
  const questions = [];
  qArr.slice(0, LIMITS.questions).forEach((raw, i) => {
    const q = normalizeQuestion(raw, `questions[${i}]`, errors);
    if (q) { q.id = takeId(raw, used); questions.push(q); }
  });
  const fff = [];
  fArr.slice(0, LIMITS.fff).forEach((raw, i) => {
    const f = normalizeFff(raw, `fff[${i}]`, errors);
    if (f) { f.id = takeId(raw, used); fff.push(f); }
  });
  const genQ = makeIdGen('q', used);
  const genF = makeIdGen('f', used);
  for (const q of questions) if (!q.id) q.id = genQ();
  for (const f of fff) if (!f.id) f.id = genF();

  const data = { name, questions, fff };
  return { ok: errors.length === 0, data: errors.length ? null : data, errors };
}

// Czy zestaw nadaje się do gry (PROTOKOL 2: ≥ 12 pytań i ≥ 1 eliminacja).
function playable(data, ladderLength = MIN_QUESTIONS) {
  const qn = (data && Array.isArray(data.questions)) ? data.questions.length : 0;
  const fn = (data && Array.isArray(data.fff)) ? data.fff.length : 0;
  const need = Math.max(MIN_QUESTIONS, ladderLength || 0);
  const problems = [];
  if (qn < need) problems.push(`potrzeba co najmniej ${need} pytań (jest ${qn})`);
  if (fn < MIN_FFF) problems.push('potrzeba co najmniej 1 pytania eliminacyjnego');
  return { ok: problems.length === 0, message: problems.length ? 'Zestaw jest za mały: ' + problems.join(', ') + '.' : '' };
}

function counts(data) {
  return {
    questionCount: (data && Array.isArray(data.questions)) ? data.questions.length : 0,
    fffCount: (data && Array.isArray(data.fff)) ? data.fff.length : 0,
  };
}

// Drabinka i ustawienia gry (PROTOKOL 3). Brakujące pola dostają wartości domyślne.
function validateGameConfig(input = {}) {
  const errors = [];
  let ladder = DEFAULT_LADDER.map((s) => ({ ...s }));
  if (input.ladder !== undefined && input.ladder !== null) {
    if (!Array.isArray(input.ladder)) {
      errors.push({ path: 'ladder', message: 'Drabinka musi być listą szczebli.' });
    } else if (input.ladder.length < LADDER_MIN || input.ladder.length > LADDER_MAX) {
      errors.push({ path: 'ladder', message: `Drabinka musi mieć od ${LADDER_MIN} do ${LADDER_MAX} szczebli.` });
    } else {
      ladder = [];
      input.ladder.forEach((s, i) => {
        const path = `ladder[${i}]`;
        if (!isObj(s)) { errors.push({ path, message: `Szczebel ${i + 1}: niepoprawny format.` }); return; }
        const amount = intIn(s.amount, 1, AMOUNT_MAX);
        if (amount === null) { errors.push({ path: `${path}.amount`, message: `Szczebel ${i + 1}: kwota musi być liczbą całkowitą od 1 do 1 000 000 000.` }); return; }
        if (ladder.length && amount <= ladder[ladder.length - 1].amount) {
          errors.push({ path: `${path}.amount`, message: `Szczebel ${i + 1}: kwota musi być większa niż na szczeblu niżej.` });
        }
        ladder.push({ amount, safe: s.safe === true });
      });
    }
  }

  const src = isObj(input.settings) ? input.settings : {};
  if (input.settings !== undefined && input.settings !== null && !isObj(input.settings)) {
    errors.push({ path: 'settings', message: 'Ustawienia muszą być obiektem.' });
  }
  const settings = { ...DEFAULT_SETTINGS, lifelines: DEFAULT_SETTINGS.lifelines.slice() };
  if (src.currency !== undefined) {
    const c = cleanText(src.currency);
    if (c === null || c.length > 10) errors.push({ path: 'settings.currency', message: 'Waluta: najwyżej 10 znaków.' });
    else settings.currency = c;
  }
  if (src.lifelines !== undefined) {
    if (!Array.isArray(src.lifelines) || src.lifelines.some((x) => !LIFELINES.includes(x))) {
      errors.push({ path: 'settings.lifelines', message: 'Koła ratunkowe: dozwolone fifty, audience, phone.' });
    } else settings.lifelines = LIFELINES.filter((x) => src.lifelines.includes(x));
  }
  const nums = [
    ['fffSeconds', 5, 120, 'Czas eliminacji (s)'],
    ['audienceSeconds', 5, 120, 'Czas głosowania publiczności (s)'],
    ['phoneSeconds', 10, 180, 'Czas telefonu (s)'],
    ['revealDelayMs', 0, 10000, 'Suspens przed wynikiem (ms)'],
  ];
  for (const [key, min, max, label] of nums) {
    if (src[key] === undefined) continue;
    const n = intIn(src[key], min, max);
    if (n === null) errors.push({ path: `settings.${key}`, message: `${label}: liczba całkowita od ${min} do ${max}.` });
    else settings[key] = n;
  }
  for (const key of ['audienceLive', 'sounds']) {
    if (src[key] === undefined) continue;
    if (typeof src[key] !== 'boolean') errors.push({ path: `settings.${key}`, message: `${key}: wartość tak/nie.` });
    else settings[key] = src[key];
  }
  return { ok: errors.length === 0, ladder, settings, errors };
}

module.exports = {
  LETTERS, LEVEL_MIN, LEVEL_MAX, LIMITS, MIN_QUESTIONS, MIN_FFF,
  LIFELINES, DEFAULT_LADDER, DEFAULT_SETTINGS, LADDER_MIN, LADDER_MAX,
  validateSet,
  normalizeSet: validateSet,
  playable,
  counts,
  validateGameConfig,
};
