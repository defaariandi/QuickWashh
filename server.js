'use strict';

require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const express = require('express');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const helmet = require('helmet');
const mysql = require('mysql2');
const { EMAIL_PATTERN, SERVICES, normalizeEmail, parseOrder, validPassword } = require('./lib/domain');
const { identifyImage } = require('./lib/image-validation');
const MySQLSessionStore = require('./lib/mysql-session-store');

const PORT = Number(process.env.PORT || 3000);
const MAX_ORDER_PHOTO_BYTES = 3 * 1024 * 1024;
const ORDER_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SESSION_SECRET = process.env.SESSION_SECRET;
const INITIAL_ADMIN_TOKEN = process.env.INITIAL_ADMIN_TOKEN;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || '';
const GOOGLE_OAUTH_CONFIGURED = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GOOGLE_REDIRECT_URI);
const DB_HOST = process.env.DB_HOST;
const DB_USER = process.env.DB_USER;
const DB_NAME = process.env.DB_NAME;
const DB_SSL = process.env.DB_SSL === 'true';
const app = express();

if (!SESSION_SECRET || SESSION_SECRET.length < 32 || SESSION_SECRET.startsWith('replace-with-')) {
  throw new Error('SESSION_SECRET must contain at least 32 random characters.');
}
if (INITIAL_ADMIN_TOKEN && (INITIAL_ADMIN_TOKEN.length < 32 || INITIAL_ADMIN_TOKEN.startsWith('replace-with-'))) {
  throw new Error('INITIAL_ADMIN_TOKEN must be random and contain at least 32 characters.');
}
if (!DB_HOST || !DB_USER || !DB_NAME) {
  throw new Error('DB_HOST, DB_USER, and DB_NAME are required.');
}
if (process.env.NODE_ENV === 'production' && !DB_SSL) {
  throw new Error('Set DB_SSL=true when connecting to an online database in production.');
}

const mysqlPool = mysql.createPool({
  host: DB_HOST,
  user: DB_USER,
  password: process.env.DB_PASS || '',
  database: DB_NAME,
  port: Number(process.env.DB_PORT || 3306),
  ssl: DB_SSL ? { rejectUnauthorized: true } : undefined,
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_POOL_LIMIT || 10),
  queueLimit: 0,
  charset: 'utf8mb4',
  dateStrings: true,
  timezone: 'Z'
});
const db = mysqlPool.promise();

app.disable('x-powered-by');
app.set('trust proxy', process.env.NODE_ENV === 'production' ? 1 : false);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: '32kb' }));

const sessionStore = new MySQLSessionStore(db, {
  maxAge: 8 * 60 * 60 * 1000,
  cleanupEnabled: process.env.VERCEL !== '1'
});

app.use(session({
  store: sessionStore,
  name: 'quickwash.sid',
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function apiError(res, status, message) {
  return res.status(status).json({ error: message });
}

function requireJson(req, res, next) {
  if (!req.is('application/json')) return apiError(res, 415, 'Permintaan harus berupa JSON.');
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return apiError(res, 400, 'Isi permintaan tidak valid.');
  }
  next();
}

function requireSameOrigin(req, res, next) {
  const origin = req.get('origin');
  if (!origin) return next();
  try {
    if (new URL(origin).host !== req.get('host')) {
      return apiError(res, 403, 'Asal permintaan tidak diizinkan.');
    }
  } catch {
    return apiError(res, 403, 'Asal permintaan tidak valid.');
  }
  next();
}

function requireUser(req, res, next) {
  if (!req.session.user) return apiError(res, 401, 'Silakan masuk terlebih dahulu.');
  db.execute('SELECT active FROM users WHERE id = ?', [req.session.user.id])
    .then(([rows]) => {
      if (!rows.length || !Boolean(rows[0].active)) {
        return req.session.destroy(error => {
          if (error) return next(error);
          res.clearCookie('quickwash.sid', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax'
          });
          apiError(res, 403, 'Akun ini sedang dinonaktifkan.');
        });
      }
      next();
    })
    .catch(next);
}

function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== 'admin') {
    return apiError(res, 403, 'Akses admin diperlukan.');
  }
  next();
}

function sessionUser(row) {
  return { id: row.id, email: row.email, role: row.role };
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function orderRow(row) {
  return {
    code: row.code,
    service: row.service,
    material: row.material,
    qty: Number(row.qty),
    address: row.address,
    date: row.pickup_date,
    time: String(row.pickup_time).slice(0, 5),
    total: Number(row.total),
    method: row.payment_method,
    paid: row.payment_status === 'paid',
    stage: Number(row.stage),
    received: Boolean(row.received),
    rating: Number(row.rating),
    review: row.review,
    claim: row.claim,
    claimStatus: row.claim_status,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at
  };
}

function establishSession(req, res, user, status = 200) {
  req.session.regenerate(error => {
    if (error) return res.status(500).json({ error: 'Sesi tidak dapat dibuat.' });
    req.session.user = sessionUser(user);
    req.session.save(saveError => {
      if (saveError) return res.status(500).json({ error: 'Sesi tidak dapat disimpan.' });
      res.status(status).json({ user: req.session.user });
    });
  });
}

function isDuplicateEntry(error) {
  return error && error.code === 'ER_DUP_ENTRY';
}

async function findOrder(code) {
  const [rows] = await db.execute('SELECT * FROM orders WHERE code = ?', [code]);
  return rows[0] || null;
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.' }
});

app.use('/api', requireSameOrigin);
app.use('/api', (req, res, next) => {
  if (req.method === 'POST' &&
      /^\/orders\/[^/]+\/photos\/(?:before|after)$/.test(req.path)) {
    const contentType = (req.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (!ORDER_PHOTO_TYPES.has(contentType)) {
      return apiError(res, 415, 'Foto harus berupa JPEG, PNG, atau WebP.');
    }
    return next();
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return requireJson(req, res, next);
  next();
});

app.get('/api/auth/me', (req, res) => {
  if (!req.session.user) return res.json({ user: null });
  db.execute('SELECT active FROM users WHERE id = ?', [req.session.user.id])
    .then(([rows]) => {
      if (!rows.length || !Boolean(rows[0].active)) {
        return req.session.destroy(error => {
          if (error) return res.status(500).json({ error: 'Sesi tidak dapat dihapus.' });
          res.clearCookie('quickwash.sid', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax'
          });
          res.json({ user: null });
        });
      }
      res.json({ user: req.session.user });
    })
    .catch(error => {
      console.error(error);
      res.status(500).json({ error: 'Sesi tidak dapat diperiksa.' });
    });
});

app.get('/api/auth/providers', (req, res) => {
  res.json({ google: GOOGLE_OAUTH_CONFIGURED });
});

app.get('/api/auth/google', (req, res, next) => {
  if (!GOOGLE_OAUTH_CONFIGURED) return res.redirect('/?auth_error=google_not_configured');
  const state = crypto.randomBytes(32).toString('base64url');
  req.session.googleOAuthState = state;
  req.session.save(error => {
    if (error) return next(error);
    const authorizeUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorizeUrl.search = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: GOOGLE_REDIRECT_URI,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      include_granted_scopes: 'true'
    }).toString();
    res.redirect(authorizeUrl.toString());
  });
});

app.get('/api/auth/google/callback', asyncRoute(async (req, res) => {
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const expectedState = req.session.googleOAuthState;
  delete req.session.googleOAuthState;
  const suppliedState = Buffer.from(state);
  const storedState = Buffer.from(typeof expectedState === 'string' ? expectedState : '');
  if (!storedState.length || suppliedState.length !== storedState.length ||
      !crypto.timingSafeEqual(suppliedState, storedState)) {
    return res.redirect('/?auth_error=google_state');
  }
  if (typeof req.query.error === 'string') {
    return res.redirect('/?auth_error=google_cancelled');
  }
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!code || !GOOGLE_OAUTH_CONFIGURED) {
    return res.redirect('/?auth_error=google_not_configured');
  }

  let tokenResponse;
  try {
    tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code'
      })
    });
  } catch (error) {
    console.error('Google OAuth token request failed:', error);
    return res.redirect('/?auth_error=google_unavailable');
  }
  if (!tokenResponse.ok) return res.redirect('/?auth_error=google_exchange');
  let tokenData;
  try {
    tokenData = await tokenResponse.json();
  } catch {
    return res.redirect('/?auth_error=google_exchange');
  }
  if (typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
    return res.redirect('/?auth_error=google_exchange');
  }

  let profileResponse;
  try {
    profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
  } catch (error) {
    console.error('Google user info request failed:', error);
    return res.redirect('/?auth_error=google_unavailable');
  }
  if (!profileResponse.ok) return res.redirect('/?auth_error=google_profile');
  let profile;
  try {
    profile = await profileResponse.json();
  } catch {
    return res.redirect('/?auth_error=google_profile');
  }
  const googleSub = typeof profile.sub === 'string' ? profile.sub : '';
  const email = normalizeEmail(profile.email);
  if (!googleSub || googleSub.length > 255 || !EMAIL_PATTERN.test(email) ||
      profile.email_verified !== true) {
    return res.redirect('/?auth_error=google_unverified');
  }

  const [linkedRows] = await db.execute(
    'SELECT id, email, role, active, google_sub FROM users WHERE google_sub = ?',
    [googleSub]
  );
  let account = linkedRows[0] || null;
  if (!account) {
    const [emailRows] = await db.execute(
      'SELECT id, email, role, active, google_sub FROM users WHERE email = ?',
      [email]
    );
    account = emailRows[0] || null;
  }
  if (account && !Boolean(account.active)) {
    return res.redirect('/?auth_error=account_disabled');
  }
  if (account && account.google_sub && account.google_sub !== googleSub) {
    return res.redirect('/?auth_error=google_account_conflict');
  }

  let user;
  if (account) {
    if (!account.google_sub) {
      try {
        const [result] = await db.execute(
          'UPDATE users SET google_sub = ? WHERE id = ? AND google_sub IS NULL',
          [googleSub, account.id]
        );
        if (!result.affectedRows) {
          const [currentRows] = await db.execute(
            'SELECT id, email, role, active, google_sub FROM users WHERE id = ?',
            [account.id]
          );
          const currentAccount = currentRows[0];
          if (!currentAccount || currentAccount.google_sub !== googleSub) {
            return res.redirect('/?auth_error=google_account_conflict');
          }
          if (!Boolean(currentAccount.active)) {
            return res.redirect('/?auth_error=account_disabled');
          }
          account = currentAccount;
        }
      } catch (error) {
        if (isDuplicateEntry(error)) return res.redirect('/?auth_error=google_account_conflict');
        throw error;
      }
    }
    user = { id: account.id, email: account.email, role: account.role };
  } else {
    user = { id: crypto.randomUUID(), email, role: 'customer' };
    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12);
    try {
      await db.execute(
        'INSERT INTO users (id, email, password_hash, google_sub, role) VALUES (?, ?, ?, ?, ?)',
        [user.id, user.email, passwordHash, googleSub, user.role]
      );
    } catch (error) {
      if (isDuplicateEntry(error)) return res.redirect('/?auth_error=google_account_conflict');
      throw error;
    }
  }

  req.session.regenerate(error => {
    if (error) return res.redirect('/?auth_error=google_session');
    req.session.user = sessionUser(user);
    req.session.save(saveError => {
      if (saveError) return res.redirect('/?auth_error=google_session');
      res.redirect('/#beranda');
    });
  });
}));

app.post('/api/auth/register', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;
  if (!EMAIL_PATTERN.test(email) || email.length > 254 || !validPassword(password)) {
    return apiError(res, 400, 'Masukkan email valid dan kata sandi minimal 12 karakter.');
  }
  const user = { id: crypto.randomUUID(), email, role: 'customer' };
  try {
    await db.execute(
      'INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [user.id, email, await bcrypt.hash(password, 12), user.role]
    );
    establishSession(req, res, user, 201);
  } catch (error) {
    if (isDuplicateEntry(error)) return apiError(res, 409, 'Email sudah terdaftar.');
    throw error;
  }
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const [rows] = await db.execute(
    'SELECT id, email, password_hash, role, active FROM users WHERE email = ?',
    [email]
  );
  const user = rows[0];
  if (!user || !Boolean(user.active) ||
      !(await bcrypt.compare(String(req.body.password || ''), user.password_hash))) {
    return apiError(res, 401, 'Email atau kata sandi salah.');
  }
  establishSession(req, res, user);
}));

app.post('/api/auth/logout', requireUser, (req, res) => {
  req.session.destroy(error => {
    if (error) return res.status(500).json({ error: 'Tidak dapat keluar dari sesi.' });
    res.clearCookie('quickwash.sid', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax'
    });
    res.json({ ok: true });
  });
});

app.post('/api/auth/setup-admin', authLimiter, asyncRoute(async (req, res) => {
  if (!INITIAL_ADMIN_TOKEN) return apiError(res, 404, 'Setup admin tidak diaktifkan.');
  const supplied = Buffer.from(String(req.body.setupToken || ''));
  const expected = Buffer.from(INITIAL_ADMIN_TOKEN);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return apiError(res, 403, 'Token setup tidak valid.');
  }
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;
  if (!EMAIL_PATTERN.test(email) || email.length > 254 || !validPassword(password)) {
    return apiError(res, 400, 'Masukkan email valid dan kata sandi minimal 12 karakter.');
  }

  const client = await db.getConnection();
  const lockName = 'quickwash_initial_admin';
  let lockAcquired = false;
  let transactionOpen = false;
  const user = { id: crypto.randomUUID(), email, role: 'admin' };
  try {
    const [lockRows] = await client.execute('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
    lockAcquired = Number(lockRows[0].acquired) === 1;
    if (!lockAcquired) return apiError(res, 503, 'Setup admin sedang diproses. Coba lagi.');
    await client.beginTransaction();
    transactionOpen = true;
    const [countRows] = await client.execute("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'");
    if (Number(countRows[0].count) > 0) {
      await client.rollback();
      transactionOpen = false;
      return apiError(res, 409, 'Admin awal sudah dibuat.');
    }
    await client.execute(
      'INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [user.id, user.email, await bcrypt.hash(password, 12), user.role]
    );
    await client.commit();
    transactionOpen = false;
    establishSession(req, res, user, 201);
  } catch (error) {
    if (transactionOpen) await client.rollback();
    if (isDuplicateEntry(error)) return apiError(res, 409, 'Email sudah terdaftar.');
    throw error;
  } finally {
    try {
      if (lockAcquired) await client.execute('SELECT RELEASE_LOCK(?)', [lockName]);
    } finally {
      client.release();
    }
  }
}));

app.post('/api/auth/invitations', requireAdmin, asyncRoute(async (req, res) => {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.execute(
    'INSERT INTO invitations (id, token_hash, role, created_by, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 7 DAY))',
    [crypto.randomUUID(), tokenHash(token), 'staff', req.session.user.id]
  );
  res.status(201).json({ token, expiresInDays: 7 });
}));

app.post('/api/auth/accept-invitation', authLimiter, asyncRoute(async (req, res) => {
  const token = typeof req.body.token === 'string' ? req.body.token : '';
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;
  if (!token || !EMAIL_PATTERN.test(email) || email.length > 254 || !validPassword(password)) {
    return apiError(res, 400, 'Undangan, email valid, dan kata sandi minimal 12 karakter diperlukan.');
  }

  const client = await db.getConnection();
  let transactionOpen = false;
  try {
    await client.beginTransaction();
    transactionOpen = true;
    const [invites] = await client.execute(
      'SELECT id, role FROM invitations WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE',
      [tokenHash(token)]
    );
    if (!invites.length) {
      await client.rollback();
      transactionOpen = false;
      return apiError(res, 400, 'Undangan tidak valid atau sudah kedaluwarsa.');
    }
    const user = { id: crypto.randomUUID(), email, role: invites[0].role };
    await client.execute(
      'INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [user.id, email, await bcrypt.hash(password, 12), user.role]
    );
    await client.execute('UPDATE invitations SET used_at = UTC_TIMESTAMP(3) WHERE id = ?', [invites[0].id]);
    await client.commit();
    transactionOpen = false;
    establishSession(req, res, user, 201);
  } catch (error) {
    if (transactionOpen) await client.rollback();
    if (isDuplicateEntry(error)) return apiError(res, 409, 'Email sudah terdaftar.');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/services', requireUser, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    'SELECT id, name, description, price, active FROM services ORDER BY id'
  );
  res.json({
    services: rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      price: Number(row.price),
      active: Boolean(row.active)
    }))
  });
}));

app.get('/api/settings', requireUser, asyncRoute(async (req, res) => {
  const [rows] = await db.execute('SELECT setting_key, setting_value FROM app_settings');
  res.json({
    settings: Object.fromEntries(rows.map(row => [row.setting_key, row.setting_value]))
  });
}));

app.get('/api/admin/dashboard', requireAdmin, asyncRoute(async (req, res) => {
  const [orderRows] = await db.execute(
    `SELECT COUNT(*) AS order_count,
      COALESCE(SUM(cancelled_at IS NOT NULL), 0) AS cancelled_count,
      COALESCE(SUM(CASE WHEN cancelled_at IS NULL THEN total ELSE 0 END), 0) AS order_value,
      COALESCE(SUM(stage = 0 AND cancelled_at IS NULL), 0) AS stage_0,
      COALESCE(SUM(stage = 1 AND cancelled_at IS NULL), 0) AS stage_1,
      COALESCE(SUM(stage = 2 AND cancelled_at IS NULL), 0) AS stage_2,
      COALESCE(SUM(stage = 3 AND cancelled_at IS NULL), 0) AS stage_3
     FROM orders`
  );
  const [customerRows] = await db.execute(
    "SELECT COUNT(*) AS customer_count FROM users WHERE role = 'customer'"
  );
  const stats = orderRows[0];
  res.json({
    dashboard: {
      orderCount: Number(stats.order_count),
      cancelledCount: Number(stats.cancelled_count),
      customerCount: Number(customerRows[0].customer_count),
      orderValue: Number(stats.order_value),
      byStage: [0, 1, 2, 3].map(stage => Number(stats[`stage_${stage}`]))
    }
  });
}));

app.get('/api/admin/customers', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT users.id, users.email, users.active, users.created_at,
      COUNT(orders.code) AS order_count,
      COALESCE(SUM(CASE WHEN orders.cancelled_at IS NULL THEN orders.total ELSE 0 END), 0) AS order_value
     FROM users
     LEFT JOIN orders ON orders.user_id = users.id
     WHERE users.role = 'customer'
     GROUP BY users.id, users.email, users.active, users.created_at
     ORDER BY users.created_at DESC
     LIMIT 500`
  );
  res.json({
    customers: rows.map(row => ({
      id: row.id,
      email: row.email,
      active: Boolean(row.active),
      createdAt: row.created_at,
      orderCount: Number(row.order_count),
      orderValue: Number(row.order_value)
    }))
  });
}));

app.patch('/api/admin/customers/:id', requireAdmin, asyncRoute(async (req, res) => {
  if (typeof req.body.active !== 'boolean') return apiError(res, 400, 'Status akun tidak valid.');
  const [result] = await db.execute(
    "UPDATE users SET active = ? WHERE id = ? AND role = 'customer'",
    [req.body.active, req.params.id]
  );
  if (!result.affectedRows) return apiError(res, 404, 'Pelanggan tidak ditemukan.');
  res.json({ ok: true });
}));

app.get('/api/admin/staff', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT id, email, active, created_at FROM users
     WHERE role = 'staff' ORDER BY created_at DESC LIMIT 500`
  );
  res.json({
    staff: rows.map(row => ({
      id: row.id,
      email: row.email,
      active: Boolean(row.active),
      createdAt: row.created_at
    }))
  });
}));

app.patch('/api/admin/staff/:id', requireAdmin, asyncRoute(async (req, res) => {
  if (typeof req.body.active !== 'boolean') return apiError(res, 400, 'Status staf tidak valid.');
  const [result] = await db.execute(
    "UPDATE users SET active = ? WHERE id = ? AND role = 'staff'",
    [req.body.active, req.params.id]
  );
  if (!result.affectedRows) return apiError(res, 404, 'Staf tidak ditemukan.');
  res.json({ ok: true });
}));

app.get('/api/admin/reports', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT DATE_FORMAT(created_at, '%Y-%m') AS month,
      COUNT(*) AS order_count,
      COALESCE(SUM(total), 0) AS order_value,
      COALESCE(SUM(stage = 3), 0) AS completed_count
     FROM orders
      WHERE cancelled_at IS NULL
        AND created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 12 MONTH)
     GROUP BY DATE_FORMAT(created_at, '%Y-%m')
     ORDER BY month DESC`
  );
  res.json({
    reports: rows.map(row => ({
      month: row.month,
      orderCount: Number(row.order_count),
      orderValue: Number(row.order_value),
      completedCount: Number(row.completed_count)
    }))
  });
}));

app.patch('/api/admin/settings', requireAdmin, asyncRoute(async (req, res) => {
  const fields = {
    shop_name: { value: req.body.shopName, maxLength: 100 },
    contact_phone: { value: req.body.contactPhone, maxLength: 40 },
    workshop_address: { value: req.body.workshopAddress, maxLength: 300 },
    pickup_schedule: { value: req.body.pickupSchedule, maxLength: 255 }
  };
  for (const [key, field] of Object.entries(fields)) {
    if (typeof field.value !== 'string' || field.value.trim().length > field.maxLength ||
        (key === 'shop_name' && !field.value.trim())) {
      return apiError(res, 400, `Nilai pengaturan ${key} tidak valid.`);
    }
  }
  const client = await db.getConnection();
  let transactionOpen = false;
  try {
    await client.beginTransaction();
    transactionOpen = true;
    for (const [key, field] of Object.entries(fields)) {
      await client.execute(
        'UPDATE app_settings SET setting_value = ? WHERE setting_key = ?',
        [field.value.trim(), key]
      );
    }
    await client.commit();
    transactionOpen = false;
    res.json({ ok: true });
  } catch (error) {
    if (transactionOpen) await client.rollback();
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/admin/services', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    'SELECT id, name, description, price, active FROM services ORDER BY id'
  );
  res.json({
    services: rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      price: Number(row.price),
      active: Boolean(row.active)
    }))
  });
}));

app.post('/api/admin/services', requireAdmin, asyncRoute(async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
  const price = Number(req.body.price);
  if (!name || name.length > 80 || description.length > 255 ||
      !Number.isSafeInteger(price) || price < 1 || price > 10000000) {
    return apiError(res, 400, 'Nama, deskripsi, atau harga layanan tidak valid.');
  }
  const id = `custom-${crypto.randomBytes(6).toString('hex')}`;
  await db.execute(
    'INSERT INTO services (id, name, description, price, active) VALUES (?, ?, ?, ?, TRUE)',
    [id, name, description, price]
  );
  res.status(201).json({ id });
}));

app.patch('/api/admin/services/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = String(req.params.id);
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
  const price = Number(req.body.price);
  const active = req.body.active;
  if (!/^[a-z0-9-]{1,20}$/.test(id) || !name || name.length > 80 ||
      description.length > 255 || !Number.isSafeInteger(price) || price < 1 ||
      price > 10000000 || typeof active !== 'boolean') {
    return apiError(res, 400, 'Nama, deskripsi, harga, atau status layanan tidak valid.');
  }

  const client = await db.getConnection();
  let transactionOpen = false;
  try {
    await client.beginTransaction();
    transactionOpen = true;
    const [rows] = await client.execute('SELECT id, active FROM services FOR UPDATE');
    const service = rows.find(row => row.id === id);
    if (!service) {
      await client.rollback();
      transactionOpen = false;
      return apiError(res, 404, 'Layanan tidak ditemukan.');
    }
    if (!active && Boolean(service.active) && rows.filter(row => Boolean(row.active)).length <= 1) {
      await client.rollback();
      transactionOpen = false;
      return apiError(res, 409, 'Setidaknya satu layanan harus tetap aktif.');
    }
    await client.execute(
      'UPDATE services SET name = ?, description = ?, price = ?, active = ? WHERE id = ?',
      [name, description, price, active, id]
    );
    await client.commit();
    transactionOpen = false;
    res.json({ ok: true });
  } catch (error) {
    if (transactionOpen) await client.rollback();
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/orders/:code/photos/:photoType', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const photoType = String(req.params.photoType);
  if (!['before', 'after'].includes(photoType)) return apiError(res, 404, 'Foto tidak ditemukan.');
  const order = await findOrder(code);
  if (!order) return apiError(res, 404, 'Foto tidak ditemukan.');
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);
  if (!isStaff && order.user_id !== req.session.user.id) return apiError(res, 404, 'Foto tidak ditemukan.');
  const [rows] = await db.execute(
    'SELECT content_type, image_data FROM order_photos WHERE order_code = ? AND photo_type = ?',
    [code, photoType]
  );
  if (!rows.length) return apiError(res, 404, 'Foto belum diunggah.');
  res.set('Content-Type', rows[0].content_type);
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(rows[0].image_data);
}));

app.post(
  '/api/orders/:code/photos/:photoType',
  requireUser,
  express.raw({ type: Array.from(ORDER_PHOTO_TYPES), limit: MAX_ORDER_PHOTO_BYTES }),
  asyncRoute(async (req, res) => {
    if (!['staff', 'admin'].includes(req.session.user.role)) {
      return apiError(res, 403, 'Akses staf diperlukan untuk mengunggah foto.');
    }
    const code = String(req.params.code).toUpperCase();
    const photoType = String(req.params.photoType);
    if (!['before', 'after'].includes(photoType)) return apiError(res, 404, 'Pesanan tidak ditemukan.');
    const order = await findOrder(code);
    if (!order) return apiError(res, 404, 'Pesanan tidak ditemukan.');
    if (order.cancelled_at) return apiError(res, 409, 'Foto tidak dapat diubah pada pesanan yang dibatalkan.');
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return apiError(res, 400, 'Pilih foto yang akan diunggah.');
    }
    const detectedType = identifyImage(req.body);
    const suppliedType = (req.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (!detectedType || detectedType !== suppliedType) {
      return apiError(res, 415, 'Isi file tidak sesuai dengan format foto JPEG, PNG, atau WebP.');
    }
    await db.execute(
      `INSERT INTO order_photos (order_code, photo_type, content_type, image_data, uploaded_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE content_type = VALUES(content_type),
         image_data = VALUES(image_data), uploaded_by = VALUES(uploaded_by),
         updated_at = UTC_TIMESTAMP(3)`,
      [code, photoType, detectedType, req.body, req.session.user.id]
    );
    res.status(201).json({ ok: true });
  })
);

app.get('/api/orders', requireUser, asyncRoute(async (req, res) => {
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);
  const [rows] = isStaff
    ? await db.execute('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200')
    : await db.execute('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC', [req.session.user.id]);
  res.json({ orders: rows.map(orderRow) });
}));

app.post('/api/orders', requireUser, asyncRoute(async (req, res) => {
  if (req.session.user.role !== 'customer') return apiError(res, 403, 'Akun staf tidak dapat membuat pesanan pelanggan.');
  const minimumDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.BUSINESS_TIME_ZONE || 'Asia/Jakarta'
  }).format(new Date());
  const requestedService = typeof req.body.service === 'string' ? req.body.service : '';
  const [serviceRows] = await db.execute(
    'SELECT id, price FROM services WHERE id = ? AND active = TRUE',
    [requestedService]
  );
  const servicePrices = serviceRows.length ? { [serviceRows[0].id]: Number(serviceRows[0].price) } : {};
  const parsed = parseOrder(req.body, minimumDate, servicePrices);
  if (parsed.error) return apiError(res, 400, parsed.error);
  const order = parsed.value;
  const code = 'QW-' + crypto.randomBytes(8).toString('hex').toUpperCase();
  await db.execute(
    `INSERT INTO orders
      (code, user_id, service, material, qty, address, pickup_date, pickup_time, total, payment_method, review, claim)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')`,
    [code, req.session.user.id, order.service, order.material, order.qty, order.address, order.date, order.time, order.total, order.method]
  );
  res.status(201).json({ order: orderRow(await findOrder(code)) });
}));

app.patch('/api/admin/orders/:code', requireAdmin, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const existing = await findOrder(code);
  if (!existing) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  if (existing.cancelled_at) return apiError(res, 409, 'Pesanan yang dibatalkan tidak dapat diedit.');

  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.BUSINESS_TIME_ZONE || 'Asia/Jakarta'
  }).format(new Date());
  const minimumDate = existing.pickup_date < today ? existing.pickup_date : today;
  const [serviceRows] = await db.execute('SELECT id, price, active FROM services');
  const servicePrices = Object.fromEntries(serviceRows
    .filter(row => Boolean(row.active) || row.id === existing.service)
    .map(row => [row.id, Number(row.price)]));
  const parsed = parseOrder(req.body, minimumDate, servicePrices);
  if (parsed.error) return apiError(res, 400, parsed.error);
  const order = parsed.value;
  await db.execute(
    `UPDATE orders SET service = ?, material = ?, qty = ?, address = ?,
      pickup_date = ?, pickup_time = ?, total = ?, payment_method = ?
     WHERE code = ? AND cancelled_at IS NULL`,
    [order.service, order.material, order.qty, order.address, order.date, order.time, order.total, order.method, code]
  );
  res.json({ order: orderRow(await findOrder(code)) });
}));

app.post('/api/admin/orders/:code/cancel', requireAdmin, asyncRoute(async (req, res) => {
  const [result] = await db.execute(
    'UPDATE orders SET cancelled_at = UTC_TIMESTAMP(3) WHERE code = ? AND cancelled_at IS NULL',
    [String(req.params.code).toUpperCase()]
  );
  if (!result.affectedRows) return apiError(res, 404, 'Pesanan tidak ditemukan atau sudah dibatalkan.');
  res.json({ ok: true });
}));

app.delete('/api/admin/orders/:code', requireAdmin, asyncRoute(async (req, res) => {
  const [result] = await db.execute(
    'DELETE FROM orders WHERE code = ?',
    [String(req.params.code).toUpperCase()]
  );
  if (!result.affectedRows) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  res.json({ ok: true });
}));

app.patch('/api/admin/orders/:code/claim', requireAdmin, asyncRoute(async (req, res) => {
  const claimStatus = req.body.claimStatus;
  if (!['pending', 'resolved', 'rejected'].includes(claimStatus)) {
    return apiError(res, 400, 'Status klaim tidak valid.');
  }
  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);
  if (!order) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  if (!order.claim) return apiError(res, 409, 'Pesanan ini tidak memiliki klaim.');
  await db.execute('UPDATE orders SET claim_status = ? WHERE code = ?', [claimStatus, code]);
  res.json({ order: orderRow(await findOrder(code)) });
}));

app.patch('/api/orders/:code', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);
  if (!order) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  if (order.cancelled_at) return apiError(res, 409, 'Pesanan sudah dibatalkan.');
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);
  if (!isStaff && order.user_id !== req.session.user.id) return apiError(res, 404, 'Pesanan tidak ditemukan.');

  if (isStaff) {
    const stage = Number(req.body.stage);
    if (!Number.isInteger(stage) || stage !== Number(order.stage) + 1 || stage > 3) {
      return apiError(res, 400, 'Tahap pesanan tidak valid.');
    }
    await db.execute('UPDATE orders SET stage = ? WHERE code = ?', [stage, code]);
    return res.json({ order: orderRow(await findOrder(code)) });
  }

  if (Number(order.stage) < 3) return apiError(res, 409, 'Ulasan dan klaim tersedia setelah pesanan selesai.');
  const updates = {};
  if (Object.hasOwn(req.body, 'received')) {
    if (typeof req.body.received !== 'boolean') return apiError(res, 400, 'Status penerimaan tidak valid.');
    updates.received = req.body.received;
  }
  if (Object.hasOwn(req.body, 'rating')) {
    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 0 || rating > 5) return apiError(res, 400, 'Rating harus 0 sampai 5.');
    updates.rating = rating;
  }
  if (Object.hasOwn(req.body, 'review')) {
    if (typeof req.body.review !== 'string' || req.body.review.length > 1000) return apiError(res, 400, 'Ulasan maksimal 1000 karakter.');
    updates.review = req.body.review.trim();
  }
  if (Object.hasOwn(req.body, 'claim')) {
    if (typeof req.body.claim !== 'string' || req.body.claim.length > 2000) return apiError(res, 400, 'Klaim maksimal 2000 karakter.');
    updates.claim = req.body.claim.trim();
    updates.claim_status = updates.claim ? 'pending' : 'none';
  }
  const entries = Object.entries(updates);
  if (!entries.length) return apiError(res, 400, 'Tidak ada perubahan yang valid.');
  const setClause = entries.map(([column]) => `\`${column}\` = ?`).join(', ');
  const values = entries.map(([, value]) => value);
  values.push(code);
  await db.execute(`UPDATE orders SET ${setClause} WHERE code = ?`, values);
  res.json({ order: orderRow(await findOrder(code)) });
}));

app.get('/api/reviews', requireUser, asyncRoute(async (req, res) => {
  const [reviews] = await db.execute(
    "SELECT rating, review FROM orders WHERE rating > 0 AND review <> '' ORDER BY created_at DESC LIMIT 20"
  );
  res.json({ reviews });
}));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use('/css', express.static(path.join(__dirname, 'css'), { fallthrough: false }));
app.use('/js', express.static(path.join(__dirname, 'js'), { fallthrough: false }));
app.use('/assets', express.static(path.join(__dirname, 'assets'), { fallthrough: false }));

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  if (Number(error.status || error.statusCode) === 413) {
    return apiError(res, 413, 'Ukuran foto maksimal 3 MB.');
  }
  res.status(500).json({ error: 'Terjadi kesalahan server. Silakan coba lagi.' });
});

async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  for (const statement of schema.split(';').map(part => part.trim()).filter(Boolean)) {
    await db.query(statement);
  }

  const [whatsappSeed] = await db.execute(
    `INSERT IGNORE INTO app_settings (setting_key, setting_value)
     VALUES ('whatsapp_contact_seeded', '1')`
  );
  if (whatsappSeed.affectedRows) {
    await db.execute(
      `UPDATE app_settings SET setting_value = ?
       WHERE setting_key = 'contact_phone' AND setting_value = ''`,
      ['6282218867729']
    );
  }

  const [userColumns] = await db.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'active'`
  );
  if (!userColumns.length) {
    await db.query('ALTER TABLE users ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE');
  }
  const [googleColumns] = await db.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'google_sub'`
  );
  if (!googleColumns.length) {
    await db.query('ALTER TABLE users ADD COLUMN google_sub VARCHAR(255) NULL UNIQUE');
  }

  const [orderColumns] = await db.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
       AND COLUMN_NAME IN ('claim_status', 'cancelled_at')`
  );
  const existingOrderColumns = new Set(orderColumns.map(row => row.COLUMN_NAME));
  if (!existingOrderColumns.has('claim_status')) {
    await db.query(
      "ALTER TABLE orders ADD COLUMN claim_status ENUM('none', 'pending', 'resolved', 'rejected') NOT NULL DEFAULT 'none'"
    );
  }
  if (!existingOrderColumns.has('cancelled_at')) {
    await db.query('ALTER TABLE orders ADD COLUMN cancelled_at DATETIME(3) NULL');
  }
  await db.query(
    "UPDATE orders SET claim_status = 'pending' WHERE claim <> '' AND claim_status = 'none'"
  );

  const [serviceColumns] = await db.execute(
    `SELECT DATA_TYPE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'service'`
  );
  if (serviceColumns.length && serviceColumns[0].DATA_TYPE !== 'varchar') {
    await db.query('ALTER TABLE orders MODIFY service VARCHAR(20) NOT NULL');
  }
}

async function start() {
  await initializeDatabase();
  app.listen(PORT, () => console.log(`Quick Wash listening on port ${PORT}`));
}

if (require.main === module) {
  start().catch(error => {
    console.error('Quick Wash could not start:', error);
    process.exitCode = 1;
  });
}

module.exports = { app, db, initializeDatabase, mysqlPool, sessionStore };
