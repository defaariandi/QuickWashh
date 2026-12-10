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

## Deploy online gratis (Render + Neon PostgreSQL)

Repo berisi Blueprint Render pada `render.yaml`. Untuk menerbitkan URL website:

1. Buat database PostgreSQL pada paket gratis di Neon dan salin connection string (pastikan memakai TLS/`sslmode=require`).
2. Masuk ke akun Render, lalu buka [Deploy Quick Wash ke Render](https://render.com/deploy?repo=https://github.com/defaariandi/QuickWashh).
3. Saat diminta, isi `DATABASE_URL` dengan connection string Neon. Blueprint mengatur web service gratis, zona waktu, dan secret acak untuk sesi serta setup admin.
4. Tunggu deploy sukses, lalu buka URL `onrender.com` yang muncul pada halaman service. Schema database dibuat otomatis saat server mulai.
5. Pada URL tersebut pilih **Setup admin awal** dan gunakan nilai `INITIAL_ADMIN_TOKEN` dari Environment di Render. Setelah admin berhasil dibuat, hapus `INITIAL_ADMIN_TOKEN` dari Environment lalu restart service.
6. Admin dapat membuat undangan staf dari menu **Kelola pesanan**.

Paket gratis memiliki batas penggunaan dan dapat berubah sewaktu-waktu; layanan Render gratis juga dapat tidur saat tidak digunakan, sehingga kunjungan pertama mungkin lambat. Database dan aplikasi berada di akun hosting Anda. Jangan tempel connection string atau secret ke chat/GitHub.

## GitHub

GitHub menyimpan source code saja. **Jangan buka aplikasi melalui GitHub Pages atau Live Server**: keduanya hanya menyajikan file statis dan tidak menjalankan API login/PostgreSQL. Jika halaman menampilkan pesan bahwa backend tidak aktif, buka URL Render setelah deploy sesuai bagian di atas.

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
