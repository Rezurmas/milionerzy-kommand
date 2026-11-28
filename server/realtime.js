'use strict';
// Socket.IO (docs/techniczne/PROTOKOL.md, rozdz. 4 i 10): dołączanie, parowanie, akcje, rozsyłanie stanu.
// Każde gniazdo dostaje własny, przefiltrowany stan (filter.js) po każdej zmianie gry.
const crypto = require('node:crypto');
const { createLimiter } = require('./ratelimit');
const { filterState, pairingState } = require('./filter');

const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIR_TTL_MS = 30 * 60 * 1000;
const PAIR_MAX_PENDING = 2000;       // oczekujących kodów łącznie
const PAIR_PER_IP = 20;              // nowych kodów na minutę z IP
const RTT_EVERY_MS = 3000;
const WINDOW_MS = 60 * 1000;
const JOIN_FAIL_LIMIT = 40;          // nieudanych prób dołączenia (bez tokenu) na minutę z IP
const JOIN_TOKEN_FAIL_LIMIT = 200;   // nieudanych wznowień z tokenem na minutę z IP (bezpiecznik)
const JOIN_NEW_LIMIT = 60;           // nowych uczestników na minutę z IP w jednej grze
const TOKEN_MAX = 200;
const OWN_TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/; // token wygenerowany przez klienta (PROTOKOL 10.4)
// fx, które widzą tylko prowadzący i tablet (dotyczą danych niewidocznych dla sali).
const FX_PRIVATE = { proposal: ['host', 'seat'], lifelineRequest: ['host', 'seat'] };

const MESSAGES = {
  BAD_REQUEST: 'Niepoprawne dane.',
  BAD_ROLE: 'Nieznana rola.',
  BAD_PIN: 'Nie ma trwającej gry o tym PIN-ie.',
  BAD_TOKEN: 'Nieprawidłowy lub nieaktualny token.',
  BAD_HOST_TOKEN: 'Nieprawidłowy lub nieaktualny link prowadzącego.',
  KICKED: 'Prowadzący usunął Cię z gry.',
  RATE_LIMIT: 'Za dużo prób dołączenia. Odczekaj minutę.',
  RATE_LIMIT_NEW: 'Za dużo nowych uczestników z tej sieci. Odczekaj chwilę.',
  RATE_LIMIT_PAIR: 'Za dużo nowych kodów parowania. Odczekaj minutę.',
  BUSY: 'Serwer jest zajęty – spróbuj za chwilę.',
  ALREADY_JOINED: 'To urządzenie już dołączyło do gry.',
  NOT_JOINED: 'Najpierw dołącz do gry.',
  NOT_ALLOWED: 'Ta akcja nie jest dostępna dla tego urządzenia.',
  GAME_ENDED: 'Gra została zakończona.',
  BAD_CODE: 'Nie ma takiego kodu parowania (albo wygasł).',
  BAD_DEVICE_ROLE: 'Można odłączyć tylko projektor albo tablet.',
  SERVER_ERROR: 'Błąd serwera.',
};

function fail(error, message) {
  return { ok: false, error, message: message || MESSAGES[error] || 'Błąd.' };
}
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(18).toString('base64url');
const validToken = (t) => (typeof t === 'string' && t.length >= 8 && t.length <= TOKEN_MAX && /^[A-Za-z0-9_-]+$/.test(t) ? t : null);
const room = (gameId) => `g:${gameId}`;

module.exports = function attachRealtime(io, ctx) {
  const { games, config } = ctx;
  if (!games) return;
  const now = ctx.clock ? () => ctx.clock.now() : () => Date.now();
  const maxPending = Number(config.pairMaxPending) > 0 ? Number(config.pairMaxPending) : PAIR_MAX_PENDING; // nadpisywane w testach

  const failLimiter = createLimiter({ limit: JOIN_FAIL_LIMIT, windowMs: WINDOW_MS });
  const tokenFailLimiter = createLimiter({ limit: JOIN_TOKEN_FAIL_LIMIT, windowMs: WINDOW_MS });
  const newLimiter = createLimiter({ limit: JOIN_NEW_LIMIT, windowMs: WINDOW_MS });
  const pairLimiter = createLimiter({ limit: PAIR_PER_IP, windowMs: WINDOW_MS });
  const blockedUntil = new Map();          // ip → do kiedy zablokowane
  const pending = new Map();               // pairCode → { code, role, tokenHash, token, socketId, expiresAt }
  const queued = new Map();                // gameId → [fx] (rozsyłane razem ze stanem)

  // ---------- Pomocnicze ----------
  const allSockets = () => io.of('/').sockets;
  function socketsIn(gameId) {
    const ids = io.of('/').adapter.rooms.get(room(gameId));
    if (!ids) return [];
    const out = [];
    for (const id of ids) { const s = allSockets().get(id); if (s) out.push(s); }
    return out;
  }

  function ipOf(socket) {
    if (config.trustProxy) {
      const xff = socket.handshake.headers['x-forwarded-for'];
      // Ostatni wpis dopisuje nasz reverse proxy (Caddy); wcześniejsze może podrobić klient.
      if (xff) { const parts = String(xff).split(',').map((x) => x.trim()).filter(Boolean); if (parts.length) return parts[parts.length - 1]; }
    }
    return socket.handshake.address || 'unknown';
  }

  function stateFor(entry, b) {
    return filterState(entry.game.state, { role: b.role, playerId: b.playerId || null, now: now() });
  }

  function sendState(socket, entry) {
    const b = socket.data.b;
    if (!b || !entry) return;
    try { socket.emit('state', stateFor(entry, b)); } catch (e) { console.error('Błąd filtra stanu', e); }
  }

  function flush(entry) {
    const list = queued.get(entry.id) || [];
    queued.delete(entry.id);
    const sockets = socketsIn(entry.id);
    for (const s of sockets) sendState(s, entry);
    for (const fx of list) {
      const roles = FX_PRIVATE[fx.type];
      for (const s of sockets) {
        const b = s.data.b;
        if (!b) continue;
        if (roles && !roles.includes(b.role)) continue;
        s.emit('fx', fx);
      }
    }
  }

  function queue(entry, fx) {
    let list = queued.get(entry.id);
    if (!list) {
      list = [];
      queued.set(entry.id, list);
      setImmediate(() => { const e = games.byId(entry.id); if (e) flush(e); else queued.delete(entry.id); });
    }
    if (fx) list.push(fx);
  }

  // Odłącza gniazdo od gry (bez rozłączania). Aktualizuje status połączenia.
  function unbind(socket) {
    const b = socket.data.b;
    if (!b) return;
    socket.data.b = null;
    socket.leave(room(b.gameId));
    if (b.role === 'play') stopRtt(socket);
    const entry = games.byId(b.gameId);
    if (!entry) return;
    if (b.role === 'play' && !socketsIn(b.gameId).some((s) => s.data.b && s.data.b.playerId === b.playerId)) {
      entry.game.setPlayerConnected(b.playerId, false);
    }
    if ((b.role === 'screen' || b.role === 'seat') && !socketsIn(b.gameId).some((s) => s.data.b && s.data.b.role === b.role)) {
      entry.game.setDeviceConnected(b.role, false);
    }
  }

  function bind(socket, entry, b) {
    unbind(socket);
    clearPending(socket);
    socket.data.b = { gameId: entry.id, ...b };
    socket.join(room(entry.id));
    if (b.role === 'play') { entry.game.setPlayerConnected(b.playerId, true); startRtt(socket); }
    if (b.role === 'screen' || b.role === 'seat') entry.game.setDeviceConnected(b.role, true);
    sendState(socket, entry);
  }

  function kickSocket(socket, message) {
    unbind(socket);
    socket.emit('kicked', { message });
  }

  // Limiter z blokadą: po przekroczeniu IP jest zablokowane na minutę.
  function blocked(ip) {
    const until = blockedUntil.get(ip);
    return !!until && until > now();
  }
  function countFailure(limiter, ip) {
    if (limiter.take(ip)) return true;
    blockedUntil.set(ip, now() + WINDOW_MS);
    return false;
  }

  // ---------- RTT do telefonów ----------
  function pingRtt(socket) {
    const b = socket.data.b;
    if (!b || b.role !== 'play' || !socket.connected) return;
    const t = Date.now();
    socket.timeout(RTT_EVERY_MS).emit('rtt:ping', { t }, (err) => {
      if (err) return;
      const cur = socket.data.b;
      if (!cur || cur.playerId !== b.playerId) return;
      const entry = games.byId(cur.gameId);
      if (entry) entry.game.addRtt(cur.playerId, Date.now() - t);
    });
  }
  function startRtt(socket) {
    stopRtt(socket);
    pingRtt(socket);
    socket.data.rttWarm = [setTimeout(() => pingRtt(socket), 500), setTimeout(() => pingRtt(socket), 1200)];
    socket.data.rttTimer = setInterval(() => pingRtt(socket), RTT_EVERY_MS);
    socket.data.rttTimer.unref();
  }
  function stopRtt(socket) {
    if (socket.data.rttTimer) clearInterval(socket.data.rttTimer);
    for (const t of socket.data.rttWarm || []) clearTimeout(t);
    socket.data.rttTimer = null;
    socket.data.rttWarm = null;
  }

  // ---------- Parowanie ----------
  function newPairCode() {
    for (;;) {
      let c = '';
      for (let i = 0; i < 6; i++) c += PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)];
      if (!pending.has(c)) return c;
    }
  }
  // Jeden oczekujący kod na gniazdo – usuwany przy rozłączeniu, sparowaniu i zmianie roli.
  function clearPending(socket) {
    const code = socket.data.pendingCode;
    if (code) {
      const p = pending.get(code);
      if (p && p.socketId === socket.id) pending.delete(code);
    }
    socket.data.pendingCode = null;
  }
  function sweep() {
    const t = now();
    for (const [code, p] of pending) if (p.expiresAt <= t) pending.delete(code);
    for (const [ip, until] of blockedUntil) if (until <= t) blockedUntil.delete(ip);
    failLimiter.sweep();
    tokenFailLimiter.sweep();
    newLimiter.sweep();
    pairLimiter.sweep();
  }
  const sweepTimer = setInterval(sweep, 60 * 1000);
  sweepTimer.unref();

  // ---------- Dołączanie ----------
  function joinHost(socket, p) {
    const entry = games.byHostToken(typeof p.hostToken === 'string' && p.hostToken.length <= TOKEN_MAX ? p.hostToken : '');
    if (!entry) return fail('BAD_TOKEN', MESSAGES.BAD_HOST_TOKEN);
    bind(socket, entry, { role: 'host', hostTokenHash: entry.hostTokenHash });
    return { ok: true, gameId: entry.id };
  }

  function joinDevice(socket, role, p) {
    const token = validToken(p.token);
    if (token) {
      const hash = sha256(token);
      const found = games.findDevice(hash);
      if (found && found.role === role) {
        bind(socket, found.entry, { role, tokenHash: hash });
        return { ok: true, token, gameId: found.entry.id };
      }
    }
    // To samo gniazdo, ta sama rola – ten sam kod.
    const mine = socket.data.pendingCode ? pending.get(socket.data.pendingCode) : null;
    if (mine && mine.role === role && mine.socketId === socket.id && mine.expiresAt > now()) return showPairing(socket, mine);
    // Nowe (albo nieznane) urządzenie – nowy token i kod parowania.
    // Najpierw limity – odmowa nie kasuje dotychczasowego kodu gniazda.
    const ownPending = mine && mine.socketId === socket.id ? 1 : 0;
    if (pending.size - ownPending >= maxPending) return fail('BUSY');
    if (!pairLimiter.take(ipOf(socket))) return fail('RATE_LIMIT', MESSAGES.RATE_LIMIT_PAIR);
    unbind(socket);
    clearPending(socket);
    const t = newToken();
    const pend = { code: newPairCode(), role, token: t, tokenHash: sha256(t), socketId: socket.id, expiresAt: now() + PAIR_TTL_MS };
    pending.set(pend.code, pend);
    socket.data.pendingCode = pend.code;
    return showPairing(socket, pend);
  }

  function showPairing(socket, pend) {
    socket.emit('state', pairingState(pend.role, pend.code, now()));
    return { ok: true, token: pend.token, pairCode: pend.code };
  }

  function joinPlay(socket, p) {
    const ip = ipOf(socket);
    if (blocked(ip)) return fail('RATE_LIMIT');
    const token = validToken(p.token);
    // Nieudane wznowienia z tokenem (np. stary PIN w telefonie) mają osobny, wysoki limit.
    const failed = (r) => (countFailure(token ? tokenFailLimiter : failLimiter, ip) ? r : fail('RATE_LIMIT'));
    const pin = typeof p.pin === 'string' || typeof p.pin === 'number' ? String(p.pin).trim() : '';
    if (!/^\d{6}$/.test(pin)) return failed(fail('BAD_PIN'));
    const entry = games.byPin(pin);
    if (!entry) return failed(fail('BAD_PIN'));
    const game = entry.game;
    const hash = token ? sha256(token) : null;

    // Jedno gniazdo = najwyżej jeden uczestnik w grze.
    const cur = socket.data.b;
    if (cur && cur.role === 'play' && cur.gameId === entry.id && game.playerById(cur.playerId)) {
      if (!token || hash === cur.tokenHash) {
        sendState(socket, entry);
        return { ok: true, token: cur.token, playerId: cur.playerId, gameId: entry.id };
      }
      if (!game.playerByTokenHash(hash)) return fail('ALREADY_JOINED');
    }

    if (token) {
      const player = game.playerByTokenHash(hash);
      if (player) {
        bind(socket, entry, { role: 'play', playerId: player.id, tokenHash: hash, token });
        return { ok: true, token, playerId: player.id, gameId: entry.id };
      }
      if (game.isKickedToken(hash)) return failed(fail('BAD_TOKEN', MESSAGES.KICKED));
      // Nieznany token bez imienia – nie ma do czego wrócić.
      if (p.name == null || p.name === '') return failed(fail('BAD_TOKEN'));
    }
    if (typeof p.name !== 'string' || p.name.length > 100) return fail('BAD_NAME', 'Imię musi mieć od 1 do 20 znaków.');
    if (!newLimiter.take(`${ip}|${entry.id}`)) return fail('RATE_LIMIT', MESSAGES.RATE_LIMIT_NEW);
    // Własny token klienta (idempotencja przy słabym zasięgu) albo nowy z serwera.
    const t = token && OWN_TOKEN_RE.test(token) ? token : newToken();
    const th = sha256(t);
    const r = game.addPlayer(p.name, th);
    // Odrzucone imię / zablokowane dołączanie nie zużywa limitu nowych uczestników.
    if (!r.ok) { newLimiter.untake(`${ip}|${entry.id}`); return r; }
    bind(socket, entry, { role: 'play', playerId: r.player.id, tokenHash: th, token: t });
    return { ok: true, token: t, playerId: r.player.id, gameId: entry.id };
  }

  function onJoin(socket, p) {
    if (!p) return fail('BAD_REQUEST');
    switch (p.role) {
      case 'host': return joinHost(socket, p);
      case 'screen':
      case 'seat': return joinDevice(socket, p.role, p);
      case 'play': return joinPlay(socket, p);
      default: return fail('BAD_ROLE');
    }
  }

  // ---------- Akcje ----------
  function boundEntry(socket, role) {
    const b = socket.data.b;
    if (!b) return { err: fail('NOT_JOINED') };
    if (role && b.role !== role) return { err: fail('NOT_ALLOWED') };
    const entry = games.byId(b.gameId);
    if (!entry) return { err: fail('GAME_ENDED') };
    if (b.role === 'host' && b.hostTokenHash !== entry.hostTokenHash) { unbind(socket); return { err: fail('BAD_TOKEN', MESSAGES.BAD_HOST_TOKEN) }; }
    return { b, entry };
  }

  function doPair(entry, p) {
    const code = typeof p.code === 'string' ? p.code.toUpperCase().replace(/[\s-]/g, '') : '';
    const pend = /^[A-Z0-9]{6}$/.test(code) ? pending.get(code) : null;
    if (!pend || pend.expiresAt <= now()) { if (pend) pending.delete(code); return fail('BAD_CODE'); }
    if (entry.game.phase === 'ENDED') return fail('GAME_ENDED');
    pending.delete(code);
    const role = pend.role;
    // Nowe urządzenie tej roli zastępuje stare.
    for (const s of socketsIn(entry.id)) {
      const b = s.data.b;
      if (b && b.role === role && b.tokenHash !== pend.tokenHash) kickSocket(s, 'To urządzenie zostało zastąpione innym.');
    }
    entry.game.setDevice(role, pend.tokenHash);
    const s = allSockets().get(pend.socketId);
    if (s && s.data.pendingCode === code) bind(s, entry, { role, tokenHash: pend.tokenHash });
    return { ok: true, role };
  }

  function doUnpair(entry, p) {
    if (p.role !== 'screen' && p.role !== 'seat') return fail('BAD_DEVICE_ROLE');
    for (const s of socketsIn(entry.id)) {
      const b = s.data.b;
      if (b && b.role === p.role) kickSocket(s, 'Prowadzący odłączył to urządzenie.');
    }
    entry.game.setDevice(p.role, null);
    return { ok: true };
  }

  function onHostAction(socket, p) {
    if (!p || typeof p.type !== 'string' || p.type.length > 32) return fail('BAD_REQUEST');
    const { err, entry } = boundEntry(socket, 'host');
    if (err) return err;
    if (p.type === 'pair') return doPair(entry, p);
    if (p.type === 'unpair') return doUnpair(entry, p);
    if (p.type === 'listSets') return { ok: true, sets: games.setsFor(entry.id) };
    if (p.type === 'changeSet') {
      try {
        const r = games.changeSet(entry.id, p.setId);
        return { ok: true, setName: r.setName };
      } catch (e) {
        if (e && e.code) return fail(e.code, e.message);
        throw e;
      }
    }
    const r = entry.game.host(p);
    if (r.ok && p.type === 'kick' && r.kickedPlayerId) {
      for (const s of socketsIn(entry.id)) {
        if (s.data.b && s.data.b.playerId === r.kickedPlayerId) kickSocket(s, MESSAGES.KICKED);
      }
      return { ok: true };
    }
    return r;
  }

  function onSeat(kind) {
    return (socket, p) => {
      if (!p) return fail('BAD_REQUEST');
      const { err, entry } = boundEntry(socket, 'seat');
      if (err) return err;
      if (kind === 'propose') return entry.game.seatPropose(p.letter);
      if (typeof p.type !== 'string') return fail('BAD_REQUEST');
      return entry.game.seatLifeline(p.type);
    };
  }

  function onPlay(kind) {
    return (socket, p) => {
      const receivedAt = now();
      if (!p) return fail('BAD_REQUEST');
      const { err, b, entry } = boundEntry(socket, 'play');
      if (err) return err;
      if (kind === 'fff') {
        if (!(typeof p.answer === 'string' || (Array.isArray(p.answer) && p.answer.length <= 4))) return fail('BAD_ANSWER', 'Niepoprawna odpowiedź.');
        return entry.game.playFff(b.playerId, p.answer, receivedAt);
      }
      if (kind === 'vote') return entry.game.playVote(b.playerId, p.letter);
      if (kind === 'tip') return entry.game.playTip(b.playerId, p.letter);
      return entry.game.playPhone(b.playerId, p.letter, p.confidence);
    };
  }

  // Opakowanie: zawsze ack w formacie { ok, ... }, wyjątki → SERVER_ERROR.
  function handler(socket, fn) {
    return (payload, ack) => {
      let cb = ack;
      let data = payload;
      if (typeof payload === 'function') { cb = payload; data = undefined; }
      if (typeof cb !== 'function') cb = () => {};
      let res;
      try {
        res = fn(socket, isObj(data) ? data : null);
      } catch (e) {
        console.error('Błąd obsługi zdarzenia', e);
        res = fail('SERVER_ERROR');
      }
      cb(res && typeof res === 'object' ? res : { ok: true });
    };
  }

  // ---------- Zdarzenia menedżera ----------
  games.events.on('change', (entry) => queue(entry));
  games.events.on('fx', (entry, fx) => queue(entry, fx));
  games.events.on('ended', (entry) => {
    // Ostatni stan (ENDED) od razu, potem odpinamy wszystkich.
    flush(entry);
    for (const s of socketsIn(entry.id)) {
      stopRtt(s);
      s.data.b = null;
      s.leave(room(entry.id));
    }
  });
  games.events.on('hostToken', (entry) => {
    for (const s of socketsIn(entry.id)) {
      if (s.data.b && s.data.b.role === 'host') kickSocket(s, 'Link prowadzącego został zmieniony – użyj nowego.');
    }
  });

  // ---------- Połączenia ----------
  io.on('connection', (socket) => {
    socket.data.b = null;
    socket.data.pendingCode = null;

    socket.on('join', handler(socket, onJoin));
    socket.on('time:ping', handler(socket, (s, p) => ({ ok: true, t: p && typeof p.t === 'number' ? p.t : null, server: now() })));
    socket.on('host:action', handler(socket, onHostAction));
    socket.on('seat:propose', handler(socket, onSeat('propose')));
    socket.on('seat:lifeline', handler(socket, onSeat('lifeline')));
    socket.on('play:fff', handler(socket, onPlay('fff')));
    socket.on('play:vote', handler(socket, onPlay('vote')));
    socket.on('play:tip', handler(socket, onPlay('tip')));
    socket.on('play:phone', handler(socket, onPlay('phone')));
    socket.on('disconnect', () => { stopRtt(socket); unbind(socket); clearPending(socket); });
  });

  games.events.on('shutdown', () => { clearInterval(sweepTimer); });

  // Do testów: liczba oczekujących kodów parowania.
  return { pendingCount: () => pending.size };
};
