'use strict';
// Menedżer gier na żywo (ctx.games): tworzenie, PIN, token prowadzącego, zapis do bazy,
// wznowienie po restarcie, blokada zestawu, auto-zakończenie po bezczynności.
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const QRCode = require('qrcode');
const svgRenderer = require('qrcode/lib/renderer/svg-tag');
const { createGame, fromJSON, normalizeLadder, normalizeSettings, normalizeSet } = require('./game');
const { MIN_QUESTIONS, MIN_FFF, LADDER_MIN, LADDER_MAX } = require('./rules');

const SAVE_MS = 500;          // zapis stanu nie częściej niż co 500 ms (ważne zmiany od razu)
const IDLE_CHECK_MS = 60 * 1000;

function codeError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// QR jako data:image/svg+xml;base64 – synchronicznie.
function qrDataUrl(text) {
  const svg = svgRenderer.render(QRCode.create(text, { errorCorrectionLevel: 'M' }), { margin: 2, color: { dark: '#000000', light: '#ffffff' } });
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

function newHostToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function createManager(ctx) {
  const { db, config } = ctx;
  const clock = ctx.clock || { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h) };
  const random = ctx.random || Math.random;
  const entries = new Map(); // gameId → entry
  const events = new EventEmitter();
  events.setMaxListeners(50);
  let closed = false;

  const joinUrlFor = (pin) => `${String(config.publicUrl || '').replace(/\/+$/, '')}/play?pin=${pin}`;

  // ---------- Zapis ----------
  function saveNow(entry) {
    if (entry.saveTimer) { clock.clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    entry.lastSaveAt = clock.now();
    try {
      db.games.saveState(entry.id, entry.game.toJSON());
    } catch (e) {
      console.error('Nie udało się zapisać stanu gry', entry.id, e.message);
    }
  }

  function scheduleSave(entry, important) {
    if (closed || entry.ended) return;
    const t = clock.now();
    if (important || t - entry.lastSaveAt >= SAVE_MS) { saveNow(entry); return; }
    if (!entry.saveTimer) {
      entry.saveTimer = clock.setTimeout(() => { entry.saveTimer = null; if (!entry.ended && !closed) saveNow(entry); }, SAVE_MS - (t - entry.lastSaveAt));
      if (entry.saveTimer && typeof entry.saveTimer.unref === 'function') entry.saveTimer.unref();
    }
  }

  // ---------- Cykl życia gry ----------
  function makeEntry(base) {
    const entry = { ...base, game: null, lastSaveAt: 0, saveTimer: null, ended: false };
    const deps = {
      clock,
      random,
      onChange: (info) => {
        if (!entry.game || entry.ended) return;
        if (entry.game.phase === 'ENDED') { finalize(entry); return; }
        scheduleSave(entry, info && info.important);
        events.emit('change', entry);
      },
      onFx: (fx) => { if (entry.game && !entry.ended) events.emit('fx', entry, fx); },
    };
    return { entry, deps };
  }

  function finalize(entry) {
    if (entry.ended) return;
    entry.ended = true;
    if (entry.saveTimer) { clock.clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    entry.game.dispose();
    try {
      db.transaction(() => {
        db.sets.unlockByGame(entry.id);
        db.games.end(entry.id, entry.game.toJSON());
      });
    } catch (e) {
      console.error('Nie udało się zakończyć gry w bazie', entry.id, e.message);
    }
    entries.delete(entry.id);
    events.emit('change', entry);
    events.emit('ended', entry);
  }

  function pinTaken(pin) {
    for (const e of entries.values()) if (e.pin === pin) return true;
    return !!db.games.byPin(pin);
  }

  function newPin() {
    for (let i = 0; i < 200; i++) {
      const pin = String(crypto.randomInt(100000, 1000000));
      if (!pinTaken(pin)) return pin;
    }
    throw codeError('NO_PIN', 'Nie udało się nadać PIN-u gry.');
  }

  // Blokada „wisząca” po grze, której już nie ma, nie blokuje zestawu.
  function lockIsStale(gameId) {
    if (entries.has(gameId)) return false;
    const row = db.games.get(gameId);
    return !row || row.status !== 'live';
  }

  function create({ ownerId, setId, ladder, settings } = {}) {
    if (closed) throw codeError('SHUTDOWN', 'Serwer jest zamykany.');
    const set = setId != null ? db.sets.get(setId) : null;
    if (!set || (ownerId != null && set.ownerId != null && String(set.ownerId) !== String(ownerId))) {
      throw codeError('SET_NOT_FOUND', 'Nie ma takiego zestawu pytań.');
    }
    if (set.lockedByGameId && !lockIsStale(set.lockedByGameId)) {
      throw codeError('SET_LOCKED', 'Ten zestaw jest używany w trwającej grze.');
    }
    const norm = normalizeSet(set.data);
    if (norm.questions.length < MIN_QUESTIONS || norm.fffQuestions.length < MIN_FFF) {
      throw codeError('SET_TOO_SMALL', `Zestaw musi mieć co najmniej ${MIN_QUESTIONS} poprawnych pytań i ${MIN_FFF} pytanie eliminacyjne.`);
    }
    const lad = normalizeLadder(ladder);
    if (!lad) throw codeError('BAD_LADDER', `Niepoprawna drabinka kwot (${LADDER_MIN}–${LADDER_MAX} szczebli, kwoty całkowite rosnące od 1).`);
    const sets = normalizeSettings(settings);

    const id = db.newId('g');
    const pin = newPin();
    const hostToken = newHostToken();
    const hostTokenHash = db.sha256(hostToken);
    const joinUrl = joinUrlFor(pin);
    const qr = qrDataUrl(joinUrl);

    const { entry, deps } = makeEntry({ id, pin, ownerId: ownerId ?? null, setId: set.id, setName: set.name, hostTokenHash, createdAt: clock.now() });
    // Gra dostaje kopię zestawu z tej chwili.
    entry.game = createGame({ ...deps, id, pin, joinUrl, qr, ladder: lad, settings: sets, setData: { ...JSON.parse(JSON.stringify(set.data)), name: set.name } });

    db.transaction(() => {
      db.games.insert({
        id, ownerId: ownerId ?? 0, setId: set.id, pin, hostTokenHash,
        config: { ladder: lad, settings: sets, setName: set.name },
        state: entry.game.toJSON(),
      });
      db.sets.lock(set.id, id);
    });
    entry.lastSaveAt = clock.now();
    entries.set(id, entry);
    return { id, pin, hostToken, joinUrl };
  }

  function end(gameId) {
    const entry = entries.get(String(gameId));
    if (entry) { entry.game.forceEnd(); finalize(entry); return true; }
    const row = db.games.get(String(gameId));
    if (row && row.status === 'live') {
      db.transaction(() => { db.sets.unlockByGame(row.id); db.games.end(row.id, null); });
      return true;
    }
    return false;
  }

  function regenerateHostToken(gameId) {
    const entry = entries.get(String(gameId));
    if (!entry) return null;
    const token = newHostToken();
    entry.hostTokenHash = db.sha256(token);
    db.games.setHostTokenHash(entry.id, entry.hostTokenHash);
    events.emit('hostToken', entry);
    return token;
  }

  function summary(gameId) {
    const entry = entries.get(String(gameId));
    if (entry) {
      const s = entry.game.state;
      return {
        id: entry.id, pin: entry.pin, status: 'live', phase: s.phase,
        players: s.players.length,
        rounds: s.history.map((h) => ({ name: h.name, amount: h.amount, reason: h.reason, level: h.level, at: h.at })),
        createdAt: entry.createdAt, ownerId: entry.ownerId, setId: entry.setId, setName: entry.setName,
      };
    }
    const row = db.games.get(String(gameId));
    if (!row) return null;
    const s = row.state || {};
    return {
      id: row.id, pin: row.pin, status: row.status, phase: row.status === 'live' ? (s.phase || 'LOBBY') : 'ENDED',
      players: Array.isArray(s.players) ? s.players.length : 0,
      rounds: (Array.isArray(s.history) ? s.history : []).map((h) => ({ name: h.name, amount: h.amount, reason: h.reason, level: h.level, at: h.at })),
      createdAt: row.createdAt, ownerId: row.ownerId, setId: row.setId, setName: (row.config && row.config.setName) || null,
    };
  }

  // ---------- Zmiana zestawu między graczami ----------
  const ownsSet = (entry, set) => !!set && (entry.ownerId == null || set.ownerId == null || String(set.ownerId) === String(entry.ownerId));

  // Zestawy organizatora do wyboru w panelu prowadzącego (bez treści pytań).
  function setsFor(gameId) {
    const entry = entries.get(String(gameId));
    if (!entry || entry.ownerId == null) return [];
    return db.sets.list(entry.ownerId).map((it) => {
      const set = db.sets.get(it.id);
      const norm = normalizeSet(set ? set.data : null);
      const current = it.id === entry.setId;
      const lockedElsewhere = !!(set && set.lockedByGameId && set.lockedByGameId !== entry.id && !lockIsStale(set.lockedByGameId));
      const tooSmall = norm.questions.length < MIN_QUESTIONS || norm.fffQuestions.length < MIN_FFF;
      return {
        id: it.id, name: it.name,
        questions: norm.questions.length, fff: norm.fffQuestions.length,
        current,
        available: !current && !lockedElsewhere && !tooSmall,
        reason: current ? 'w grze' : lockedElsewhere ? 'używany w innej grze' : tooSmall ? 'za mało pytań' : null,
      };
    });
  }

  function changeSet(gameId, setId) {
    const entry = entries.get(String(gameId));
    if (!entry || entry.ended) throw codeError('GAME_NOT_FOUND', 'Gra nie istnieje albo się zakończyła.');
    if (!entry.game.canChangeSet()) throw codeError('WRONG_PHASE', 'Zestaw można zmienić w lobby albo po zakończeniu rundy gracza.');
    const set = setId != null && typeof setId === 'string' ? db.sets.get(setId) : null;
    if (!ownsSet(entry, set)) throw codeError('SET_NOT_FOUND', 'Nie ma takiego zestawu pytań.');
    if (set.id === entry.setId) throw codeError('SAME_SET', 'Ten zestaw jest już w grze.');
    if (set.lockedByGameId && set.lockedByGameId !== entry.id && !lockIsStale(set.lockedByGameId)) {
      throw codeError('SET_LOCKED', 'Ten zestaw jest używany w innej trwającej grze.');
    }
    const norm = normalizeSet(set.data);
    if (norm.questions.length < MIN_QUESTIONS || norm.fffQuestions.length < MIN_FFF) {
      throw codeError('SET_TOO_SMALL', `Zestaw musi mieć co najmniej ${MIN_QUESTIONS} poprawnych pytań i ${MIN_FFF} pytanie eliminacyjne.`);
    }
    const row = db.games.get(entry.id);
    const r = entry.game.replaceSet({ ...JSON.parse(JSON.stringify(set.data)), name: set.name });
    if (!r.ok) throw codeError(r.error, r.message);
    entry.setId = set.id;
    entry.setName = set.name;
    db.transaction(() => {
      db.sets.unlockByGame(entry.id);
      db.sets.lock(set.id, entry.id);
      db.games.setSet(entry.id, set.id, { ...((row && row.config) || {}), setName: set.name });
    });
    saveNow(entry);
    return { setId: set.id, setName: set.name };
  }

  // ---------- Wyszukiwanie (dla realtime.js) ----------
  const byId = (id) => entries.get(String(id)) || null;
  function byPin(pin) {
    for (const e of entries.values()) if (e.pin === String(pin)) return e;
    return null;
  }
  function byHostToken(token) {
    if (typeof token !== 'string' || !token) return null;
    const h = db.sha256(token);
    for (const e of entries.values()) {
      if (e.hostTokenHash.length === h.length && crypto.timingSafeEqual(Buffer.from(e.hostTokenHash), Buffer.from(h))) return e;
    }
    return null;
  }
  // Sparowane urządzenie po hashu tokenu → { entry, role }.
  function findDevice(tokenHash) {
    for (const e of entries.values()) {
      const role = e.game.deviceRoleByTokenHash(tokenHash);
      if (role) return { entry: e, role };
    }
    return null;
  }

  // ---------- Start i bezczynność ----------
  const idleMs = () => Math.max(1, Number(config.gameIdleHours) || 12) * 3600 * 1000;

  function loadLive() {
    for (const row of db.games.listLive()) {
      try {
        const last = row.state && row.state.lastActivity ? row.state.lastActivity : row.updatedAt;
        if (!row.state || clock.now() - last > idleMs()) throw new Error('brak stanu albo gra bezczynna');
        const { entry, deps } = makeEntry({
          id: row.id, pin: row.pin, ownerId: row.ownerId, setId: row.setId,
          setName: (row.config && row.config.setName) || row.state.setName || '', hostTokenHash: row.hostTokenHash,
          createdAt: row.createdAt,
        });
        entry.game = fromJSON(row.state, deps);
        const joinUrl = joinUrlFor(row.pin);
        if (entry.game.state.joinUrl !== joinUrl || !entry.game.state.qr) entry.game.setJoinInfo(joinUrl, qrDataUrl(joinUrl));
        entries.set(entry.id, entry);
        if (entry.game.phase === 'ENDED') { finalize(entry); continue; }
        if (row.setId) db.sets.lock(row.setId, row.id);
        saveNow(entry);
      } catch (e) {
        console.error('Gra', row.id, 'nie została wznowiona:', e.message);
        try { db.transaction(() => { db.sets.unlockByGame(row.id); db.games.end(row.id, null); }); } catch { /* trudno */ }
      }
    }
  }

  function checkIdle() {
    const t = clock.now();
    for (const e of [...entries.values()]) {
      if (t - e.game.state.lastActivity > idleMs()) end(e.id);
    }
  }

  loadLive();
  const idleTimer = setInterval(checkIdle, IDLE_CHECK_MS);
  idleTimer.unref();

  function shutdown() {
    if (closed) return;
    clearInterval(idleTimer);
    for (const e of entries.values()) {
      if (!e.ended) saveNow(e);
      e.game.dispose();
    }
    closed = true;
    events.emit('shutdown');
  }

  return {
    create,
    end,
    regenerateHostToken,
    summary,
    setsFor,
    changeSet,
    count: () => entries.size,
    list: () => [...entries.values()],
    shutdown,
    byId,
    byPin,
    byHostToken,
    findDevice,
    checkIdle,
    events,
  };
}

module.exports = { createManager, qrDataUrl, MIN_QUESTIONS };
