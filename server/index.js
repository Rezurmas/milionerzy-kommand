'use strict';
// Punkt wejścia: Express (strony + REST) i Socket.IO (gra na żywo) na jednym porcie.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { Server } = require('socket.io');

const defaultConfig = require('./config');
const dbModule = require('./db');

function optionalRequire(name) {
  try {
    return require(name);
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(name)) return null;
    throw e;
  }
}

// Tworzy serwer bez nasłuchiwania – używane przez testy i przez start().
function createServer(overrides = {}) {
  const config = { ...defaultConfig, ...overrides };
  const db = overrides.db || dbModule.open(config.dbFile);
  const ctx = { config, db, games: null };

  const app = express();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // Podstawowe nagłówki bezpieczeństwa.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  const server = http.createServer(app);
  const io = new Server(server, {
    serveClient: true,
    // Krótszy heartbeat: cicha utrata sieci wykrywana po ~10 s zamiast ~18 s.
    pingInterval: 5000,
    pingTimeout: 5000,
    maxHttpBufferSize: 1e6,
  });

  const gamesModule = optionalRequire('./games');
  ctx.games = gamesModule ? gamesModule.createManager(ctx) : null;

  app.get('/health', (req, res) => {
    res.json({ ok: true, games: ctx.games && ctx.games.count ? ctx.games.count() : 0 });
  });

  const api = optionalRequire('./api');
  if (api) api(app, ctx);

  const realtime = optionalRequire('./realtime');
  if (realtime) realtime(io, ctx);

  // Strony: /play, /screen, /seat, /host, /admin → public/<nazwa>/index.html
  const pub = config.publicDir;
  app.get('/', (req, res) => res.redirect(302, '/play' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '')));
  for (const page of ['play', 'screen', 'seat', 'host', 'admin']) {
    app.get(`/${page}`, (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(pub, page, 'index.html'));
    });
  }
  // Logo: /assets/logo → pierwszy istniejący z logo.png, logo.webp, logo.svg (własne logo = wrzucenie pliku).
  const LOGO_FILES = ['logo.png', 'logo.webp', 'logo.svg'];
  app.get('/assets/logo', (req, res) => {
    const name = LOGO_FILES.find((f) => fs.existsSync(path.join(pub, 'assets', f)));
    if (!name) return res.status(404).type('text/plain').send('Brak logo');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(pub, 'assets', name));
  });
  app.use(express.static(pub, { index: false, maxAge: '1h', setHeaders(res, file) {
    if (/\.(html|js|css)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
  } }));

  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Nie ma takiego adresu.' }));
  app.use((req, res) => res.status(404).type('text/plain').send('Nie znaleziono'));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return;
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ ok: false, error: 'TOO_LARGE', message: 'Za duży plik lub zapytanie (limit 2 MB).' });
    }
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    res.status(status).json({ ok: false, error: status === 400 ? 'BAD_REQUEST' : 'SERVER_ERROR', message: status === 400 ? 'Niepoprawne dane.' : 'Błąd serwera.' });
  });

  function close() {
    return new Promise((resolve) => {
      if (ctx.games && ctx.games.shutdown) ctx.games.shutdown();
      io.close();
      server.close(() => { if (!overrides.db) db.close(); resolve(); });
    });
  }

  return { app, server, io, ctx, close };
}

function start() {
  const s = createServer();
  const { config } = s.ctx;
  s.server.listen(config.port, config.host, () => {
    console.log(`Droga do Miliona działa: ${config.publicUrl}  (port ${config.port})`);
    console.log(`  organizator: ${config.publicUrl}/admin`);
    console.log(`  projektor:   ${config.publicUrl}/screen`);
    console.log(`  tablet:      ${config.publicUrl}/seat`);
    console.log(`  uczniowie:   ${config.publicUrl}/play`);
    if (/^https:/i.test(config.publicUrl) && !config.trustProxy) {
      console.warn('\nUWAGA: PUBLIC_URL zaczyna się od https://, ale gra sama działa na zwykłym http.');
      console.warn('W sieci lokalnej ustaw PUBLIC_URL=http://<IP>:' + config.port + ' – inaczej QR i linki nie zadziałają');
      console.warn('(przeglądarka pokaże błąd SSL). https:// tylko za serwerem z certyfikatem, np. Caddy z compose.yml.\n');
    }
  });
  const stop = () => { s.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return s;
}

if (require.main === module) start();

module.exports = { createServer, start };
