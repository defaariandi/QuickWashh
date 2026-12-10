/* Quick Wash client: authenticated API-backed application. */
(function () {
  'use strict';

  const SERVICES = [
    { id: 'fast', name: 'Fast Clean', desc: 'Cuci permukaan dan sol, selesai 1 hari.', price: 25000 },
    { id: 'deep', name: 'Deep Clean', desc: 'Cuci menyeluruh bagian dalam dan luar.', price: 45000 },
    { id: 'repaint', name: 'Repaint & Repair', desc: 'Pengecatan ulang dan perbaikan ringan.', price: 85000 }
  ];
  const STAGES = ['Dijemput', 'Dicuci', 'Kontrol kualitas', 'Diantar'];
  const STEP_LABELS = ['Pilih Layanan', 'Pembayaran', 'Lacak Pesanan', 'Selesai'];
  const KEY_CURRENT = 'quickwash.current';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const rupiah = value => 'Rp ' + Number(value).toLocaleString('id-ID');
  const esc = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const serviceFor = id => SERVICES.find(service => service.id === id);
  let currentUser = null;
  let orders = [];
  let draft = null;
  let selectedRating = 0;
  let authMode = 'login';

  async function api(url, options = {}) {
    let response;
    try {
      response = await fetch(url, {
        credentials: 'same-origin',
        ...options,
        headers: {
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {})
        }
      });
    } catch {
      throw new Error('Backend tidak dapat dihubungi. Jalankan server Node.js atau buka URL Render, bukan file lokal/Live Server.');
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      throw new Error('Alamat ini hanya menyajikan halaman statis. GitHub Pages/Live Server tidak menjalankan login atau database; deploy backend ke Render dan buka URL onrender.com.');
    }
    let data;
    try { data = await response.json(); }
    catch { throw new Error('Respons API tidak valid. Periksa status backend di Render.'); }
    if (!response.ok) throw new Error(data.error || 'Permintaan gagal.');
    return data;
  }

  function toast(message) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => element.classList.remove('show'), 2600);
  }

  async function loadOrders() {
    const result = await api('/api/orders');
    orders = result.orders;
    return orders;
  }

  function updateOrder(order) {
    const index = orders.findIndex(item => item.code === order.code);
    if (index >= 0) orders[index] = order;
    else orders.push(order);
  }

  function setAuthMode(mode) {
    authMode = mode;
    const config = {
      login: ['Masuk', 'Masuk', 'Masuk dengan email dan kata sandi akun.'],
      register: ['Daftar pelanggan', 'Buat akun', 'Kata sandi minimal 12 karakter.'],
      invitation: ['Terima undangan staf', 'Terima undangan', 'Masukkan kode undangan yang diberikan admin.'],
      setup: ['Setup admin awal', 'Buat admin pertama', 'Hanya aktif saat belum ada admin dan token setup server tersedia.']
    }[mode];
    $('#auth-title').textContent = config[0];
    $('#auth-submit').textContent = config[1];
    $('#auth-hint').textContent = config[2];
    $('#auth-error').textContent = '';
    $('#invite-field').hidden = mode !== 'invitation';
    $('#setup-field').hidden = mode !== 'setup';
    $('#auth-password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    $('#invite-token').required = mode === 'invitation';
    $('#setup-token').required = mode === 'setup';
  }

  async function enterApp(user) {
    currentUser = user;
    $('#auth-gate').hidden = true;
    $('#app-shell').hidden = false;
    $('#nav-user').textContent = user.email;
    $('#nav-order').hidden = user.role !== 'customer';
    $('#nav-admin').hidden = !['staff', 'admin'].includes(user.role);
    await route();
  }

  $$('.stepper').forEach(element => {
    const current = Number(element.dataset.step);
    element.innerHTML = STEP_LABELS.map((label, index) =>
      `<li class="${index + 1 <= current ? 'on' : ''}"><span class="dot">${index + 1}</span>${label}</li>`
    ).join('');
  });

  $('#service-cards').innerHTML = SERVICES.map(service => `
    <div class="card">
      <h3>${service.name}</h3>
      <p>${service.desc}</p>
      <div class="price">${rupiah(service.price)} <small>/ pasang</small></div>
      <button class="btn btn-outline btn-sm" data-pick="${service.id}" type="button">Pilih</button>
    </div>`).join('');
  $('#service-cards').addEventListener('click', event => {
    const button = event.target.closest('[data-pick]');
    if (!button) return;
    if (draft) draft.service = button.dataset.pick;
    else draft = { service: button.dataset.pick };
    location.hash = '#pesan';
  });

  async function renderReviews() {
    const list = $('#review-list');
    try {
      const { reviews } = await api('/api/reviews');
      list.innerHTML = reviews.length
        ? reviews.slice(0, 3).map(review => `
          <div class="rv">
            <span class="stars">${'★'.repeat(review.rating)}${'☆'.repeat(5 - review.rating)}</span>
            <p>${esc(review.review)}</p>
          </div>`).join('')
        : 'Belum ada ulasan pelanggan.';
    } catch (error) {
      list.textContent = error.message;
    }
  }

  const form = $('#order-form');
  $('#service-radios').innerHTML = SERVICES.map((service, index) => `
    <label class="radio"><input type="radio" name="service" value="${service.id}" ${index === 1 ? 'checked' : ''}>
      ${service.name} · ${rupiah(service.price)} / pasang</label>`).join('');

  const selectedService = () => $('input[name="service"]:checked', form).value;
  const quantity = () => Math.min(10, Math.max(1, parseInt($('#qty').value, 10) || 1));

  function updateSummary() {
    const service = serviceFor(selectedService());
    const total = service.price * quantity();
    $('#sum-service').textContent = `${service.name} × ${quantity()} pasang`;
    $('#sum-price').textContent = rupiah(total);
    $('#sum-total').textContent = rupiah(total);
  }

  function restoreDraft() {
    if (draft) {
      if (draft.service) {
        const radio = $(`input[name="service"][value="${draft.service}"]`);
        if (radio) radio.checked = true;
      }
      if (draft.material) $('#material').value = draft.material;
      if (draft.qty) $('#qty').value = draft.qty;
      if (draft.address) $('#address').value = draft.address;
      if (draft.date) $('#date').value = draft.date;
      if (draft.time) $('#time').value = draft.time;
    }
    updateSummary();
  }

  function saveDraft() {
    draft = {
      service: selectedService(),
      material: $('#material').value,
      qty: quantity(),
      address: $('#address').value,
      date: $('#date').value,
      time: $('#time').value
    };
  }

  form.addEventListener('input', () => {
    updateSummary();
    saveDraft();
  });
  form.addEventListener('submit', event => event.preventDefault());
  const today = new Date();
  $('#date').min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  $('#to-payment').addEventListener('click', () => {
    const error = $('#form-error');
    const address = $('#address').value.trim();
    if (!address) { error.textContent = 'Alamat jemput wajib diisi.'; $('#address').focus(); return; }
    if (!$('#date').value) { error.textContent = 'Pilih tanggal jemput.'; $('#date').focus(); return; }
    if (!$('#time').value) { error.textContent = 'Pilih jam jemput.'; $('#time').focus(); return; }
    error.textContent = '';
    saveDraft();
    location.hash = '#bayar';
  });

  function renderPayment() {
    if (!draft || !draft.service || !draft.date || !draft.time || !draft.address) {
      location.hash = '#pesan';
      return;
    }
    const service = serviceFor(draft.service);
    $('#pay-code').textContent = 'Kode pesanan dibuat setelah konfirmasi.';
    $('#pay-service').textContent = `${service.name} × ${draft.qty}`;
    $('#pay-when').textContent = `${draft.date}, ${draft.time}`;
    $('#pay-address').textContent = draft.address;
    $('#pay-total').textContent = rupiah(service.price * draft.qty);
  }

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
      draft = null;
      form.reset();
      $('#service-radios input[value="deep"]').checked = true;
      updateSummary();
      toast(`Pesanan tercatat (simulasi pembayaran). Kode: ${order.code}`);
      location.hash = '#lacak';
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  function statusLabel(stage) {
    return ['Dijemput', 'Sedang dicuci', 'Kontrol kualitas', 'Selesai diantar'][stage] || 'Status tidak diketahui';
  }

  async function renderTrack(code) {
    const box = $('#track-result');
    const order = orders.find(item => item.code === code.trim().toUpperCase());
    if (!order) {
      box.innerHTML = code ? '<div class="card"><p>Kode pesanan tidak ditemukan pada akun ini.</p></div>' : '';
      return;
    }
    const service = serviceFor(order.service);
    const staff = ['staff', 'admin'].includes(currentUser.role);
    box.innerHTML = `
      <div class="card">
        <div class="head"><h2>Pesanan ${esc(order.code)}</h2><span class="badge">${statusLabel(order.stage)}</span></div>
        <div class="progress">
          ${STAGES.map((stage, index) => `<div class="${index <= order.stage ? 'done' : ''}">
            <strong>${stage}</strong><span>${index < order.stage ? 'Selesai' : index === order.stage ? 'Sedang berjalan' : 'Menunggu'}</span>
          </div>`).join('')}
        </div>
      </div>
      <div class="tracker-grid">
        <div class="card">
          <h3>Foto kondisi sepatu</h3>
          <div class="ba-grid mt-sm"><div class="ph">Foto sebelum belum diunggah</div><div class="ph">Foto sesudah belum diunggah</div></div>
          <p>Label sepatu: ${esc(order.code)}-A</p>
        </div>
        <div class="card">
          <h3>Informasi</h3>
          <p>${esc(service.name)} × ${order.qty} pasang · ${esc(order.material)} · ${rupiah(order.total)}</p>
          <p>Jemput: ${esc(order.date)} ${esc(order.time)}</p>
          <p>Estimasi selesai: <strong>${estimate(order)}</strong></p>
          <p>Status pembayaran: ${order.paid ? 'Tercatat lunas' : 'Belum diverifikasi (simulasi)'}</p>
          <div class="actions">
            ${staff && order.stage < 3 ? '<button class="btn btn-sm" id="advance-btn" type="button">Majukan status</button>' : ''}
            ${order.stage >= 3 && !staff ? '<button class="btn btn-sm" id="result-btn" type="button">Lihat hasil & beri ulasan</button>' : ''}
          </div>
        </div>
      </div>`;
    const advance = $('#advance-btn');
    if (advance) advance.onclick = async () => {
      advance.disabled = true;
      try {
        const { order: updated } = await api(`/api/orders/${encodeURIComponent(order.code)}`, {
          method: 'PATCH',
          body: JSON.stringify({ stage: order.stage + 1 })
        });
        updateOrder(updated);
        toast(`Status diperbarui: ${statusLabel(updated.stage)}`);
        if (location.hash === '#admin') renderAdmin();
        else renderTrack(order.code);
      } catch (error) {
        toast(error.message);
        advance.disabled = false;
      }
    };
    const resultButton = $('#result-btn');
    if (resultButton) resultButton.onclick = () => {
      sessionStorage.setItem(KEY_CURRENT, order.code);
      location.hash = '#hasil';
    };
  }

  function estimate(order) {
    const date = new Date(`${order.date}T00:00:00`);
    date.setDate(date.getDate() + (order.service === 'fast' ? 1 : order.service === 'deep' ? 3 : 7));
    return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  $('#track-btn').addEventListener('click', () => {
    const code = $('#track-code').value.trim().toUpperCase();
    if (code) {
      sessionStorage.setItem(KEY_CURRENT, code);
      renderTrack(code);
    }
  });
  $('#track-code').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('#track-btn').click();
    }
  });

  async function renderResult() {
    const code = sessionStorage.getItem(KEY_CURRENT) || '';
    const order = orders.find(item => item.code === code);
    const box = $('#result-box');
    if (!order || order.stage < 3) {
      box.innerHTML = '<div class="card"><p>Pesanan belum selesai atau tidak ditemukan. <a href="#lacak"><u>Lacak pesanan</u></a>.</p></div>';
      return;
    }
    box.innerHTML = `
      <div class="card">
        <h2>Pesanan ${esc(order.code)} selesai</h2>
        <div class="ba-grid"><div class="ph ph-large">Foto sebelum belum diunggah</div><div class="ph ph-large">Foto sesudah belum diunggah</div></div>
        <div class="ba-grid"><strong>Sebelum</strong><strong>Sesudah</strong></div>
        <button class="btn" id="confirm-btn" type="button" ${order.received ? 'disabled' : ''}>${order.received ? 'Sudah dikonfirmasi' : 'Konfirmasi terima'}</button>
      </div>
      <div class="two-col mt-lg">
        <div class="card">
          <h3>Beri rating</h3>
          <div class="rating" id="rating">${[1, 2, 3, 4, 5].map(number => `<button type="button" data-n="${number}" class="${number <= order.rating ? 'on' : ''}" aria-label="${number} bintang">★</button>`).join('')}</div>
          <label for="review-text">Ulasan</label>
          <textarea id="review-text" maxlength="1000" placeholder="Ceritakan hasil cuci sepatumu">${esc(order.review)}</textarea>
          <button class="btn mt-md" id="review-btn" type="button">Kirim ulasan</button>
        </div>
        <div class="card">
          <h3>Ada masalah?</h3>
          <p>Klaim akan dicatat untuk ditinjau admin. Syarat dan nilai kompensasi perlu dikonfigurasi pemilik usaha.</p>
          <textarea id="claim-text" maxlength="2000" placeholder="Jelaskan masalah (opsional)">${esc(order.claim)}</textarea>
          <button class="btn btn-outline btn-sm mt-sm" id="claim-btn" type="button">Ajukan klaim garansi</button>
          <h3 class="mt-xl">Mau cuci lagi?</h3>
          <button class="btn btn-sm mt-xs" id="reorder-btn" type="button">Pesan lagi</button>
        </div>
      </div>`;

    selectedRating = order.rating;
    $('#rating').addEventListener('click', event => {
      const button = event.target.closest('[data-n]');
      if (!button) return;
      selectedRating = Number(button.dataset.n);
      $$('#rating button').forEach(item => item.classList.toggle('on', Number(item.dataset.n) <= selectedRating));
    });

    async function saveOrder(fields, successMessage) {
      try {
        const { order: updated } = await api(`/api/orders/${encodeURIComponent(order.code)}`, {
          method: 'PATCH',
          body: JSON.stringify(fields)
        });
        updateOrder(updated);
        toast(successMessage);
        await renderReviews();
        if (fields.received !== undefined) renderResult();
      } catch (error) {
        toast(error.message);
      }
    }

    $('#confirm-btn').onclick = () => saveOrder({ received: true }, 'Penerimaan dikonfirmasi.');
    $('#review-btn').onclick = () => {
      if (!selectedRating) { toast('Pilih rating bintang terlebih dahulu.'); return; }
      saveOrder({ rating: selectedRating, review: $('#review-text').value.trim() }, 'Terima kasih atas ulasanmu.');
    };
    $('#claim-btn').onclick = () => saveOrder({ claim: $('#claim-text').value.trim() }, 'Klaim dicatat untuk ditinjau admin.');
    $('#reorder-btn').onclick = () => {
      draft = { service: order.service, material: order.material, qty: order.qty, address: order.address };
      location.hash = '#pesan';
    };
  }

  async function renderAdmin() {
    if (!['staff', 'admin'].includes(currentUser.role)) {
      location.hash = '#beranda';
      return;
    }
    const inviteButton = $('#invite-staff-btn');
    const inviteCard = inviteButton.closest('.card');
    inviteCard.hidden = currentUser.role !== 'admin';
    await loadOrders();
    const list = $('#admin-orders');
    list.innerHTML = orders.length ? orders.map(order => `
      <article class="card admin-order">
        <div>
          <h2>${esc(order.code)} · ${statusLabel(order.stage)}</h2>
          <p>${esc(serviceFor(order.service).name)} × ${order.qty} · ${rupiah(order.total)} · ${esc(order.method)} (simulasi)</p>
          <p>${esc(order.date)} ${esc(order.time)} · ${esc(order.address)}</p>
          ${order.claim ? `<p><strong>Klaim:</strong> ${esc(order.claim)}</p>` : ''}
        </div>
        <button class="btn btn-sm" data-admin-order="${esc(order.code)}" type="button" ${order.stage >= 3 ? 'disabled' : ''}>
          ${order.stage >= 3 ? 'Selesai' : 'Majukan status'}
        </button>
      </article>`).join('') : '<div class="card"><p>Belum ada pesanan.</p></div>';
    list.onclick = async event => {
      const button = event.target.closest('[data-admin-order]');
      if (!button) return;
      const order = orders.find(item => item.code === button.dataset.adminOrder);
      if (!order) return;
      button.disabled = true;
      try {
        const { order: updated } = await api(`/api/orders/${encodeURIComponent(order.code)}`, {
          method: 'PATCH',
          body: JSON.stringify({ stage: order.stage + 1 })
        });
        updateOrder(updated);
        toast(`Status diperbarui: ${statusLabel(updated.stage)}`);
        await renderAdmin();
      } catch (error) {
        toast(error.message);
        button.disabled = false;
      }
    };
  }

  $('#invite-staff-btn').addEventListener('click', async () => {
    const errorBox = $('#invite-error');
    errorBox.textContent = '';
    try {
      const { token, expiresInDays } = await api('/api/auth/invitations', {
        method: 'POST',
        body: JSON.stringify({})
      });
      const output = $('#invite-output');
      output.hidden = false;
      output.innerHTML = `<p>Salin kode ini dan berikan kepada staf. Berlaku ${expiresInDays} hari:</p><code></code> <button class="btn btn-outline btn-sm" id="copy-invite" type="button">Salin kode</button>`;
      $('code', output).textContent = token;
      $('#copy-invite').onclick = async () => {
        try {
          await navigator.clipboard.writeText(token);
          toast('Kode undangan disalin.');
        } catch {
          toast('Salin kode undangan secara manual.');
        }
      };
    } catch (error) {
      errorBox.textContent = error.message;
    }
  });

  const VIEWS = {
    beranda: 'view-beranda',
    pesan: 'view-pesan',
    bayar: 'view-bayar',
    lacak: 'view-lacak',
    hasil: 'view-hasil',
    admin: 'view-admin'
  };
  const ANCHORS = ['layanan', 'cara-kerja', 'garansi', 'review'];

  async function route() {
    if (!currentUser) return;
    let hash = location.hash.replace('#', '') || 'beranda';
    let anchor = null;
    if (ANCHORS.includes(hash)) { anchor = hash; hash = 'beranda'; }
    if (!VIEWS[hash] || (hash === 'admin' && !['staff', 'admin'].includes(currentUser.role)) ||
        (hash === 'hasil' && currentUser.role !== 'customer') ||
        (['pesan', 'bayar'].includes(hash) && currentUser.role !== 'customer')) {
      hash = 'beranda';
    }
    Object.entries(VIEWS).forEach(([key, id]) => { $('#' + id).hidden = key !== hash; });
    try {
      if (hash === 'beranda') await renderReviews();
      if (hash === 'pesan') restoreDraft();
      if (hash === 'bayar') renderPayment();
      if (hash === 'lacak') {
        await loadOrders();
        const code = sessionStorage.getItem(KEY_CURRENT) || '';
        $('#track-code').value = code;
        await renderTrack(code);
      }
      if (hash === 'hasil') {
        await loadOrders();
        await renderResult();
      }
      if (hash === 'admin') await renderAdmin();
    } catch (error) {
      toast(error.message);
    }
    if (anchor) {
      const element = document.getElementById(anchor);
      if (element) element.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
  }

  $$('.auth-modes [data-auth-mode]').forEach(button => {
    button.addEventListener('click', () => setAuthMode(button.dataset.authMode));
  });

  $('#auth-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#auth-submit');
    const error = $('#auth-error');
    error.textContent = '';
    button.disabled = true;
    const body = {
      email: $('#auth-email').value.trim(),
      password: $('#auth-password').value
    };
    let endpoint = '/api/auth/login';
    if (authMode === 'register') endpoint = '/api/auth/register';
    if (authMode === 'invitation') {
      endpoint = '/api/auth/accept-invitation';
      body.token = $('#invite-token').value.trim();
    }
    if (authMode === 'setup') {
      endpoint = '/api/auth/setup-admin';
      body.setupToken = $('#setup-token').value;
    }
    try {
      const { user } = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
      $('#auth-form').reset();
      await enterApp(user);
    } catch (requestError) {
      error.textContent = requestError.message;
    } finally {
      button.disabled = false;
    }
  });

  $('#logout-btn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
      currentUser = null;
      orders = [];
      draft = null;
      form.reset();
      $('#service-radios input[value="deep"]').checked = true;
      updateSummary();
      sessionStorage.removeItem(KEY_CURRENT);
      $('#invite-output').replaceChildren();
      $('#invite-output').hidden = true;
      $('#app-shell').hidden = true;
      $('#auth-gate').hidden = false;
      setAuthMode('login');
      location.hash = '';
    } catch (error) {
      toast(error.message);
    }
  });

  window.addEventListener('hashchange', route);
  updateSummary();
  setAuthMode('login');
  api('/api/auth/me')
    .then(({ user }) => user ? enterApp(user) : ($('#auth-gate').hidden = false))
    .catch(error => {
      $('#auth-gate').hidden = false;
      $('#auth-error').textContent = `Server belum dapat dihubungi: ${error.message}`;
    });
})();
