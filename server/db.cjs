const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

let pool = null;
let pgReady = false;
let pgInitError = null;

const DATABASE_URL = process.env.DATABASE_URL || '';

function createPgPool() {
  if (!DATABASE_URL) return null;
  try {
    const { Pool } = require('pg');
    const isLocal = DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1');
    return new Pool({
      connectionString: DATABASE_URL,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 8000
    });
  } catch (err) {
    pgInitError = err.message;
    console.error('[DB] Failed to initialize pg pool:', err.message);
    return null;
  }
}

pool = createPgPool();

// -------------------------------------------------------------------------
// Local JSON Fallback Helpers (used automatically when DATABASE_URL is unset)
// -------------------------------------------------------------------------
function readLocalFile(filename, defaultVal) {
  const filePath = path.join(DATA_DIR, filename);
  try {
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(defaultVal, null, 2), 'utf8');
      return defaultVal;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return defaultVal;
  }
}

function writeLocalFile(filename, data) {
  const filePath = path.join(DATA_DIR, filename);
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error(`[DB] Failed to write local ${filename}:`, err.message);
  }
}

// Local in-memory sessions fallback
const localSessions = new Map();

// -------------------------------------------------------------------------
// Database Schema Auto-Migration (Runs once on startup)
// -------------------------------------------------------------------------
async function initDatabase(seedAdminFn) {
  if (pool) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS enrachas_users (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          data JSONB NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS enrachas_sessions (
          session_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL,
          email TEXT NOT NULL,
          csrf_token TEXT NOT NULL,
          expires_at BIGINT NOT NULL
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS enrachas_kv (
          namespace TEXT PRIMARY KEY,
          data JSONB NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      pgReady = true;
      pgInitError = null;
      console.log('[DB] PostgreSQL connected & tables verified.');
    } catch (err) {
      pgReady = false;
      pgInitError = err.message;
      console.error('[DB] PostgreSQL connection failed, falling back to local JSON:', err.message);
    }
  } else {
    console.log('[DB] DATABASE_URL not set — using local JSON storage (data/*.json).');
  }

  if (typeof seedAdminFn === 'function') {
    await seedAdminFn();
  }
}

function isPostgresConnected() {
  return pgReady;
}

function getDatabaseStatus() {
  if (pgReady) return 'POSTGRESQL_CONNECTED';
  if (DATABASE_URL && pgInitError) return 'POSTGRESQL_FALLBACK_LOCAL';
  return 'LOCAL_JSON_FALLBACK';
}

// -------------------------------------------------------------------------
// Users Repository
// -------------------------------------------------------------------------
async function getAllUsersMap() {
  if (pgReady) {
    const res = await pool.query('SELECT id, data FROM enrachas_users');
    const map = {};
    for (const row of res.rows) {
      map[row.id] = row.data;
    }
    return map;
  }
  return readLocalFile('users.json', {});
}

async function getUserById(userId) {
  if (!userId) return null;
  if (pgReady) {
    const res = await pool.query('SELECT data FROM enrachas_users WHERE id = $1 LIMIT 1', [userId]);
    return res.rows[0]?.data || null;
  }
  const db = readLocalFile('users.json', {});
  return db[userId] || null;
}

async function getUserByEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return null;
  if (pgReady) {
    const res = await pool.query('SELECT data FROM enrachas_users WHERE LOWER(email) = $1 LIMIT 1', [normalized]);
    return res.rows[0]?.data || null;
  }
  const db = readLocalFile('users.json', {});
  return Object.values(db).find(u => String(u.email || '').toLowerCase() === normalized) || null;
}

async function upsertUser(user) {
  const normalizedEmail = String(user.email || '').trim().toLowerCase();
  const userToSave = { ...user, email: normalizedEmail };

  if (pgReady) {
    await pool.query(
      `INSERT INTO enrachas_users (id, email, data, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         data = EXCLUDED.data,
         updated_at = NOW()`,
      [userToSave.id, normalizedEmail, JSON.stringify(userToSave)]
    );
    return userToSave;
  }

  const db = readLocalFile('users.json', {});
  db[userToSave.id] = userToSave;
  writeLocalFile('users.json', db);
  return userToSave;
}

// -------------------------------------------------------------------------
// Sessions Repository (Persistent across server restarts in PostgreSQL)
// -------------------------------------------------------------------------
async function createSession(userId, role = 'FREE', email = '') {
  const sessionId = 'sess_' + crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days

  if (pgReady) {
    await pool.query(
      `INSERT INTO enrachas_sessions (session_id, user_id, role, email, csrf_token, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [sessionId, userId, role, email, csrfToken, expiresAt]
    );
  } else {
    localSessions.set(sessionId, { userId, role, email, csrfToken, expiresAt });
  }

  return { sessionId, csrfToken, expiresAt };
}

async function getSession(sessionId) {
  if (!sessionId) return null;

  if (pgReady) {
    const res = await pool.query(
      'SELECT user_id, role, email, csrf_token, expires_at FROM enrachas_sessions WHERE session_id = $1 LIMIT 1',
      [sessionId]
    );
    const row = res.rows[0];
    if (!row) return null;
    const expiresAt = Number(row.expires_at);
    if (expiresAt < Date.now()) {
      await pool.query('DELETE FROM enrachas_sessions WHERE session_id = $1', [sessionId]).catch(() => {});
      return null;
    }
    return {
      userId: row.user_id,
      role: row.role,
      email: row.email,
      csrfToken: row.csrf_token,
      expiresAt
    };
  }

  const session = localSessions.get(sessionId);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    localSessions.delete(sessionId);
    return null;
  }
  return session;
}

async function invalidateSession(sessionId) {
  if (!sessionId) return;
  if (pgReady) {
    await pool.query('DELETE FROM enrachas_sessions WHERE session_id = $1', [sessionId]).catch(() => {});
  } else {
    localSessions.delete(sessionId);
  }
}

// -------------------------------------------------------------------------
// Generic Key-Value Store (bankroll, payments, webhooks, security_logs)
// -------------------------------------------------------------------------
async function readStore(namespace, defaultVal) {
  if (pgReady) {
    const res = await pool.query('SELECT data FROM enrachas_kv WHERE namespace = $1 LIMIT 1', [namespace]);
    if (res.rows[0]?.data !== undefined) {
      return res.rows[0].data;
    }
    return defaultVal;
  }
  return readLocalFile(`${namespace}.json`, defaultVal);
}

async function writeStore(namespace, data) {
  if (pgReady) {
    await pool.query(
      `INSERT INTO enrachas_kv (namespace, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (namespace) DO UPDATE SET
         data = EXCLUDED.data,
         updated_at = NOW()`,
      [namespace, JSON.stringify(data)]
    );
    return;
  }
  writeLocalFile(`${namespace}.json`, data);
}

module.exports = {
  initDatabase,
  isPostgresConnected,
  getDatabaseStatus,
  getAllUsersMap,
  getUserById,
  getUserByEmail,
  upsertUser,
  createSession,
  getSession,
  invalidateSession,
  readStore,
  writeStore
};
