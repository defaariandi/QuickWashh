'use strict';

const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, 'js', 'app.js');
const backup = path.join(__dirname, 'js', 'app-backup.js');

if (!fs.existsSync(file)) {
  console.error('File js/app.js tidak ditemukan.');
  process.exit(1);
}

let code = fs.readFileSync(file, 'utf8');

if (code.includes('MIDTRANS SNAP PAYMENT')) {
  console.log('Integrasi Midtrans sudah ada di app.js.');
  process.exit(0);
}

const paymentFunction = `
  // ==================================================
  // MIDTRANS SNAP PAYMENT
  // ==================================================

  async function loadMidtransSnap(clientKey, isProduction) {
    if (window.snap) return;

    const script = document.createElement('script');
    script.id = 'midtrans-snap-script';
    script.src = isProduction
      ? 'https://app.midtrans.com/snap/snap.js'
      : 'https://app.sandbox.midtrans.com/snap/snap.js';

    script.setAttribute('data-client-key', clientKey);

    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = () => reject(
        new Error('Gagal memuat Midtrans Snap.')
      );
      document.head.appendChild(script);
    });

    if (!window.snap) {
      throw new Error('Midtrans Snap tidak tersedia.');
    }
  }

  async function refreshPaymentStatus(code) {
    const result = await api(
      \`/api/orders/\${encodeURIComponent(code)}/payment-status\`
    );

    if (result.order) updateOrder(result.order);
    return result.order;
  }

  async function startMidtransPayment(order) {
    const result = await api(
      \`/api/orders/\${encodeURIComponent(order.code)}/payment\`,
      {
        method: 'POST',
        body: JSON.stringify({})
      }
    );

    const token = result.snapToken || result.token;
    if (!token || !result.clientKey) {
      throw new Error(
        'Token atau Client Key Midtrans tidak tersedia dari server.'
      );
    }

    await loadMidtransSnap(result.clientKey, result.isProduction);

    window.snap.pay(token, {
      onSuccess: async () => {
        toast('Pembayaran berhasil diproses. Memeriksa status...');
        try {
          await refreshPaymentStatus(order.code);
          await loadOrders();
          await renderTrack(order.code);
        } catch (error) {
          toast('Status pembayaran sedang diverifikasi.');
        }
      },

      onPending: async () => {
        toast('Pembayaran menunggu konfirmasi.');
        try {
          await refreshPaymentStatus(order.code);
          await loadOrders();
          await renderTrack(order.code);
        } catch (error) {
          toast(error.message);
        }
      },

      onError: () => {
        toast('Pembayaran gagal. Silakan coba kembali.');
      },

      onClose: () => {
        toast('Pembayaran belum selesai. Kamu dapat melanjutkannya kembali.');
      }
    });
  }
`;

const insertionPoint = '  async function loadOrders() {';

if (!code.includes(insertionPoint)) {
  console.error('Posisi pemasangan fungsi pembayaran tidak ditemukan.');
  process.exit(1);
}

code = code.replace(insertionPoint, paymentFunction + '\n' + insertionPoint);

const oldPaymentStart = "  $('#pay-now').addEventListener('click', async () => {";
const oldPaymentEnd = "  function statusLabel(stage, cancelledAt) {";

const start = code.indexOf(oldPaymentStart);
const end = code.indexOf(oldPaymentEnd);

if (start === -1 || end === -1 || end <= start) {
  console.error('Bagian tombol pembayaran tidak ditemukan.');
  process.exit(1);
}

const newPayment = `
  $('#pay-now').addEventListener('click', async () => {
    if (!draft) return;

    const button = $('#pay-now');
    button.disabled = true;

    try {
      const { order } = await api('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          ...draft,
          qty: quantity(),
          method: $('input[name="pay"]:checked').value
        })
      });

      updateOrder(order);
      sessionStorage.setItem(KEY_CURRENT, order.code);

      const savedOrder = { ...order };

      draft = null;
      form.reset();
      renderServices();

      try {
        await startMidtransPayment(savedOrder);
      } catch (error) {
        toast(
          \`Pesanan \${savedOrder.code} sudah dibuat. Pembayaran belum terbuka: \${error.message}\`
        );
        location.hash = '#lacak';
      }
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

`;

code = code.slice(0, start) + newPayment + code.slice(end);

code = code.replace(
  "order.paid ? 'Tercatat lunas' : 'Belum diverifikasi (simulasi)'",
  "order.paid ? 'Lunas' : 'Belum dibayar / menunggu konfirmasi'"
);

code = code.replace(
  "\${esc(order.method)} (simulasi)",
  "\${esc(order.method)} · Pembayaran: \${order.paid ? 'Lunas' : 'Belum lunas'}"
);

fs.copyFileSync(file, backup);
fs.writeFileSync(file, code, 'utf8');

console.log('Berhasil memperbarui js/app.js!');
console.log('Backup lama tersimpan sebagai js/app-backup.js');