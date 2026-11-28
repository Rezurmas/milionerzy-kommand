/* Droga do Miliona – wspólny klient (docs/techniczne/PROTOKOL.md, rozdz. 7).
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
  // Liczymy na zegarze monotonicznym (performance.now): zmiana zegara urządzenia nie psuje liczników.
  // offset = czas serwera − performance.now(); bierzemy próbkę z najmniejszym RTT spośród ostatnich 5.
  const perf = (window.performance && typeof window.performance.now === 'function') ? window.performance : { now: function () { return Date.now(); } };
  const samples = [];
  let offset = Date.now() - perf.now();
  function addSample(t0, server, t1) {
    const rtt = t1 - t0;
    samples.push({ rtt: rtt, off: server - (t0 + rtt / 2) });
    if (samples.length > 5) samples.shift();
    let best = samples[0];
    for (let i = 1; i < samples.length; i++) if (samples[i].rtt < best.rtt) best = samples[i];
    offset = best.off;
  }
  function now() { return perf.now() + offset; }

  // Losowy token (base64url, 22 znaki) – telefon wysyła go już przy pierwszym dołączeniu,
  // żeby ponowiony join przy słabym zasięgu nie tworzył drugiego uczestnika.
  function randomToken() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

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
    let pingFails = 0;
    let weak = false;
    let pendingToken = null; // token play wygenerowany, ale jeszcze niepotwierdzony przez serwer

    function emit(event, payload) {
      return new Promise(function (resolve) {
        if (!socket.connected) { resolve({ ok: false, error: 'OFFLINE', message: 'Brak połączenia z serwerem.' }); return; }
        socket.timeout(8000).emit(event, payload || {}, function (err, res) {
          if (err) resolve({ ok: false, error: 'TIMEOUT', message: 'Serwer nie odpowiada.' });
          else resolve(res || { ok: false, error: 'NO_RESPONSE', message: 'Brak odpowiedzi.' });
        });
      });
    }

    function setWeak(v) {
      if (weak === v) return;
      weak = v;
      if (socket.connected) onStatus(v ? 'weak' : 'online');
    }

    function syncTime() {
      if (!socket.connected) return;
      const t0 = perf.now();
      socket.timeout(4000).emit('time:ping', { t: Date.now() }, function (err, res) {
        if (err || !res || typeof res.server !== 'number') {
          pingFails++;
          if (pingFails >= 2) setWeak(true);
          return;
        }
        pingFails = 0;
        setWeak(false);
        addSample(t0, res.server, perf.now());
      });
    }

    function join() {
      const payload = Object.assign({}, typeof opts.joinPayload === 'function' ? opts.joinPayload() : (opts.joinPayload || {}));
      payload.role = role;
      const saved = store.get(tokenKey);
      if (saved && !payload.token) payload.token = saved;
      if (role === 'play' && !payload.token && payload.name) {
        if (!pendingToken) pendingToken = randomToken();
        payload.token = pendingToken;
      }
      return emit('join', payload).then(function (ack) {
        if (ack && ack.ok && ack.token) { store.set(tokenKey, ack.token); pendingToken = null; }
        if (ack && !ack.ok && ack.error !== 'TIMEOUT' && ack.error !== 'OFFLINE') pendingToken = null;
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
      pingFails = 0; weak = false;
      syncTimer = setInterval(syncTime, 5000);
      if (opts.autoJoin !== false) join();
    });
    socket.on('disconnect', function () { onStatus('offline'); clearInterval(syncTimer); });
    // Zdarzenia przeglądarki: utrata sieci widoczna od razu, powrót – natychmiastowa próba połączenia.
    window.addEventListener('offline', function () { onStatus('offline'); });
    window.addEventListener('online', function () {
      if (!socket.connected) { onStatus('connecting'); socket.connect(); }
      else { onStatus(weak ? 'weak' : 'online'); syncTime(); }
    });
    socket.io.on('reconnect_attempt', function () { onStatus('connecting'); });

    socket.on('state', function (state) {
      if (state && typeof state.serverNow === 'number' && samples.length === 0) {
        offset = state.serverNow - perf.now();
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
    // Gdy zakładka wraca na wierzch – od razu odśwież czas (telefony usypiają timery w tle).
    document.addEventListener('visibilitychange', function () { if (!document.hidden) syncTime(); });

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
