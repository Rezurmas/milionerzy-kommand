'use strict';
// REST organizatora (PROTOKOL 6). Każdy dostęp do zestawu/gry sprawdza właściciela.
// Odpowiedzi błędów: { ok:false, error, message }.
const express = require('express');
const QRCode = require('qrcode');
const auth = require('./auth');
const setformat = require('./setformat');
const csv = require('./csv');
const { createLimiter } = require('./ratelimit');

const MAX_IMPORT = 2 * 1024 * 1024;

function fail(res, status, error, message, extra) {
  return res.status(status).json({ ok: false, error, message, ...(extra || {}) });
}

// Express 4 nie łapie odrzuconych obietnic – opakowanie.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Błędy menedżera gier (.code) → HTTP.
const GAME_ERRORS = {
  SET_TOO_SMALL: [400, 'Zestaw ma za mało pytań, żeby zagrać (potrzeba co najmniej 12 pytań i 1 pytania eliminacyjnego).'],
  SET_NOT_FOUND: [404, 'Nie znaleziono zestawu.'],
  SET_LOCKED: [423, 'Na tym zestawie trwa już gra. Zakończ ją, aby użyć zestawu ponownie.'],
  BAD_LADDER: [400, 'Niepoprawna drabinka kwot.'],
  NO_PIN: [503, 'Brak wolnego PIN-u – spróbuj ponownie za chwilę.'],
  SHUTDOWN: [503, 'Serwer jest właśnie restartowany – spróbuj za chwilę.'],
};

function gameError(res, e) {
  const m = e && e.code && GAME_ERRORS[e.code];
  if (!m) throw e;
  return fail(res, m[0], e.code, m[1]);
}

// Nazwa pliku do Content-Disposition (ASCII + UTF-8).
function attachmentName(name, ext) {
  const base = String(name || 'zestaw').trim() || 'zestaw';
  const ascii = base.replace(/ł/g, 'l').replace(/Ł/g, 'L').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60);
  return `attachment; filename="${ascii || 'zestaw'}.${ext}"; filename*=UTF-8''${encodeURIComponent(base.slice(0, 80))}.${ext}`;
}

// Origin zgodny z Host (lub PUBLIC_URL); bez Origin – tylko Sec-Fetch-Site: same-origin.
function sameOrigin(req, publicHost) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (origin === 'null') return false;
    let host = '';
    try { host = new URL(origin).host; } catch { return false; }
    return host === req.headers.host || (!!publicHost && host === publicHost);
  }
  return req.headers['sec-fetch-site'] === 'same-origin';
}

// Liczba pytań na poziomach 1–12 (bez treści – do szacunku „na ilu graczy”).
function levelCounts(data) {
  const out = new Array(setformat.LEVEL_MAX).fill(0);
  for (const q of (data && data.questions) || []) {
    if (Number.isInteger(q.level) && q.level >= 1 && q.level <= out.length) out[q.level - 1]++;
  }
  return out;
}

module.exports = function (app, ctx) {
  const { config, db } = ctx;
  const router = express.Router();
  const loginLimiter = createLimiter({ limit: 5, windowMs: 60 * 1000 });
  const sweep = setInterval(() => loginLimiter.sweep(), 5 * 60 * 1000);
  if (sweep.unref) sweep.unref();

  const ready = auth.ensureAdmin(ctx).catch((e) => console.error(e));

  router.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // CSRF (PROTOKOL 10.4): zapytanie zmieniające dane wymaga Origin zgodnego z hostem
  // albo Sec-Fetch-Site: same-origin. Origin: null (np. z piaskownicy) odrzucamy.
  let publicHost = '';
  try { publicHost = new URL(config.publicUrl).host; } catch { /* brak PUBLIC_URL */ }
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (sameOrigin(req, publicHost)) return next();
    fail(res, 403, 'FORBIDDEN', 'Zapytanie z innej strony zostało odrzucone.');
  });
  router.use(auth.attachUser(ctx));

  // ---------- Logowanie ----------
  router.post('/login', wrap(async (req, res) => {
    await ready;
    if (!loginLimiter.take(req.ip || 'unknown')) {
      return fail(res, 429, 'RATE_LIMIT', 'Za dużo prób logowania. Odczekaj minutę i spróbuj ponownie.');
    }
    const { login, password } = req.body || {};
    if (typeof login !== 'string' || typeof password !== 'string' || !login.trim() || !password) {
      return fail(res, 400, 'BAD_INPUT', 'Podaj login i hasło.');
    }
    const user = await auth.authenticate(ctx, login, password);
    if (!user) return fail(res, 401, 'BAD_LOGIN', 'Nieprawidłowy login lub hasło.');
    auth.startSession(ctx, res, user.id);
    res.json({ ok: true, login: user.login });
  }));

  router.post('/logout', (req, res) => {
    auth.endSession(ctx, req, res);
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    if (!req.user) return fail(res, 401, 'UNAUTHORIZED', 'Nie jesteś zalogowany.');
    res.json({ ok: true, login: req.user.login });
  });

  // Wszystko poniżej – tylko zalogowany.
  router.use(auth.requireUser);

  // Zestaw właściciela albo odpowiedź 404/423 (gdy opts.allowLocked = false).
  function ownSet(req, res, { allowLocked = false } = {}) {
    const set = db.sets.get(req.params.id);
    if (!set || set.ownerId !== req.user.id) { fail(res, 404, 'NOT_FOUND', 'Nie znaleziono zestawu.'); return null; }
    if (set.lockedByGameId && !allowLocked) {
      fail(res, 423, 'SET_LOCKED', 'Na tym zestawie trwa gra – do jej zakończenia zestawu nie można oglądać ani zmieniać.');
      return null;
    }
    return set;
  }

  function setOut(set) {
    const d = set.data || {};
    return {
      ok: true, id: set.id, name: set.name,
      questions: d.questions || [], fff: d.fff || [],
      locked: !!set.lockedByGameId, updatedAt: set.updatedAt,
    };
  }

  function checkName(raw) {
    const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (!name) return { error: 'Podaj nazwę zestawu.' };
    if (name.length > setformat.LIMITS.name) return { error: `Nazwa zestawu: najwyżej ${setformat.LIMITS.name} znaków.` };
    return { name };
  }

  // ---------- Zestawy ----------
  router.get('/sets', (req, res) => {
    res.json(db.sets.list(req.user.id).map((s) => {
      const full = db.sets.get(s.id);
      return {
        id: s.id, name: s.name, questionCount: s.questionCount, fffCount: s.fffCount, locked: s.locked, updatedAt: s.updatedAt,
        levelCounts: levelCounts(full && full.data),
      };
    }));
  });

  router.post('/sets', (req, res) => {
    const n = checkName((req.body || {}).name);
    if (n.error) return fail(res, 400, 'BAD_INPUT', n.error);
    const data = { name: n.name, questions: [], fff: [] };
    const id = db.sets.create(req.user.id, n.name, data);
    res.status(201).json(setOut(db.sets.get(id)));
  });

  router.post('/sets/import', (req, res) => {
    const { name, format, content } = req.body || {};
    if (format !== 'json' && format !== 'csv') return fail(res, 400, 'BAD_INPUT', 'Format importu: json albo csv.');
    if (typeof content !== 'string' || !content.trim()) return fail(res, 400, 'BAD_INPUT', 'Plik jest pusty.');
    if (content.length > MAX_IMPORT) return fail(res, 413, 'TOO_LARGE', 'Plik jest za duży (najwyżej 2 MB).');
    const nameOverride = typeof name === 'string' && name.trim() ? name : undefined;
    let result;
    if (format === 'json') {
      let parsed;
      try { parsed = JSON.parse(content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content); } catch {
        return fail(res, 400, 'BAD_FILE', 'Plik nie jest poprawnym JSON-em.');
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && nameOverride && !parsed.name) parsed = { ...parsed, name: nameOverride };
      result = setformat.validateSet(parsed, { defaultName: nameOverride || 'Zaimportowany zestaw' });
    } else {
      result = csv.csvToSet(content, { name: nameOverride });
    }
    // Komunikaty walidacji nie zawierają treści pytań – import „na ślepo”.
    if (!result.ok) return fail(res, 400, 'VALIDATION', 'Plik zawiera błędy – nic nie zaimportowano.', { errors: result.errors.slice(0, 100) });
    const id = db.sets.create(req.user.id, result.data.name, result.data);
    res.status(201).json({ ok: true, id, name: result.data.name, ...setformat.counts(result.data) });
  });

  router.get('/sets/:id', (req, res) => {
    const set = ownSet(req, res);
    if (set) res.json(setOut(set));
  });

  router.put('/sets/:id', (req, res) => {
    const set = ownSet(req, res);
    if (!set) return;
    const result = setformat.validateSet(req.body);
    if (!result.ok) return fail(res, 400, 'VALIDATION', 'Zestaw zawiera błędy – popraw zaznaczone pola.', { errors: result.errors });
    // Blokada mogła pojawić się w międzyczasie – sprawdzamy jeszcze raz tuż przed zapisem.
    const fresh = db.sets.get(set.id);
    if (!fresh || fresh.lockedByGameId) return fail(res, 423, 'SET_LOCKED', 'Na tym zestawie trwa gra – zapis niemożliwy.');
    db.sets.update(set.id, result.data.name, result.data);
    res.json(setOut(db.sets.get(set.id)));
  });

  router.delete('/sets/:id', (req, res) => {
    const set = ownSet(req, res);
    if (!set) return;
    db.sets.delete(set.id);
    res.json({ ok: true });
  });

  router.post('/sets/:id/duplicate', (req, res) => {
    // Kopia zablokowanego zestawu zdradziłaby odpowiedzi – też 423.
    const set = ownSet(req, res);
    if (!set) return;
    const base = set.name.slice(0, setformat.LIMITS.name - 8);
    const name = `${base} (kopia)`;
    const data = { ...set.data, name };
    const id = db.sets.create(req.user.id, name, data);
    const copy = db.sets.get(id);
    res.status(201).json({ ok: true, id, name, ...setformat.counts(copy.data), updatedAt: copy.updatedAt });
  });

  router.get('/sets/:id/export', (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : req.query.format === undefined || req.query.format === 'json' ? 'json' : null;
    if (!format) return fail(res, 400, 'BAD_INPUT', 'Format eksportu: json albo csv.');
    const set = ownSet(req, res);
    if (!set) return;
    const data = { name: set.name, questions: set.data.questions || [], fff: set.data.fff || [] };
    res.setHeader('Content-Disposition', attachmentName(set.name, format));
    if (format === 'csv') {
      res.type('text/csv; charset=utf-8').send(csv.setToCsv(data));
    } else {
      res.type('application/json; charset=utf-8').send(JSON.stringify(data, null, 2) + '\n');
    }
  });

  // ---------- Gry ----------
  function gamesReady(res) {
    if (ctx.games) return true;
    fail(res, 503, 'GAMES_UNAVAILABLE', 'Moduł gry nie jest jeszcze dostępny na serwerze.');
    return false;
  }

  function ownGame(req, res) {
    const g = db.games.get(req.params.id);
    if (!g || g.ownerId !== req.user.id) { fail(res, 404, 'NOT_FOUND', 'Nie znaleziono gry.'); return null; }
    return g;
  }

  const hostUrl = (token) => `${config.publicUrl}/host?t=${encodeURIComponent(token)}`;
  const joinUrl = (pin) => `${config.publicUrl}/play?pin=${encodeURIComponent(pin)}`;

  router.post('/games', (req, res) => {
    const body = req.body || {};
    if (typeof body.setId !== 'string' || !body.setId) return fail(res, 400, 'BAD_INPUT', 'Wybierz zestaw pytań.');
    const set = db.sets.get(body.setId);
    if (!set || set.ownerId !== req.user.id) return fail(res, 404, 'SET_NOT_FOUND', 'Nie znaleziono zestawu.');
    const cfg = setformat.validateGameConfig({ ladder: body.ladder, settings: body.settings });
    if (!cfg.ok) return fail(res, 400, 'VALIDATION', 'Popraw drabinkę lub ustawienia gry.', { errors: cfg.errors });
    const size = setformat.playable(set.data, cfg.ladder.length);
    if (!size.ok) return fail(res, 400, 'SET_TOO_SMALL', size.message);
    if (!gamesReady(res)) return;
    let g;
    try {
      g = ctx.games.create({ ownerId: req.user.id, setId: set.id, ladder: cfg.ladder, settings: cfg.settings });
    } catch (e) {
      return gameError(res, e);
    }
    res.status(201).json({
      ok: true, id: g.id, pin: g.pin,
      hostUrl: hostUrl(g.hostToken), joinUrl: joinUrl(g.pin),
      screenUrl: `${config.publicUrl}/screen`, seatUrl: `${config.publicUrl}/seat`,
    });
  });

  function safeSummary(id) {
    if (!ctx.games || typeof ctx.games.summary !== 'function') return null;
    try { return ctx.games.summary(id) || null; } catch { return null; }
  }

  function setNameOf(g) {
    const c = g.config || {};
    if (typeof c.setName === 'string' && c.setName) return c.setName;
    const s = g.setId ? db.sets.get(g.setId) : null;
    return s && s.ownerId === g.ownerId ? s.name : '(usunięty zestaw)';
  }

  router.get('/games', (req, res) => {
    res.json(db.games.listByOwner(req.user.id, 100).map((g) => {
      const sum = safeSummary(g.id);
      return {
        id: g.id, pin: g.pin, setName: setNameOf(g),
        status: g.status, phase: sum ? sum.phase : null,
        createdAt: g.createdAt, endedAt: g.endedAt,
        rounds: sum && Array.isArray(sum.rounds) ? sum.rounds.length : 0,
        players: sum ? sum.players : null,
      };
    }));
  });

  router.get('/games/:id', (req, res) => {
    const g = ownGame(req, res);
    if (!g) return;
    const sum = safeSummary(g.id) || {};
    // Pola wybrane jawnie (summary ma też ownerId/setId – panel ich nie potrzebuje).
    res.json({
      ok: true, id: g.id, pin: g.pin, status: sum.status || g.status, phase: sum.phase || null,
      players: typeof sum.players === 'number' ? sum.players : null,
      rounds: Array.isArray(sum.rounds) ? sum.rounds : [],
      createdAt: g.createdAt, endedAt: g.endedAt, setName: setNameOf(g),
      currency: (g.config && g.config.settings && g.config.settings.currency) || '',
    });
  });

  router.post('/games/:id/host-link', (req, res) => {
    const g = ownGame(req, res);
    if (!g) return;
    if (g.status !== 'live') return fail(res, 400, 'GAME_ENDED', 'Gra jest już zakończona.');
    if (!gamesReady(res)) return;
    let token;
    try { token = ctx.games.regenerateHostToken(g.id); } catch (e) { return gameError(res, e); }
    // null = gry nie ma już w pamięci menedżera (zakończona w międzyczasie)
    if (!token) return fail(res, 400, 'GAME_ENDED', 'Gra jest już zakończona.');
    res.json({ ok: true, hostUrl: hostUrl(token) });
  });

  router.post('/games/:id/end', (req, res) => {
    const g = ownGame(req, res);
    if (!g) return;
    if (g.status !== 'live') return res.json({ ok: true, status: g.status });
    if (!gamesReady(res)) return;
    try { ctx.games.end(g.id); } catch (e) { return gameError(res, e); }
    res.json({ ok: true, status: 'ended' });
  });

  // ---------- QR ----------
  router.get('/qr', wrap(async (req, res) => {
    const data = req.query.data;
    if (typeof data !== 'string' || !data) return fail(res, 400, 'BAD_INPUT', 'Brak danych do kodu QR.');
    if (data.length > 500) return fail(res, 400, 'BAD_INPUT', 'Za długi tekst do kodu QR (najwyżej 500 znaków).');
    const svg = await QRCode.toString(data, { type: 'svg', margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
    res.type('image/svg+xml').send(svg);
  }));

  // Błędy w /api zawsze w formacie JSON.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
      return fail(res, err.type === 'entity.too.large' ? 413 : 400, 'BAD_REQUEST', err.type === 'entity.too.large' ? 'Za dużo danych.' : 'Niepoprawny JSON.');
    }
    console.error(err);
    fail(res, 500, 'SERVER_ERROR', 'Błąd serwera.');
  });

  app.use('/api', router);
  return { ready };
};
