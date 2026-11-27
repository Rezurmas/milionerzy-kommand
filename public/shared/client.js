/* Droga do Miliona – wspólny klient (docs/PROTOKOL.md, rozdz. 7).
   Wymaga /socket.io/socket.io.js załadowanego wcześniej. */
(function () {
  'use strict';

  // ---------- localStorage z zabezpieczeniem (tryb prywatny, blokady) ----------
  const store = {
    get(key) {
      try { const v = window.localStorage.getItem('milion:' + key); return v == null ? null : JSON.parse(v); } catch (e) { return null; }
    },
    set(key, value) {
      try { window.localStorage.setItem('milion:' + key, JSON.stringify(value)); } catch (e) { /* brak pamięci – trudno */ }
    },
    del(key) {
      try { window.localStorage.removeItem('milion:' + key); } catch (e) { /* nic */ }
    },
  };

  // ---------- Czas serwera ----------
  // offset = czas serwera − czas lokalny; mediana z ostatnich próbek o najmniejszym RTT.
  const samples = [];
  let offset = 0;
  function addSample(t0, server, t1) {
    const rtt = t1 - t0;
    samples.push({ rtt, off: server - (t0 + rtt / 2) });
    if (samples.length > 5) samples.shift();
    const sorted = samples.slice().sort((a, b) => a.off - b.off);
    offset = sorted[Math.floor(sorted.length / 2)].off;
  }
  function now() { return Date.now() + offset; }

  // ---------- Formatowanie ----------
  const fmt = {
    money(amount, currency) {
      const n = Math.round(Number(amount) || 0);
      const s = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
      return currency ? s + ' ' + currency : s;
    },
    // pozostały czas w sekundach (zaokrąglony w górę, nie mniej niż 0)
    secondsLeft(deadline) {
      if (!deadline) return 0;
      return Math.max(0, Math.ceil((deadline - now()) / 1000));
    },
    clock(seconds) {
      const s = Math.max(0, Math.floor(seconds));
      return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    },
  };

  function qs(name) {
    try { return new URLSearchParams(window.location.search).get(name); } catch (e) { return null; }
  }

  // ---------- Połączenie ----------
  function connect(opts) {
    const role = opts.role;
    const tokenKey = 'token:' + role;
    const noop = function () {};
    const onState = opts.onState || noop;
    const onFx = opts.onFx || noop;
    const onStatus = opts.onStatus || noop;
    const onJoin = opts.onJoin || noop;
    const onKicked = opts.onKicked || noop;

    // eslint-disable-next-line no-undef
    const socket = io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 4000 });
    let lastState = null;
    let syncTimer = null;

    function emit(event, payload) {
      return new Promise(function (resolve) {
        if (!socket.connected) { resolve({ ok: false, error: 'OFFLINE', message: 'Brak połączenia z serwerem.' }); return; }
        socket.timeout(8000).emit(event, payload || {}, function (err, res) {
          if (err) resolve({ ok: false, error: 'TIMEOUT', message: 'Serwer nie odpowiada.' });
          else resolve(res || { ok: false, error: 'NO_RESPONSE', message: 'Brak odpowiedzi.' });
        });
      });
    }

    function syncTime() {
      const t0 = Date.now();
      socket.timeout(5000).emit('time:ping', { t: t0 }, function (err, res) {
        if (err || !res || typeof res.server !== 'number') return;
        addSample(t0, res.server, Date.now());
      });
    }

    function join() {
      const payload = Object.assign({}, typeof opts.joinPayload === 'function' ? opts.joinPayload() : (opts.joinPayload || {}));
      payload.role = role;
      const saved = store.get(tokenKey);
      if (saved && !payload.token) payload.token = saved;
      return emit('join', payload).then(function (ack) {
        if (ack && ack.ok && ack.token) store.set(tokenKey, ack.token);
        if (ack && !ack.ok && (ack.error === 'BAD_TOKEN' || ack.error === 'GAME_ENDED')) store.del(tokenKey);
        onJoin(ack);
        return ack;
      });
    }

    socket.on('connect', function () {
      onStatus('online');
      syncTime();
      setTimeout(syncTime, 400);
      setTimeout(syncTime, 1200);
      clearInterval(syncTimer);
      syncTimer = setInterval(syncTime, 10000);
      if (opts.autoJoin !== false) join();
    });
    socket.on('disconnect', function () { onStatus('offline'); clearInterval(syncTimer); });
    socket.io.on('reconnect_attempt', function () { onStatus('connecting'); });

    socket.on('state', function (state) {
      if (state && typeof state.serverNow === 'number' && samples.length === 0) {
        offset = state.serverNow - Date.now();
      }
      lastState = state;
      onState(state);
    });
    socket.on('fx', function (fx) { onFx(fx); });
    socket.on('kicked', function (msg) {
      store.del(tokenKey);
      onKicked(msg || {});
    });
    // Pomiar RTT zlecany przez serwer – odpowiadamy od razu.
    socket.on('rtt:ping', function (data, ack) { if (typeof ack === 'function') ack({ t: data && data.t }); });

    onStatus('connecting');

    return {
      socket: socket,
      emit: emit,
      action: function (type, data) { return emit('host:action', Object.assign({ type: type }, data || {})); },
      rejoin: join,
      forgetToken: function () { store.del(tokenKey); },
      get state() { return lastState; },
    };
  }

  window.Milion = { connect: connect, now: now, store: store, fmt: fmt, qs: qs };
})();
