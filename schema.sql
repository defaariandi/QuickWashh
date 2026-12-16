
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(60) NOT NULL,
  role ENUM('customer', 'staff', 'admin') NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS invitations (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  role ENUM('staff') NOT NULL,
  created_by VARCHAR(36) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT invitations_created_by_fk
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE,
  INDEX invitations_expiry_idx (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS orders (
  code VARCHAR(20) NOT NULL PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  service VARCHAR(20) NOT NULL,
  material ENUM('Canvas', 'Kulit', 'Suede', 'Mesh / Knit', 'Lainnya') NOT NULL,
  qty TINYINT UNSIGNED NOT NULL,
  address VARCHAR(400) NOT NULL,
  pickup_date DATE NOT NULL,
  pickup_time TIME NOT NULL,
  total INT UNSIGNED NOT NULL,
  member_discount INT UNSIGNED NOT NULL DEFAULT 0,
  member_reward_milestone INT UNSIGNED NULL,
  review_photo_token CHAR(36) NULL,

  payment_method ENUM('QRIS', 'E-wallet', 'Transfer bank') NOT NULL,
  payment_status ENUM('pending', 'paid') NOT NULL DEFAULT 'pending',

  -- Data transaksi Midtrans
  midtrans_token VARCHAR(255) NULL,
  midtrans_redirect_url VARCHAR(1000) NULL,
  midtrans_transaction_id VARCHAR(100) NULL,
  midtrans_transaction_status VARCHAR(40) NULL,
  midtrans_payment_type VARCHAR(40) NULL,
  payment_updated_at DATETIME(3) NULL,

  stage TINYINT UNSIGNED NOT NULL DEFAULT 0,
  received BOOLEAN NOT NULL DEFAULT FALSE,
  rating TINYINT UNSIGNED NOT NULL DEFAULT 0,
  review TEXT NOT NULL,
  claim TEXT NOT NULL,
  claim_status ENUM('none', 'pending', 'resolved', 'rejected') NOT NULL DEFAULT 'none',
  cancelled_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  CONSTRAINT orders_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,

  INDEX orders_user_created_idx (user_id, created_at DESC),
  INDEX orders_midtrans_transaction_idx (midtrans_transaction_id),
  UNIQUE KEY orders_member_reward_idx (user_id, member_reward_milestone),
  UNIQUE KEY orders_review_photo_token_idx (review_photo_token),

  CHECK (qty BETWEEN 1 AND 10),
  CHECK (total > 0),
  CHECK (stage BETWEEN 0 AND 3),
  CHECK (rating BETWEEN 0 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS services (
  id VARCHAR(20) NOT NULL PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  description VARCHAR(255) NOT NULL,
  price INT UNSIGNED NOT NULL,
  image VARCHAR(500) NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),
  CHECK (price > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO services (id, name, description, price, image) VALUES
  ('fast', 'Fast Clean', 'Cuci permukaan dan sol, selesai 1 hari.', 25000, 'assets/fast-clean.svg'),
  ('deep', 'Deep Clean', 'Cuci menyeluruh bagian dalam dan luar.', 40000, 'assets/deep-clean.svg'),
  ('repaint', 'Repaint & Repair', 'Pengecatan ulang dan perbaikan ringan.', 85000, 'assets/repaint-repair.svg');

UPDATE services SET image = 'assets/fast-clean.svg' WHERE id = 'fast';
UPDATE services SET image = 'assets/deep-clean.svg' WHERE id = 'deep';
UPDATE services SET image = 'assets/repaint-repair.svg' WHERE id = 'repaint';

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(40) NOT NULL PRIMARY KEY,
  setting_value VARCHAR(500) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES
  ('shop_name', 'Quick Wash'),
  ('contact_phone', '6282218867729'),
  ('workshop_address', ''),
  ('pickup_schedule', '');

CREATE TABLE IF NOT EXISTS order_photos (
  order_code VARCHAR(20) NOT NULL,
  photo_type ENUM('before', 'after', 'pickup', 'delivery', 'review') NOT NULL,
  content_type ENUM('image/jpeg', 'image/png', 'image/webp') NOT NULL,
  image_data MEDIUMBLOB NOT NULL,
  uploaded_by VARCHAR(36) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),

  PRIMARY KEY (order_code, photo_type),

  CONSTRAINT order_photos_order_fk
    FOREIGN KEY (order_code) REFERENCES orders(code) ON DELETE CASCADE,

  CONSTRAINT order_photos_uploader_fk
    FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS order_tracking_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_code VARCHAR(20) NOT NULL,
  event_type VARCHAR(40) NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  location VARCHAR(200) NOT NULL DEFAULT '',
  courier_name VARCHAR(100) NOT NULL DEFAULT '',
  courier_phone VARCHAR(30) NOT NULL DEFAULT '',
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  created_by VARCHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT tracking_order_fk
    FOREIGN KEY (order_code) REFERENCES orders(code) ON DELETE CASCADE,
  CONSTRAINT tracking_user_fk
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX tracking_order_time_idx (order_code, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS order_courier_locations (
  order_code VARCHAR(20) NOT NULL PRIMARY KEY,
  latitude DECIMAL(10,7) NOT NULL,
  longitude DECIMAL(10,7) NOT NULL,
  reported_by VARCHAR(36) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT courier_location_order_fk
    FOREIGN KEY (order_code) REFERENCES orders(code) ON DELETE CASCADE,
  CONSTRAINT courier_location_user_fk
    FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX courier_location_updated_idx (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS expenses (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  category ENUM('Bahan pembersih', 'Listrik', 'Air', 'Gaji staf', 'Sewa', 'Transportasi', 'Lainnya') NOT NULL,
  description VARCHAR(255) NOT NULL,
  amount INT UNSIGNED NOT NULL,
  incurred_at DATE NOT NULL,
  created_by VARCHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT expenses_created_by_fk
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX expenses_incurred_idx (incurred_at),
  INDEX expenses_created_idx (created_by, created_at DESC),
  CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_sessions (
  session_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  expires INT UNSIGNED NOT NULL,
  data MEDIUMTEXT,
  PRIMARY KEY (session_id),
  INDEX user_sessions_expires_idx (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
