'use strict';
// Socket.IO (docs/PROTOKOL.md, rozdz. 4): dołączanie, parowanie, akcje, rozsyłanie stanu.
// Każde gniazdo dostaje własny, przefiltrowany stan (filter.js) po każdej zmianie gry.
const crypto = require('node:crypto');
const { createLimiter } = require('./ratelimit');
const { filterState, pairingState } = require('./filter');

const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIR_TTL_MS = 30 * 60 * 1000;
const RTT_EVERY_MS = 3000;
const JOIN_LIMIT = 10;          // nieudanych prób dołączenia na minutę z jednego IP
const JOIN_WINDOW_MS = 60 * 1000;
const TOKEN_MAX = 200;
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

  const joinLimiter = createLimiter({ limit: JOIN_LIMIT, windowMs: JOIN_WINDOW_MS });
  const blockedUntil = new Map();          // ip → do kiedy zablokowane
  const pending = new Map();               // pairCode → { code, role, tokenHash, expiresAt }
  const pendingByToken = new Map();        // tokenHash → pairCode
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
    if (b) {
      socket.data.b = null;
      socket.leave(room(b.gameId));
      if (b.role === 'play') stopRtt(socket);
      const entry = games.byId(b.gameId);
      if (entry) {
        if (b.role === 'play' && !socketsIn(b.gameId).some((s) => s.data.b && s.data.b.playerId === b.playerId)) {
          entry.game.setPlayerConnected(b.playerId, false);
        }
        if ((b.role === 'screen' || b.role === 'seat') && !socketsIn(b.gameId).some((s) => s.data.b && s.data.b.role === b.role)) {
          entry.game.setDeviceConnected(b.role, false);
        }
      }
    }
    socket.data.pending = null;
  }

  function bind(socket, entry, b) {
    unbind(socket);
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
  function dropPending(code) {
    const p = pending.get(code);
    if (!p) return;
    pending.delete(code);
    if (pendingByToken.get(p.tokenHash) === code) pendingByToken.delete(p.tokenHash);
  }
  function sweep() {
    const t = now();
    for (const [code, p] of pending) if (p.expiresAt <= t) dropPending(code);
    for (const [ip, until] of blockedUntil) if (until <= t) blockedUntil.delete(ip);
    joinLimiter.sweep();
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
      const code = pendingByToken.get(hash);
      const pend = code ? pending.get(code) : null;
      if (pend && pend.role === role && pend.expiresAt > now()) return showPairing(socket, pend, token);
      if (pend) dropPending(code);
    }
    // Nowe (albo nieznane) urządzenie – nowy token i kod parowania.
    const t = newToken();
    const pend = { code: newPairCode(), role, tokenHash: sha256(t), expiresAt: now() + PAIR_TTL_MS };
    pending.set(pend.code, pend);
    pendingByToken.set(pend.tokenHash, pend.code);
    return showPairing(socket, pend, t);
  }

  function showPairing(socket, pend, token) {
    unbind(socket);
    socket.data.pending = { role: pend.role, tokenHash: pend.tokenHash };
    socket.emit('state', pairingState(pend.role, pend.code, now()));
    return { ok: true, token, pairCode: pend.code };
  }

  function joinPlay(socket, p) {
    const ip = ipOf(socket);
    const until = blockedUntil.get(ip);
    if (until && until > now()) return fail('RATE_LIMIT');
    // Liczymy tylko nieudane próby – cała klasa może wchodzić zza jednego adresu IP szkoły.
    const failed = (r) => {
      if (!joinLimiter.take(ip)) { blockedUntil.set(ip, now() + JOIN_WINDOW_MS); return fail('RATE_LIMIT'); }
      return r;
    };
    const pin = typeof p.pin === 'string' || typeof p.pin === 'number' ? String(p.pin).trim() : '';
    if (!/^\d{6}$/.test(pin)) return failed(fail('BAD_PIN'));
    const entry = games.byPin(pin);
    if (!entry) return failed(fail('BAD_PIN'));
    const game = entry.game;

    const token = validToken(p.token);
    if (token) {
      const hash = sha256(token);
      const player = game.playerByTokenHash(hash);
      if (player) {
        bind(socket, entry, { role: 'play', playerId: player.id, tokenHash: hash });
        return { ok: true, token, playerId: player.id, gameId: entry.id };
      }
      if (game.isKickedToken(hash)) return failed(fail('BAD_TOKEN', MESSAGES.KICKED));
      // Token z innej gry – dołączamy jako nowy uczestnik, jeśli jest imię.
      if (p.name == null || p.name === '') return failed(fail('BAD_TOKEN'));
    }
    if (typeof p.name !== 'string' || p.name.length > 100) return fail('BAD_NAME', 'Imię musi mieć od 1 do 20 znaków.');
    const t = newToken();
    const hash = sha256(t);
    const r = game.addPlayer(p.name, hash);
    if (!r.ok) return r;
    bind(socket, entry, { role: 'play', playerId: r.player.id, tokenHash: hash });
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
    if (!pend || pend.expiresAt <= now()) { if (pend) dropPending(code); return fail('BAD_CODE'); }
    if (entry.game.phase === 'ENDED') return fail('GAME_ENDED');
    dropPending(code);
    const role = pend.role;
    // Nowe urządzenie tej roli zastępuje stare.
    for (const s of socketsIn(entry.id)) {
      const b = s.data.b;
      if (b && b.role === role && b.tokenHash !== pend.tokenHash) kickSocket(s, 'To urządzenie zostało zastąpione innym.');
    }
    entry.game.setDevice(role, pend.tokenHash);
    for (const s of allSockets().values()) {
      if (s.data.pending && s.data.pending.tokenHash === pend.tokenHash) bind(s, entry, { role, tokenHash: pend.tokenHash });
    }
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
    socket.data.pending = null;

    socket.on('join', handler(socket, onJoin));
    socket.on('time:ping', handler(socket, (s, p) => ({ ok: true, t: p && typeof p.t === 'number' ? p.t : null, server: now() })));
    socket.on('host:action', handler(socket, onHostAction));
    socket.on('seat:propose', handler(socket, onSeat('propose')));
    socket.on('seat:lifeline', handler(socket, onSeat('lifeline')));
    socket.on('play:fff', handler(socket, onPlay('fff')));
    socket.on('play:vote', handler(socket, onPlay('vote')));
    socket.on('play:phone', handler(socket, onPlay('phone')));
    socket.on('disconnect', () => { stopRtt(socket); unbind(socket); });
  });

  games.events.on('shutdown', () => { clearInterval(sweepTimer); });
};
