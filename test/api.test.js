'use strict';
// Testy REST organizatora (server/api.js) z atrapą ctx.games.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const dbModule = require('../server/db');
const auth = require('../server/auth');
const baseConfig = require('../server/config');

const ADMIN = { login: 'admin', password: 'tajne-haslo-1' };

function fakeGames(db) {
  const calls = [];
  let fail = null;
  return {
    calls,
    failNext(code) { fail = code; },
    create(opts) {
      calls.push(['create', opts]);
      if (fail) { const code = fail; fail = null; throw Object.assign(new Error('x'), { code }); }
      const set = db.sets.get(opts.setId);
      if (!set) throw Object.assign(new Error('x'), { code: 'SET_NOT_FOUND' });
      if (set.lockedByGameId) throw Object.assign(new Error('x'), { code: 'SET_LOCKED' });
      const id = db.newId('g');
      const pin = String(100000 + calls.length);
      const hostToken = 'host-' + id;
      db.games.insert({ id, ownerId: opts.ownerId, setId: opts.setId, pin, hostTokenHash: db.sha256(hostToken), config: { ladder: opts.ladder, settings: opts.settings, setName: set.name } });
      db.sets.lock(opts.setId, id);
      return { id, pin, hostToken };
    },
    end(id) { calls.push(['end', id]); db.games.end(id, null); db.sets.unlockByGame(id); },
    // jak w games.js: null, gdy gry nie ma w pamięci
    regenerateHostToken(id) { calls.push(['regen', id]); if (fail === 'REGEN_NULL') { fail = null; return null; } return 'nowy-' + id; },
    summary(id) {
      const g = db.games.get(id);
      if (!g) return null;
      return { id, pin: g.pin, status: g.status, phase: 'LOBBY', players: 3, rounds: [{ name: 'Ola', amount: 1000, reason: 'wrong' }], createdAt: g.createdAt, ownerId: g.ownerId, setId: g.setId };
    },
  };
}

// Aplikacja testowa na losowym porcie + klient z ciasteczkami.
async function startApp({ games = 'fake', config = {} } = {}) {
  const db = dbModule.open(':memory:');
  const cfg = { ...baseConfig, publicUrl: 'https://milion.test', adminLogin: ADMIN.login, adminPassword: ADMIN.password, secureCookies: false, ...config };
  const ctx = { config: cfg, db, games: null };
  ctx.games = games === 'fake' ? fakeGames(db) : games;
  const app = express();
  if (cfg.trustProxy) app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  const api = require('../server/api')(app, ctx);
  await api.ready;
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    ctx, db, base,
    client: () => makeClient(base),
    async close() { await new Promise((r) => server.close(r)); db.close(); },
  };
}

function makeClient(base) {
  let cookie = '';
  // Jak przeglądarka: zapytania zmieniające dane niosą Origin (null w headers = bez Origin).
  async function req(method, path, body, headers = {}) {
    const h = method === 'GET' ? {} : { origin: base };
    for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v; }
    if (cookie) h.cookie = cookie;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) {
      const m = /^sid=([^;]*)/.exec(c);
      if (m) cookie = m[1] ? `sid=${m[1]}` : '';
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* nie JSON */ }
    return { status: res.status, json, text, headers: res.headers, setCookie: sc };
  }
  return {
    req,
    get: (p, h) => req('GET', p, undefined, h),
    post: (p, b, h) => req('POST', p, b === undefined ? {} : b, h),
    put: (p, b) => req('PUT', p, b),
    del: (p) => req('DELETE', p),
    login: (l = ADMIN.login, p = ADMIN.password) => req('POST', '/api/login', { login: l, password: p }),
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
  };
}

function q(level, text, correct = 'A', extra = {}) {
  return { level, text, answers: { A: `${text} a`, B: `${text} b`, C: `${text} c`, D: `${text} d` }, correct, ...extra };
}
function fullSet(name = 'Pełny') {
  const questions = [];
  for (let l = 1; l <= 12; l++) questions.push(q(l, `Pytanie ${l}`, 'B'));
  return { name, questions, fff: [{ type: 'order', text: 'Ułóż', answers: { A: '1', B: '2', C: '3', D: '4' }, order: ['A', 'B', 'C', 'D'] }] };
}

describe('logowanie i sesja', () => {
  let t;
  before(async () => { t = await startApp(); });
  after(() => t.close());

  test('konto z ADMIN_LOGIN zostało założone z przykładowym zestawem', async () => {
    const u = t.db.users.byLogin(ADMIN.login);
    assert.ok(u);
    assert.match(u.password_hash, /^scrypt\$\d+\$\d+\$\d+\$[^$]+\$[^$]+$/);
    const sets = t.db.sets.list(u.id);
    assert.equal(sets.length, 1);
    assert.ok(sets[0].questionCount >= 12);
    assert.ok(sets[0].fffCount >= 1);
  });

  test('bez sesji: /me i /sets → 401', async () => {
    const c = t.client();
    const me = await c.get('/api/me');
    assert.equal(me.status, 401);
    assert.equal(me.json.ok, false);
    assert.equal(me.json.error, 'UNAUTHORIZED');
    assert.equal((await c.get('/api/sets')).status, 401);
  });

  test('złe hasło → 401, dobre → ciasteczko sid i /me', async () => {
    const c = t.client();
    const bad = await c.login(ADMIN.login, 'zle-haslo');
    assert.equal(bad.status, 401);
    assert.equal(bad.json.error, 'BAD_LOGIN');
    const noUser = await c.login('nieistnieje', 'cokolwiek1');
    assert.equal(noUser.status, 401);
    assert.equal(noUser.json.message, bad.json.message);

    const ok = await c.login();
    assert.equal(ok.status, 200);
    const sc = ok.setCookie.find((x) => x.startsWith('sid='));
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Lax/);
    assert.match(sc, /Path=\//);
    assert.doesNotMatch(sc, /Secure/);
    const me = await c.get('/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.json.login, ADMIN.login);

    // w bazie tylko hash tokenu
    const token = c.cookie.slice(4);
    const row = t.db.raw.prepare('SELECT token_hash FROM sessions').all();
    assert.ok(row.every((r) => r.token_hash !== token));

    const out = await c.post('/api/logout');
    assert.equal(out.status, 200);
    assert.equal((await c.get('/api/me')).status, 401);
  });

  test('wylogowany token nie działa nawet podany ręcznie', async () => {
    const c = t.client();
    await c.login();
    const saved = c.cookie;
    await c.post('/api/logout');
    c.cookie = saved;
    assert.equal((await c.get('/api/me')).status, 401);
  });

  test('zły format ciasteczka i obcy token → 401', async () => {
    const c = t.client();
    c.cookie = 'sid=xyz; inne=1';
    assert.equal((await c.get('/api/me')).status, 401);
    c.cookie = 'garbage';
    assert.equal((await c.get('/api/me')).status, 401);
  });

  test('brak danych logowania → 400', async () => {
    const c = t.client();
    const r = await c.post('/api/login', { login: 'admin' });
    assert.equal(r.status, 400);
  });
});

describe('limit logowania', () => {
  let t;
  before(async () => { t = await startApp(); });
  after(() => t.close());

  test('6. próba w ciągu minuty → 429, nawet z dobrym hasłem', async () => {
    const c = t.client();
    for (let i = 0; i < 5; i++) {
      const r = await c.login(ADMIN.login, 'zle-' + i);
      assert.equal(r.status, 401);
    }
    const r = await c.login();
    assert.equal(r.status, 429);
    assert.equal(r.json.error, 'RATE_LIMIT');
    assert.equal(r.json.ok, false);
  });
});

describe('ciasteczko Secure', () => {
  test('secureCookies + HTTPS (za proxy) → Secure', async () => {
    const t = await startApp({ config: { secureCookies: true, trustProxy: true, sessionDays: 2 } });
    const r = await t.client().post('/api/login', { login: ADMIN.login, password: ADMIN.password }, { 'x-forwarded-proto': 'https' });
    const sc = r.setCookie.find((x) => x.startsWith('sid='));
    assert.match(sc, /; Secure/);
    assert.match(sc, /Max-Age=172800/);
    await t.close();
  });

  test('secureCookies, ale zwykłe http (gra w sieci lokalnej) → bez Secure, logowanie działa', async () => {
    const t = await startApp({ config: { secureCookies: true } });
    const c = t.client();
    const r = await c.login();
    assert.equal(r.status, 200);
    const sc = r.setCookie.find((x) => x.startsWith('sid='));
    assert.doesNotMatch(sc, /Secure/);
    assert.equal((await c.get('/api/me')).status, 200);
    await t.close();
  });
});

describe('zestawy: CRUD, właściciel, blokada', () => {
  let t; let c; let other;
  before(async () => {
    t = await startApp();
    c = t.client();
    await c.login();
    await auth.createUser(t.ctx, 'druga', 'haslo-drugiej');
    other = t.client();
    assert.equal((await other.login('druga', 'haslo-drugiej')).status, 200);
  });
  after(() => t.close());

  test('nowy, lista, odczyt, zapis, duplikat, usunięcie', async () => {
    const created = await c.post('/api/sets', { name: '  Biologia   7b ' });
    assert.equal(created.status, 201);
    assert.equal(created.json.name, 'Biologia 7b');
    const id = created.json.id;

    const list = await c.get('/api/sets');
    assert.ok(Array.isArray(list.json));
    const item = list.json.find((s) => s.id === id);
    assert.deepEqual(Object.keys(item).sort(), ['fffCount', 'id', 'levelCounts', 'locked', 'name', 'questionCount', 'updatedAt']);
    assert.equal(item.questionCount, 0);
    assert.deepEqual(item.levelCounts, new Array(12).fill(0));

    const data = fullSet('Biologia 7b');
    data.questions[0].fiftyRemove = 'AD';
    data.questions[1].id = 'moje-id';
    data.questions[2].note = '  Notatka  ';
    data.questions[3].extra = 'pomijane pole';
    const put = await c.put(`/api/sets/${id}`, data);
    assert.equal(put.status, 200, JSON.stringify(put.json));
    assert.equal(put.json.questions.length, 12);
    assert.deepEqual(put.json.questions[0].fiftyRemove, ['A', 'D']);
    assert.equal(put.json.questions[1].id, 'moje-id');
    assert.equal(put.json.questions[2].note, 'Notatka');
    assert.equal(put.json.questions[3].extra, undefined);
    assert.ok(put.json.questions.every((x) => x.id));
    assert.ok(put.json.fff[0].id);

    const lc = (await c.get('/api/sets')).json.find((s) => s.id === id).levelCounts;
    assert.deepEqual(lc, new Array(12).fill(1));

    const got = await c.get(`/api/sets/${id}`);
    assert.equal(got.status, 200);
    assert.equal(got.json.questions[0].correct, 'B');
    assert.equal(got.json.name, 'Biologia 7b');

    const dup = await c.post(`/api/sets/${id}/duplicate`);
    assert.equal(dup.status, 201);
    assert.equal(dup.json.name, 'Biologia 7b (kopia)');
    assert.equal(dup.json.questionCount, 12);
    assert.notEqual(dup.json.id, id);

    const del = await c.del(`/api/sets/${dup.json.id}`);
    assert.equal(del.status, 200);
    assert.equal((await c.get(`/api/sets/${dup.json.id}`)).status, 404);
  });

  test('nowy zestaw bez nazwy → 400', async () => {
    const r = await c.post('/api/sets', { name: '   ' });
    assert.equal(r.status, 400);
    assert.equal(r.json.ok, false);
  });

  test('walidacja przy zapisie: 400 z listą błędów i ścieżkami', async () => {
    const id = (await c.post('/api/sets', { name: 'Zły' })).json.id;
    const r = await c.put(`/api/sets/${id}`, {
      name: 'Zły',
      questions: [{ level: 0, text: '', answers: { A: 'x', B: 'y', C: 'z', D: '' }, correct: 'E', fiftyRemove: ['A'] }],
      fff: [{ type: 'order', text: 'T', answers: { A: '1', B: '2', C: '3', D: '4' }, order: ['A', 'A', 'B', 'C'] }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VALIDATION');
    const paths = r.json.errors.map((e) => e.path);
    for (const p of ['questions[0].level', 'questions[0].text', 'questions[0].answers.D', 'questions[0].correct', 'questions[0].fiftyRemove', 'fff[0].order']) {
      assert.ok(paths.includes(p), `brak błędu ${p}: ${paths}`);
    }
    // zestaw nie zmieniony
    assert.equal((await c.get(`/api/sets/${id}`)).json.questions.length, 0);
  });

  test('cudzy zestaw → 404 dla każdej operacji', async () => {
    const id = (await c.post('/api/sets', { name: 'Mój' })).json.id;
    assert.equal((await other.get(`/api/sets/${id}`)).status, 404);
    assert.equal((await other.put(`/api/sets/${id}`, fullSet())).status, 404);
    assert.equal((await other.del(`/api/sets/${id}`)).status, 404);
    assert.equal((await other.post(`/api/sets/${id}/duplicate`)).status, 404);
    assert.equal((await other.get(`/api/sets/${id}/export?format=json`)).status, 404);
    assert.equal((await other.post('/api/games', { setId: id })).status, 404);
    assert.ok(!(await other.get('/api/sets')).json.some((s) => s.id === id));
    assert.equal((await c.get(`/api/sets/${id}`)).status, 200);
  });

  test('zablokowany zestaw → 423 SET_LOCKED (GET, PUT, DELETE, export, duplikat)', async () => {
    const id = (await c.post('/api/sets', { name: 'Zablokowany' })).json.id;
    t.db.sets.lock(id, 'g_test');
    for (const r of [
      await c.get(`/api/sets/${id}`),
      await c.put(`/api/sets/${id}`, fullSet()),
      await c.del(`/api/sets/${id}`),
      await c.get(`/api/sets/${id}/export?format=json`),
      await c.get(`/api/sets/${id}/export?format=csv`),
      await c.post(`/api/sets/${id}/duplicate`),
    ]) {
      assert.equal(r.status, 423);
      assert.equal(r.json.error, 'SET_LOCKED');
      assert.equal(r.json.ok, false);
      assert.ok(r.json.message);
    }
    const item = (await c.get('/api/sets')).json.find((s) => s.id === id);
    assert.equal(item.locked, true);
    t.db.sets.unlock(id);
    assert.equal((await c.get(`/api/sets/${id}`)).status, 200);
  });

  test('CSRF: obcy Origin, Origin null i brak nagłówków → 403', async () => {
    for (const headers of [
      { origin: 'https://zla-strona.example' },
      { origin: 'null' },
      { origin: 'nie-adres' },
      { origin: null },
      { origin: null, 'sec-fetch-site': 'cross-site' },
      { origin: null, 'sec-fetch-site': 'same-site' },
    ]) {
      const r = await c.req('POST', '/api/sets', { name: 'X' }, headers);
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.json.error, 'FORBIDDEN');
    }
    for (const [m, p] of [['PUT', '/api/sets/x'], ['DELETE', '/api/sets/x'], ['POST', '/api/logout'], ['POST', '/api/login']]) {
      assert.equal((await c.req(m, p, {}, { origin: 'https://zla-strona.example' })).status, 403, m + ' ' + p);
    }
    // sesja nadal ważna (logout z obcej strony nie zadziałał)
    assert.equal((await c.get('/api/me')).status, 200);
  });

  test('CSRF: Sec-Fetch-Site same-origin bez Origin i Origin zgodny z PUBLIC_URL → przepuszczone', async () => {
    const r = await c.req('POST', '/api/sets', { name: 'Bez Origin' }, { origin: null, 'sec-fetch-site': 'same-origin' });
    assert.equal(r.status, 201);
    // Origin = PUBLIC_URL (https://milion.test), choć Host to 127.0.0.1 – np. za proxy zmieniającym Host
    const r2 = await c.req('POST', '/api/sets', { name: 'Za proxy' }, { origin: 'https://milion.test' });
    assert.equal(r2.status, 201);
    // GET nie wymaga nagłówków
    assert.equal((await c.get('/api/sets')).status, 200);
  });
});

describe('import i eksport', () => {
  let t; let c;
  before(async () => { t = await startApp(); c = t.client(); await c.login(); });
  after(() => t.close());

  test('import JSON: tylko liczby, bez treści pytań', async () => {
    const data = fullSet('Z pliku');
    const r = await c.post('/api/sets/import', { format: 'json', content: JSON.stringify(data) });
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.json).sort(), ['fffCount', 'id', 'name', 'ok', 'questionCount']);
    assert.equal(r.json.questionCount, 12);
    assert.equal(r.json.fffCount, 1);
    assert.equal(r.json.name, 'Z pliku');
    assert.ok(!r.text.includes('Pytanie 1'));
  });

  test('import JSON z BOM i nazwą z formularza, gdy w pliku brak', async () => {
    const data = fullSet(); delete data.name;
    const r = await c.post('/api/sets/import', { format: 'json', name: 'Nazwa z pliku', content: '﻿' + JSON.stringify(data) });
    assert.equal(r.status, 201);
    assert.equal(r.json.name, 'Nazwa z pliku');
  });

  test('import CSV ze średnikiem, BOM, CRLF, cudzysłowami i polskim nagłówkiem', async () => {
    const lines = ['Typ;Poziom;Pytanie;A;B;C;D;Poprawna;Usuń 50:50;Notatka'];
    for (let l = 1; l <= 12; l++) lines.push(`pytanie;${l};"Pyt ""${l}""; z średnikiem";a${l};b${l};c${l};d${l};c;ab;`);
    lines.push('kolejność;;Ułóż;1;2;3;4;DCBA;;');
    lines.push('ELIMINACJA;;"Wieloliniowe\npytanie";x;y;z;w;b;;');
    const content = '﻿' + lines.join('\r\n') + '\r\n';
    const r = await c.post('/api/sets/import', { format: 'csv', name: 'Z Excela', content });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.questionCount, 12);
    assert.equal(r.json.fffCount, 2);
    const set = (await c.get(`/api/sets/${r.json.id}`)).json;
    assert.equal(set.name, 'Z Excela');
    assert.equal(set.questions[0].text, 'Pyt "1"; z średnikiem');
    assert.equal(set.questions[0].correct, 'C');
    assert.deepEqual(set.questions[0].fiftyRemove, ['A', 'B']);
    assert.equal(set.fff[0].type, 'order');
    assert.deepEqual(set.fff[0].order, ['D', 'C', 'B', 'A']);
    assert.equal(set.fff[1].type, 'single');
    assert.equal(set.fff[1].correct, 'B');
    assert.equal(set.fff[1].text, 'Wieloliniowe pytanie');
  });

  test('import CSV z przecinkiem i LF', async () => {
    const lines = ['typ,poziom,pytanie,a,b,c,d,poprawna,usun5050,notatka'];
    for (let l = 1; l <= 12; l++) lines.push(`pytanie,${l},"Ile to 1,5 + ${l}?",a,b,c,d,A,,"notatka, z przecinkiem"`);
    lines.push('kolejnosc,,Ułóż,1,2,3,4,ABCD,,');
    const r = await c.post('/api/sets/import', { format: 'csv', content: lines.join('\n') });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.name, 'Zaimportowany zestaw');
    const set = (await c.get(`/api/sets/${r.json.id}`)).json;
    assert.equal(set.questions[0].text, 'Ile to 1,5 + 1?');
    assert.equal(set.questions[0].note, 'notatka, z przecinkiem');
  });

  test('błędny import → 400 z numerami wierszy, bez treści pytań, nic nie zapisano', async () => {
    const before = (await c.get('/api/sets')).json.length;
    const content = 'typ;poziom;pytanie;A;B;C;D;poprawna;usun5050;notatka\npytanie;15;Sekretne pytanie;a;b;c;d;X;;\nzagadka;;Inne sekretne;a;b;c;d;A;;';
    const r = await c.post('/api/sets/import', { format: 'csv', content });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VALIDATION');
    assert.ok(r.json.errors.some((e) => e.path === 'wiersz 2, kolumna poziom'));
    assert.ok(r.json.errors.some((e) => e.path === 'wiersz 2, kolumna poprawna'));
    assert.ok(r.json.errors.some((e) => e.path === 'wiersz 3'));
    assert.ok(!r.text.includes('Sekretne'));
    assert.ok(!r.text.includes('sekretne'));
    assert.equal((await c.get('/api/sets')).json.length, before);
  });

  test('import: zły JSON, brak kolumn, zły format', async () => {
    assert.equal((await c.post('/api/sets/import', { format: 'json', content: '{oops' })).json.error, 'BAD_FILE');
    const r = await c.post('/api/sets/import', { format: 'csv', content: 'a;b\n1;2' });
    assert.equal(r.status, 400);
    assert.match(r.json.errors[0].message, /Brak kolumn/);
    assert.equal((await c.post('/api/sets/import', { format: 'xml', content: 'x' })).status, 400);
  });

  test('eksport JSON i CSV (BOM, średnik) i ponowny import CSV', async () => {
    const src = fullSet('Eksport – ąę');
    src.questions[0].text = 'Tekst; z "cudzysłowem"';
    src.questions[0].fiftyRemove = ['A', 'C'];
    src.questions[0].note = 'Linia 1\nLinia 2';
    src.fff.push({ type: 'single', text: 'Jedna', answers: { A: '1', B: '2', C: '3', D: '4' }, correct: 'D' });
    const id = (await c.post('/api/sets/import', { format: 'json', content: JSON.stringify(src) })).json.id;

    const j = await c.get(`/api/sets/${id}/export?format=json`);
    assert.equal(j.status, 200);
    assert.match(j.headers.get('content-disposition'), /attachment; filename="Eksport-ae\.json"/);
    assert.equal(j.json.name, 'Eksport – ąę');
    assert.equal(j.json.questions.length, 12);
    assert.equal(j.json.questions[0].correct, 'B');

    const cs = await c.get(`/api/sets/${id}/export?format=csv`);
    assert.equal(cs.status, 200);
    assert.match(cs.headers.get('content-type'), /text\/csv/);
    // fetch usuwa BOM przy dekodowaniu – sprawdzamy surowe bajty
    const raw = Buffer.from(await (await fetch(`${t.base}/api/sets/${id}/export?format=csv`, { headers: { cookie: c.cookie } })).arrayBuffer());
    assert.deepEqual([...raw.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
    assert.ok(cs.text.startsWith('typ;poziom;pytanie;A;B;C;D;poprawna;usun5050;notatka\r\n'));

    const back = await c.post('/api/sets/import', { format: 'csv', name: 'Powrót', content: raw.toString('utf8') });
    assert.equal(back.status, 201, JSON.stringify(back.json));
    const set = (await c.get(`/api/sets/${back.json.id}`)).json;
    assert.equal(set.questions[0].text, 'Tekst; z "cudzysłowem"');
    assert.deepEqual(set.questions[0].fiftyRemove, ['A', 'C']);
    assert.equal(set.questions[0].note, 'Linia 1\nLinia 2');
    assert.equal(set.fff.length, 2);
    assert.equal(set.fff[1].correct, 'D');
  });

  test('eksport: zły format → 400', async () => {
    const id = (await c.get('/api/sets')).json[0].id;
    assert.equal((await c.get(`/api/sets/${id}/export?format=xml`)).status, 400);
  });
});

describe('gry', () => {
  let t; let c; let setId; let other;
  before(async () => {
    t = await startApp();
    c = t.client();
    await c.login();
    setId = (await c.post('/api/sets/import', { format: 'json', content: JSON.stringify(fullSet('Do gry')) })).json.id;
    await auth.createUser(t.ctx, 'obcy', 'haslo-obcego');
    other = t.client();
    await other.login('obcy', 'haslo-obcego');
  });
  after(() => t.close());

  test('tworzenie gry z domyślną drabinką i ustawieniami', async () => {
    const r = await c.post('/api/games', { setId });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.match(r.json.pin, /^\d{6}$/);
    assert.equal(r.json.hostUrl, `https://milion.test/host?t=host-${r.json.id}`);
    assert.equal(r.json.joinUrl, `https://milion.test/play?pin=${r.json.pin}`);
    const call = t.ctx.games.calls.find((x) => x[0] === 'create')[1];
    assert.equal(call.setId, setId);
    assert.equal(call.ownerId, t.db.users.byLogin(ADMIN.login).id);
    assert.equal(call.ladder.length, 12);
    assert.deepEqual(call.ladder[1], { amount: 1000, safe: true });
    assert.deepEqual(call.ladder[6], { amount: 40000, safe: true });
    assert.equal(call.settings.currency, 'zł');
    assert.deepEqual(call.settings.lifelines, ['fifty', 'audience', 'phone']);
    assert.equal(call.settings.revealDelayMs, 2500);

    // zestaw zablokowany, druga gra na nim → 423
    assert.equal((await c.get(`/api/sets/${setId}`)).status, 423);
    const again = await c.post('/api/games', { setId });
    assert.equal(again.status, 423);
    assert.equal(again.json.error, 'SET_LOCKED');

    // lista i szczegóły
    const list = await c.get('/api/games');
    assert.equal(list.json.length, 1);
    assert.deepEqual(
      { id: list.json[0].id, pin: list.json[0].pin, setName: list.json[0].setName, status: list.json[0].status, rounds: list.json[0].rounds },
      { id: r.json.id, pin: r.json.pin, setName: 'Do gry', status: 'live', rounds: 1 });
    const one = await c.get(`/api/games/${r.json.id}`);
    assert.equal(one.status, 200);
    assert.equal(one.json.phase, 'LOBBY');
    assert.equal(one.json.rounds[0].name, 'Ola');
    assert.equal(one.json.players, 3);
    assert.equal(one.json.currency, 'zł');
    assert.equal(one.json.setName, 'Do gry');
    assert.equal(one.json.ownerId, undefined);
    assert.equal(list.json[0].players, 3);

    // cudza gra → 404
    assert.equal((await other.get(`/api/games/${r.json.id}`)).status, 404);
    assert.equal((await other.post(`/api/games/${r.json.id}/end`)).status, 404);
    assert.equal((await other.post(`/api/games/${r.json.id}/host-link`)).status, 404);
    assert.equal((await other.get('/api/games')).json.length, 0);

    // nowy link prowadzącego
    const link = await c.post(`/api/games/${r.json.id}/host-link`);
    assert.equal(link.status, 200);
    assert.equal(link.json.hostUrl, `https://milion.test/host?t=nowy-${r.json.id}`);
    // menedżer nie zna gry (null) → 400 GAME_ENDED
    t.ctx.games.failNext('REGEN_NULL');
    const gone = await c.post(`/api/games/${r.json.id}/host-link`);
    assert.equal(gone.status, 400);
    assert.equal(gone.json.error, 'GAME_ENDED');

    // koniec gry zdejmuje blokadę
    const end = await c.post(`/api/games/${r.json.id}/end`);
    assert.equal(end.status, 200);
    assert.equal((await c.get(`/api/sets/${setId}`)).status, 200);
    assert.equal((await c.get('/api/games')).json[0].status, 'ended');
    assert.equal((await c.post(`/api/games/${r.json.id}/host-link`)).status, 400);
    assert.equal((await c.post(`/api/games/${r.json.id}/end`)).status, 200);
  });

  test('własna drabinka i ustawienia', async () => {
    const ladder = [{ amount: 10, safe: false }, { amount: 20, safe: true }, { amount: 50 }, { amount: 100, safe: false }];
    const settings = { currency: 'pkt', lifelines: ['phone', 'fifty'], fffSeconds: 30, revealDelayMs: 0, sounds: false, audienceLive: false };
    const r = await c.post('/api/games', { setId, ladder, settings });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const call = t.ctx.games.calls.filter((x) => x[0] === 'create').pop()[1];
    assert.deepEqual(call.ladder, [{ amount: 10, safe: false }, { amount: 20, safe: true }, { amount: 50, safe: false }, { amount: 100, safe: false }]);
    assert.deepEqual(call.settings.lifelines, ['fifty', 'phone']);
    assert.equal(call.settings.currency, 'pkt');
    assert.equal(call.settings.audienceSeconds, 20);
    assert.equal(call.settings.sounds, false);
    await c.post(`/api/games/${r.json.id}/end`);
  });

  test('nowe ustawienia (PROTOKOL 10) docierają do ctx.games.create', async () => {
    const settings = { fffSingleSeconds: 15, fffRevealMs: 4000, suspenseByLevel: false };
    const r = await c.post('/api/games', { setId, settings });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const call = t.ctx.games.calls.filter((x) => x[0] === 'create').pop()[1];
    assert.equal(call.settings.fffSingleSeconds, 15);
    assert.equal(call.settings.fffRevealMs, 4000);
    assert.equal(call.settings.suspenseByLevel, false);
    await c.post(`/api/games/${r.json.id}/end`);
  });

  test('zła drabinka i ustawienia → 400 z błędami', async () => {
    const r = await c.post('/api/games', { setId, ladder: [{ amount: 100 }, { amount: 50 }, { amount: 'x' }], settings: { lifelines: ['magia'], phoneSeconds: 1 } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VALIDATION');
    const paths = r.json.errors.map((e) => e.path);
    assert.ok(paths.includes('ladder[1].amount'));
    assert.ok(paths.includes('ladder[2].amount'));
    assert.ok(paths.includes('settings.lifelines'));
    assert.ok(paths.includes('settings.phoneSeconds'));
    assert.equal((await c.post('/api/games', { setId, ladder: [{ amount: 1 }] })).status, 400);
  });

  test('za mały zestaw → 400 SET_TOO_SMALL; brak zestawu → 404', async () => {
    const small = (await c.post('/api/sets', { name: 'Mały' })).json.id;
    const r = await c.post('/api/games', { setId: small });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'SET_TOO_SMALL');
    assert.equal((await c.post('/api/games', { setId: 'nie-ma' })).status, 404);
    assert.equal((await c.post('/api/games', {})).status, 400);
  });

  test('błędy z ctx.games (.code) mapowane na HTTP', async () => {
    for (const [code, status] of [['SET_TOO_SMALL', 400], ['SET_NOT_FOUND', 404], ['SET_LOCKED', 423], ['BAD_LADDER', 400], ['NO_PIN', 503], ['SHUTDOWN', 503]]) {
      t.ctx.games.failNext(code);
      const r = await c.post('/api/games', { setId });
      assert.equal(r.status, status);
      assert.equal(r.json.error, code);
      assert.ok(r.json.message);
    }
  });

  test('QR: tylko zalogowany, SVG, limit 500 znaków', async () => {
    const anon = t.client();
    assert.equal((await anon.get('/api/qr?data=abc')).status, 401);
    const r = await c.get('/api/qr?data=' + encodeURIComponent('https://milion.test/host?t=abc'));
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(r.text, /<svg/);
    assert.equal((await c.get('/api/qr?data=' + 'x'.repeat(501))).status, 400);
    assert.equal((await c.get('/api/qr')).status, 400);
  });
});

describe('bez modułu gry', () => {
  test('POST /api/games → 503 z komunikatem, reszta działa', async () => {
    const t = await startApp({ games: null });
    const c = t.client();
    await c.login();
    const id = (await c.get('/api/sets')).json[0].id;
    const r = await c.post('/api/games', { setId: id });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'GAMES_UNAVAILABLE');
    assert.deepEqual((await c.get('/api/games')).json, []);
    await t.close();
  });
});
