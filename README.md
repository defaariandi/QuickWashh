# Quick Wash

Website pemesanan cuci sepatu dengan frontend HTML/CSS/JavaScript dan API Node.js + MySQL. Akun, sesi, pesanan, ulasan, dan klaim disimpan di database MySQL. Pelanggan hanya dapat melihat pesanan sendiri; staf/admin mendapat akses terpisah.

## Jalankan lokal di Windows

Node.js dipasang di Windows, bukan di dalam VS Code. Setelah instalasi, tutup dan buka ulang VS Code lalu cek di Terminal:

```powershell
node -v
npm -v
```

Proyek ini sudah memiliki `package.json`; tidak perlu menjalankan `npm init -y`.

1. Buat database MySQL bernama `quickwash` (misalnya lewat XAMPP/phpMyAdmin).
2. Dari folder proyek jalankan:

   ```powershell
   npm install
   Copy-Item .env.example .env
   ```

3. Isi `.env` dengan kredensial MySQL. Untuk MySQL lokal gunakan host `localhost`, user `root`, dan port `3306`. Ganti `SESSION_SECRET` serta `INITIAL_ADMIN_TOKEN` dengan nilai acak minimal 32 karakter.
4. Buat tabel dan jalankan aplikasi:

   ```powershell
   npm run setup-db
   npm test
   npm start
   ```

5. Buka `http://localhost:3000`. Pilih **Setup admin awal** dan masukkan `INITIAL_ADMIN_TOKEN`. Setelah admin berhasil dibuat, hapus token itu dari environment.

## Database dan aplikasi online (free-tier)

GitHub menyimpan kode, tetapi GitHub Pages tidak menjalankan API Node.js atau menyimpan rahasia database. Untuk demo online, repo ini menyediakan API Node.js serverless pada `api/[...path].js`.

1. Buat MySQL-compatible database pada provider yang jelas menampilkan paket **$0** (misalnya TiDB Cloud Serverless jika paket gratis tersedia untuk akun/wilayah Anda). Jangan lanjut jika meminta upgrade atau menampilkan biaya.
2. Salin kredensial database ke `.env` lokal: `DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME`, `DB_PORT`, dan aktifkan `DB_SSL=true` jika provider mewajibkan TLS. Jalankan `npm run setup-db` satu kali untuk membuat tabel.
3. Hubungkan repo GitHub ini ke host Node/serverless yang menyediakan paket gratis. Set environment variables yang sama di dashboard hosting, `NODE_ENV=production`, `DB_POOL_LIMIT=2`, `SESSION_SECRET`, dan `INITIAL_ADMIN_TOKEN`. Jangan gunakan GitHub Pages untuk aplikasi lengkap.
4. Pilih paket gratis saja dan pastikan harga **$0** sebelum membuat layanan. Setelah deploy berhasil, host akan memberikan URL website. Paket gratis memiliki batas dan ketentuannya dapat berubah; beberapa paket gratis hanya untuk proyek demo/non-komersial.
5. Buka URL hosting, buat admin pertama memakai `INITIAL_ADMIN_TOKEN`, lalu hapus token itu dari environment hosting.

Jangan bagikan kredensial database, password, atau token di GitHub maupun chat. Belum ada database online yang terhubung sampai Anda membuat database dan mengisi environment variables pada provider.

## Akses akun

- Pelanggan dapat mendaftar dan masuk.
- Admin pertama dibuat memakai token setup sementara dari server.
- Admin membuat undangan staf sekali pakai dari menu **Kelola pesanan**.
- Password di-hash, sesi disimpan di tabel `user_sessions`, dan cookie sesi dilindungi `HttpOnly` serta `Secure` saat production.

## Catatan operasional

- QRIS/e-wallet/transfer masih simulasi; tidak ada transaksi uang nyata.
- Verifikasi email, pemulihan kata sandi, unggah foto, notifikasi kurir, biaya/radius jemput, alamat workshop, dan kebijakan garansi masih perlu integrasi/konfigurasi.
- Harga layanan ada di `lib/domain.js` dan `js/app.js`; sesuaikan keduanya.
