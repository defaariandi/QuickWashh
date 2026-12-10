# Quick Wash

Aplikasi pemesanan cuci sepatu berbasis HTML/CSS/JavaScript dengan backend Node.js dan PostgreSQL. Pengguna harus masuk untuk melewati gerbang aplikasi dan menggunakan API; pelanggan hanya dapat melihat pesanan sendiri, sedangkan staf/admin dapat mengelola status.

## Fitur

- Daftar dan masuk pelanggan; kata sandi di-hash dengan bcrypt.
- Akun staf dibuat melalui undangan satu kali dari admin.
- Pembuatan admin pertama memakai token setup yang hanya dibaca server.
- Sesi disimpan di PostgreSQL dan cookie memakai `HttpOnly`, `SameSite=Lax`, dan `Secure` saat production.
- Pesanan, status, ulasan, dan klaim garansi disimpan di PostgreSQL.
- Validasi harga, jumlah, tanggal, status, dan kepemilikan pesanan dilakukan di server.
- Halaman admin untuk melihat pesanan dan memperbarui tahap pengerjaan.

## Menjalankan lokal (Windows)

Perlu Node.js 20+ dan PostgreSQL. Buat database PostgreSQL bernama `quickwash`, lalu:

```powershell
npm install
Copy-Item .env.example .env
```

Isi `.env` dengan koneksi database lokal, rahasia sesi acak minimal 32 karakter, dan token setup admin awal. Jangan commit `.env`.

```powershell
npm test
npm start
```

Buka `http://localhost:3000`. Pada login pertama pilih **Setup admin awal** dan masukkan `INITIAL_ADMIN_TOKEN`; setelah admin berhasil dibuat, hapus variabel tersebut dari environment dan restart server. Admin dapat membuat undangan staf dari menu **Kelola pesanan**.

## Deploy online (Render + PostgreSQL)

1. Buat database PostgreSQL dan web service Node.js di Render. Hubungkan repo GitHub privat ini, gunakan build command `npm install` dan start command `npm start`.
2. Set `DATABASE_URL` ke **internal database URL** Render, `NODE_ENV=production`, `SESSION_SECRET` dengan nilai acak minimal 32 karakter, `INITIAL_ADMIN_TOKEN` dengan token acak sementara, dan `BUSINESS_TIME_ZONE=Asia/Jakarta`.
3. Schema dan tabel sesi dibuat otomatis saat server mulai. Pastikan database memberi izin membuat tabel.
4. Buka URL web service, buat admin pertama lewat **Setup admin awal**, lalu hapus `INITIAL_ADMIN_TOKEN` dari environment hosting dan restart service.
5. Untuk staf berikutnya, admin membuat token undangan di dashboard. Bagikan token itu secara privat; token hanya dapat dipakai sekali dan kedaluwarsa dalam 7 hari.

Jika hosting berada di belakang proxy HTTPS, cookie sesi akan memakai Secure. Gunakan hanya satu web service untuk aplikasi sederhana ini kecuali konfigurasi PostgreSQL dan sesi sudah disesuaikan untuk skala multi-instance.

## GitHub

Repo dipilih privat. Buat repo kosong bernama `quick-wash` di akun GitHub Anda, lalu dari folder proyek:

```powershell
git init
git add .
git commit -m "Build authenticated Quick Wash app"
git branch -M main
git remote add origin https://github.com/USERNAME/quick-wash.git
git push -u origin main
```

Ganti `USERNAME` dengan nama akun Anda. GitHub menyimpan kode; GitHub Pages tidak menjalankan backend Node.js atau database, jadi gunakan web service hosting di atas. Jangan pernah mengunggah password, `DATABASE_URL`, token admin, atau `.env`.

## Catatan operasional

- QRIS/e-wallet/transfer masih **simulasi**; order tersimpan dengan status pembayaran belum diverifikasi. Belum ada transaksi uang nyata.
- Verifikasi email, pemulihan kata sandi, unggah foto, notifikasi kurir, biaya/radius jemput, alamat workshop, dan ketentuan/nilai kompensasi garansi belum terhubung. Lengkapi kebijakan serta kontak usaha sebelum menerima pelanggan.
- Harga layanan divalidasi di server pada `lib/domain.js` dan ditampilkan di `js/app.js`; sesuaikan keduanya sebelum deploy.
