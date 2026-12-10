# Quick Wash

Website pemesanan cuci sepatu dengan frontend HTML/CSS/JavaScript dan API Node.js + MySQL. Akun, sesi, pesanan, ulasan, klaim, layanan, dan foto kondisi sepatu disimpan di database MySQL. Pelanggan hanya dapat melihat pesanan sendiri; staf/admin mendapat akses terpisah.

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
6. Masuk sebagai admin untuk membuka panel admin. Admin dapat mengedit, membatalkan, atau menghapus pesanan; meninjau klaim; mengaktifkan/menonaktifkan pelanggan dan staf; mengelola layanan; mengubah informasi usaha; melihat dashboard/laporan; dan mengunggah foto sebelum/sesudah.
7. Pelanggan masuk ke akunnya dan membuka **Pesanan saya** untuk melihat status semua pesanan miliknya. Tombol **Perbarui status** mengambil status terbaru dari server; staf/admin harus memajukan status pesanan dari tab **Pesanan**.

Navigasi pelanggan dan admin ditampilkan terpisah berdasarkan peran. Admin langsung diarahkan ke panel pengelolaan, sedangkan pelanggan melihat halaman layanan, pemesanan, dan pelacakan.

Foto sebelum/sesudah menerima JPEG, PNG, atau WebP hingga 3 MB per foto dan disimpan sebagai BLOB di MySQL. Periksa batas penyimpanan database jika memasukkan banyak foto. Pelanggan hanya dapat melihat foto pada pesanan miliknya; unggahan hanya untuk admin/staf.
Penghapusan pesanan bersifat permanen dan menghapus foto pesanan terkait. Menonaktifkan akun tidak menghapus data pelanggan atau riwayat pesanan. `npm run setup-db` dan server akan menambahkan kolom/tabel admin yang baru ke database yang sudah ada.

### Login Google (opsional)

Login Google aktif hanya setelah OAuth dikonfigurasi. Di Google Cloud Console, buat OAuth Client ID jenis **Web application**, tambahkan `http://localhost:3000/api/auth/google/callback` sebagai **Authorized redirect URI**, lalu isi `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, dan `GOOGLE_REDIRECT_URI` pada `.env`. Nilai `GOOGLE_REDIRECT_URI` harus sama persis dengan URI di Google Cloud Console. Untuk hosting, daftarkan URI callback dengan domain HTTPS aplikasi dan atur nilai yang sama pada environment hosting. Jangan bagikan atau commit client secret. Jika belum diatur, tombol Google akan tetap nonaktif. Akun hanya dapat masuk dengan email Google terverifikasi; email yang cocok akan menghubungkan akun yang sudah ada, dan akun baru akan dibuat sebagai pelanggan.

Nomor WhatsApp usaha diatur dari **Panel admin → Pengaturan toko → Nomor kontak / WhatsApp**. Pelanggan melihat tautan **WhatsApp admin** setelah masuk. Format yang disarankan adalah `628...` atau `+62...`; nomor lokal `08...` juga otomatis diubah ke format internasional untuk tautan WhatsApp. Nomor awal Quick Wash disetel ke `6282218867729`.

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
- Admin membuat undangan staf sekali pakai dari tab **Pesanan**, serta dapat mengaktifkan atau menonaktifkan akun staf.
- Tab **Pengaturan toko** mengatur nama, kontak, alamat workshop, dan jadwal jemput yang ditampilkan aplikasi.
- Password di-hash, sesi disimpan di tabel `user_sessions`, dan cookie sesi dilindungi `HttpOnly` serta `Secure` saat production.

## Catatan operasional

- QRIS/e-wallet/transfer masih simulasi; laporan menampilkan nilai pesanan, bukan pendapatan pembayaran nyata.
- Verifikasi email, pemulihan kata sandi, notifikasi kurir, biaya/radius jemput, alamat workshop, dan kebijakan garansi masih perlu integrasi/konfigurasi.
- Layanan awal dibuat dari `schema.sql`; harga dapat diubah admin pada menu **Layanan**.
