'use strict';

const { initializeDatabase, db, mysqlPool, sessionStore } = require('../server');

async function setup() {
  try {
    await initializeDatabase();
    console.log('Quick Wash MySQL tables are ready.');

    // Buat tabel expenses jika belum ada (safeguard untuk database produksi
    // yang belum di-migrasi ulang dari schema.sql).
    await db.query(
      `CREATE TABLE IF NOT EXISTS expenses (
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
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    console.log('Tabel expenses siap digunakan.');
  } catch (error) {
    console.error('Could not initialize the MySQL database:', error);
    process.exitCode = 1;
  } finally {
    await sessionStore.close();
    await mysqlPool.end();
  }
}

setup();
