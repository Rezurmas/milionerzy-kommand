'use strict';
// Konfiguracja z zmiennych środowiskowych. Wartości domyślne pasują do uruchomienia lokalnego.
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function bool(v, def) {
  if (v === undefined || v === '') return def;
  return /^(1|true|yes|tak)$/i.test(String(v));
}

const port = Number(process.env.PORT || 3000);

const config = {
  root,
  port,
  host: process.env.HOST || '0.0.0.0',
  // Adres publiczny używany w QR i linkach (bez ukośnika na końcu).
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  dataDir: path.resolve(root, process.env.DATA_DIR || 'data'),
  dbFile: process.env.DB_FILE || '', // pusty = <dataDir>/app.db; ':memory:' w testach
  // Ufaj nagłówkom X-Forwarded-* tylko za reverse proxy (Caddy w compose.yml ustawia TRUST_PROXY=1).
  trustProxy: bool(process.env.TRUST_PROXY, false),
  // Ciasteczko Secure tylko przez HTTPS (wykrywane z PUBLIC_URL).
  secureCookies: bool(process.env.SECURE_COOKIES, /^https:/i.test(process.env.PUBLIC_URL || '')),
  adminLogin: process.env.ADMIN_LOGIN || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  sessionDays: Number(process.env.SESSION_DAYS || 14),
  gameIdleHours: Number(process.env.GAME_IDLE_HOURS || 12),
  publicDir: path.join(root, 'public'),
};

if (!config.dbFile) config.dbFile = path.join(config.dataDir, 'app.db');

module.exports = config;
