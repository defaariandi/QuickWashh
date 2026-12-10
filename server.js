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
const MySQLSessionStore = require('./lib/mysql-session-store');

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET;
const INITIAL_ADMIN_TOKEN = process.env.INITIAL_ADMIN_TOKEN;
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
  next();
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
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return requireJson(req, res, next);
  next();
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.session.user || null });
});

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
    'SELECT id, email, password_hash, role FROM users WHERE email = ?',
    [email]
  );
  const user = rows[0];
  if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.password_hash))) {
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
  const parsed = parseOrder(req.body, minimumDate);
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

app.patch('/api/orders/:code', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);
  if (!order) return apiError(res, 404, 'Pesanan tidak ditemukan.');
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

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Terjadi kesalahan server. Silakan coba lagi.' });
});

async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  for (const statement of schema.split(';').map(part => part.trim()).filter(Boolean)) {
    await db.query(statement);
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
