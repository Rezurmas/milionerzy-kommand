'use strict';
// Konta organizatorów i sesje: hasła przez scrypt, losowy token sesji w ciasteczku `sid`
// (w bazie tylko jego hash – robi to db.sessions).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const setformat = require('./setformat');

const COOKIE = 'sid';
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const LOGIN_RE = /^[A-Za-z0-9._@-]{3,40}$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 200;

function scryptAsync(password, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, { ...opts, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

// Format: scrypt$N$r$p$salt(base64)$hash(base64)
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const { N, r, p, keylen } = SCRYPT;
  const key = await scryptAsync(String(password), salt, keylen, { N, r, p });
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const n = Number(N); const rr = Number(r); const pp = Number(p);
  if (!expected.length || !Number.isInteger(n) || n > 1 << 20 || !Number.isInteger(rr) || !Number.isInteger(pp)) return false;
  try {
    const key = await scryptAsync(String(password), Buffer.from(saltB64, 'base64'), expected.length, { N: n, r: rr, p: pp });
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// Hash do porównania, gdy konta nie ma (żeby czas odpowiedzi nie zdradzał istnienia loginu).
let dummyHash = null;
async function dummyVerify(password) {
  if (!dummyHash) dummyHash = await hashPassword('brak-konta-' + crypto.randomBytes(8).toString('hex'));
  await verifyPassword(password, dummyHash);
  return false;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    if (!k || Object.prototype.hasOwnProperty.call(out, k)) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function cookieString(config, value, maxAgeSec, req) {
  const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (maxAgeSec <= 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  // Secure tylko przy połączeniu HTTPS – inaczej (np. gra w sieci lokalnej po http://)
  // przeglądarka odrzuciłaby ciasteczko i logowanie by nie działało.
  if (config.secureCookies && (!req || req.secure)) parts.push('Secure');
  return parts.join('; ');
}

function sessionTtlMs(config) {
  const days = Number(config.sessionDays) > 0 ? Number(config.sessionDays) : 14;
  return days * 24 * 3600 * 1000;
}

// Tworzy sesję i ustawia ciasteczko.
function startSession(ctx, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const ttl = sessionTtlMs(ctx.config);
  ctx.db.sessions.purge();
  ctx.db.sessions.create(userId, token, ttl);
  res.append('Set-Cookie', cookieString(ctx.config, token, Math.floor(ttl / 1000), res.req));
  return token;
}

function endSession(ctx, req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) ctx.db.sessions.destroy(token);
  res.append('Set-Cookie', cookieString(ctx.config, '', 0, res.req));
}

// Middleware: ustawia req.user = { id, login } gdy sesja ważna.
function attachUser(ctx) {
  return function (req, res, next) {
    req.user = null;
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token && token.length <= 200) {
      const s = ctx.db.sessions.get(token);
      if (s) req.user = { id: s.userId, login: s.login };
    }
    next();
  };
}

// Middleware: wymaga zalogowanego organizatora (po attachUser).
function requireUser(req, res, next) {
  if (req.user) return next();
  res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: 'Zaloguj się, aby kontynuować.' });
}

// Login + hasło → { id, login } albo null.
async function authenticate(ctx, login, password) {
  if (typeof login !== 'string' || typeof password !== 'string' || password.length > PASSWORD_MAX) return null;
  const user = ctx.db.users.byLogin(login.trim());
  if (!user) return dummyVerify(password).then(() => null);
  const ok = await verifyPassword(password, user.password_hash);
  return ok ? { id: user.id, login: user.login } : null;
}

function checkCredentials(login, password) {
  if (!LOGIN_RE.test(String(login || ''))) return 'Login: 3–40 znaków (litery, cyfry, . _ @ -).';
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `Hasło musi mieć co najmniej ${PASSWORD_MIN} znaków.`;
  if (password.length > PASSWORD_MAX) return `Hasło może mieć najwyżej ${PASSWORD_MAX} znaków.`;
  return null;
}

// Przykładowy zestaw dla nowego konta.
function sampleSet(config) {
  const file = path.join((config && config.root) || path.resolve(__dirname, '..'), 'data', 'sets', 'przyklad.json');
  try {
    const res = setformat.validateSet(JSON.parse(fs.readFileSync(file, 'utf8')), { defaultName: 'Przykładowy zestaw' });
    return res.ok ? res.data : null;
  } catch {
    return null;
  }
}

// Zakłada konto (rzuca Error z .code = 'BAD_INPUT' | 'LOGIN_TAKEN'); nowe konto dostaje przykładowy zestaw.
async function createUser(ctx, login, password) {
  const problem = checkCredentials(login, password);
  if (problem) throw Object.assign(new Error(problem), { code: 'BAD_INPUT' });
  if (ctx.db.users.byLogin(login)) throw Object.assign(new Error('Taki login już istnieje.'), { code: 'LOGIN_TAKEN' });
  const hash = await hashPassword(password);
  const id = ctx.db.users.create(login, hash);
  const sample = sampleSet(ctx.config);
  if (sample) ctx.db.sets.create(id, sample.name, sample);
  return id;
}

async function setPassword(ctx, userId, password) {
  const problem = checkCredentials('xxx', password);
  if (problem) throw Object.assign(new Error(problem), { code: 'BAD_INPUT' });
  ctx.db.users.setPassword(userId, await hashPassword(password));
  // stare sesje przestają działać
  ctx.db.raw.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

// Konto z ADMIN_LOGIN / ADMIN_PASSWORD, jeśli jeszcze go nie ma.
async function ensureAdmin(ctx) {
  const { adminLogin, adminPassword } = ctx.config;
  if (!adminLogin || !adminPassword) return null;
  const existing = ctx.db.users.byLogin(adminLogin);
  if (existing) {
    // Konto już jest – ADMIN_PASSWORD go nie zmienia. Ostrzegamy, gdy hasła się różnią.
    if (!(await verifyPassword(adminPassword, existing.password_hash))) {
      console.warn(`\nUWAGA: konto „${adminLogin}” już istnieje i ma INNE hasło niż ADMIN_PASSWORD (zmienna nie zmienia hasła istniejącego konta).`);
      console.warn(`Zmiana hasła: node --experimental-sqlite --disable-warning=ExperimentalWarning scripts/create-admin.js ${adminLogin} <nowe-hasło>\n`);
    } else {
      console.log(`Konto organizatora „${adminLogin}” gotowe.`);
    }
    return null;
  }
  try {
    const id = await createUser(ctx, adminLogin, adminPassword);
    console.log(`Założono konto organizatora „${adminLogin}”.`);
    return id;
  } catch (e) {
    console.error(`Nie udało się założyć konta z ADMIN_LOGIN: ${e.message}`);
    return null;
  }
}

module.exports = {
  COOKIE,
  hashPassword, verifyPassword, parseCookies,
  startSession, endSession, attachUser, requireUser, authenticate,
  checkCredentials, createUser, setPassword, ensureAdmin, sampleSet,
};
