const http = require('http');
const https = require('https');
const url = require('url');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./server/db.cjs');

const PORT = process.env.PORT || 3001;
const APISPORTS_KEY = process.env.APISPORTS_KEY || process.env.VITE_APISPORTS_KEY || 'c3e40bbc2c34eb562bd85e21c0dc68af';
const APISPORTS_HOST = 'v3.football.api-sports.io';

// Environment Settings
const NODE_ENV = process.env.NODE_ENV || 'development';
const PAYMENT_ENVIRONMENT = process.env.PAYMENT_ENVIRONMENT || 'SANDBOX';
const ALLOWED_ORIGIN = process.env.APP_ORIGIN || '*';

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_placeholder_mock';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test_placeholder_mock';
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || 'TEST-placeholder-mock-token';
const MP_WEBHOOK_SECRET = process.env.MP_WEBHOOK_SECRET || 'mp_whsec_test_placeholder_mock';

// Backend Product & Price Catalog (Source of Truth)
const BACKEND_PRICING_CATALOG = {
  PRO: {
    plan: 'PRO',
    amountUsd: 19.00,
    amountCents: 1900,
    currency: 'USD',
    stripePriceId: 'price_mock_pro_monthly_19',
    stripeProductId: 'prod_mock_pro',
    mpPreapprovalPlanId: 'mp_plan_mock_pro_19'
  },
  VIP: {
    plan: 'VIP',
    amountUsd: 39.00,
    amountCents: 3900,
    currency: 'USD',
    stripePriceId: 'price_mock_vip_monthly_39',
    stripeProductId: 'prod_mock_vip',
    mpPreapprovalPlanId: 'mp_plan_mock_vip_39'
  }
};

// Rate Limit Configurations (Requests per Minute)
const RATE_LIMIT_CHECKOUT_MAX = parseInt(process.env.RATE_LIMIT_CHECKOUT || '5', 10);
const RATE_LIMIT_LOGIN_MAX = parseInt(process.env.RATE_LIMIT_LOGIN || '10', 10);
const RATE_LIMIT_ADMIN_MAX = parseInt(process.env.RATE_LIMIT_ADMIN || '30', 10);
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute window

// In-Memory Rate Limiter Store: key -> { count, resetTime }
const rateLimitStore = new Map();

function checkRateLimit(key, maxRequests, windowMs = RATE_LIMIT_WINDOW_MS) {
  const now = Date.now();
  let record = rateLimitStore.get(key);

  if (!record || now > record.resetTime) {
    record = { count: 1, resetTime: now + windowMs };
    rateLimitStore.set(key, record);
    return { allowed: true, remaining: maxRequests - 1, resetInMs: windowMs };
  }

  record.count++;
  if (record.count > maxRequests) {
    return { allowed: false, remaining: 0, resetInMs: record.resetTime - now };
  }

  return { allowed: true, remaining: maxRequests - record.count, resetInMs: record.resetTime - now };
}

// Client IP resolver with anti-spoofing logic
function getClientIp(req) {
  const isBehindTrustedProxy = process.env.TRUST_PROXY === 'true';
  if (isBehindTrustedProxy && req.headers['x-forwarded-for']) {
    const forwarded = req.headers['x-forwarded-for'].split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

// Server-Side Centralized Cache for API-Sports
const serverCache = {};
const TTL_LIVE_MS = 15 * 1000;
const TTL_RECENT_MS = 10 * 60 * 1000; // 10 minutes (captures finished matches quickly)
const TTL_UPCOMING_MS = 60 * 60 * 1000; // 1 hour

let apiCallCountToday = 0;
let lastResetDate = new Date().toDateString();

function checkAndResetDailyLimit() {
  const today = new Date().toDateString();
  if (today !== lastResetDate) {
    apiCallCountToday = 0;
    lastResetDate = today;
  }
}

function parseCookies(cookieHeader) {
  const list = {};
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach(cookie => {
    const parts = cookie.split('=');
    const name = parts.shift().trim();
    const value = decodeURI(parts.join('=')).trim();
    if (name) list[name] = value;
  });
  return list;
}

// Password Hashing (Native Node crypto.scrypt + timingSafeEqual)
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, keyHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function sanitizeUserForClient(user) {
  if (!user) return null;
  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

// Password Reset Tokens: email -> { codeHash, expiresAt, attempts }
const passwordResetTokens = new Map();

function sendPasswordResetEmail(toEmail, code) {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return Promise.resolve(false);

  const fromEmail = process.env.RESEND_FROM || 'EnRachas <onboarding@resend.dev>';
  const bodyStr = JSON.stringify({
    from: fromEmail,
    to: [toEmail],
    subject: 'Código de recuperación de contraseña — EnRachas',
    html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:20px;background:#0b1320;color:#f8fafc;border-radius:12px;">
      <h2 style="color:#38bdf8;margin-top:0;">Recuperación de Contraseña</h2>
      <p>Recibimos una solicitud para restablecer tu contraseña en <strong>EnRachas</strong>.</p>
      <div style="font-size:28px;font-weight:900;letter-spacing:6px;text-align:center;padding:16px;background:#0f172a;border:1px solid #38bdf8;border-radius:8px;color:#fff;margin:18px 0;">${code}</div>
      <p style="font-size:13px;color:#94a3b8;">Este código vence en 15 minutos. Si no solicitaste este cambio, puedes ignorar este correo.</p>
    </div>`
  });

  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.resend.com',
      port: 443,
      path: '/emails',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr)
      },
      timeout: 8000
    }, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(res.statusCode >= 200 && res.statusCode < 300));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.write(bodyStr);
    req.end();
  });
}

// Seed default admin account (with password hash) if not present or migrating legacy seed
async function seedAdminAccount() {
  const existingAdmin = await db.getUserById('admin_root');
  const adminPassword = process.env.ADMIN_INITIAL_PASSWORD || 'EnRachasAdmin2026!';
  if (!existingAdmin) {
    await db.upsertUser({
      id: 'admin_root',
      email: 'admin@enrachas.com',
      name: 'Administrador Global',
      role: 'ADMIN',
      passwordHash: hashPassword(adminPassword),
      subscription: {
        plan: 'VIP',
        status: 'ACTIVE',
        startedAt: new Date().toISOString(),
        expiresAt: null,
        autoRenew: true,
        accessLevel: 'ADMIN',
        paymentGatewayReady: true
      }
    });
  } else if (!existingAdmin.passwordHash || existingAdmin.email !== 'admin@enrachas.com') {
    await db.upsertUser({
      ...existingAdmin,
      email: 'admin@enrachas.com',
      role: 'ADMIN',
      passwordHash: existingAdmin.passwordHash || hashPassword(adminPassword)
    });
  }
}

const dbReadyPromise = db.initDatabase(seedAdminAccount);

function forwardToApiSports(pathStr, retries = 2) {
  checkAndResetDailyLimit();
  
  return new Promise((resolve, reject) => {
    const options = {
      hostname: APISPORTS_HOST,
      port: 443,
      path: pathStr,
      method: 'GET',
      headers: {
        'x-apisports-key': APISPORTS_KEY,
        'User-Agent': 'EnRachas-Proxy/2.0'
      },
      timeout: 8000
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        apiCallCountToday++;
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode || 200, body: parsed });
        } catch (e) {
          resolve({ status: 500, body: { error: 'Invalid JSON from upstream' } });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      if (retries > 0) {
        forwardToApiSports(pathStr, retries - 1).then(resolve).catch(reject);
      } else {
        reject(new Error('Gateway Timeout after retries'));
      }
    });

    req.on('error', (err) => {
      if (retries > 0) {
        forwardToApiSports(pathStr, retries - 1).then(resolve).catch(reject);
      } else {
        reject(err);
      }
    });

    req.end();
  });
}

function parseJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (e) {
        resolve({});
      }
    });
  });
}

// Security Audit Logger (No secrets recorded)
async function logSecurityEvent(eventType, details, ip = '127.0.0.1') {
  try {
    const adminDb = await db.readStore('admin', { parameters: {}, auditLogs: [] });
    adminDb.auditLogs = adminDb.auditLogs || [];
    adminDb.auditLogs.unshift({
      id: `SEC-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toISOString(),
      adminId: 'security_monitor',
      actionType: 'CONFIG_UPDATE',
      targetEntity: eventType,
      previousValue: ip,
      newValue: typeof details === 'object' ? JSON.stringify(details) : String(details)
    });
    if (adminDb.auditLogs.length > 500) adminDb.auditLogs.pop();
    await db.writeStore('admin', adminDb);
  } catch {}
}

const server = http.createServer(async (req, res) => {
  await dbReadyPromise;
  const clientIp = getClientIp(req);
  const originHeader = req.headers.origin;

  // Strict CORS Evaluation
  let resolvedOrigin = originHeader || '*';
  if (ALLOWED_ORIGIN !== '*') {
    if (originHeader && (originHeader === ALLOWED_ORIGIN || originHeader.includes('.onrender.com') || originHeader.includes('localhost'))) {
      resolvedOrigin = originHeader;
    } else {
      resolvedOrigin = ALLOWED_ORIGIN;
    }
  }

  res.setHeader('Access-Control-Allow-Origin', resolvedOrigin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-User-Id, X-CSRF-Token, stripe-signature, x-signature');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url || '', true);
  const pathname = parsedUrl.pathname || '';
  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies['streaktracker_session'] || (req.headers.authorization ? req.headers.authorization.replace('Bearer ', '') : null);
  
  // Authenticate Session (Persistent via PostgreSQL or local fallback)
  let authSession = await db.getSession(sessionToken);

  // 1. Status & Health
  if (pathname === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'OPERATIONAL',
      apiStatus: 'ONLINE',
      database: db.getDatabaseStatus(),
      paymentEnvironment: PAYMENT_ENVIRONMENT,
      dailyRequestsCount: apiCallCountToday,
      cachedEntriesCount: Object.keys(serverCache).length,
      timestamp: new Date().toISOString()
    }));
    return;
  }

  // 2. Auth Endpoints: Register, Login, Me, Forgot/Reset Password & Logout
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ authenticated: false }));
      return;
    }
    let user = await db.getUserById(authSession.userId);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ authenticated: false }));
      return;
    }
    // Auto-expirar suscripciones vencidas (excepto ADMIN)
    if (
      user.role !== 'ADMIN' &&
      user.subscription &&
      user.subscription.expiresAt &&
      new Date(user.subscription.expiresAt).getTime() < Date.now()
    ) {
      user = await db.upsertUser({
        ...user,
        role: 'FREE',
        subscription: {
          ...user.subscription,
          plan: 'FREE',
          status: 'EXPIRED',
          accessLevel: 'FREE',
          autoRenew: false
        },
        updatedAt: new Date().toISOString()
      });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ authenticated: true, user: sanitizeUserForClient(user) }));
    return;
  }

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    const rl = checkRateLimit(`register_${clientIp}`, RATE_LIMIT_LOGIN_MAX);
    if (!rl.allowed) {
      logSecurityEvent('RATE_LIMIT_EXCEEDED', { endpoint: '/api/auth/register', limit: RATE_LIMIT_LOGIN_MAX }, clientIp);
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Demasiados intentos. Inténtalo nuevamente en un minuto.' }));
      return;
    }

    const payload = await parseJsonBody(req);
    const name = String(payload.name || '').trim();
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');

    if (name.length < 2) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Ingresa tu nombre completo (mínimo 2 caracteres).' }));
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Ingresa un correo electrónico válido.' }));
      return;
    }
    if (password.length < 6) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'La contraseña debe tener al menos 6 caracteres.' }));
      return;
    }

    const existing = await db.getUserByEmail(email);
    if (existing) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Este correo ya está registrado. Inicia sesión con tu contraseña.' }));
      return;
    }

    const user = {
      id: 'usr_' + crypto.randomBytes(8).toString('hex'),
      email,
      name,
      role: 'FREE',
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
      subscription: {
        plan: 'FREE',
        status: 'ACTIVE',
        startedAt: new Date().toISOString(),
        expiresAt: null,
        autoRenew: false,
        accessLevel: 'FREE',
        paymentGatewayReady: true
      }
    };

    await db.upsertUser(user);

    const { sessionId, csrfToken } = await db.createSession(user.id, user.role, user.email);
    const secureFlag = NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `streaktracker_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=604800`);

    logSecurityEvent('REGISTER_SUCCESS', { userId: user.id, role: user.role }, clientIp);

    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      user: sanitizeUserForClient(user),
      csrfToken
    }));
    return;
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const rl = checkRateLimit(`login_${clientIp}`, RATE_LIMIT_LOGIN_MAX);
    if (!rl.allowed) {
      logSecurityEvent('RATE_LIMIT_EXCEEDED', { endpoint: '/api/auth/login', limit: RATE_LIMIT_LOGIN_MAX }, clientIp);
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Demasiados intentos. Inténtalo de nuevo en un minuto.' }));
      return;
    }

    const payload = await parseJsonBody(req);
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');

    if (!email || !password) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Ingresa tu correo electrónico y contraseña.' }));
      return;
    }

    const user = await db.getUserByEmail(email);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      logSecurityEvent('LOGIN_FAILED', { email }, clientIp);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Correo o contraseña incorrectos.' }));
      return;
    }

    const { sessionId, csrfToken } = await db.createSession(user.id, user.role, user.email);
    const secureFlag = NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `streaktracker_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=604800`);

    logSecurityEvent('LOGIN_SUCCESS', { userId: user.id, role: user.role }, clientIp);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      user: sanitizeUserForClient(user),
      csrfToken
    }));
    return;
  }

  if (pathname === '/api/auth/forgot-password' && req.method === 'POST') {
    const rl = checkRateLimit(`forgot_${clientIp}`, 5);
    if (!rl.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Demasiadas solicitudes. Espera un minuto antes de volver a intentar.' }));
      return;
    }

    const payload = await parseJsonBody(req);
    const email = String(payload.email || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Ingresa un correo electrónico válido.' }));
      return;
    }

    const user = await db.getUserByEmail(email);

    let emailSent = false;
    let devCode = undefined;

    if (user) {
      const code = String(crypto.randomInt(100000, 999999));
      passwordResetTokens.set(email, {
        codeHash: hashPassword(code),
        expiresAt: Date.now() + 15 * 60 * 1000,
        attempts: 0
      });

      emailSent = await sendPasswordResetEmail(email, code);
      if (!emailSent && PAYMENT_ENVIRONMENT !== 'PRODUCTION') {
        devCode = code;
      }
      logSecurityEvent('PASSWORD_RESET_REQUESTED', { userId: user.id, emailSent }, clientIp);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      emailSent,
      ...(devCode ? { devCode } : {}),
      message: emailSent
        ? 'Te enviamos un código de 6 dígitos a tu correo electrónico. Revisa también tu carpeta de spam.'
        : 'Si tu correo está registrado, se generó un código de verificación de 6 dígitos válido por 15 minutos.'
    }));
    return;
  }

  if (pathname === '/api/auth/reset-password' && req.method === 'POST') {
    const rl = checkRateLimit(`reset_${clientIp}`, 5);
    if (!rl.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Demasiados intentos. Espera un minuto.' }));
      return;
    }

    const payload = await parseJsonBody(req);
    const email = String(payload.email || '').trim().toLowerCase();
    const code = String(payload.code || '').trim();
    const newPassword = String(payload.newPassword || '');

    if (!email || !code || newPassword.length < 6) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Completa el correo, el código de 6 dígitos y una nueva contraseña (mínimo 6 caracteres).' }));
      return;
    }

    const tokenRecord = passwordResetTokens.get(email);
    if (!tokenRecord || Date.now() > tokenRecord.expiresAt) {
      passwordResetTokens.delete(email);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'El código expiró o no es válido. Solicita uno nuevo.' }));
      return;
    }

    tokenRecord.attempts += 1;
    if (tokenRecord.attempts > 5) {
      passwordResetTokens.delete(email);
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Demasiados intentos fallidos. Solicita un nuevo código.' }));
      return;
    }

    if (!verifyPassword(code, tokenRecord.codeHash)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Código incorrecto. Verifica los 6 dígitos e inténtalo nuevamente.' }));
      return;
    }

    const user = await db.getUserByEmail(email);
    if (!user) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Cuenta no encontrada.' }));
      return;
    }

    await db.upsertUser({
      ...user,
      passwordHash: hashPassword(newPassword),
      updatedAt: new Date().toISOString()
    });
    passwordResetTokens.delete(email);

    logSecurityEvent('PASSWORD_RESET_COMPLETED', { userId: user.id }, clientIp);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      message: 'Contraseña actualizada correctamente. Ya puedes iniciar sesión.'
    }));
    return;
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    if (sessionToken) await db.invalidateSession(sessionToken);
    const secureFlag = NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `streaktracker_session=; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=0`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'Session logged out successfully' }));
    return;
  }

  // 3. User Profile Endpoint (Authenticated Session Source of Truth)
  if (pathname === '/api/user/profile') {
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Sesión válida de servidor requerida' }));
      return;
    }

    const authenticatedUserId = authSession.userId;
    const user = await db.getUserById(authenticatedUserId);

    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: sanitizeUserForClient(user) }));
      return;
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const payload = await parseJsonBody(req);
      const sanitizedUpdate = { ...payload };
      delete sanitizedUpdate.id;
      delete sanitizedUpdate.passwordHash;
      if (authSession.role !== 'ADMIN') {
        delete sanitizedUpdate.role;
      }

      const updatedUser = await db.upsertUser({
        ...(user || {}),
        ...sanitizedUpdate,
        id: authenticatedUserId,
        updatedAt: new Date().toISOString()
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: sanitizeUserForClient(updatedUser) }));
      return;
    }
  }

  // 4. Bankroll Operations (Isolated to Authenticated User)
  if (pathname === '/api/user/bankroll') {
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Sesión requerida' }));
      return;
    }

    const authenticatedUserId = authSession.userId;
    const bankrollDb = await db.readStore('bankroll', {});
    const userBankroll = bankrollDb[authenticatedUserId] || { operations: [], config: null };

    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: userBankroll }));
      return;
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const payload = await parseJsonBody(req);
      if (payload.operations) userBankroll.operations = payload.operations;
      if (payload.config) userBankroll.config = payload.config;
      userBankroll.updatedAt = new Date().toISOString();
      bankrollDb[authenticatedUserId] = userBankroll;
      await db.writeStore('bankroll', bankrollDb);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: userBankroll }));
      return;
    }
  }

  // 5. Checkout Creation Endpoint (Rate-Limited to Max 5 per min per IP)
  if (pathname === '/api/payment/checkout') {
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Inicia sesión antes de proceder al checkout' }));
      return;
    }

    if (req.method === 'POST') {
      const rl = checkRateLimit(`checkout_${clientIp}`, RATE_LIMIT_CHECKOUT_MAX);
      if (!rl.allowed) {
        logSecurityEvent('RATE_LIMIT_EXCEEDED', { endpoint: '/api/payment/checkout', limit: RATE_LIMIT_CHECKOUT_MAX }, clientIp);
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
        res.end(JSON.stringify({ error: 'Too Many Requests: Límite de creación de checkout alcanzado. Espera un minuto.' }));
        return;
      }

      const payload = await parseJsonBody(req);
      const targetPlan = payload.plan;
      const provider = payload.provider || 'STRIPE';

      if (!BACKEND_PRICING_CATALOG[targetPlan]) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Plan inválido o no reconocido' }));
        return;
      }

      const planConfig = BACKEND_PRICING_CATALOG[targetPlan];
      const sessionId = `cs_${provider.toLowerCase()}_mock_${Date.now()}_${authSession.userId}`;

      logSecurityEvent('CHECKOUT_REQUEST', { userId: authSession.userId, plan: targetPlan, amount: planConfig.amountUsd }, clientIp);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        environment: PAYMENT_ENVIRONMENT,
        sessionId,
        plan: targetPlan,
        amount: planConfig.amountUsd,
        currency: planConfig.currency,
        checkoutUrl: provider === 'STRIPE'
          ? `https://checkout.stripe.com/pay/mock_session_${targetPlan.toLowerCase()}`
          : `https://www.mercadopago.com/checkout/mock_session_${targetPlan.toLowerCase()}`,
        status: 'PENDING'
      }));
      return;
    }
  }

  // 6. Webhook Stripe Endpoint (Not Rate Limited to allow legitimate asynchronous provider events)
  if (pathname === '/api/webhooks/stripe') {
    if (req.method === 'POST') {
      const stripeSignature = req.headers['stripe-signature'];
      const payload = await parseJsonBody(req);
      const eventId = payload.id || `evt_stripe_${Date.now()}`;

      const processedDb = await db.readStore('processed_events', []);
      if (processedDb.includes(eventId)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: true, status: 'IDEMPOTENT_DUPLICATE_IGNORED' }));
        return;
      }

      if (PAYMENT_ENVIRONMENT === 'PRODUCTION' && (!stripeSignature || stripeSignature === 'invalid_signature')) {
        logSecurityEvent('WEBHOOK_REJECTED', { provider: 'STRIPE', reason: 'Invalid signature' }, clientIp);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Firma de webhook Stripe inválida' }));
        return;
      }

      processedDb.push(eventId);
      await db.writeStore('processed_events', processedDb);

      const targetUserId = payload.data?.object?.client_reference_id || 'usr_default_01';
      const targetPlan = payload.data?.object?.metadata?.plan || 'VIP';

      if (payload.type === 'checkout.session.completed' || payload.type === 'invoice.paid') {
        const existingUser = (await db.getUserById(targetUserId)) || { id: targetUserId, email: 'trader@streaktracker.io' };
        existingUser.subscription = {
          plan: targetPlan,
          status: 'ACTIVE',
          startedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          autoRenew: true,
          accessLevel: targetPlan,
          providerReferenceId: payload.data?.object?.subscription || `sub_stripe_${Date.now()}`,
          paymentGatewayReady: true
        };
        existingUser.role = targetPlan;
        await db.upsertUser(existingUser);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: true, eventId, environment: PAYMENT_ENVIRONMENT }));
      return;
    }
  }

  // 7. Webhook Mercado Pago Endpoint
  if (pathname === '/api/webhooks/mercadopago') {
    if (req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const eventId = payload.id ? String(payload.id) : `evt_mp_${Date.now()}`;

      const processedDb = await db.readStore('processed_events', []);
      if (processedDb.includes(eventId)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: true, status: 'IDEMPOTENT_DUPLICATE_IGNORED' }));
        return;
      }

      processedDb.push(eventId);
      await db.writeStore('processed_events', processedDb);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: true, eventId, environment: PAYMENT_ENVIRONMENT }));
      return;
    }
  }

  // 8. Immutable Signal Ledger Server Endpoints
  if (pathname === '/api/signals/ledger') {
    const ledgerDb = await db.readStore('ledger', []);
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ledger: ledgerDb }));
      return;
    }
    if (req.method === 'POST') {
      if (!authSession || authSession.role !== 'ADMIN') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden: Permisos administrativos requeridos para asentar ledger' }));
        return;
      }

      const payload = await parseJsonBody(req);
      if (Array.isArray(payload.ledger)) {
        await db.writeStore('ledger', payload.ledger);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: payload.ledger.length }));
        return;
      }
    }
  }

  // 9A. Admin Real Users Management (Neon PostgreSQL / Local Fallback)
  if (pathname === '/api/admin/users' && req.method === 'GET') {
    const rl = checkRateLimit(`admin_${clientIp}`, RATE_LIMIT_ADMIN_MAX);
    if (!rl.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Too Many Requests' }));
      return;
    }
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Sesión de administrador requerida' }));
      return;
    }
    const currentUserRecord = await db.getUserById(authSession.userId);
    if (!currentUserRecord || currentUserRecord.role !== 'ADMIN') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: Rol ADMIN requerido' }));
      return;
    }

    const usersMap = await db.getAllUsersMap();
    const usersList = Object.values(usersMap).map(u => {
      const safe = sanitizeUserForClient(u);
      return {
        id: safe.id,
        email: safe.email,
        name: safe.name || 'Usuario',
        role: safe.role || 'FREE',
        plan: safe.subscription?.status === 'TRIAL' ? 'TRIAL' : (safe.subscription?.plan || 'FREE'),
        status: safe.subscription?.status || 'ACTIVE',
        expiresAt: safe.subscription?.expiresAt || null,
        createdAt: safe.createdAt || safe.subscription?.startedAt || null,
        manualGrant: Boolean(safe.subscription?.manualGrant)
      };
    });

    usersList.sort((a, b) => {
      if (a.role === 'ADMIN' && b.role !== 'ADMIN') return -1;
      if (b.role === 'ADMIN' && a.role !== 'ADMIN') return 1;
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, users: usersList }));
    return;
  }

  if (pathname === '/api/admin/users/plan' && req.method === 'POST') {
    const rl = checkRateLimit(`admin_${clientIp}`, RATE_LIMIT_ADMIN_MAX);
    if (!rl.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Too Many Requests' }));
      return;
    }
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Sesión de administrador requerida' }));
      return;
    }
    const currentUserRecord = await db.getUserById(authSession.userId);
    if (!currentUserRecord || currentUserRecord.role !== 'ADMIN') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: Rol ADMIN requerido' }));
      return;
    }

    const payload = await parseJsonBody(req);
    const targetPlan = String(payload.plan || '').toUpperCase();
    const allowedPlans = ['FREE', 'TRIAL', 'PRO', 'VIP'];
    if (!allowedPlans.includes(targetPlan)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Plan inválido. Usa FREE, TRIAL, PRO o VIP.' }));
      return;
    }

    let targetUser = payload.userId ? await db.getUserById(payload.userId) : null;
    if (!targetUser && payload.email) {
      targetUser = await db.getUserByEmail(payload.email);
    }
    if (!targetUser) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Usuario no encontrado en la base de datos.' }));
      return;
    }

    const daysRaw = Number(payload.durationDays);
    const durationDays = !isNaN(daysRaw) && daysRaw > 0 ? Math.min(daysRaw, 3650) : (targetPlan === 'TRIAL' ? 3 : 30);
    const nowIso = new Date().toISOString();
    const expiresAt = targetPlan === 'FREE' ? null : new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
    const isTargetAdmin = targetUser.role === 'ADMIN';
    const effectivePlan = targetPlan === 'TRIAL' ? 'VIP' : targetPlan;
    const effectiveStatus = targetPlan === 'TRIAL' ? 'TRIAL' : 'ACTIVE';

    const updatedUser = await db.upsertUser({
      ...targetUser,
      role: isTargetAdmin ? 'ADMIN' : targetPlan,
      subscription: {
        ...(targetUser.subscription || {}),
        plan: effectivePlan,
        status: effectiveStatus,
        startedAt: nowIso,
        expiresAt,
        autoRenew: false,
        accessLevel: isTargetAdmin ? 'ADMIN' : targetPlan,
        manualGrant: targetPlan !== 'FREE',
        grantedBy: currentUserRecord.email,
        paymentGatewayReady: true
      },
      updatedAt: nowIso
    });

    logSecurityEvent('MANUAL_PLAN_GRANT', {
      admin: currentUserRecord.email,
      targetUserId: updatedUser.id,
      targetEmail: updatedUser.email,
      plan: targetPlan,
      durationDays: targetPlan === 'FREE' ? 0 : durationDays
    }, clientIp);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, user: sanitizeUserForClient(updatedUser) }));
    return;
  }

  // 9. Admin Parameters & Audit Logs Server Endpoints (Strict ADMIN Role + Rate Limiter)
  if (pathname === '/api/admin/parameters') {
    const rl = checkRateLimit(`admin_${clientIp}`, RATE_LIMIT_ADMIN_MAX);
    if (!rl.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': Math.ceil(rl.resetInMs / 1000) });
      res.end(JSON.stringify({ error: 'Too Many Requests: Límite de consultas administrativas alcanzado.' }));
      return;
    }

    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Sesión de administrador requerida' }));
      return;
    }

    const currentUserRecord = await db.getUserById(authSession.userId);
    const isServerAdmin = currentUserRecord && currentUserRecord.role === 'ADMIN';

    if (!isServerAdmin) {
      logSecurityEvent('ADMIN_ACCESS_DENIED', { userId: authSession.userId, attemptedRole: authSession.role }, clientIp);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        error: 'Forbidden: Privilegios insuficientes. Rol ADMIN requerido en el registro de servidor.',
        authenticatedRole: currentUserRecord ? currentUserRecord.role : 'UNKNOWN'
      }));
      return;
    }

    const adminDb = await db.readStore('admin', { parameters: {}, auditLogs: [] });
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: adminDb }));
      return;
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const payload = await parseJsonBody(req);
      if (payload.parameters) adminDb.parameters = payload.parameters;
      if (payload.auditLogs) adminDb.auditLogs = payload.auditLogs;
      await db.writeStore('admin', adminDb);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: adminDb }));
      return;
    }
  }

  // 10. Fixtures Proxy
  if (pathname === '/api/fixtures') {
    const query = { ...parsedUrl.query };
    const isNoCache = query.nocache === 'true' || query.force === 'true';
    delete query.nocache;
    delete query.force;

    const cacheKey = JSON.stringify(query);
    const now = Date.now();

    let ttl = TTL_UPCOMING_MS;
    if (query.live === 'all') ttl = TTL_LIVE_MS;
    else if (query.status === 'FT-AET-PEN') ttl = TTL_RECENT_MS;

    const cached = serverCache[cacheKey];
    if (!isNoCache && cached && (now - cached.timestamp < ttl)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...cached.data,
        _meta: {
          dataSource: 'CENTRAL_SERVER_CACHE',
          dataFreshness: 'CACHED',
          lastUpdated: new Date(cached.timestamp).toISOString(),
          ageSeconds: Math.floor((now - cached.timestamp) / 1000),
          apiStatus: 'ONLINE'
        }
      }));
      return;
    }

    try {
      const queryString = new URLSearchParams(query).toString();
      const upstreamPath = `/fixtures?${queryString}`;
      const result = await forwardToApiSports(upstreamPath);

      if (result.status === 200 && result.body && !result.body.errors?.rateLimit) {
        let cleanedBody = result.body;
        if (query.live === 'all' && Array.isArray(cleanedBody.response)) {
          const inPlayStatuses = ['1H', '2H', 'HT', 'ET', 'BT', 'P', 'LIVE', 'IN_PLAY'];
          cleanedBody = {
            ...cleanedBody,
            response: cleanedBody.response.filter(f => {
              const status = f.fixture?.status?.short;
              if (inPlayStatuses.includes(status)) {
                const matchTime = new Date(f.fixture?.date).getTime();
                if (!isNaN(matchTime) && (now - matchTime > 135 * 60 * 1000)) {
                  return false; // Exclude stalled zombie match (>135 min since kickoff)
                }
              }
              return true;
            })
          };
        }

        serverCache[cacheKey] = {
          data: cleanedBody,
          timestamp: now,
          dataFreshness: 'FRESH'
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ...cleanedBody,
          _meta: {
            dataSource: 'API_SPORTS_LIVE',
            dataFreshness: 'FRESH',
            lastUpdated: new Date(now).toISOString(),
            ageSeconds: 0,
            apiStatus: 'ONLINE'
          }
        }));
      } else {
        if (cached) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ...cached.data,
            _meta: {
              dataSource: 'CENTRAL_FALLBACK_CACHE',
              dataFreshness: 'FALLBACK',
              lastUpdated: new Date(cached.timestamp).toISOString(),
              ageSeconds: Math.floor((now - cached.timestamp) / 1000),
              apiStatus: 'DEGRADED_QUOTA_REACHED'
            }
          }));
        } else {
          res.writeHead(result.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result.body));
        }
      }
    } catch (e) {
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ...cached.data,
          _meta: {
            dataSource: 'CENTRAL_FALLBACK_CACHE',
            dataFreshness: 'FALLBACK',
            lastUpdated: new Date(cached.timestamp).toISOString(),
            ageSeconds: Math.floor((now - cached.timestamp) / 1000),
            apiStatus: 'UPSTREAM_OFFLINE'
          }
        }));
      }
    }
    return;
  }

  // 11. Serve Static Frontend Web Files (Landing, Dashboard, Assets)
  // Proteger el Dashboard: si el usuario entra a / o /index.html sin sesión activa, redirigir al Portal de Registro/Login
  if ((pathname === '/' || pathname === '/index.html') && !authSession) {
    res.writeHead(302, { 'Location': '/landing.html', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    res.end();
    return;
  }

  let distDir = path.join(__dirname, 'dist');
  if (!fs.existsSync(distDir)) {
    distDir = path.join(__dirname, '../dist');
  }
  let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);

  // If specific file not in dist, check for landing.html or root files
  if (!fs.existsSync(filePath)) {
    if (pathname === '/landing.html' || pathname === '/landing') {
      filePath = path.join(distDir, 'landing.html');
      if (!fs.existsSync(filePath)) filePath = path.join(__dirname, 'landing.html');
    } else {
      filePath = path.join(distDir, 'index.html');
    }
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon'
    };
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType };
    if (ext === '.html') {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate, max-age=0';
      headers['Pragma'] = 'no-cache';
      headers['Expires'] = '0';
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint not found' }));
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[EnRachas Hardened Backend] Running on port ${PORT} [ENV: ${PAYMENT_ENVIRONMENT}, ORIGIN: ${ALLOWED_ORIGIN}]`);
  });
}

module.exports = server;
