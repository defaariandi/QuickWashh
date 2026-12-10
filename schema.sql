CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(60) NOT NULL,
  role ENUM('customer', 'staff', 'admin') NOT NULL,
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
  service ENUM('fast', 'deep', 'repaint') NOT NULL,
  material ENUM('Canvas', 'Kulit', 'Suede', 'Mesh / Knit', 'Lainnya') NOT NULL,
  qty TINYINT UNSIGNED NOT NULL,
  address VARCHAR(400) NOT NULL,
  pickup_date DATE NOT NULL,
  pickup_time TIME NOT NULL,
  total INT UNSIGNED NOT NULL,
  payment_method ENUM('QRIS', 'E-wallet', 'Transfer bank') NOT NULL,
  payment_status ENUM('pending', 'paid') NOT NULL DEFAULT 'pending',
  stage TINYINT UNSIGNED NOT NULL DEFAULT 0,
  received BOOLEAN NOT NULL DEFAULT FALSE,
  rating TINYINT UNSIGNED NOT NULL DEFAULT 0,
  review TEXT NOT NULL,
  claim TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT orders_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX orders_user_created_idx (user_id, created_at DESC),
  CHECK (qty BETWEEN 1 AND 10),
  CHECK (total > 0),
  CHECK (stage BETWEEN 0 AND 3),
  CHECK (rating BETWEEN 0 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_sessions (
  session_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  expires INT UNSIGNED NOT NULL,
  data MEDIUMTEXT,
  PRIMARY KEY (session_id),
  INDEX user_sessions_expires_idx (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
