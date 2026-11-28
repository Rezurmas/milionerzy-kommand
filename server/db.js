'use strict';
// Warstwa danych: SQLite wbudowany w Node (node:sqlite). Jeden plik bazy, synchroniczne zapytania.
// Zestawy pytań trzymamy jako JSON (format z docs/techniczne/PROTOKOL.md, rozdz. 2).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  if (e && e.code === 'ERR_UNKNOWN_BUILTIN_MODULE') {
    console.error(`\nTa wersja Node.js (${process.version}) nie ma wbudowanego SQLite bez dodatkowej flagi.\n` +
      'Zainstaluj Node.js 22.13+ (LTS) albo uruchom:\n' +
      '  node --experimental-sqlite --disable-warning=ExperimentalWarning server/index.js\n');
    process.exit(1);
  }
  throw e;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS question_sets (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data_json TEXT NOT NULL,
  locked_by_game_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  set_id TEXT,
  pin TEXT NOT NULL,
  host_token_hash TEXT NOT NULL,
  config_json TEXT NOT NULL,
  state_json TEXT,
  status TEXT NOT NULL DEFAULT 'live',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS games_status ON games(status);
CREATE INDEX IF NOT EXISTS games_pin ON games(pin, status);
CREATE INDEX IF NOT EXISTS sets_owner ON question_sets(owner_id);
`;

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function parse(json, fallback) {
  if (json == null) return fallback;
  try { return JSON.parse(json); } catch { return fallback; }
}

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);

  const q = (sql) => db.prepare(sql);
  const now = () => Date.now();

  const st = {
    userByLogin: q('SELECT * FROM users WHERE login = ?'),
    userById: q('SELECT * FROM users WHERE id = ?'),
    userInsert: q('INSERT INTO users (login, password_hash, created_at) VALUES (?, ?, ?)'),
    userSetPass: q('UPDATE users SET password_hash = ? WHERE id = ?'),
    userCount: q('SELECT COUNT(*) AS n FROM users'),

    sesInsert: q('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    sesGet: q('SELECT s.*, u.login FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'),
    sesDel: q('DELETE FROM sessions WHERE token_hash = ?'),
    sesPurge: q('DELETE FROM sessions WHERE expires_at <= ?'),

    setList: q('SELECT id, name, data_json, locked_by_game_id, created_at, updated_at FROM question_sets WHERE owner_id = ? ORDER BY updated_at DESC'),
    setGet: q('SELECT * FROM question_sets WHERE id = ?'),
    setInsert: q('INSERT INTO question_sets (id, owner_id, name, data_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
    setUpdate: q('UPDATE question_sets SET name = ?, data_json = ?, updated_at = ? WHERE id = ?'),
    setDelete: q('DELETE FROM question_sets WHERE id = ?'),
    setLock: q('UPDATE question_sets SET locked_by_game_id = ? WHERE id = ?'),
    setUnlockByGame: q('UPDATE question_sets SET locked_by_game_id = NULL WHERE locked_by_game_id = ?'),

    gameInsert: q(`INSERT INTO games (id, owner_id, set_id, pin, host_token_hash, config_json, state_json, status, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 'live', ?, ?)`),
    gameGet: q('SELECT * FROM games WHERE id = ?'),
    gameByPin: q("SELECT * FROM games WHERE pin = ? AND status = 'live'"),
    gameLive: q("SELECT * FROM games WHERE status = 'live'"),
    gameByOwner: q('SELECT * FROM games WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?'),
    gameSaveState: q('UPDATE games SET state_json = ?, updated_at = ? WHERE id = ?'),
    gameSetSet: q('UPDATE games SET set_id = ?, config_json = ?, updated_at = ? WHERE id = ?'),
    gameSetHostToken: q('UPDATE games SET host_token_hash = ?, updated_at = ? WHERE id = ?'),
    gameEnd: q("UPDATE games SET status = 'ended', state_json = COALESCE(?, state_json), ended_at = ?, updated_at = ? WHERE id = ?"),
  };

  function setRow(r) {
    if (!r) return null;
    return {
      id: r.id, ownerId: r.owner_id, name: r.name,
      data: parse(r.data_json, { questions: [], fff: [] }),
      lockedByGameId: r.locked_by_game_id || null,
      createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  function gameRow(r) {
    if (!r) return null;
    return {
      id: r.id, ownerId: r.owner_id, setId: r.set_id, pin: r.pin,
      hostTokenHash: r.host_token_hash,
      config: parse(r.config_json, {}),
      state: parse(r.state_json, null),
      status: r.status, createdAt: r.created_at, updatedAt: r.updated_at, endedAt: r.ended_at || null,
    };
  }

  return {
    raw: db,
    sha256,
    newId,
    close() { db.close(); },
    // Kilka operacji atomowo.
    transaction(fn) {
      db.exec('BEGIN');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },

    users: {
      byLogin: (login) => st.userByLogin.get(String(login)) || null,
      byId: (id) => st.userById.get(id) || null,
      create(login, passwordHash) {
        const r = st.userInsert.run(String(login), passwordHash, now());
        return Number(r.lastInsertRowid);
      },
      setPassword: (id, passwordHash) => { st.userSetPass.run(passwordHash, id); },
      count: () => Number(st.userCount.get().n),
    },

    sessions: {
      // Token sesji trzymamy tylko jako hash.
      create(userId, token, ttlMs) {
        const t = now();
        st.sesInsert.run(sha256(token), userId, t, t + ttlMs);
      },
      get(token) {
        if (!token) return null;
        const r = st.sesGet.get(sha256(token), now());
        return r ? { userId: r.user_id, login: r.login, expiresAt: r.expires_at } : null;
      },
      destroy: (token) => { if (token) st.sesDel.run(sha256(token)); },
      purge: () => { st.sesPurge.run(now()); },
    },

    sets: {
      list(ownerId) {
        return st.setList.all(ownerId).map((r) => {
          const data = parse(r.data_json, { questions: [], fff: [] });
          return {
            id: r.id, name: r.name,
            questionCount: (data.questions || []).length,
            fffCount: (data.fff || []).length,
            locked: !!r.locked_by_game_id,
            createdAt: r.created_at, updatedAt: r.updated_at,
          };
        });
      },
      get: (id) => setRow(st.setGet.get(String(id))),
      create(ownerId, name, data) {
        const id = newId('s');
        const t = now();
        st.setInsert.run(id, ownerId, String(name), JSON.stringify(data || { questions: [], fff: [] }), t, t);
        return id;
      },
      update(id, name, data) {
        st.setUpdate.run(String(name), JSON.stringify(data), now(), String(id));
      },
      delete: (id) => { st.setDelete.run(String(id)); },
      lock: (id, gameId) => { st.setLock.run(gameId, String(id)); },
      unlock: (id) => { st.setLock.run(null, String(id)); },
      unlockByGame: (gameId) => { st.setUnlockByGame.run(String(gameId)); },
    },

    games: {
      insert({ id, ownerId, setId, pin, hostTokenHash, config, state }) {
        const t = now();
        st.gameInsert.run(id, ownerId, setId || null, pin, hostTokenHash, JSON.stringify(config || {}),
          state ? JSON.stringify(state) : null, t, t);
      },
      get: (id) => gameRow(st.gameGet.get(String(id))),
      byPin: (pin) => gameRow(st.gameByPin.get(String(pin))),
      listLive: () => st.gameLive.all().map(gameRow),
      listByOwner: (ownerId, limit = 100) => st.gameByOwner.all(ownerId, limit).map(gameRow),
      saveState: (id, state) => { st.gameSaveState.run(JSON.stringify(state), now(), String(id)); },
      setHostTokenHash: (id, hash) => { st.gameSetHostToken.run(hash, now(), String(id)); },
      setSet: (id, setId, config) => { st.gameSetSet.run(setId || null, JSON.stringify(config || {}), now(), String(id)); },
      end(id, state) {
        const t = now();
        st.gameEnd.run(state ? JSON.stringify(state) : null, t, t, String(id));
      },
    },
  };
}

module.exports = { open, sha256, newId };
