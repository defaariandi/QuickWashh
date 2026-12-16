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
const midtransClient = require('midtrans-client');

const {
  EMAIL_PATTERN,
  SERVICES,
  normalizeEmail,
  parseOrder,
  validPassword
} = require('./lib/domain');

const { identifyImage } = require('./lib/image-validation');
const MySQLSessionStore = require('./lib/mysql-session-store');
const { enabledPaymentsFor } = require('./lib/payment-methods');
const {
  memberProgress,
  memberDiscount
} = require('./lib/loyalty');

const PORT = Number(process.env.PORT || 3000);
const MAX_ORDER_PHOTO_BYTES = 3 * 1024 * 1024;
const COURIER_LOCATION_RETENTION_MS = 60 * 1000;
const ORDER_PHOTO_KINDS = ['before', 'after', 'pickup', 'delivery', 'review'];
const ORDER_PHOTO_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp'
]);
const TRACKING_EVENT_TYPES = new Set([
  'courier_assigned',
  'pickup_en_route',
  'picked_up',
  'arrived_at_workshop',
  'cleaning_started',
  'quality_check',
  'out_for_delivery',
  'delivered',
  'note'
]);
const SESSION_SECRET = process.env.SESSION_SECRET;
const INITIAL_ADMIN_TOKEN = process.env.INITIAL_ADMIN_TOKEN;

const DB_HOST = process.env.DB_HOST;
const DB_USER = process.env.DB_USER;
const DB_NAME = process.env.DB_NAME;
const DB_SSL = process.env.DB_SSL === 'true';

const MIDTRANS_IS_PRODUCTION =
  process.env.MIDTRANS_IS_PRODUCTION === 'true';

const MIDTRANS_SERVER_KEY = process.env.MIDTRANS_SERVER_KEY;
const MIDTRANS_CLIENT_KEY = process.env.MIDTRANS_CLIENT_KEY;

const midtransConfigured = Boolean(
  MIDTRANS_SERVER_KEY && MIDTRANS_CLIENT_KEY
);

const app = express();

if (
  !SESSION_SECRET ||
  SESSION_SECRET.length < 32 ||
  SESSION_SECRET.startsWith('replace-with-')
) {
  throw new Error(
    'SESSION_SECRET must contain at least 32 random characters.'
  );
}

if (
  INITIAL_ADMIN_TOKEN &&
  (
    INITIAL_ADMIN_TOKEN.length < 32 ||
    INITIAL_ADMIN_TOKEN.startsWith('replace-with-')
  )
) {
  throw new Error(
    'INITIAL_ADMIN_TOKEN must be random and contain at least 32 characters.'
  );
}

if (!DB_HOST || !DB_USER || !DB_NAME) {
  throw new Error('DB_HOST, DB_USER, and DB_NAME are required.');
}

if (process.env.NODE_ENV === 'production' && !DB_SSL) {
  throw new Error(
    'Set DB_SSL=true when connecting to an online database in production.'
  );
}

if (
  process.env.NODE_ENV === 'production' &&
  !midtransConfigured
) {
  throw new Error(
    'MIDTRANS_SERVER_KEY and MIDTRANS_CLIENT_KEY are required in production.'
  );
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
  timezone: 'Z',
  connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT || 10000),
  acquireTimeout: Number(process.env.DB_ACQUIRE_TIMEOUT || 10000)
});

const db = mysqlPool.promise();

const snap = midtransConfigured
  ? new midtransClient.Snap({
      isProduction: MIDTRANS_IS_PRODUCTION,
      serverKey: MIDTRANS_SERVER_KEY,
      clientKey: MIDTRANS_CLIENT_KEY
    })
  : null;

app.disable('x-powered-by');

app.set(
  'trust proxy',
  process.env.NODE_ENV === 'production' ? 1 : false
);

const midtransAppOrigin = MIDTRANS_IS_PRODUCTION
  ? 'https://app.midtrans.com'
  : 'https://app.sandbox.midtrans.com';

const midtransApiOrigin = MIDTRANS_IS_PRODUCTION
  ? 'https://api.midtrans.com'
  : 'https://api.sandbox.midtrans.com';

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", midtransAppOrigin],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', midtransAppOrigin],
      connectSrc: ["'self'", midtransAppOrigin, midtransApiOrigin],
      frameSrc: ["'self'", midtransAppOrigin, 'https://www.openstreetmap.org'],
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
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function apiError(res, status, message) {
  return res.status(status).json({ error: message });
}

function requireJson(req, res, next) {
  if (!req.is('application/json')) {
    return apiError(res, 415, 'Permintaan harus berupa JSON.');
  }

  if (
    !req.body ||
    typeof req.body !== 'object' ||
    Array.isArray(req.body)
  ) {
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
  if (!req.session.user) {
    return apiError(res, 401, 'Silakan masuk terlebih dahulu.');
  }

  db.execute(
    'SELECT active FROM users WHERE id = ?',
    [req.session.user.id]
  )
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
  if (
    !req.session.user ||
    req.session.user.role !== 'admin'
  ) {
    return apiError(res, 403, 'Akses admin diperlukan.');
  }

  next();
}

function sessionUser(row) {
  return {
    id: row.id,
    email: row.email,
    role: row.role
  };
}

function tokenHash(token) {
  return crypto
    .createHash('sha256')
    .update(token)
    .digest('hex');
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
    memberDiscount: Number(row.member_discount || 0),
    memberRewardMilestone: row.member_reward_milestone === null
      ? null
      : Number(row.member_reward_milestone),
    method: row.payment_method,
    paid: row.payment_status === 'paid',
    stage: Number(row.stage),
    received: Boolean(row.received),
    rating: Number(row.rating),
    review: row.review,
    reviewPhotoToken: row.review_photo_token,
    claim: row.claim,
    claimStatus: row.claim_status,
    pickupEnRoute: Boolean(Number(row.pickup_en_route)),
    deliveryEnRoute: Boolean(Number(row.delivery_en_route)),
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at
  };
}

async function insertTrackingEvent(executor, event) {
  await executor.execute(
    `INSERT INTO order_tracking_events
      (order_code, event_type, note, location, courier_name, courier_phone,
       latitude, longitude, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      event.orderCode,
      event.type,
      event.note || '',
      event.location || '',
      event.courierName || '',
      event.courierPhone || '',
      event.latitude,
      event.longitude,
      event.createdBy
    ]
  );
}

function establishSession(req, res, user, status = 200) {
  req.session.regenerate(error => {
    if (error) {
      return res.status(500).json({
        error: 'Sesi tidak dapat dibuat.'
      });
    }

    req.session.user = sessionUser(user);

    req.session.save(saveError => {
      if (saveError) {
        return res.status(500).json({
          error: 'Sesi tidak dapat disimpan.'
        });
      }

      res.status(status).json({
        user: req.session.user
      });
    });
  });
}

function isDuplicateEntry(error) {
  return error && error.code === 'ER_DUP_ENTRY';
}

async function findOrder(code) {
  const [rows] = await db.execute(
    'SELECT * FROM orders WHERE code = ?',
    [code]
  );

  return rows[0] || null;
}

function isSuccessfulMidtransPayment(transaction) {
  return (
    transaction.transaction_status === 'settlement' ||
    (
      transaction.transaction_status === 'capture' &&
      transaction.fraud_status === 'accept'
    )
  );
}

async function updateMidtransPayment(transaction) {
  const code = String(
    transaction.order_id || ''
  ).toUpperCase();

  if (!/^QW-[A-F0-9]{16}$/.test(code)) {
    throw new Error('Kode pesanan Midtrans tidak valid.');
  }

  const order = await findOrder(code);

  if (!order) {
    throw new Error('Pesanan tidak ditemukan.');
  }

  if (
    Number(transaction.gross_amount) !== Number(order.total) ||
    (
      transaction.currency &&
      transaction.currency !== 'IDR'
    )
  ) {
    throw new Error(
      'Nominal atau mata uang pembayaran tidak sesuai.'
    );
  }

  const paid =
    order.payment_status === 'paid' ||
    isSuccessfulMidtransPayment(transaction);

  await db.execute(
    `UPDATE orders
     SET payment_status = ?,
         midtrans_transaction_id = ?,
         midtrans_transaction_status = ?,
         midtrans_payment_type = ?,
         payment_updated_at = UTC_TIMESTAMP(3)
     WHERE code = ?`,
    [
      paid ? 'paid' : 'pending',
      transaction.transaction_id || null,
      transaction.transaction_status || null,
      transaction.payment_type || null,
      code
    ]
  );

  return findOrder(code);
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.'
  }
});

app.use('/api', requireSameOrigin);

let lastCourierLocationCleanup = 0;
app.use('/api', (req, res, next) => {
  const now = Date.now();
  if (now - lastCourierLocationCleanup >= COURIER_LOCATION_RETENTION_MS) {
    lastCourierLocationCleanup = now;
    (async () => {
      try {
        await db.execute(
          `DELETE FROM order_courier_locations
           WHERE updated_at < UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE`
        );
      } catch (error) {
        console.error('Courier location cleanup:', error.message);
      }
    })();
  }
  next();
});

app.use('/api', (req, res, next) => {
  if (
    req.method === 'POST' &&
    /^\/orders\/[^/]+\/photos\/(?:before|after|pickup|delivery|review)$/.test(req.path)
  ) {
    const contentType = (req.get('content-type') || '')
      .split(';', 1)[0]
      .trim()
      .toLowerCase();

    if (!ORDER_PHOTO_TYPES.has(contentType)) {
      return apiError(
        res,
        415,
        'Foto harus berupa JPEG, PNG, atau WebP.'
      );
    }

    return next();
  }

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return requireJson(req, res, next);
  }

  next();
});

app.get('/api/auth/me', (req, res) => {
  if (!req.session.user) return res.json({ user: null });

  db.execute(
    'SELECT active FROM users WHERE id = ?',
    [req.session.user.id]
  )
    .then(([rows]) => {
      if (!rows.length || !Boolean(rows[0].active)) {
        return req.session.destroy(error => {
          if (error) {
            return res.status(500).json({
              error: 'Sesi tidak dapat dihapus.'
            });
          }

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
      res.status(500).json({
        error: 'Sesi tidak dapat diperiksa.'
      });
    });
});

app.post('/api/auth/register', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;

  if (
    !EMAIL_PATTERN.test(email) ||
    email.length > 254 ||
    !validPassword(password)
  ) {
    return apiError(
      res,
      400,
      'Masukkan email valid dan kata sandi minimal 12 karakter.'
    );
  }

  const user = {
    id: crypto.randomUUID(),
    email,
    role: 'customer'
  };

  try {
    await db.execute(
      'INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [
        user.id,
        email,
        await bcrypt.hash(password, 12),
        user.role
      ]
    );

    establishSession(req, res, user, 201);
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return apiError(res, 409, 'Email sudah terdaftar.');
    }

    throw error;
  }
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);

  let rows;
  try {
    [rows] = await db.execute(
      'SELECT id, email, password_hash, role, active FROM users WHERE email = ?',
      [email]
    );
  } catch (dbError) {
    return apiError(
      res,
      503,
      'Database tidak dapat diakses saat ini. Coba lagi dalam beberapa saat.'
    );
  }

  const user = rows[0];

  if (
    !user ||
    !Boolean(user.active) ||
    !(await bcrypt.compare(
      String(req.body.password || ''),
      user.password_hash
    ))
  ) {
    return apiError(res, 401, 'Email atau kata sandi salah.');
  }

  establishSession(req, res, user);
}));

app.post('/api/auth/logout', requireUser, (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({
        error: 'Tidak dapat keluar dari sesi.'
      });
    }

    res.clearCookie('quickwash.sid', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax'
    });

    res.json({ ok: true });
  });
});

app.post('/api/auth/setup-admin', authLimiter, asyncRoute(async (req, res) => {
  if (!INITIAL_ADMIN_TOKEN) {
    return apiError(res, 404, 'Setup admin tidak diaktifkan.');
  }

  const supplied = Buffer.from(String(req.body.setupToken || ''));
  const expected = Buffer.from(INITIAL_ADMIN_TOKEN);

  if (
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) {
    return apiError(res, 403, 'Token setup tidak valid.');
  }

  const email = normalizeEmail(req.body.email);
  const password = req.body.password;

  if (
    !EMAIL_PATTERN.test(email) ||
    email.length > 254 ||
    !validPassword(password)
  ) {
    return apiError(
      res,
      400,
      'Masukkan email valid dan kata sandi minimal 12 karakter.'
    );
  }

  const client = await db.getConnection();
  const lockName = 'quickwash_initial_admin';
  let lockAcquired = false;
  let transactionOpen = false;

  const user = {
    id: crypto.randomUUID(),
    email,
    role: 'admin'
  };

  try {
    const [lockRows] = await client.execute(
      'SELECT GET_LOCK(?, 10) AS acquired',
      [lockName]
    );

    lockAcquired = Number(lockRows[0].acquired) === 1;

    if (!lockAcquired) {
      return apiError(
        res,
        503,
        'Setup admin sedang diproses. Coba lagi.'
      );
    }

    await client.beginTransaction();
    transactionOpen = true;

    const [countRows] = await client.execute(
      "SELECT COUNT(*) AS count FROM users WHERE role = 'admin'"
    );

    if (Number(countRows[0].count) > 0) {
      await client.rollback();
      transactionOpen = false;

      return apiError(res, 409, 'Admin awal sudah dibuat.');
    }

    await client.execute(
      'INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [
        user.id,
        user.email,
        await bcrypt.hash(password, 12),
        user.role
      ]
    );

    await client.commit();
    transactionOpen = false;

    establishSession(req, res, user, 201);
  } catch (error) {
    if (transactionOpen) await client.rollback();

    if (isDuplicateEntry(error)) {
      return apiError(res, 409, 'Email sudah terdaftar.');
    }

    throw error;
  } finally {
    try {
      if (lockAcquired) {
        await client.execute(
          'SELECT RELEASE_LOCK(?)',
          [lockName]
        );
      }
    } finally {
      client.release();
    }
  }
}));

app.post('/api/auth/invitations', requireAdmin, asyncRoute(async (req, res) => {
  const token = crypto.randomBytes(32).toString('base64url');

  await db.execute(
    `INSERT INTO invitations
      (id, token_hash, role, created_by, expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 7 DAY))`,
    [
      crypto.randomUUID(),
      tokenHash(token),
      'staff',
      req.session.user.id
    ]
  );

  res.status(201).json({
    token,
    expiresInDays: 7
  });
}));

app.post('/api/auth/accept-invitation', authLimiter, asyncRoute(async (req, res) => {
  const token = typeof req.body.token === 'string'
    ? req.body.token
    : '';

  const email = normalizeEmail(req.body.email);
  const password = req.body.password;

  if (
    !token ||
    !EMAIL_PATTERN.test(email) ||
    email.length > 254 ||
    !validPassword(password)
  ) {
    return apiError(
      res,
      400,
      'Undangan, email valid, dan kata sandi minimal 12 karakter diperlukan.'
    );
  }

  const client = await db.getConnection();
  let transactionOpen = false;

  try {
    await client.beginTransaction();
    transactionOpen = true;

    const [invites] = await client.execute(
      `SELECT id, role FROM invitations
       WHERE token_hash = ?
         AND used_at IS NULL
         AND expires_at > UTC_TIMESTAMP(3)
       FOR UPDATE`,
      [tokenHash(token)]
    );

    if (!invites.length) {
      await client.rollback();
      transactionOpen = false;

      return apiError(
        res,
        400,
        'Undangan tidak valid atau sudah kedaluwarsa.'
      );
    }

    const user = {
      id: crypto.randomUUID(),
      email,
      role: invites[0].role
    };

    await client.execute(
      'INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [
        user.id,
        email,
        await bcrypt.hash(password, 12),
        user.role
      ]
    );

    await client.execute(
      'UPDATE invitations SET used_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [invites[0].id]
    );

    await client.commit();
    transactionOpen = false;

    establishSession(req, res, user, 201);
  } catch (error) {
    if (transactionOpen) await client.rollback();

    if (isDuplicateEntry(error)) {
      return apiError(res, 409, 'Email sudah terdaftar.');
    }

    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/services', requireUser, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    'SELECT id, name, description, price, image, active FROM services ORDER BY id'
  );

  res.json({
    services: rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      price: Number(row.price),
      image: row.image || '',
      active: Boolean(row.active)
    }))
  });
}));

app.get('/api/settings', requireUser, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    'SELECT setting_key, setting_value FROM app_settings'
  );

  res.json({
    settings: Object.fromEntries(
      rows.map(row => [row.setting_key, row.setting_value])
    )
  });
}));

app.post('/api/faq/chat', requireUser, asyncRoute(async (req, res) => {
  const message = typeof req.body.message === 'string'
    ? req.body.message.trim()
    : '';

  if (!message) {
    return apiError(res, 400, 'Pesan tidak boleh kosong.');
  }

  const lower = message.toLowerCase();
  const reply = generateFaqReply(lower);

  res.json({
    reply,
    createdAt: new Date().toISOString()
  });
}));

function generateFaqReply(text) {
  const patterns = [
    { test: /halo|hai|hi|hello|selamat|pagi|siang|sore|malam/, reply: 'Halo! Saya asisten AI Quick Wash. Ada yang bisa saya bantu tentang layanan cuci sepatu?' },
    { test: /harga|tarif|biaya|berapa|mahal|murah/, reply: 'Harga layanan kami: Fast Clean Rp 25.000, Deep Clean Rp 40.000, dan Repaint &amp; Repair Rp 85.000 per pasang. Harga dapat dilihat lengkap di menu Layanan.' },
    { test: /layanan|jenis|fast clean|deep clean|repaint/, reply: 'Kami menawarkan tiga layanan: Fast Clean (cuci permukaan, 1 hari), Deep Clean (cuci menyeluruh dalam dan luar), dan Repaint &amp; Repair (pengecatan ulang dan perbaikan ringan). Pilih sesuai kebutuhan sepatu Anda.' },
    { test: /cara pesan|order|pemesanan|membuat pesanan|langkah/, reply: 'Cara memesan: pilih layanan, pilih bahan sepatu, atur jumlah pasang, isi alamat dan jadwal jemput, lalu selesaikan pembayaran. Setelah itu pantau status pesanan melalui menu Lacak Pesanan.' },
    { test: /pembayaran|bayar|qris|ewallet|gopay|shopeepay|dana|transfer|virtual account|va/, reply: 'Metode pembayaran: QRIS, E-wallet (GoPay, ShopeePay, DANA sesuai ketersediaan), dan Transfer bank melalui Virtual Account. Pembaharan diproses melalui Midtrans Snap.' },
    { test: /jemput|antaran|pickup|delivery|kurir|jadwal/, reply: 'Jemput-antar diatur oleh kurir Quick Wash. Anda pilih tanggal dan jam jemput saat memesan, lalu kurir akan mengonfirmasi jadwal. Sepatu akan diantar kembali setelah selesai dicuci.' },
    { test: /garansi|kerusakan|rusak|claim|klaim/, reply: 'Quick Wash menyediakan garansi kerusakan. Jika sepatu rusak selama proses cuci, ajukan klaim garansi melalui halaman detail hasil pesanan. Tim kami akan meninjau dan memberikan kompensasi sesuai ketentuan.' },
    { test: /status pesanan|lacak|tracking|where is|dimana pesan/, reply: 'Lacak status pesanan dengan memasukkan kode pesanan di menu Lacak Pesanan. Anda akan melihat tahap saat ini: Dijemput, Dicuci, Kontrol kualitas, atau Diantar.' },
    { test: /diskon|member|member reward|10%|poin/, reply: 'Pelanggan member mendapatkan diskon 10% melalui program Member Reward. Kumpulkan poin dari setiap pesanan selesai untuk mendapatkan diskon pada pesanan berikutnya.' },
    { test: /kontak|whatsapp|telepon|hubungi|admin|customer service/, reply: 'Hubungi admin Quick Wash melalui WhatsApp admin di halaman beranda, atau kontak kami melalui informasi toko di panel admin. Kami siap membantu Anda.' },
    { test: /bahan|canvas|kulit|suede|mesh|knit|lainnya/, reply: 'Kami mencuci berbagai bahan sepatu: Canvas, Kulit, Suede, Mesh/Knit, dan Lainnya. Setiap bahan memiliki panduan perawatan khusus yang bisa dilihat saat memilih bahan pada halaman pemesanan.' },
    { test: /waktu|lama|berapa hari|selesai|estimasi/, reply: 'Waktu pengerjaan bergantung layanan: Fast Clean selesai dalam 1 hari, Deep Clean biasanya 2-3 hari, dan Repaint &amp; Repair sesuai kerusakan. Jadwal lebih detail akan dikonfirmasi admin.' },
    { test: /batal|cancel|membatalkan/, reply: 'Pesanan dapat dibatalkan sebelum status berubah dari "Dijemput". Hubungi admin melalui panel admin atau WhatsApp untuk membatalkan pesanan Anda.' },
    { test: /foto|foto sepatu|before|after|sebelum|sesudah/, reply: 'Foto sebelum dan setelah cuci tersedia di detail pesanan setelah pesanan selesai. Anda dapat melihatnya melalui menu hasil pesanan.' },
    { test: /alamat|lokasi|workshop|tempat|di mana/, reply: 'Alamat workshop Quick Wash dapat diatur oleh admin di pengaturan toko. Untuk saat ini, layanan jemput-antar datang langsung ke alamat Anda, jadi tidak perlu datang ke workshop.' },
    { test: /terima kasih|makasih|thanks|ok|siap/, reply: 'Sama-sama! Ada lagi yang ingin Anda tanyakan tentang Quick Wash?' },
    { test: /bye|keluar|selamat tinggal|sampai jumpa/, reply: 'Sampai jumpa! Terima kasih telah menggunakan layanan Quick Wash. Semoga sepatu Anda selalu bersih dan nyaman.' },
    { test: /tentang|perusahaan|profil|siapa|quick wash/, reply: 'Quick Wash adalah layanan cuci sepatu profesional dan terpercaya. Kami merawat sepatu favorit Anda dengan hati-hati, menyediakan layanan Fast Clean, Deep Clean, dan Repaint &amp; Repair untuk berbagai bahan sepatu. Setiap pesanan dilengkapi jadwal jemput-antar, pembaruan status real-time, dan garansi kerusakan.' },
    { test: /keunggulan|mengapa pilih|alasan|lebih baik/, reply: 'Alasan memilih Quick Wash: layanan profesional untuk berbagai bahan sepatu, jemput-antar ke alamat Anda, pembaruan status pesanan secara real-time, foto hasil cuci sebelum dan sesudah, dan garansi kerusakan dengan kompensasi sesuai ketentuan.' },
    { test: /jam operasional|buka|tutup|waktu buka|hari/, reply: 'Quick Wash melayani pemesanan online 24 jam melalui website. Jadwal jemput dan antaran dikonfirmasi oleh admin dan kurir sesuai ketersediaan. Hubungi admin untuk informasi lebih lanjut.' },
    { test: /testimoni|ulasan|review|pelanggan/, reply: 'Ulasan pelanggan dapat dilihat di halaman Review di website. Setiap ulasan datang dari pelanggan yang telah menggunakan layanan Quick Wash.' }
  ];

  for (const p of patterns) {
    if (p.test.test(text)) {
      return p.reply;
    }
  }

  return 'Saya masih belajar sebagai asisten Quick Wash. Pertanyaan Anda di luar cakupan yang saya ketahui, namun tim kami siap membantu. Silakan hubungi admin Quick Wash melalui WhatsApp atau kontak toko di panel admin untuk bantuan lebih lanjut. Atau coba tanyakan tentang harga layanan, cara memesan, pembayaran, jadwal jemput, garansi, atau status pesanan.';
}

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
      byStage: [0, 1, 2, 3].map(
        stage => Number(stats[`stage_${stage}`])
      )
    }
  });
}));

app.get('/api/admin/customers', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT users.id, users.email, users.active, users.created_at,
      COUNT(orders.code) AS order_count,
      COALESCE(SUM(
        CASE WHEN orders.cancelled_at IS NULL
        THEN orders.total ELSE 0 END
      ), 0) AS order_value,
      COUNT(CASE
        WHEN orders.payment_status = 'paid'
          AND orders.stage = 3
          AND orders.cancelled_at IS NULL
        THEN orders.code
      END) AS completed_paid_count,
      COUNT(DISTINCT CASE
        WHEN orders.member_reward_milestone IS NOT NULL
          AND orders.cancelled_at IS NULL
        THEN orders.member_reward_milestone
      END) AS reserved_reward_count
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
      orderValue: Number(row.order_value),
      completedOrders: Number(row.completed_paid_count),
      availableRewards: Math.max(
        0,
        Math.floor(Number(row.completed_paid_count) / 10) -
          Number(row.reserved_reward_count)
      )
    }))
  });
}));

app.patch('/api/admin/customers/:id', requireAdmin, asyncRoute(async (req, res) => {
  if (typeof req.body.active !== 'boolean') {
    return apiError(res, 400, 'Status akun tidak valid.');
  }

  const [result] = await db.execute(
    "UPDATE users SET active = ? WHERE id = ? AND role = 'customer'",
    [req.body.active, req.params.id]
  );

  if (!result.affectedRows) {
    return apiError(res, 404, 'Pelanggan tidak ditemukan.');
  }

  res.json({ ok: true });
}));

app.patch('/api/admin/customers/:id/password', requireAdmin, asyncRoute(async (req, res) => {
  const password = String(req.body.password || '');

  if (!validPassword(password)) {
    return apiError(
      res,
      400,
      'Kata sandi baru minimal 12 karakter.'
    );
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const [result] = await db.execute(
    "UPDATE users SET password_hash = ? WHERE id = ? AND role = 'customer'",
    [passwordHash, req.params.id]
  );

  if (!result.affectedRows) {
    return apiError(res, 404, 'Pelanggan tidak ditemukan.');
  }

  res.json({ ok: true });
}));

app.get('/api/admin/staff', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT id, email, active, created_at FROM users
     WHERE role = 'staff'
     ORDER BY created_at DESC
     LIMIT 500`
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
  if (typeof req.body.active !== 'boolean') {
    return apiError(res, 400, 'Status staf tidak valid.');
  }

  const [result] = await db.execute(
    "UPDATE users SET active = ? WHERE id = ? AND role = 'staff'",
    [req.body.active, req.params.id]
  );

  if (!result.affectedRows) {
    return apiError(res, 404, 'Staf tidak ditemukan.');
  }

  res.json({ ok: true });
}));

app.get('/api/admin/reports', requireAdmin, asyncRoute(async (req, res) => {
  const period = req.query.period === 'day' ? 'day' : req.query.period === 'year' ? 'year' : 'month';

  let groupExpr;
  let dateFormat;
  if (period === 'day') {
    groupExpr = 'DATE(created_at)';
    dateFormat = '%Y-%m-%d';
  } else if (period === 'year') {
    groupExpr = 'YEAR(created_at)';
    dateFormat = '%Y';
  } else {
    groupExpr = 'DATE_FORMAT(created_at, "%Y-%m")';
    dateFormat = '%Y-%m';
  }

  const [rows] = await db.execute(
    `SELECT ${groupExpr} AS label,
      COUNT(*) AS order_count,
      COALESCE(SUM(total), 0) AS revenue,
      COALESCE(SUM(stage = 3), 0) AS completed_count
     FROM orders
     WHERE cancelled_at IS NULL
     GROUP BY label
     ORDER BY label DESC
     LIMIT 12`
  );

  const [revenueRow] = await db.execute(
    `SELECT COALESCE(SUM(total), 0) AS total_revenue
     FROM orders
     WHERE cancelled_at IS NULL`
  );

  const [expenseRow] = await db.execute(
    `SELECT COALESCE(SUM(amount), 0) AS total_expenses FROM expenses`
  );

  const totalRevenue = Number(revenueRow[0].total_revenue);
  const totalExpenses = Number(expenseRow[0].total_expenses);
  const netProfit = totalRevenue - totalExpenses;

  const periodCount = Math.max(rows.length, 1);
  const avgMonthlyRevenue = totalRevenue / periodCount;
  const avgMonthlyExpenses = totalExpenses / periodCount;
  const avgMonthlyNet = avgMonthlyRevenue - avgMonthlyExpenses;

  let profitStatus = 'imbang';
  let breakEvenMonths = null;

  if (netProfit > 0) {
    profitStatus = 'laba';
  } else if (netProfit < 0) {
    profitStatus = 'rugi';
    if (avgMonthlyNet > 0) {
      breakEvenMonths = Math.ceil(Math.abs(netProfit) / avgMonthlyNet);
    }
  }

  res.json({
    period,
    reports: rows.map(row => ({
      label: row.label,
      orderCount: Number(row.order_count),
      completedCount: Number(row.completed_count),
      revenue: Number(row.revenue)
    })),
    summary: {
      totalRevenue,
      totalExpenses,
      netProfit,
      profitStatus,
      avgMonthlyNet,
      breakEvenMonths,
      orderCount: rows.reduce((sum, r) => sum + r.orderCount, 0),
      completedCount: rows.reduce((sum, r) => sum + r.completedCount, 0)
    }
  });
}));

app.get('/api/admin/expenses', requireAdmin, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT e.id, e.category, e.description, e.amount, e.incurred_at, e.created_at,
      u.email AS created_by_email
     FROM expenses e
     JOIN users u ON u.id = e.created_by
     ORDER BY e.incurred_at DESC, e.created_at DESC`
  );

  res.json({
    expenses: rows.map(row => ({
      id: row.id,
      category: row.category,
      description: row.description,
      amount: Number(row.amount),
      incurredAt: row.incurred_at,
      createdAt: row.created_at,
      createdByEmail: row.created_by_email
    }))
  });
}));

app.post('/api/admin/expenses', requireAdmin, asyncRoute(async (req, res) => {
  const category = req.body.category;
  const description = typeof req.body.description === 'string'
    ? req.body.description.trim()
    : '';
  const amount = Number(req.body.amount);
  const incurredAt = req.body.incurred_at;

  const validCategories = [
    'Bahan pembersih', 'Listrik', 'Air', 'Gaji staf', 'Sewa', 'Transportasi', 'Lainnya'
  ];

  if (
    !validCategories.includes(category) ||
    !description ||
    description.length > 255 ||
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    amount > 1000000000 ||
    !incurredAt
  ) {
    return apiError(res, 400, 'Data pengeluaran tidak valid.');
  }

  const id = `exp-${crypto.randomBytes(6).toString('hex')}`;

  await db.execute(
    `INSERT INTO expenses (id, category, description, amount, incurred_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, category, description, amount, incurredAt, req.session.user.id]
  );

  res.status(201).json({ id });
}));

app.patch('/api/admin/expenses/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = String(req.params.id);

  const category = req.body.category;
  const description = typeof req.body.description === 'string'
    ? req.body.description.trim()
    : '';
  const amount = Number(req.body.amount);
  const incurredAt = req.body.incurred_at;

  const validCategories = [
    'Bahan pembersih', 'Listrik', 'Air', 'Gaji staf', 'Sewa', 'Transportasi', 'Lainnya'
  ];

  if (
    !/^exp-[a-f0-9]{12}$/.test(id) ||
    !validCategories.includes(category) ||
    !description ||
    description.length > 255 ||
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    amount > 1000000000 ||
    !incurredAt
  ) {
    return apiError(res, 400, 'Data pengeluaran tidak valid.');
  }

  const [result] = await db.execute(
    `UPDATE expenses
     SET category = ?, description = ?, amount = ?, incurred_at = ?
     WHERE id = ?`,
    [category, description, amount, incurredAt, id]
  );

  if (result.affectedRows === 0) {
    return apiError(res, 404, 'Pengeluaran tidak ditemukan.');
  }

  res.json({ ok: true });
}));

app.delete('/api/admin/expenses/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = String(req.params.id);

  if (!/^exp-[a-f0-9]{12}$/.test(id)) {
    return apiError(res, 400, 'ID pengeluaran tidak valid.');
  }

  const [result] = await db.execute('DELETE FROM expenses WHERE id = ?', [id]);

  if (result.affectedRows === 0) {
    return apiError(res, 404, 'Pengeluaran tidak ditemukan.');
  }

  res.json({ ok: true });
}));

app.patch('/api/admin/settings', requireAdmin, asyncRoute(async (req, res) => {
  const fields = {
    shop_name: {
      value: req.body.shopName,
      maxLength: 100
    },
    contact_phone: {
      value: req.body.contactPhone,
      maxLength: 40
    },
    workshop_address: {
      value: req.body.workshopAddress,
      maxLength: 300
    },
    pickup_schedule: {
      value: req.body.pickupSchedule,
      maxLength: 255
    }
  };

  for (const [key, field] of Object.entries(fields)) {
    if (
      typeof field.value !== 'string' ||
      field.value.trim().length > field.maxLength ||
      (key === 'shop_name' && !field.value.trim())
    ) {
      return apiError(
        res,
        400,
        `Nilai pengaturan ${key} tidak valid.`
      );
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
    'SELECT id, name, description, price, image, active FROM services ORDER BY id'
  );

  res.json({
    services: rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      price: Number(row.price),
      image: row.image || '',
      active: Boolean(row.active)
    }))
  });
}));

app.post('/api/admin/services', requireAdmin, asyncRoute(async (req, res) => {
  const name = typeof req.body.name === 'string'
    ? req.body.name.trim()
    : '';

  const description = typeof req.body.description === 'string'
    ? req.body.description.trim()
    : '';

  const price = Number(req.body.price);

  const image = typeof req.body.image === 'string'
    ? req.body.image.trim()
    : '';

  if (
    !name ||
    name.length > 80 ||
    description.length > 255 ||
    !Number.isSafeInteger(price) ||
    price < 1 ||
    price > 10000000
  ) {
    return apiError(
      res,
      400,
      'Nama, deskripsi, atau harga layanan tidak valid.'
    );
  }

  const id = `custom-${crypto.randomBytes(6).toString('hex')}`;

  await db.execute(
    'INSERT INTO services (id, name, description, price, image, active) VALUES (?, ?, ?, ?, ?, TRUE)',
    [id, name, description, price, image]
  );

  res.status(201).json({ id });
}));

app.patch('/api/admin/services/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = String(req.params.id);

  const name = typeof req.body.name === 'string'
    ? req.body.name.trim()
    : '';

  const description = typeof req.body.description === 'string'
    ? req.body.description.trim()
    : '';

  const price = Number(req.body.price);
  const active = req.body.active;
  const image = typeof req.body.image === 'string'
    ? req.body.image.trim()
    : '';

  if (
    !/^[a-z0-9-]{1,20}$/.test(id) ||
    !name ||
    name.length > 80 ||
    description.length > 255 ||
    !Number.isSafeInteger(price) ||
    price < 1 ||
    price > 10000000 ||
    typeof active !== 'boolean'
  ) {
    return apiError(
      res,
      400,
      'Nama, deskripsi, harga, atau status layanan tidak valid.'
    );
  }

  const client = await db.getConnection();
  let transactionOpen = false;

  try {
    await client.beginTransaction();
    transactionOpen = true;

    const [rows] = await client.execute(
      'SELECT id, active FROM services FOR UPDATE'
    );

    const service = rows.find(row => row.id === id);

    if (!service) {
      await client.rollback();
      transactionOpen = false;

      return apiError(res, 404, 'Layanan tidak ditemukan.');
    }

    if (
      !active &&
      Boolean(service.active) &&
      rows.filter(row => Boolean(row.active)).length <= 1
    ) {
      await client.rollback();
      transactionOpen = false;

      return apiError(
        res,
        409,
        'Setidaknya satu layanan harus tetap aktif.'
      );
    }

    await client.execute(
      `UPDATE services
       SET name = ?, description = ?, price = ?, image = ?, active = ?
       WHERE id = ?`,
      [name, description, price, image, active, id]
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

// ==================================================
// FOTO PESANAN
// ==================================================

app.get('/api/orders/:code/photos/:photoType', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const photoType = String(req.params.photoType);

  if (!ORDER_PHOTO_KINDS.includes(photoType)) {
    return apiError(res, 404, 'Foto tidak ditemukan.');
  }

  const order = await findOrder(code);

  if (!order) return apiError(res, 404, 'Foto tidak ditemukan.');

  const isStaff = ['staff', 'admin'].includes(req.session.user.role);

  if (!isStaff && order.user_id !== req.session.user.id) {
    return apiError(res, 404, 'Foto tidak ditemukan.');
  }

  const [rows] = await db.execute(
    `SELECT content_type, image_data
     FROM order_photos
     WHERE order_code = ? AND photo_type = ?`,
    [code, photoType]
  );

  if (!rows.length) {
    return apiError(res, 404, 'Foto belum diunggah.');
  }

  res.set('Content-Type', rows[0].content_type);
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(rows[0].image_data);
}));

app.post(
  '/api/orders/:code/photos/:photoType',
  requireUser,
  express.raw({
    type: Array.from(ORDER_PHOTO_TYPES),
    limit: MAX_ORDER_PHOTO_BYTES
  }),
  asyncRoute(async (req, res) => {
    const code = String(req.params.code).toUpperCase();
    const photoType = String(req.params.photoType);

    if (!ORDER_PHOTO_KINDS.includes(photoType)) {
      return apiError(res, 404, 'Pesanan tidak ditemukan.');
    }

    const order = await findOrder(code);

    if (!order) {
      return apiError(res, 404, 'Pesanan tidak ditemukan.');
    }

    const isStaff = ['staff', 'admin'].includes(req.session.user.role);
    const isReviewPhoto = photoType === 'review';

    if (
      (isReviewPhoto && (
        isStaff ||
        order.user_id !== req.session.user.id ||
        Number(order.stage) < 3
      )) ||
      (!isReviewPhoto && !isStaff)
    ) {
      return apiError(res, 403, 'Akses tidak diizinkan untuk mengunggah foto ini.');
    }

    if (order.cancelled_at) {
      return apiError(
        res,
        409,
        'Foto tidak dapat diubah pada pesanan yang dibatalkan.'
      );
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return apiError(res, 400, 'Pilih foto yang akan diunggah.');
    }

    const detectedType = identifyImage(req.body);

    const suppliedType = (req.get('content-type') || '')
      .split(';', 1)[0]
      .trim()
      .toLowerCase();

    if (!detectedType || detectedType !== suppliedType) {
      return apiError(
        res,
        415,
        'Isi file tidak sesuai dengan format foto JPEG, PNG, atau WebP.'
      );
    }

    await db.execute(
      `INSERT INTO order_photos
        (order_code, photo_type, content_type, image_data, uploaded_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         content_type = VALUES(content_type),
         image_data = VALUES(image_data),
         uploaded_by = VALUES(uploaded_by),
         updated_at = UTC_TIMESTAMP(3)`,
      [
        code,
        photoType,
        detectedType,
        req.body,
        req.session.user.id
      ]
    );

    if (isReviewPhoto) {
      await db.execute(
        `UPDATE orders
         SET review_photo_token = COALESCE(review_photo_token, ?)
         WHERE code = ?`,
        [crypto.randomUUID(), code]
      );
    }

    res.status(201).json({ ok: true });
  })
);

app.get('/api/reviews/:photoToken/photo', requireUser, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(
    `SELECT p.content_type, p.image_data
     FROM orders o
     JOIN order_photos p ON p.order_code = o.code
     WHERE o.review_photo_token = ?
       AND p.photo_type = 'review'
       AND o.rating > 0
       AND o.review <> ''`,
    [String(req.params.photoToken)]
  );

  if (!rows.length) {
    return apiError(res, 404, 'Foto ulasan tidak ditemukan.');
  }

  res.set('Content-Type', rows[0].content_type);
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(rows[0].image_data);
}));

app.get('/api/orders/:code/tracking', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);

  if (!order || (!isStaff && order.user_id !== req.session.user.id)) {
    return apiError(res, 404, 'Pesanan tidak ditemukan.');
  }

  const [events] = await db.execute(
    `SELECT event_type AS type, note, location, courier_name AS courierName,
            courier_phone AS courierPhone, latitude, longitude, created_at AS createdAt
     FROM order_tracking_events
     WHERE order_code = ?
     ORDER BY created_at ASC, id ASC`,
    [code]
  );
  const [locations] = await db.execute(
    `SELECT latitude, longitude, updated_at AS updatedAt
     FROM order_courier_locations
     WHERE order_code = ?
       AND updated_at >= UTC_TIMESTAMP(3) - INTERVAL 30 SECOND`,
    [code]
  );
  await db.execute(
    `DELETE FROM order_courier_locations
     WHERE order_code = ?
       AND updated_at < UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE`,
    [code]
  );

  res.json({
    events: events.map(event => ({
      ...event,
      latitude: event.latitude === null ? null : Number(event.latitude),
      longitude: event.longitude === null ? null : Number(event.longitude)
    })),
    location: locations.length &&
      Number(order.stage) < 3 &&
      !order.cancelled_at
      ? {
          latitude: Number(locations[0].latitude),
          longitude: Number(locations[0].longitude),
          updatedAt: locations[0].updatedAt
        }
      : null
  });
}));

app.post('/api/orders/:code/location', requireUser, asyncRoute(async (req, res) => {
  if (!['staff', 'admin'].includes(req.session.user.role)) {
    return apiError(res, 403, 'Akses staf diperlukan untuk membagikan lokasi kurir.');
  }

  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);
  if (!order) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  if (order.cancelled_at || Number(order.stage) >= 3) {
    return apiError(res, 409, 'Pelacakan GPS hanya tersedia untuk pesanan aktif.');
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (
    !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
    !Number.isFinite(longitude) || longitude < -180 || longitude > 180
  ) {
    return apiError(res, 400, 'Koordinat GPS tidak valid.');
  }

  await db.execute(
    `INSERT INTO order_courier_locations
      (order_code, latitude, longitude, reported_by)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       latitude = VALUES(latitude),
       longitude = VALUES(longitude),
       reported_by = VALUES(reported_by),
       updated_at = UTC_TIMESTAMP(3)`,
    [code, latitude, longitude, req.session.user.id]
  );

  res.json({ ok: true });
}));

app.delete('/api/orders/:code/location', requireUser, asyncRoute(async (req, res) => {
  if (!['staff', 'admin'].includes(req.session.user.role)) {
    return apiError(res, 403, 'Akses staf diperlukan untuk menghentikan pelacakan GPS.');
  }

  await db.execute(
    'DELETE FROM order_courier_locations WHERE order_code = ?',
    [String(req.params.code).toUpperCase()]
  );
  res.json({ ok: true });
}));

async function startCourierLeg(req, res, leg) {
  if (!['staff', 'admin'].includes(req.session.user.role)) {
    return apiError(res, 403, 'Akses staf diperlukan untuk memulai perjalanan kurir.');
  }

  const code = String(req.params.code).toUpperCase();
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [orders] = await connection.execute(
      'SELECT stage, cancelled_at FROM orders WHERE code = ? FOR UPDATE',
      [code]
    );

    if (!orders.length) {
      await connection.rollback();
      return apiError(res, 404, 'Pesanan tidak ditemukan.');
    }

    if (orders[0].cancelled_at || Number(orders[0].stage) !== leg.stage) {
      await connection.rollback();
      return apiError(
        res,
        409,
        leg.invalidStageMessage
      );
    }

    const [events] = await connection.execute(
      `SELECT id FROM order_tracking_events
       WHERE order_code = ? AND event_type = ?
       LIMIT 1`,
      [code, leg.type]
    );
    if (events.length) {
      await connection.commit();
      return res.json({ ok: true, alreadyStarted: true });
    }

    await insertTrackingEvent(connection, {
      orderCode: code,
      type: leg.type,
      note: leg.note,
      courierName: 'Kurir Quick Wash',
      createdBy: req.session.user.id,
      latitude: null,
      longitude: null
    });

    await connection.commit();
    res.status(201).json({ ok: true, alreadyStarted: false });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

app.post('/api/orders/:code/pickup', requireUser, asyncRoute(async (req, res) => {
  return startCourierLeg(req, res, {
    stage: 0,
    type: 'pickup_en_route',
    note: 'Kurir sedang menuju alamat jemput.',
    invalidStageMessage: 'Penjemputan hanya dapat dimulai untuk pesanan yang belum dijemput.'
  });
}));

app.post('/api/orders/:code/delivery', requireUser, asyncRoute(async (req, res) => {
  return startCourierLeg(req, res, {
    stage: 2,
    type: 'out_for_delivery',
    note: 'Kurir sedang mengantar sepatu kepada pelanggan.',
    invalidStageMessage: 'Pengantaran hanya dapat dimulai setelah pemeriksaan kualitas.'
  });
}));

app.post('/api/orders/:code/tracking', requireUser, asyncRoute(async (req, res) => {
  if (!['staff', 'admin'].includes(req.session.user.role)) {
    return apiError(res, 403, 'Akses staf diperlukan untuk memperbarui perjalanan kurir.');
  }

  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);

  if (!order) return apiError(res, 404, 'Pesanan tidak ditemukan.');
  if (order.cancelled_at) return apiError(res, 409, 'Pesanan sudah dibatalkan.');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    type,
    note = '',
    location = '',
    courierName = '',
    courierPhone = '',
    latitude = null,
    longitude = null
  } = body;

  if (!TRACKING_EVENT_TYPES.has(type)) {
    return apiError(res, 400, 'Tahap perjalanan kurir tidak valid.');
  }

  if (
    typeof note !== 'string' || note.length > 500 ||
    typeof location !== 'string' || location.length > 200 ||
    typeof courierName !== 'string' || courierName.length > 100 ||
    typeof courierPhone !== 'string' || courierPhone.length > 30
  ) {
    return apiError(res, 400, 'Periksa panjang catatan, lokasi, dan kontak kurir.');
  }

  const hasLatitude = latitude !== null && latitude !== '';
  const hasLongitude = longitude !== null && longitude !== '';
  const numericLatitude = hasLatitude ? Number(latitude) : null;
  const numericLongitude = hasLongitude ? Number(longitude) : null;

  if (
    hasLatitude !== hasLongitude ||
    (hasLatitude && (
      !Number.isFinite(numericLatitude) ||
      numericLatitude < -90 || numericLatitude > 90 ||
      !Number.isFinite(numericLongitude) ||
      numericLongitude < -180 || numericLongitude > 180
    ))
  ) {
    return apiError(res, 400, 'Koordinat harus berisi latitude dan longitude yang valid.');
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const stageByEvent = {
      cleaning_started: 1,
      quality_check: 2,
      delivered: 3
    };
    if (Object.hasOwn(stageByEvent, type)) {
      await connection.execute(
        'UPDATE orders SET stage = GREATEST(stage, ?) WHERE code = ?',
        [stageByEvent[type], code]
      );
    }

    await insertTrackingEvent(connection, {
      orderCode: code,
      type,
      note: note.trim(),
      location: location.trim(),
      courierName: courierName.trim(),
      courierPhone: courierPhone.trim(),
      latitude: numericLatitude,
      longitude: numericLongitude,
      createdBy: req.session.user.id
    });

    if (type === 'delivered') {
      await connection.execute(
        'DELETE FROM order_courier_locations WHERE order_code = ?',
        [code]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  res.status(201).json({ ok: true });
}));

// ==================================================
// PESANAN PELANGGAN DAN STAF
// ==================================================

app.get('/api/orders', requireUser, asyncRoute(async (req, res) => {
  const isStaff = ['staff', 'admin'].includes(req.session.user.role);

  const [rows] = isStaff
    ? await db.execute(
        `SELECT o.*,
                EXISTS (
                  SELECT 1 FROM order_tracking_events e
                  WHERE e.order_code = o.code
                    AND e.event_type = 'pickup_en_route'
                ) AS pickup_en_route,
                EXISTS (
                  SELECT 1 FROM order_tracking_events e
                  WHERE e.order_code = o.code
                    AND e.event_type = 'out_for_delivery'
                ) AS delivery_en_route
         FROM orders o
         ORDER BY o.created_at DESC
         LIMIT 200`
      )
    : await db.execute(
        'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC',
        [req.session.user.id]
      );

  res.json({ orders: rows.map(orderRow) });
}));

app.get('/api/membership', requireUser, asyncRoute(async (req, res) => {
  if (req.session.user.role !== 'customer') {
    return apiError(res, 403, 'Program member hanya tersedia untuk pelanggan.');
  }

  const [counts] = await db.execute(
    `SELECT COUNT(*) AS completed_count
     FROM orders
     WHERE user_id = ?
       AND payment_status = 'paid'
       AND stage = 3
       AND cancelled_at IS NULL`,
    [req.session.user.id]
  );
  const completedOrders = Number(counts[0].completed_count);
  const [reserved] = await db.execute(
    `SELECT member_reward_milestone
     FROM orders
     WHERE user_id = ?
       AND member_reward_milestone IS NOT NULL
       AND cancelled_at IS NULL`,
    [req.session.user.id]
  );
  const reservedMilestones = new Set(
    reserved.map(row => Number(row.member_reward_milestone))
  );
  res.json(memberProgress(completedOrders, [...reservedMilestones]));
}));

app.post('/api/orders', requireUser, asyncRoute(async (req, res) => {
  if (req.session.user.role !== 'customer') {
    return apiError(
      res,
      403,
      'Akun staf tidak dapat membuat pesanan pelanggan.'
    );
  }

  const minimumDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.BUSINESS_TIME_ZONE || 'Asia/Jakarta'
  }).format(new Date());

  const requestedService = typeof req.body.service === 'string'
    ? req.body.service
    : '';

  const [serviceRows] = await db.execute(
    'SELECT id, price FROM services WHERE id = ? AND active = TRUE',
    [requestedService]
  );

  const servicePrices = serviceRows.length
    ? {
        [serviceRows[0].id]: Number(serviceRows[0].price)
      }
    : {};

  const parsed = parseOrder(
    req.body,
    minimumDate,
    servicePrices
  );

  if (parsed.error) {
    return apiError(res, 400, parsed.error);
  }

  if (
    Object.hasOwn(req.body, 'useMemberReward') &&
    typeof req.body.useMemberReward !== 'boolean'
  ) {
    return apiError(res, 400, 'Pilihan reward member tidak valid.');
  }

  const order = parsed.value;
  const useMemberReward = req.body.useMemberReward === true;

  const code = 'QW-' +
    crypto.randomBytes(8).toString('hex').toUpperCase();

  const connection = await db.getConnection();
  let rewardMilestone = null;
  let discount = 0;
  let total = order.total;

  try {
    await connection.beginTransaction();
    await connection.execute(
      'SELECT id FROM users WHERE id = ? FOR UPDATE',
      [req.session.user.id]
    );

    if (useMemberReward) {
      const [counts] = await connection.execute(
        `SELECT COUNT(*) AS completed_count
         FROM orders
         WHERE user_id = ?
           AND payment_status = 'paid'
           AND stage = 3
           AND cancelled_at IS NULL`,
        [req.session.user.id]
      );
      const [reserved] = await connection.execute(
        `SELECT member_reward_milestone
         FROM orders
         WHERE user_id = ?
           AND member_reward_milestone IS NOT NULL
           AND cancelled_at IS NULL
         FOR UPDATE`,
        [req.session.user.id]
      );
      const reservedMilestones = new Set(
        reserved.map(row => Number(row.member_reward_milestone))
      );
      const progress = memberProgress(
        Number(counts[0].completed_count),
        [...reservedMilestones]
      );

      rewardMilestone = progress.nextRewardMilestone;

      if (rewardMilestone === null) {
        await connection.rollback();
        return apiError(
          res,
          409,
          'Belum ada reward member yang tersedia. Selesaikan 10 pesanan yang sudah dibayar.'
        );
      }

      discount = memberDiscount(order.total);
      total = order.total - discount;
    }

    await connection.execute(
      `INSERT INTO orders
        (code, user_id, service, material, qty, address,
         pickup_date, pickup_time, total, member_discount,
         member_reward_milestone, payment_method, review, claim)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')`,
      [
        code,
        req.session.user.id,
        order.service,
        order.material,
        order.qty,
        order.address,
        order.date,
        order.time,
        total,
        discount,
        rewardMilestone,
        order.method
      ]
    );

    await insertTrackingEvent(connection, {
      orderCode: code,
      type: 'order_created',
      note: 'Pesanan dibuat.',
      createdBy: req.session.user.id,
      latitude: null,
      longitude: null
    });

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  res.status(201).json({
    order: orderRow(await findOrder(code))
  });
}));

// ==================================================
// ADMIN: EDIT PESANAN
// ==================================================

app.patch('/api/admin/orders/:code', requireAdmin, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();

  const existing = await findOrder(code);

  if (!existing) {
    return apiError(res, 404, 'Pesanan tidak ditemukan.');
  }

  if (existing.cancelled_at) {
    return apiError(
      res,
      409,
      'Pesanan yang dibatalkan tidak dapat diedit.'
    );
  }

  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.BUSINESS_TIME_ZONE || 'Asia/Jakarta'
  }).format(new Date());

  const minimumDate = existing.pickup_date < today
    ? existing.pickup_date
    : today;

  const [serviceRows] = await db.execute(
    'SELECT id, price, active FROM services'
  );

  const servicePrices = Object.fromEntries(
    serviceRows
      .filter(row => Boolean(row.active) || row.id === existing.service)
      .map(row => [row.id, Number(row.price)])
  );

  const parsed = parseOrder(
    req.body,
    minimumDate,
    servicePrices
  );

  if (parsed.error) {
    return apiError(res, 400, parsed.error);
  }

  const order = parsed.value;
  const discountAmount = existing.member_reward_milestone
    ? memberDiscount(order.total)
    : 0;
  const orderTotal = order.total - discountAmount;
  const paymentDetailsChanged =
    existing.payment_method !== order.method ||
    Number(existing.total) !== orderTotal;

  await db.execute(
    `UPDATE orders
     SET service = ?, material = ?, qty = ?, address = ?,
         pickup_date = ?, pickup_time = ?, total = ?, member_discount = ?,
         payment_method = ?,
         midtrans_token = ?, midtrans_redirect_url = ?
     WHERE code = ? AND cancelled_at IS NULL`,
    [
      order.service,
      order.material,
      order.qty,
      order.address,
      order.date,
      order.time,
      orderTotal,
      discountAmount,
      order.method,
      paymentDetailsChanged ? null : existing.midtrans_token,
      paymentDetailsChanged ? null : existing.midtrans_redirect_url,
      code
    ]
  );

  res.json({
    order: orderRow(await findOrder(code))
  });
}));

app.post('/api/admin/orders/:code/cancel', requireAdmin, asyncRoute(async (req, res) => {
  const [result] = await db.execute(
    `UPDATE orders
     SET cancelled_at = UTC_TIMESTAMP(3),
         member_reward_milestone = IF(
           payment_status = 'pending',
           NULL,
           member_reward_milestone
         )
     WHERE code = ? AND cancelled_at IS NULL`,
    [String(req.params.code).toUpperCase()]
  );

  if (!result.affectedRows) {
    return apiError(
      res,
      404,
      'Pesanan tidak ditemukan atau sudah dibatalkan.'
    );
  }

  await db.execute(
    'DELETE FROM order_courier_locations WHERE order_code = ?',
    [String(req.params.code).toUpperCase()]
  );
  res.json({ ok: true });
}));

app.delete('/api/admin/orders/:code', requireAdmin, asyncRoute(async (req, res) => {
  const [result] = await db.execute(
    'DELETE FROM orders WHERE code = ?',
    [String(req.params.code).toUpperCase()]
  );

  if (!result.affectedRows) {
    return apiError(res, 404, 'Pesanan tidak ditemukan.');
  }

  res.json({ ok: true });
}));

app.patch('/api/admin/orders/:code/claim', requireAdmin, asyncRoute(async (req, res) => {
  const claimStatus = req.body.claimStatus;

  if (!['pending', 'resolved', 'rejected'].includes(claimStatus)) {
    return apiError(res, 400, 'Status klaim tidak valid.');
  }

  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);

  if (!order) {
    return apiError(res, 404, 'Pesanan tidak ditemukan.');
  }

  if (!order.claim) {
    return apiError(res, 409, 'Pesanan ini tidak memiliki klaim.');
  }

  await db.execute(
    'UPDATE orders SET claim_status = ? WHERE code = ?',
    [claimStatus, code]
  );

  res.json({
    order: orderRow(await findOrder(code))
  });
}));

// ==================================================
// PELANGGAN: STATUS, ULASAN, DAN KLAIM
// ==================================================

app.patch('/api/orders/:code', requireUser, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const order = await findOrder(code);

  if (!order) {
    return apiError(res, 404, 'Pesanan tidak ditemukan.');
  }

  if (order.cancelled_at) {
    return apiError(res, 409, 'Pesanan sudah dibatalkan.');
  }

  const isStaff = ['staff', 'admin'].includes(req.session.user.role);

  if (!isStaff && order.user_id !== req.session.user.id) {
    return apiError(res, 404, 'Pesanan tidak ditemukan.');
  }

  if (isStaff) {
    const stage = Number(req.body.stage);

    if (
      !Number.isInteger(stage) ||
      stage !== Number(order.stage) + 1 ||
      stage > 3
    ) {
      return apiError(res, 400, 'Tahap pesanan tidak valid.');
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        'UPDATE orders SET stage = ? WHERE code = ? AND stage = ?',
        [stage, code, order.stage]
      );
      if (!result.affectedRows) {
        await connection.rollback();
        return apiError(res, 409, 'Status pesanan berubah. Muat ulang sebelum mencoba lagi.');
      }

      const stageEvent = {
        1: 'picked_up',
        2: 'quality_check',
        3: 'delivered'
      }[stage];
      await insertTrackingEvent(connection, {
        orderCode: code,
        type: stageEvent,
        note: `Status pesanan diperbarui ke tahap ${stage + 1}.`,
        createdBy: req.session.user.id,
        latitude: null,
        longitude: null
      });
      if (stage === 3) {
        await connection.execute(
          'DELETE FROM order_courier_locations WHERE order_code = ?',
          [code]
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return res.json({
      order: orderRow(await findOrder(code))
    });
  }

  if (Number(order.stage) < 3) {
    return apiError(
      res,
      409,
      'Ulasan dan klaim tersedia setelah pesanan selesai.'
    );
  }

  const updates = {};

  if (Object.hasOwn(req.body, 'received')) {
    if (typeof req.body.received !== 'boolean') {
      return apiError(res, 400, 'Status penerimaan tidak valid.');
    }

    updates.received = req.body.received;
  }

  if (Object.hasOwn(req.body, 'rating')) {
    const rating = Number(req.body.rating);

    if (
      !Number.isInteger(rating) ||
      rating < 0 ||
      rating > 5
    ) {
      return apiError(res, 400, 'Rating harus 0 sampai 5.');
    }

    updates.rating = rating;
  }

  if (Object.hasOwn(req.body, 'review')) {
    if (
      typeof req.body.review !== 'string' ||
      req.body.review.length > 1000
    ) {
      return apiError(res, 400, 'Ulasan maksimal 1000 karakter.');
    }

    updates.review = req.body.review.trim();
  }

  if (Object.hasOwn(req.body, 'claim')) {
    if (
      typeof req.body.claim !== 'string' ||
      req.body.claim.length > 2000
    ) {
      return apiError(res, 400, 'Klaim maksimal 2000 karakter.');
    }

    updates.claim = req.body.claim.trim();
    updates.claim_status = updates.claim ? 'pending' : 'none';
  }

  const entries = Object.entries(updates);

  if (!entries.length) {
    return apiError(res, 400, 'Tidak ada perubahan yang valid.');
  }

  const setClause = entries
    .map(([column]) => `\`${column}\` = ?`)
    .join(', ');

  const values = entries.map(([, value]) => value);
  values.push(code);

  await db.execute(
    `UPDATE orders SET ${setClause} WHERE code = ?`,
    values
  );

  res.json({
    order: orderRow(await findOrder(code))
  });
}));

app.get('/api/reviews', requireUser, asyncRoute(async (req, res) => {
  const [reviews] = await db.execute(
    `SELECT rating, review, review_photo_token AS photoToken
     FROM orders
     WHERE rating > 0 AND review <> ''
     ORDER BY created_at DESC
     LIMIT 20`
  );

  res.json({ reviews });
}));

app.get('/api/admin/reviews', requireAdmin, asyncRoute(async (req, res) => {
  const [reviews] = await db.execute(
    `SELECT code, rating, review, review_photo_token AS photoToken,
            created_at AS createdAt
     FROM orders
     WHERE rating > 0 AND review <> ''
     ORDER BY created_at DESC
     LIMIT 200`
  );

  res.json({ reviews });
}));

// ==================================================
// MIDTRANS: MEMBUAT PEMBAYARAN SNAP
// ==================================================

app.post(
  '/api/orders/:code/payment',
  requireUser,
  asyncRoute(async (req, res) => {
    if (!snap) {
      return apiError(
        res,
        503,
        'Pembayaran Midtrans belum dikonfigurasi.'
      );
    }

    if (req.session.user.role !== 'customer') {
      return apiError(
        res,
        403,
        'Hanya pelanggan yang dapat melakukan pembayaran.'
      );
    }

    const code = String(req.params.code).toUpperCase();

    const order = await findOrder(code);

    if (!order || order.user_id !== req.session.user.id) {
      return apiError(res, 404, 'Pesanan tidak ditemukan.');
    }

    if (order.cancelled_at) {
      return apiError(res, 409, 'Pesanan sudah dibatalkan.');
    }

    if (order.payment_status === 'paid') {
      return apiError(res, 409, 'Pesanan ini sudah dibayar.');
    }

    const enabledPayments = enabledPaymentsFor(order.payment_method);
    if (!enabledPayments) {
      return apiError(res, 409, 'Metode pembayaran pesanan tidak didukung.');
    }

    // Gunakan token yang sudah tersimpan jika masih tersedia.
    if (
      order.midtrans_token &&
      order.midtrans_redirect_url
    ) {
      return res.json({
        snapToken: order.midtrans_token,
        redirectUrl: order.midtrans_redirect_url,
        clientKey: MIDTRANS_CLIENT_KEY,
        isProduction: MIDTRANS_IS_PRODUCTION
      });
    }

    const parameter = {
      enabled_payments: enabledPayments,
      transaction_details: {
        order_id: code,
        gross_amount: Number(order.total)
      },
      item_details: [
        {
          id: String(order.service),
          price: Number(order.total),
          quantity: 1,
          name: `Layanan QuickWash ${order.service}`.slice(0, 50)
        }
      ],
      custom_field1: code,
      custom_field2: String(req.session.user.id)
    };

    const transaction = await snap.createTransaction(parameter);

    if (!transaction.token || !transaction.redirect_url) {
      throw new Error('Midtrans tidak mengembalikan token pembayaran.');
    }

    await db.execute(
      `UPDATE orders
       SET midtrans_token = ?,
           midtrans_redirect_url = ?
       WHERE code = ? AND payment_status = 'pending'`,
      [
        transaction.token,
        transaction.redirect_url,
        code
      ]
    );

    res.json({
      snapToken: transaction.token,
      redirectUrl: transaction.redirect_url,
      clientKey: MIDTRANS_CLIENT_KEY,
      isProduction: MIDTRANS_IS_PRODUCTION
    });
  })
);

// ==================================================
// MIDTRANS: CEK STATUS PEMBAYARAN
// ==================================================

app.get(
  '/api/orders/:code/payment-status',
  requireUser,
  asyncRoute(async (req, res) => {
    if (!snap) {
      return apiError(
        res,
        503,
        'Pembayaran Midtrans belum dikonfigurasi.'
      );
    }

    const code = String(req.params.code).toUpperCase();
    const order = await findOrder(code);

    if (!order || (
      !['staff', 'admin'].includes(req.session.user.role) &&
      order.user_id !== req.session.user.id
    )) {
      return apiError(res, 404, 'Pesanan tidak ditemukan.');
    }

    if (order.payment_status !== 'paid') {
      try {
        const transaction = await snap.transaction.status(code);
        await updateMidtransPayment(transaction);
      } catch (error) {
        // Status belum tersedia, misalnya pelanggan belum membayar.
        // Jangan mengubah status pembayaran menjadi lunas.
        console.error(
          'Midtrans status check:',
          error.message
        );
      }
    }

    const updatedOrder = await findOrder(code);

    res.json({
      code,
      paid: updatedOrder.payment_status === 'paid',
      paymentStatus: updatedOrder.payment_status,
      transactionStatus: updatedOrder.midtrans_transaction_status,
      order: orderRow(updatedOrder)
    });
  })
);

// ==================================================
// MIDTRANS: NOTIFIKASI PEMBAYARAN
// ==================================================

app.post(
  '/api/payments/midtrans/notification',
  asyncRoute(async (req, res) => {
    if (!snap) {
      return apiError(
        res,
        503,
        'Pembayaran Midtrans belum dikonfigurasi.'
      );
    }

    // SDK Midtrans memverifikasi signature notifikasi.
    const notification = await snap.transaction.notification(req.body);

    await updateMidtransPayment(notification);

    res.status(200).json({
      ok: true
    });
  })
);

// ==================================================
// STATIC FILES
// ==================================================

app.use(express.static(path.join(__dirname), {
  index: 'index.html',
  dotfiles: 'ignore',
  etag: true,
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
  setHeaders(res, filePath) {
    if (path.extname(filePath) === '.html') {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// ==================================================
// 404 API
// ==================================================

app.use('/api', (req, res) => {
  apiError(res, 404, 'Endpoint tidak ditemukan.');
});

// ==================================================
// ERROR HANDLER
// ==================================================

app.use((error, req, res, next) => {
  console.error('QuickWash error:', error);

  if (res.headersSent) {
    return next(error);
  }

  if (error.type === 'entity.too.large') {
    return apiError(res, 413, 'Ukuran permintaan terlalu besar.');
  }

  if (error.code === 'ER_DUP_ENTRY') {
    return apiError(res, 409, 'Data sudah tersedia.');
  }

  if (
    error.code === 'ECONNREFUSED' ||
    error.code === 'PROTOCOL_CONNECTION_LOST'
  ) {
    return apiError(
      res,
      503,
      'Database tidak dapat dihubungi. Periksa MySQL.'
    );
  }

  res.status(500).json({
    error: process.env.NODE_ENV === 'production'
      ? 'Terjadi kesalahan pada server.'
      : error.message
  });
});

// ==================================================
// INISIALISASI DATABASE DAN MIGRASI
// ==================================================

async function initializeDatabase() {
  const schemaPath = path.join(__dirname, 'schema.sql');

  if (!fs.existsSync(schemaPath)) {
    throw new Error('File schema.sql tidak ditemukan.');
  }

  const schema = fs.readFileSync(schemaPath, 'utf8');

  const statements = schema
    .split(/;\s*(?:\r?\n|$)/)
    .map(statement => statement.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await db.query(statement);
  }

  // --------------------------------------------------
  // MIGRASI KOLOM USERS
  // --------------------------------------------------

  const [userColumns] = await db.execute(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'users'`
  );

  const userColumnNames = new Set(
    userColumns.map(column => column.COLUMN_NAME)
  );

  if (!userColumnNames.has('active')) {
    await db.execute(
      'ALTER TABLE users ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE'
    );
  }

  // --------------------------------------------------
  // MIGRASI KOLOM ORDERS
  // --------------------------------------------------

  const [orderColumns] = await db.execute(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'orders'`
  );

  const orderColumnNames = new Set(
    orderColumns.map(column => column.COLUMN_NAME)
  );

  const migrations = [
    {
      name: 'claim_status',
      sql: `ALTER TABLE orders
            ADD COLUMN claim_status
            ENUM('none','pending','resolved','rejected')
            NOT NULL DEFAULT 'none'`
    },
    {
      name: 'cancelled_at',
      sql: `ALTER TABLE orders
            ADD COLUMN cancelled_at DATETIME(3) NULL`
    },
    {
      name: 'midtrans_token',
      sql: `ALTER TABLE orders
            ADD COLUMN midtrans_token VARCHAR(255) NULL`
    },
    {
      name: 'midtrans_redirect_url',
      sql: `ALTER TABLE orders
            ADD COLUMN midtrans_redirect_url VARCHAR(1000) NULL`
    },
    {
      name: 'midtrans_transaction_id',
      sql: `ALTER TABLE orders
            ADD COLUMN midtrans_transaction_id VARCHAR(100) NULL`
    },
    {
      name: 'midtrans_transaction_status',
      sql: `ALTER TABLE orders
            ADD COLUMN midtrans_transaction_status VARCHAR(40) NULL`
    },
    {
      name: 'midtrans_payment_type',
      sql: `ALTER TABLE orders
            ADD COLUMN midtrans_payment_type VARCHAR(40) NULL`
    },
    {
      name: 'payment_updated_at',
      sql: `ALTER TABLE orders
            ADD COLUMN payment_updated_at DATETIME(3) NULL`
    },
    {
      name: 'member_discount',
      sql: `ALTER TABLE orders
            ADD COLUMN member_discount INT UNSIGNED NOT NULL DEFAULT 0`
    },
    {
      name: 'member_reward_milestone',
      sql: `ALTER TABLE orders
            ADD COLUMN member_reward_milestone INT UNSIGNED NULL`
    },
    {
      name: 'review_photo_token',
      sql: `ALTER TABLE orders
            ADD COLUMN review_photo_token CHAR(36) NULL`
    }
  ];

  for (const migration of migrations) {
    if (!orderColumnNames.has(migration.name)) {
      await db.execute(migration.sql);
    }
  }

  // --------------------------------------------------
  // MIGRASI KOLOM SERVICES
  // --------------------------------------------------

  const [svcColumns] = await db.execute(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'services'`
  );

  const svcColumnNames = new Set(
    svcColumns.map(column => column.COLUMN_NAME)
  );

  if (!svcColumnNames.has('image')) {
    await db.execute(
      'ALTER TABLE services ADD COLUMN image VARCHAR(500) NULL DEFAULT \'\''
    );
  }

  const [photoColumns] = await db.execute(
    `SELECT COLUMN_TYPE
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'order_photos'
       AND COLUMN_NAME = 'photo_type'`
  );

  if (
    photoColumns.length &&
    (
      !photoColumns[0].COLUMN_TYPE.includes("'review'") ||
      !photoColumns[0].COLUMN_TYPE.includes("'delivery'")
    )
  ) {
    await db.execute(
      `ALTER TABLE order_photos
       MODIFY COLUMN photo_type
       ENUM('before', 'after', 'pickup', 'delivery', 'review') NOT NULL`
    );
  }

  const [newIndexes] = await db.execute(
    `SELECT INDEX_NAME
     FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'orders'
       AND INDEX_NAME IN (
         'orders_member_reward_idx',
         'orders_review_photo_token_idx'
       )`
  );
  const newIndexNames = new Set(newIndexes.map(index => index.INDEX_NAME));

  if (!newIndexNames.has('orders_member_reward_idx')) {
    await db.execute(
      `CREATE UNIQUE INDEX orders_member_reward_idx
       ON orders (user_id, member_reward_milestone)`
    );
  }

  if (!newIndexNames.has('orders_review_photo_token_idx')) {
    await db.execute(
      `CREATE UNIQUE INDEX orders_review_photo_token_idx
       ON orders (review_photo_token)`
    );
  }

  // --------------------------------------------------
  // MIGRASI SERVICE
  // --------------------------------------------------

  const [serviceColumns] = await db.execute(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'orders'
       AND COLUMN_NAME = 'service'`
  );

  if (serviceColumns.length) {
    await db.execute(
      `ALTER TABLE orders
       MODIFY COLUMN service VARCHAR(20) NOT NULL`
    );
  }

  // --------------------------------------------------
  // INDEX MIDTRANS
  // --------------------------------------------------

  const [indexes] = await db.execute(
    `SELECT INDEX_NAME
     FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'orders'
       AND INDEX_NAME = 'orders_midtrans_transaction_idx'`
  );

  if (!indexes.length) {
    await db.execute(
      `CREATE INDEX orders_midtrans_transaction_idx
       ON orders (midtrans_transaction_id)`
    );
  }

  console.log('QuickWash database initialized.');
}

// ==================================================
// MENJALANKAN SERVER
// ==================================================

async function start() {
  try {
    await initializeDatabase();

    await new Promise((resolve, reject) => {
      const server = app.listen(PORT, () => {
        console.log('====================================');
        console.log('       QUICKWASH SERVER AKTIF');
        console.log('====================================');
        console.log(`Alamat: http://localhost:${PORT}`);
        console.log(
          `Midtrans: ${
            midtransConfigured
              ? MIDTRANS_IS_PRODUCTION
                ? 'PRODUCTION'
                : 'SANDBOX'
              : 'BELUM DIKONFIGURASI'
          }`
        );
        resolve();
      });

      server.once('error', reject);
    });
  } catch (error) {
    console.error('Gagal menjalankan QuickWash:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  start();
}

Object.assign(app, {
  app,
  db,
  initializeDatabase,
  mysqlPool,
  sessionStore
});

module.exports = app;