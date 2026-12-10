'use strict';

require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const express = require('express');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const connectPgSimple = require('connect-pg-simple');
const helmet = require('helmet');
const { Pool } = require('pg');
const { EMAIL_PATTERN, SERVICES, normalizeEmail, parseOrder, validPassword } = require('./lib/domain');

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET;
const INITIAL_ADMIN_TOKEN = process.env.INITIAL_ADMIN_TOKEN;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();

if (!SESSION_SECRET || SESSION_SECRET.length < 32 || SESSION_SECRET.startsWith('replace-with-')) {
  throw new Error('SESSION_SECRET must contain at least 32 characters.');
}
if (INITIAL_ADMIN_TOKEN && (INITIAL_ADMIN_TOKEN.length < 32 || INITIAL_ADMIN_TOKEN.startsWith('replace-with-'))) {
  throw new Error('INITIAL_ADMIN_TOKEN must be random and contain at least 32 characters.');
}
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required.');
}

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

const PgSession = connectPgSimple(session);
app.use(session({
  store: new PgSession({
    pool,
    createTableIfMissing: true,
    tableName: 'user_sessions'
  }),
  name: 'quickwash.sid',
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 8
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
    qty: row.qty,
    address: row.address,
    date: row.pickup_date,
    time: String(row.pickup_time).slice(0, 5),
    total: row.total,
    method: row.payment_method,
    paid: row.payment_status === 'paid',
    stage: row.stage,
    received: row.received,
    rating: row.rating,
    review: row.review,
    claim: row.claim,
    createdAt: row.created_at
  };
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
  const id = crypto.randomUUID();
  try {
    const result = await pool.query(
      'INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, role',
      [id, email, await bcrypt.hash(password, 12), 'customer']
    );
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Sesi tidak dapat dibuat.' });
      req.session.user = sessionUser(result.rows[0]);
      req.session.save(saveErr => {
        if (saveErr) return res.status(500).json({ error: 'Sesi tidak dapat disimpan.' });
        res.status(201).json({ user: req.session.user });
      });
    });
  } catch (error) {
    if (error.code === '23505') return apiError(res, 409, 'Email sudah terdaftar.');
    throw error;
  }
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const result = await pool.query(
    'SELECT id, email, password_hash, role FROM users WHERE email = $1',
    [email]
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.password_hash))) {
    return apiError(res, 401, 'Email atau kata sandi salah.');
  }
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: 'Sesi tidak dapat dibuat.' });
    req.session.user = sessionUser(user);
    req.session.save(saveErr => {
      if (saveErr) return res.status(500).json({ error: 'Sesi tidak dapat disimpan.' });
      res.json({ user: req.session.user });
    });
  });
}));

app.post('/api/auth/logout', requireUser, asyncRoute(async (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: 'Tidak dapat keluar dari sesi.' });
    res.clearCookie('quickwash.sid', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax'
    });
    res.json({ ok: true });
  });
}));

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
  const id = crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [62841027]);
    const count = await client.query("SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin'");
    if (count.rows[0].count > 0) {
      await client.query('ROLLBACK');
      return apiError(res, 409, 'Admin awal sudah dibuat.');
    }
    const result = await client.query(
      'INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, role',
      [id, email, await bcrypt.hash(password, 12), 'admin']
    );
    await client.query('COMMIT');
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Sesi tidak dapat dibuat.' });
      req.session.user = sessionUser(result.rows[0]);
      req.session.save(saveErr => {
        if (saveErr) return res.status(500).json({ error: 'Sesi tidak dapat disimpan.' });
        res.status(201).json({ user: req.session.user });
      });
    });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return apiError(res, 409, 'Email sudah terdaftar.');
    throw error;
  } finally {
    client.release();
  }
}));

app.post('/api/auth/invitations', requireAdmin, asyncRoute(async (req, res) => {
  const token = crypto.randomBytes(32).toString('base64url');
  const id = crypto.randomUUID();
  await pool.query(
    'INSERT INTO invitations (id, token_hash, role, created_by, expires_at) VALUES ($1, $2, $3, $4, NOW() + INTERVAL \'7 days\')',
    [id, tokenHash(token), 'staff', req.session.user.id]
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
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const invite = await client.query(
      'SELECT id, role FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() FOR UPDATE',
      [tokenHash(token)]
    );
    if (!invite.rowCount) {
      await client.query('ROLLBACK');
      return apiError(res, 400, 'Undangan tidak valid atau sudah kedaluwarsa.');
    }
    const id = crypto.randomUUID();
    const created = await client.query(
      'INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, role',
      [id, email, await bcrypt.hash(password, 12), invite.rows[0].role]
    );
    await client.query('UPDATE invitations SET used_at = NOW() WHERE id = $1', [invite.rows[0].id]);
    await client.query('COMMIT');
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Sesi tidak dapat dibuat.' });
      req.session.user = sessionUser(created.rows[0]);
      req.session.save(saveErr => {
        if (saveErr) return res.status(500).json({ error: 'Sesi tidak dapat disimpan.' });
        res.status(201).json({ user: req.session.user });
      });
    });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return apiError(res, 409, 'Email sudah terdaftar.');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/orders', requireUser, asyncRoute(async (req, res) => {
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);
  const result = isStaff
    ? await pool.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200')
    : await pool.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC', [req.session.user.id]);
  res.json({ orders: result.rows.map(orderRow) });
}));

app.post('/api/orders', requireUser, asyncRoute(async (req, res) => {
  if (req.session.user.role !== 'customer') return apiError(res, 403, 'Akun staf tidak dapat membuat pesanan pelanggan.');
  const minimumDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.BUSINESS_TIME_ZONE || 'Asia/Jakarta'
  }).format(new Date());
  const parsed = parseOrder(req.body, minimumDate);
  if (parsed.error) return apiError(res, 400, parsed.error);
  const { service, material, qty, address, date, time, method, total } = parsed.value;
  const code = 'QW-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const result = await pool.query(
    `INSERT INTO orders
      (code, user_id, service, material, qty, address, pickup_date, pickup_time, total, payment_method)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [code, req.session.user.id, service, material, qty, address, date, time, total, method]
  );
  res.status(201).json({ order: orderRow(result.rows[0]) });
}));

app.patch('/api/orders/:code', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const existing = await pool.query('SELECT * FROM orders WHERE code = $1', [code]);
  if (!existing.rowCount) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  const order = existing.rows[0];
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);
  if (!isStaff && order.user_id !== req.session.user.id) return apiError(res, 404, 'Pesanan tidak ditemukan.');

  if (isStaff) {
    const stage = Number(req.body.stage);
    if (!Number.isInteger(stage) || stage !== order.stage + 1 || stage > 3) {
      return apiError(res, 400, 'Tahap pesanan tidak valid.');
    }
    const result = await pool.query('UPDATE orders SET stage = $1 WHERE code = $2 RETURNING *', [stage, code]);
    return res.json({ order: orderRow(result.rows[0]) });
  }

  if (order.stage < 3) return apiError(res, 409, 'Ulasan dan klaim tersedia setelah pesanan selesai.');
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
  const setClause = entries.map(([key], index) => `"${key}" = $${index + 1}`).join(', ');
  const values = entries.map(([, value]) => value);
  values.push(code);
  const result = await pool.query(`UPDATE orders SET ${setClause} WHERE code = $${values.length} RETURNING *`, values);
  res.json({ order: orderRow(result.rows[0]) });
}));

app.get('/api/reviews', requireUser, asyncRoute(async (req, res) => {
  const result = await pool.query(
    'SELECT rating, review FROM orders WHERE rating > 0 AND review <> \'\' ORDER BY created_at DESC LIMIT 20'
  );
  res.json({ reviews: result.rows });
}));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use('/css', express.static(path.join(__dirname, 'css'), { fallthrough: false }));
app.use('/js', express.static(path.join(__dirname, 'js'), { fallthrough: false }));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Terjadi kesalahan server. Silakan coba lagi.' });
});

async function start() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);
  app.listen(PORT, () => console.log(`Quick Wash listening on port ${PORT}`));
}

if (require.main === module) {
  start().catch(error => {
    console.error('Quick Wash could not start:', error);
    process.exitCode = 1;
  });
}

module.exports = { app, pool };
