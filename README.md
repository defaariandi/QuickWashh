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

3. Isi `.env` dengan kredensial MySQL. Untuk MySQL lokal gunakan host `localhost`, user `root`, dan port `3306`. Ganti `SESSION_SECRET` serta `INITIAL_ADMIN_TOKEN` dengan nilai acak minimal 32 karakter. Isi `MIDTRANS_SERVER_KEY` dan `MIDTRANS_CLIENT_KEY` dari dashboard Midtrans untuk mengaktifkan pembayaran sandbox/produksi.
4. Buat tabel dan jalankan aplikasi:

   ```powershell
   npm run setup-db
   npm test
   npm start
   ```

5. Buka `http://localhost:3000`. Pilih **Setup admin awal** dan masukkan `INITIAL_ADMIN_TOKEN`. Setelah admin berhasil dibuat, hapus token itu dari environment.
6. Masuk sebagai admin untuk membuka panel admin. Admin dapat mengedit, membatalkan, atau menghapus pesanan; meninjau klaim dan ulasan; mengaktifkan/menonaktifkan pelanggan dan staf; mengelola layanan; mengubah informasi usaha; melihat dashboard/laporan; mengunggah foto kondisi/bukti kurir; dan memperbarui perjalanan kurir.
7. Pelanggan masuk ke akunnya dan membuka **Pesanan saya** untuk melihat status semua pesanan miliknya. Tombol **Perbarui status** mengambil status terbaru dari server; staf/admin harus memajukan status pesanan dari tab **Pesanan**.

Navigasi pelanggan dan admin ditampilkan terpisah berdasarkan peran. Admin langsung diarahkan ke panel pengelolaan, sedangkan pelanggan melihat halaman layanan, pemesanan, dan pelacakan.

Foto kondisi sebelum/sesudah, bukti penjemputan/pengantaran, dan foto ulasan menerima JPEG, PNG, atau WebP hingga 3 MB per foto dan disimpan sebagai BLOB di MySQL. Periksa batas penyimpanan database jika memasukkan banyak foto. Foto pesanan hanya dapat dilihat pemilik pesanan dan staf; foto ulasan ditampilkan secara anonim pada halaman ulasan.
Penghapusan pesanan bersifat permanen dan menghapus foto pesanan terkait. Menonaktifkan akun tidak menghapus data pelanggan atau riwayat pesanan. `npm run setup-db` dan server akan menambahkan kolom/tabel admin yang baru ke database yang sudah ada.

Nomor WhatsApp usaha diatur dari **Panel admin → Pengaturan toko → Nomor kontak / WhatsApp**. Pelanggan melihat tautan **WhatsApp admin** setelah masuk. Format yang disarankan adalah `628...` atau `+62...`; nomor lokal `08...` juga otomatis diubah ke format internasional untuk tautan WhatsApp. Nomor awal Quick Wash disetel ke `6282218867729`.

## Database dan deploy ke Vercel

GitHub menyimpan kode, tetapi GitHub Pages tidak menjalankan API Node.js atau menyimpan rahasia database. Vercel menyajikan file web statis dari root dan menjalankan API serverless melalui `api/router.js`; `vercel.json` meneruskan permintaan `/api/*` ke fungsi tersebut.

1. Buat MySQL-compatible database. Periksa harga dan batas paket sebelum memilih provider.
2. Set kredensial database di `.env` lokal (`DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME`, `DB_PORT`, `DB_SSL=true` untuk TLS), lalu jalankan `npm run setup-db` satu kali terhadap database tersebut. Vercel Functions tidak menjalankan migrasi saat file API dimuat.
3. Import repository GitHub ini ke Vercel dengan root directory repository. Atur **Framework Preset** ke **Other**; tidak perlu build command atau output directory khusus. `vercel.json` mengatur routing API.
4. Tambahkan environment variables di Vercel: `NODE_ENV=production`, `DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME`, `DB_PORT`, `DB_SSL=true`, `DB_POOL_LIMIT=2`, `SESSION_SECRET`, `INITIAL_ADMIN_TOKEN`, `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, dan `MIDTRANS_IS_PRODUCTION`. Jangan masukkan nilai rahasia ke Git.
5. Deploy branch `main`, buka URL HTTPS Vercel, lalu buat admin pertama memakai `INITIAL_ADMIN_TOKEN` dan hapus token itu dari environment setelah setup.
6. Untuk memulai penjemputan, staf/admin membuka tab **Pesanan** dan menekan **Mulai jemput & beri tahu pelanggan**. Aplikasi otomatis memberi tahu pelanggan bahwa kurir menuju lokasi jemput dan meminta izin GPS browser. Setelah sepatu dijemput, tekan **Konfirmasi sudah dijemput**. Setelah pemeriksaan kualitas, tekan **Mulai antar & beri tahu pelanggan** untuk membagikan perjalanan antar; tekan **Konfirmasi selesai diantar** saat pesanan sampai. Pelanggan melihat peta lokasi kurir yang diperbarui otomatis di **Pesanan saya**. Peta memakai OpenStreetMap dan menampilkan koordinat yang dibulatkan; penyedia peta menerima koordinat tersebut dan IP pengunjung. Aplikasi harus dibuka lewat HTTPS; `localhost` juga diizinkan untuk uji lokal.

Jangan bagikan kredensial database, password, atau token di GitHub maupun chat. Push ke GitHub tidak membuat proyek Vercel atau database secara otomatis; keduanya perlu dihubungkan dan dikonfigurasi terlebih dahulu.

## Akses akun

- Pelanggan dapat mendaftar dan masuk.
- Admin pertama dibuat memakai token setup sementara dari server.
- Admin membuat undangan staf sekali pakai dari tab **Pesanan**, serta dapat mengaktifkan atau menonaktifkan akun staf.
- Tab **Pengaturan toko** mengatur nama, kontak, alamat workshop, dan jadwal jemput yang ditampilkan aplikasi.
- Password di-hash, sesi disimpan di tabel `user_sessions`, dan cookie sesi dilindungi `HttpOnly` serta `Secure` saat production.
- Tab **Ulasan** menampilkan rating, teks, dan foto hasil tanpa nama pengguna.
- Pelanggan mendapatkan reward diskon 10% setelah setiap 10 pesanan yang telah dibayar dan selesai. Reward dapat dipakai untuk satu pesanan berikutnya; pesanan yang dibatalkan sebelum dibayar melepaskan reward yang dipesan.
- Staf/admin dapat memulai perjalanan jemput dan antar tanpa mengisi nama, kontak, lokasi, atau koordinat kurir secara manual. Tombol perjalanan otomatis memberi tahu pelanggan dan memulai GPS; browser meminta izin lokasi. Posisi dikirim dan peta pelanggan diperbarui tiap 10 detik. GPS dijeda setelah penjemputan dikonfirmasi dan dimulai kembali saat pengantaran; GPS memerlukan HTTPS (localhost diizinkan). Hanya posisi terbaru yang disimpan, dibagikan kepada pemilik pesanan dan staf, disembunyikan setelah 30 detik tanpa pembaruan, dan dihapus saat dihentikan, pesanan dibatalkan, atau selesai; data kedaluwarsa dibersihkan saat API menerima permintaan.
- Panduan bahan menjelaskan perawatan dasar dan menyediakan tautan pencarian video sesuai bahan sepatu.

## Catatan operasional

- Pembayaran menggunakan Midtrans Snap. Set `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, dan `MIDTRANS_IS_PRODUCTION` pada environment server; aktifkan kanal QRIS, e-wallet, dan transfer bank yang ingin digunakan pada akun Midtrans. Pilihan pelanggan membatasi kanal Snap ke kategori yang dipilih. Webhook Midtrans perlu diarahkan ke `/api/payments/midtrans/notification`.
- Laporan menampilkan nilai pesanan setelah diskon, bukan rekonsiliasi pendapatan atau biaya transaksi Midtrans.
- Verifikasi email, pemulihan kata sandi, aplikasi kurir khusus, biaya/radius jemput, alamat workshop, dan kebijakan garansi masih perlu integrasi/konfigurasi.
- Layanan awal dibuat dari `schema.sql`; harga dapat diubah admin pada menu **Layanan**.
