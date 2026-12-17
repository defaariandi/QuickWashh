
/* Quick Wash client: authenticated API-backed application. */
(function () {
  'use strict';

  let SERVICES = [];
  const STAGES = ['Dijemput', 'Dicuci', 'Kontrol kualitas', 'Diantar'];
  const STEP_LABELS = ['Pilih Layanan', 'Pembayaran', 'Lacak Pesanan', 'Selesai'];
  const KEY_CURRENT = 'quickwash.current';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const rupiah = value => 'Rp ' + Number(value).toLocaleString('id-ID');
  const dateTime = value => {
    const raw = String(value);
    const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime())
      ? raw
      : date.toLocaleString('id-ID');
  };
  const esc = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  function whatsappUrl(phone) {
    let digits = String(phone || '').replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
    else if (digits.startsWith('8')) digits = `62${digits}`;
    if (digits.length < 8 || digits.length > 15) return '';
    const message = encodeURIComponent('Halo Quick Wash, saya ingin bertanya tentang layanan.');
    return `https://wa.me/${digits}?text=${message}`;
  }

  function courierMapLocation(location) {
    const latitude = Number(location.latitude);
    const longitude = Number(location.longitude);
    if (
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    ) {
      throw new Error('Koordinat lokasi kurir tidak valid.');
    }

    const mapLatitude = Number(latitude.toFixed(4));
    const mapLongitude = Number(longitude.toFixed(4));
    const offset = 0.01;
    const params = new URLSearchParams({
      bbox: [
        mapLongitude - offset,
        mapLatitude - offset,
        mapLongitude + offset,
        mapLatitude + offset
      ].join(','),
      layer: 'mapnik',
      marker: `${mapLatitude},${mapLongitude}`
    });

    return {
      key: `${mapLatitude},${mapLongitude}`,
      url: `https://www.openstreetmap.org/export/embed.html?${params}`
    };
  }

  const TRACKING_EVENT_LABELS = {
    order_created: 'Pesanan dibuat',
    courier_assigned: 'Kurir ditugaskan',
    pickup_en_route: 'Kurir menuju lokasi jemput',
    picked_up: 'Sepatu sudah dijemput',
    arrived_at_workshop: 'Sepatu tiba di workshop',
    cleaning_started: 'Pembersihan dimulai',
    quality_check: 'Pemeriksaan kualitas',
    out_for_delivery: 'Kurir sedang mengantar sepatu',
    delivered: 'Sepatu sudah diantar',
    note: 'Pembaruan kurir'
  };

  async function renderTrackingEvents(code, container = $('#tracking-events')) {
    if (!container) return;

    try {
      const { events, location: liveLocation } = await api(
        `/api/orders/${encodeURIComponent(code)}/tracking`
      );
      const delivered = events.some(event => event.type === 'delivered');
      let locationPanel = $('[data-live-location-panel]', container);
      let timelinePanel = $('[data-tracking-event-list]', container);
      if (!locationPanel || !timelinePanel) {
        container.innerHTML = `
          <div data-live-location-panel></div>
          <div data-tracking-event-list></div>`;
        locationPanel = $('[data-live-location-panel]', container);
        timelinePanel = $('[data-tracking-event-list]', container);
      }

      if (liveLocation) {
        const map = courierMapLocation(liveLocation);
        let mapFrame = $('.live-location-map', locationPanel);
        if (!mapFrame) {
          locationPanel.innerHTML = `
            <div class="live-location">
              <strong>Lokasi kurir live</strong>
              <p data-live-location-updated>Diperbarui ${esc(dateTime(liveLocation.updatedAt))}</p>
              <iframe
                class="live-location-map"
                title="Peta lokasi kurir"
                src="${esc(map.url)}"
                data-coordinate-key="${esc(map.key)}"
                loading="lazy"
                referrerpolicy="no-referrer">
              </iframe>
              <p class="live-location-credit">Peta © OpenStreetMap contributors</p>
            </div>`;
          mapFrame = $('.live-location-map', locationPanel);
        } else {
          if (mapFrame.dataset.coordinateKey !== map.key) {
            mapFrame.src = map.url;
            mapFrame.dataset.coordinateKey = map.key;
          }
          $('[data-live-location-updated]', locationPanel).textContent =
            `Diperbarui ${dateTime(liveLocation.updatedAt)}`;
        }
        locationPanel.dataset.status = 'live';
      } else {
        const status = delivered ? 'delivered' : 'inactive';
        if (locationPanel.dataset.status !== status) {
          locationPanel.innerHTML = `
            <div class="live-location live-location-idle">
              <strong>${delivered ? 'Pesanan sudah diantar' : 'GPS live belum dibagikan'}</strong>
              <p>${delivered
                ? 'Pelacakan lokasi berakhir setelah pesanan selesai diantar.'
                : 'Minta staf/admin memulai berbagi GPS pada pesanan aktif. Lokasi akan diperbarui otomatis saat kurir berbagi.'}</p>
            </div>`;
          locationPanel.dataset.status = status;
        }
      }

      const eventsMarkup = events.length
        ? `<ol class="tracking-timeline">${events.map(event => `
            <li>
              <strong>${esc(TRACKING_EVENT_LABELS[event.type] || event.type)}</strong>
              <time>${esc(dateTime(event.createdAt))}</time>
              ${event.courierName ? `<p>Kurir: ${esc(event.courierName)}${event.courierPhone ? ` · ${esc(event.courierPhone)}` : ''}</p>` : ''}
              ${event.location ? `<p>Lokasi: ${esc(event.location)}</p>` : ''}
              ${event.note ? `<p>${esc(event.note)}</p>` : ''}
              ${Number.isFinite(event.latitude) && Number.isFinite(event.longitude)
                ? `<a target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps?q=${event.latitude},${event.longitude}">Buka lokasi di peta</a>`
                : ''}
            </li>`).join('')}</ol>`
        : '<p>Belum ada pembaruan perjalanan kurir.</p>';
      timelinePanel.innerHTML = eventsMarkup;
    } catch (error) {
      container.textContent = error.message;
    }
  }

  const serviceFor = id => SERVICES.find(service => service.id === id);
  let currentUser = null;
  let orders = [];
  let draft = null;
  let membership = {
    completedOrders: 0,
    ordersToNextReward: 10,
    availableRewards: 0,
    nextRewardMilestone: null
  };
  let trackingPollTimer = null;
  let courierWatchId = null;
  let courierGpsTimer = null;
  let courierGpsOrder = null;
  let latestCourierPosition = null;
  let lastCourierUploadAt = 0;
  let courierUploadPending = false;
  let courierUploadPromise = null;
  let shopSettings = {};
  let selectedRating = 0;
  let authMode = 'login';
  let adminTab = 'orders';

  async function api(url, options = {}) {
    let response;
    try {
      response = await fetch(url, {
        credentials: 'same-origin',
        ...options,
        headers: {
          ...(options.body && !(options.body instanceof File)
            ? { 'Content-Type': 'application/json' }
            : {}),
          ...(options.headers || {})
        }
      });
    } catch {
      throw new Error('Backend tidak dapat dihubungi. Jalankan server Node.js atau buka URL Render, bukan file lokal/Live Server.');
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      throw new Error(`API tidak merespons JSON (HTTP ${response.status}). Pastikan server Node.js terbaru berjalan dari folder proyek, bukan Live Server atau hosting statis.`);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('Respons API tidak valid. Periksa status backend di Render.');
    }

    if (!response.ok) throw new Error(data.error || 'Permintaan gagal.');
    return data;
  }

  // Memuat Snap.js dari Midtrans sesuai mode sandbox atau production.
  function loadMidtransSnap(clientKey, isProduction) {
    if (!clientKey) {
      throw new Error('Client Key Midtrans belum dikonfigurasi di server.');
    }

    if (window.snap) return Promise.resolve();

    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-midtrans-snap]');
      if (existing) {
        existing.addEventListener('load', resolve, { once: true });
        existing.addEventListener('error', () => reject(
          new Error('Gagal memuat halaman pembayaran Midtrans.')
        ), { once: true });
        return;
      }

      const script = document.createElement('script');
      script.src = isProduction
        ? 'https://app.midtrans.com/snap/snap.js'
        : 'https://app.sandbox.midtrans.com/snap/snap.js';
      script.setAttribute('data-client-key', clientKey);
      script.setAttribute('data-midtrans-snap', 'true');
      script.onload = resolve;
      script.onerror = () => reject(
        new Error('Gagal memuat Snap Midtrans. Periksa koneksi atau pengaturan CSP server.')
      );
      document.head.appendChild(script);
    });
  }

  // Selalu ambil status pembayaran terbaru dari backend.
  async function refreshPaymentStatus(code) {
    const result = await api(
      `/api/orders/${encodeURIComponent(code)}/payment-status`
    );

    if (result.order) {
      updateOrder(result.order);
      await loadOrders();
      updateOrder(result.order);
    }

    return result.order;
  }

  // Memulai atau melanjutkan pembayaran Midtrans untuk pesanan.
  async function startMidtransPayment(order) {
    if (!order || !order.code) {
      throw new Error('Data pesanan tidak ditemukan.');
    }

    const result = await api(
      `/api/orders/${encodeURIComponent(order.code)}/payment`,
      {
        method: 'POST',
        body: JSON.stringify({})
      }
    );

    if (!result.snapToken) {
      throw new Error('Token pembayaran Midtrans tidak diterima dari server.');
    }

    await loadMidtransSnap(result.clientKey, result.isProduction);

    if (!window.snap || typeof window.snap.pay !== 'function') {
      throw new Error('Layanan pembayaran Midtrans belum siap.');
    }

    window.snap.pay(result.snapToken, {
      onSuccess: async function () {
        toast('Pembayaran berhasil diproses. Memeriksa status...');
        try {
          await refreshPaymentStatus(order.code);
          await renderTrack(order.code);
        } catch (error) {
          toast(`Pembayaran diterima, tetapi status belum dapat diperbarui: ${error.message}`);
        }
      },

      onPending: async function () {
        toast('Pembayaran menunggu penyelesaian. Silakan periksa status pesanan.');
        try {
          await refreshPaymentStatus(order.code);
          await renderTrack(order.code);
        } catch (error) {
          toast(error.message);
        }
      },

      onError: async function () {
        toast('Pembayaran belum berhasil. Kamu bisa mencoba lagi.');
        try {
          await refreshPaymentStatus(order.code);
          await renderTrack(order.code);
        } catch (error) {
          toast(error.message);
        }
      },

      onClose: async function () {
        toast('Halaman pembayaran ditutup. Pesanan tetap tersimpan.');
        try {
          await refreshPaymentStatus(order.code);
          await renderTrack(order.code);
        } catch (error) {
          toast(error.message);
        }
      }
    });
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

  async function loadMembership() {
    if (!currentUser || currentUser.role !== 'customer') return;
    membership = await api('/api/membership');
    updateSummary();
    renderMembershipSummary();
  }

  function stopTrackingPoll() {
    clearInterval(trackingPollTimer);
    trackingPollTimer = null;
  }

  function startTrackingPoll(code) {
    stopTrackingPoll();
    if (currentUser.role !== 'customer') return;

    trackingPollTimer = setInterval(() => {
      if (!document.hidden && location.hash === '#lacak') {
        renderTrackingEvents(code);
      }
    }, 10000);
  }

  async function sendCourierPosition(code) {
    if (
      courierGpsOrder !== code ||
      !latestCourierPosition ||
      courierUploadPending ||
      Date.now() - lastCourierUploadAt < 10000
    ) return;

    courierUploadPending = true;
    lastCourierUploadAt = Date.now();
    const request = api(`/api/orders/${encodeURIComponent(code)}/location`, {
      method: 'POST',
      body: JSON.stringify({
        latitude: latestCourierPosition.coords.latitude,
        longitude: latestCourierPosition.coords.longitude
      })
    });
    courierUploadPromise = request;
    try {
      await request;
    } catch (error) {
      if (courierGpsOrder === code) {
        clearCourierGpsLocal();
        toast(`Pengiriman GPS dihentikan: ${error.message}`);
        renderAdmin().catch(renderError => toast(renderError.message));
      }
    } finally {
      courierUploadPending = false;
      courierUploadPromise = null;
    }
  }

  function clearCourierGpsLocal() {
    if (courierWatchId !== null) {
      navigator.geolocation.clearWatch(courierWatchId);
    }
    clearInterval(courierGpsTimer);
    courierWatchId = null;
    courierGpsTimer = null;
    courierGpsOrder = null;
    latestCourierPosition = null;
    lastCourierUploadAt = 0;
  }

  async function stopCourierGps(clearServer = true) {
    const code = courierGpsOrder;
    const pendingUpload = courierUploadPromise;
    clearCourierGpsLocal();
    if (pendingUpload) await pendingUpload.catch(() => {});

    if (code && clearServer) {
      try {
        await api(`/api/orders/${encodeURIComponent(code)}/location`, {
          method: 'DELETE'
        });
      } catch (error) {
        toast(`GPS dihentikan di perangkat, tetapi lokasi server belum terhapus: ${error.message}`);
      }
    }
  }

  function startCourierGps(code) {
    if (!navigator.geolocation) {
      throw new Error('Browser ini tidak mendukung GPS.');
    }
    if (
      !window.isSecureContext &&
      !['localhost', '127.0.0.1'].includes(location.hostname)
    ) {
      throw new Error('GPS live memerlukan HTTPS.');
    }
    if (courierGpsOrder && courierGpsOrder !== code) {
      throw new Error('Hentikan GPS pesanan lain sebelum memulai pelacakan baru.');
    }
    if (courierGpsOrder === code) return;

    courierGpsOrder = code;
    courierWatchId = navigator.geolocation.watchPosition(
      position => {
        latestCourierPosition = position;
        sendCourierPosition(code);
      },
      error => {
        if (error.code === 1) {
          stopCourierGps().finally(() => {
            toast('Izin lokasi ditolak. Aktifkan izin lokasi browser untuk berbagi GPS.');
            renderAdmin().catch(renderError => toast(renderError.message));
          });
          return;
        }
        latestCourierPosition = null;
        toast(`Lokasi GPS sementara tidak tersedia: ${error.message}`);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 20000
      }
    );
    courierGpsTimer = setInterval(() => sendCourierPosition(code), 10000);
  }

  async function loadServices() {
    const result = await api('/api/services');
    SERVICES = result.services;
    renderServices();
  }

  async function loadSettings() {
    const result = await api('/api/settings');
    shopSettings = result.settings;
    const shopName = shopSettings.shop_name || 'Quick Wash';
    $('#auth-brand').setAttribute('aria-label', shopName);
    $('img', $('#auth-brand')).alt = `Logo ${shopName}`;
    $('#nav-brand-name').textContent = shopName;
    $('#nav-brand').setAttribute('aria-label', shopName);
    $('#footer-shop-name').textContent = shopSettings.shop_name || 'Quick Wash';
    $('#footer-address').textContent = shopSettings.workshop_address || 'Belum diatur';
    $('#footer-schedule').textContent = shopSettings.pickup_schedule || 'Belum diatur';
    $('#footer-contact').textContent = shopSettings.contact_phone || 'Belum diatur';

    const contactUrl = whatsappUrl(shopSettings.contact_phone);
    for (const link of [$('#whatsapp-contact'), $('#footer-whatsapp')]) {
      link.hidden = !contactUrl || currentUser.role !== 'customer';
      if (contactUrl) link.href = contactUrl;
    }
    $('#footer-social').hidden = currentUser.role !== 'customer';
    $('#footer-instagram').hidden = currentUser.role !== 'customer';

    $('#pickup-schedule-hint').textContent = shopSettings.pickup_schedule
      ? `Jadwal jemput: ${shopSettings.pickup_schedule}`
      : 'Jadwal jemput akan dikonfirmasi oleh admin.';
  }

  function renderServices() {
    const activeServices = SERVICES.filter(service => service.active);

    $('#service-cards').innerHTML = activeServices.length ? activeServices.map(service => `
      <article class="customer-service-card">
        <div class="customer-service-art" aria-hidden="true">
          ${service.image
            ? `<img src="${esc(service.image)}" alt="${esc(service.name)}" class="customer-service-img">`
            : `<svg viewBox="0 0 120 80">
                <path class="customer-shoe-shape" d="M14 48c15 0 23-8 30-25l11 9c7 6 15 10 26 11l25 2c6 .5 10 4 10 10v5H14c-7 0-11-3-11-7s4-5 11-5z"/>
                <path class="customer-shoe-detail" d="m43 38 11 3m-6-10 11 5m-6-1 12 5m-11-1 12 5"/>
                <path class="customer-shoe-sole" d="M6 57h108"/>
              </svg>`
          }
        </div>
        <div class="customer-service-content">
          <h3>${esc(service.name)}</h3>
          <p>${esc(service.description)}</p>
          <div class="customer-service-footer">
            <div class="customer-service-price">
              <strong>${rupiah(service.price)}</strong><small>/ pasang</small>
            </div>
            <button class="customer-service-select" data-pick="${esc(service.id)}"
              type="button" aria-label="Pilih layanan ${esc(service.name)}">
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      </article>`).join('') : '<p class="customer-empty-state">Layanan belum tersedia.</p>';

    $('#service-radios').innerHTML = activeServices.map(service => `
      <label class="radio"><input type="radio" name="service" value="${esc(service.id)}">
        ${esc(service.name)} · ${rupiah(service.price)} / pasang</label>`).join('');

    const preferred = activeServices.find(service => draft && service.id === draft.service) ||
      activeServices.find(service => service.id === 'deep') || activeServices[0];

    if (preferred) $(`input[name="service"][value="${preferred.id}"]`, form).checked = true;
    updateSummary();
  }

  function updateOrder(order) {
    const index = orders.findIndex(item => item.code === order.code);
    if (index >= 0) orders[index] = order;
    else orders.push(order);
  }

  function setAuthMode(mode) {
    authMode = mode;
    $$('.auth-modes [data-auth-mode]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.authMode === mode));
    });
    const config = {
      login: ['Masuk', 'Masuk', 'Kata sandi minimal 12 karakter.', 'Masuk untuk melanjutkan layanan cuci sepatu Anda.'],
      register: ['Daftar pelanggan', 'Buat akun', 'Kata sandi minimal 12 karakter.', 'Buat akun untuk mulai memesan layanan Quick Wash.'],
      invitation: ['Terima undangan staf', 'Terima undangan', 'Masukkan kode undangan yang diberikan admin.', 'Aktifkan akses staf dengan kode undangan admin.'],
      setup: ['Setup admin awal', 'Buat admin pertama', 'Hanya aktif saat belum ada admin dan token setup server tersedia.', 'Buat admin pertama untuk mengelola Quick Wash.']
    }[mode];

    $('#auth-title').textContent = config[0];
    $('#auth-subtitle').textContent = config[3];
    $('#auth-submit-label').textContent = config[1];
    $('#auth-hint').textContent = config[2];
    $('#auth-reset-hint').hidden = mode !== 'login';
    $('#auth-register-prompt').hidden = mode !== 'login';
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

    const isCustomer = user.role === 'customer';
    $('#customer-nav').hidden = !isCustomer;
    $('#admin-nav').hidden = isCustomer;
    document.body.classList.toggle('customer-mode', isCustomer);
    document.body.classList.toggle('admin-mode', !isCustomer);

    if (!isCustomer) {
      adminTab = user.role === 'admin' ? 'dashboard' : 'orders';
      if (location.hash !== '#admin') history.replaceState(null, '', '#admin');
    } else if (location.hash === '#admin') {
      history.replaceState(null, '', '#beranda');
    }

    try {
      await Promise.all([loadServices(), loadSettings()]);
      await route();
    } catch (error) {
      toast(error.message);
    }
  }

  $$('.stepper').forEach(element => {
    const current = Number(element.dataset.step);
    element.innerHTML = STEP_LABELS.map((label, index) =>
      `<li class="${index + 1 <= current ? 'on' : ''}"><span class="dot">${index + 1}</span>${label}</li>`
    ).join('');
  });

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
            ${review.photoToken ? `
              <img class="review-photo" loading="lazy"
                src="/api/reviews/${encodeURIComponent(review.photoToken)}/photo"
                alt="Foto hasil dari ulasan pelanggan">` : ''}
          </div>`).join('')
        : 'Belum ada ulasan pelanggan.';
    } catch (error) {
      list.textContent = error.message;
    }
  }

  const form = $('#order-form');

  const MATERIAL_GUIDES = {
    Canvas: {
      description: 'Kain kanvas cukup kuat dan menyerap air, tetapi warna dan lem tetap perlu diperiksa.',
      tips: ['Sikat debu kering terlebih dahulu.', 'Hindari pemutih dan panas tinggi.', 'Lepas tali agar setiap bagian dapat dibersihkan.'],
      videoUrl: 'https://www.youtube.com/watch?v=rF3IoAG5i58'
    },
    Kulit: {
      description: 'Kulit berlapis dapat retak atau berubah warna jika terlalu basah atau memakai bahan kimia keras.',
      tips: ['Gunakan pembersih lembut dan kain halus.', 'Jangan direndam.', 'Keringkan di tempat teduh.'],
      videoUrl: 'https://www.youtube.com/watch?v=TCun2QaxBM4'
    },
    Suede: {
      description: 'Serat suede mudah berubah tekstur; pembersihan harus lembut dan tidak digosok keras.',
      tips: ['Bersihkan debu dengan sikat lembut.', 'Hindari perendaman.', 'Uji cairan pembersih pada bagian tersembunyi.'],
      videoUrl: 'https://www.youtube.com/watch?v=p_x3eD9w5tw'
    },
    'Mesh / Knit': {
      description: 'Jaring dan rajutan mudah tertarik atau berubah bentuk jika disikat terlalu kuat.',
      tips: ['Pilih sikat berbulu halus.', 'Jangan diperas atau dipanaskan.', 'Beri tahu staf jika ada bagian rajut yang longgar.'],
      videoUrl: 'https://www.youtube.com/watch?v=wVJ-Rv4iZ10'
    },
    Lainnya: {
      description: 'Jika bahan sepatu campuran atau tidak diketahui, staf akan memeriksa material sebelum menentukan metode.',
      tips: ['Sebutkan bagian yang sensitif saat kurir menjemput.', 'Tunjukkan noda atau kerusakan lama.', 'Perawatan akhir mengikuti pemeriksaan staf.'],
      videoUrl: 'https://www.youtube.com/watch?v=eyUzEmcSv-w'
    }
  };

  function renderMaterialGuide() {
    const material = $('#material').value;
    const guide = MATERIAL_GUIDES[material] || MATERIAL_GUIDES.Lainnya;
    $('#material-guide-title').textContent = `Panduan bahan: ${material}`;
    $('#material-guide-description').textContent = guide.description;
    $('#material-guide-tips').innerHTML = guide.tips.map(tip => `<li>${esc(tip)}</li>`).join('');
    $('#material-video-link').href = guide.videoUrl;
  }

  const selectedService = () => {
    const selected = $('input[name="service"]:checked', form);
    return selected ? selected.value : '';
  };

  const quantity = () => Math.min(10, Math.max(1, parseInt($('#qty').value, 10) || 1));

  function updateSummary() {
    const service = serviceFor(selectedService());
    const rewardCheckbox = $('#use-member-reward');
    const rewardWrap = $('#use-member-reward-wrap');
    const discountRow = $('#member-discount-row');

    rewardWrap.hidden = membership.availableRewards < 1;
    rewardCheckbox.disabled = membership.availableRewards < 1;
    if (rewardCheckbox.disabled) rewardCheckbox.checked = false;
    $('#member-reward-hint').textContent = membership.availableRewards
      ? `${membership.availableRewards} reward tersedia · ${membership.completedOrders} pesanan lunas dan selesai.`
      : `${membership.ordersToNextReward} pesanan lunas dan selesai lagi untuk reward 10%.`;

    if (!service) {
      $('#sum-service').textContent = 'Layanan belum tersedia';
      $('#sum-price').textContent = rupiah(0);
      $('#sum-total').textContent = rupiah(0);
      $('#pay-total').textContent = rupiah(0);
      discountRow.hidden = true;
      $('#pay-member-discount-row').hidden = true;
      return;
    }

    const subtotal = service.price * quantity();
    const discount = rewardCheckbox.checked
      ? Math.min(subtotal - 1, Math.max(1, Math.round(subtotal * 0.1)))
      : 0;
    const total = subtotal - discount;
    $('#sum-service').textContent = `${service.name} × ${quantity()} pasang`;
    $('#sum-price').textContent = rupiah(subtotal);
    $('#sum-total').textContent = rupiah(total);
    $('#pay-total').textContent = rupiah(total);
    $('#member-discount').textContent = `− ${rupiah(discount)}`;
    discountRow.hidden = !discount;
    $('#pay-member-discount').textContent = `− ${rupiah(discount)}`;
    $('#pay-member-discount-row').hidden = !discount;
    renderMembershipSummary();
  }

  function renderMembershipSummary() {
    const summary = $('#membership-summary');
    if (!summary || currentUser?.role !== 'customer') return;
    summary.innerHTML = `
      <div>
        <strong>QuickWash Member</strong>
        <p>${membership.completedOrders} pesanan lunas & selesai · ${membership.ordersToNextReward} lagi menuju reward 10%</p>
      </div>
      <span class="member-count">${membership.availableRewards} reward tersedia</span>`;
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
    renderMaterialGuide();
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

  $('#material').addEventListener('change', renderMaterialGuide);
  $('#use-member-reward').addEventListener('change', updateSummary);

  form.addEventListener('submit', event => event.preventDefault());

  const today = new Date();
  $('#date').min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  $('#to-payment').addEventListener('click', () => {
    const error = $('#form-error');

    if (!selectedService()) {
      error.textContent = 'Belum ada layanan aktif.';
      return;
    }

    const address = $('#address').value.trim();
    if (!address) {
      error.textContent = 'Alamat jemput wajib diisi.';
      $('#address').focus();
      return;
    }

    if (!$('#date').value) {
      error.textContent = 'Pilih tanggal jemput.';
      $('#date').focus();
      return;
    }

    if (!$('#time').value) {
      error.textContent = 'Pilih jam jemput.';
      $('#time').focus();
      return;
    }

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
    if (!service || !service.active) {
      toast('Layanan tersebut sudah tidak aktif. Pilih layanan lain.');
      location.hash = '#pesan';
      return;
    }

    $('#pay-code').textContent = 'Kode pesanan dibuat setelah konfirmasi.';
    $('#pay-service').textContent = `${service.name} × ${draft.qty}`;
    $('#pay-when').textContent = `${draft.date}, ${draft.time}`;
    $('#pay-address').textContent = draft.address;
    updateSummary();
  }

  // Buat pesanan, lalu langsung buka pembayaran Midtrans.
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
          method: $('input[name="pay"]:checked').value,
          useMemberReward: $('#use-member-reward').checked
        })
      });

      updateOrder(order);
      sessionStorage.setItem(KEY_CURRENT, order.code);
      draft = null;
      form.reset();
      $('#use-member-reward').checked = false;
      renderServices();

      toast(`Pesanan berhasil dibuat. Kode: ${order.code}`);
      location.hash = '#lacak';

      try {
        await startMidtransPayment(order);
      } catch (paymentError) {
        toast(`Pesanan tersimpan, tetapi pembayaran belum terbuka: ${paymentError.message}`);
        await loadOrders();
        updateOrder(order);
        await renderTrack(order.code);
      }
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  function statusLabel(stage, cancelledAt) {
    if (cancelledAt) return 'Dibatalkan';
    return ['Dijemput', 'Sedang dicuci', 'Kontrol kualitas', 'Selesai diantar'][stage] || 'Status tidak diketahui';
  }

  function claimStatusLabel(status) {
    return {
      none: 'Belum ada',
      pending: 'Menunggu',
      resolved: 'Selesai',
      rejected: 'Ditolak'
    }[status] || status;
  }

  function photoMarkup(order, photoType, large = false) {
    const labels = {
      before: 'Foto sebelum',
      after: 'Foto sesudah',
      pickup: 'Bukti penjemputan',
      delivery: 'Bukti pengantaran',
      review: 'Foto hasil ulasan'
    };
    const label = labels[photoType] || 'Foto pesanan';
    const source = `/api/orders/${encodeURIComponent(order.code)}/photos/${photoType}`;

    return `<div class="ph${large ? ' ph-large' : ''}">
      <span data-photo-placeholder>${label} belum diunggah</span>
      <img hidden data-order-photo data-src="${source}" alt="${label} ${esc(order.code)}">
    </div>`;
  }

  function activateOrderPhotos(root) {
    $$('img[data-order-photo]', root).forEach(image => {
      image.addEventListener('load', () => {
        image.hidden = false;
        image.parentElement.querySelector('[data-photo-placeholder]').hidden = true;
      }, { once: true });

      image.addEventListener('error', () => image.remove(), { once: true });
      image.src = image.dataset.src;
    });
  }

  async function renderTrack(code) {
    stopTrackingPoll();
    const box = $('#track-result');
    const order = orders.find(item => item.code === code.trim().toUpperCase());

    if (!order) {
      box.innerHTML = code
        ? '<div class="card"><p>Kode pesanan tidak ditemukan pada akun ini.</p></div>'
        : '';
      return;
    }

    const service = serviceFor(order.service);
    const staff = ['staff', 'admin'].includes(currentUser.role);
    const canPay = !staff && !order.paid && !order.cancelledAt;

    box.innerHTML = `
      <div class="card">
        <div class="head">
          <h2>Pesanan ${esc(order.code)}</h2>
          <span class="badge">${statusLabel(order.stage, order.cancelledAt)}</span>
        </div>
        <div class="progress">
          ${STAGES.map((stage, index) => `<div class="${index <= order.stage ? 'done' : ''}">
            <strong>${stage}</strong>
            <span>${index < order.stage ? 'Selesai' : index === order.stage ? 'Sedang berjalan' : 'Menunggu'}</span>
          </div>`).join('')}
        </div>
      </div>

      <div class="tracker-grid">
        <div class="card">
          <h3>Foto kondisi sepatu</h3>
          <div class="ba-grid mt-sm">
            ${photoMarkup(order, 'before')}
            ${photoMarkup(order, 'after')}
          </div>
          <div class="ba-grid mt-sm">
            ${photoMarkup(order, 'pickup')}
            ${photoMarkup(order, 'delivery')}
          </div>
          <p>Label sepatu: ${esc(order.code)}-A</p>
        </div>

        <div class="card">
          <h3>Informasi</h3>
          <p>${esc(service ? service.name : order.service)} × ${order.qty} pasang · ${esc(order.material)} · ${rupiah(order.total)}</p>
          ${order.memberDiscount ? `<p>Diskon member: ${rupiah(order.memberDiscount)}</p>` : ''}
          <p>Jemput: ${esc(order.date)} ${esc(order.time)}</p>
          <p>Estimasi selesai: <strong>${estimate(order)}</strong></p>
          <p>Status pembayaran:
            <strong>${order.paid ? 'Lunas' : 'Belum dibayar / menunggu verifikasi'}</strong>
          </p>

          <div class="actions">
            ${canPay ? '<button class="btn btn-sm" id="retry-payment-btn" type="button">Lanjutkan pembayaran</button>' : ''}
            <button class="btn btn-outline btn-sm" id="refresh-payment-btn" type="button">Perbarui status pembayaran</button>
            ${staff && order.stage < 3 && !order.cancelledAt
              ? '<button class="btn btn-sm" id="advance-btn" type="button">Majukan status</button>'
              : ''}
            ${order.stage >= 3 && !order.cancelledAt && !staff
              ? '<button class="btn btn-sm" id="result-btn" type="button">Lihat hasil & beri ulasan</button>'
              : ''}
          </div>
        </div>
      </div>

      <div class="card tracking-card mt-md">
        <h3>Riwayat</h3>
        <p>Riwayat lengkap perjalanan sepatumu: penjemputan oleh kurir, pembersihan di workshop, pemeriksaan kualitas, hingga pengantaran kembali ke alamatmu. Untuk melihat lokasi live kurir, staf/admin perlu memulai berbagi GPS pada pesanan aktif. Pembaruan lokasi muncul otomatis.</p>
        <div id="tracking-events"><p>Memuat riwayat pesanan...</p></div>
      </div>`;

    activateOrderPhotos(box);
    await renderTrackingEvents(order.code);
    startTrackingPoll(order.code);

    const retryPayment = $('#retry-payment-btn');
    if (retryPayment) {
      retryPayment.onclick = async () => {
        retryPayment.disabled = true;
        try {
          await startMidtransPayment(order);
        } catch (error) {
          toast(error.message);
        } finally {
          if (retryPayment.isConnected) retryPayment.disabled = false;
        }
      };
    }

    const refreshPayment = $('#refresh-payment-btn');
    if (refreshPayment) {
      refreshPayment.onclick = async () => {
        refreshPayment.disabled = true;
        try {
          const updated = await refreshPaymentStatus(order.code);
          toast(updated && updated.paid
            ? 'Pembayaran sudah lunas.'
            : 'Status pembayaran berhasil diperbarui.');
          await renderTrack(order.code);
        } catch (error) {
          toast(error.message);
        } finally {
          if (refreshPayment.isConnected) refreshPayment.disabled = false;
        }
      };
    }

    const advance = $('#advance-btn');
    if (advance) {
      advance.onclick = async () => {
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
    }

    const resultButton = $('#result-btn');
    if (resultButton) {
      resultButton.onclick = () => {
        sessionStorage.setItem(KEY_CURRENT, order.code);
        location.hash = '#hasil';
      };
    }
  }

  function renderCustomerOrders() {
    const panel = $('#customer-orders-panel');
    const isCustomer = currentUser.role === 'customer';
    panel.hidden = !isCustomer;
    if (!isCustomer) return;

    const list = $('#customer-orders');
    list.innerHTML = orders.length ? `
      <div class="customer-order-list">
        ${orders.map(order => {
          const service = serviceFor(order.service);
          return `<div class="customer-order-item">
            <div>
              <strong>${esc(order.code)} · ${statusLabel(order.stage, order.cancelledAt)}</strong>
              <p>${esc(service ? service.name : order.service)} × ${order.qty} · ${rupiah(order.total)}</p>
              ${order.memberDiscount ? `<p>Diskon member: ${rupiah(order.memberDiscount)}</p>` : ''}
              <p>Jemput: ${esc(order.date)} ${esc(order.time)}</p>
              <p>Pembayaran: ${order.paid ? 'Lunas' : 'Belum lunas'}</p>
            </div>
            <button class="btn btn-outline btn-sm" data-customer-order="${esc(order.code)}" type="button">Lihat status</button>
          </div>`;
        }).join('')}
      </div>` : '<p>Belum ada pesanan. Pesanan yang dibuat di akun ini akan tampil di sini.</p>';
  }

  $('#customer-orders').addEventListener('click', event => {
    const button = event.target.closest('[data-customer-order]');
    if (!button) return;

    const code = button.dataset.customerOrder;
    sessionStorage.setItem(KEY_CURRENT, code);
    $('#track-code').value = code;
    renderTrack(code).catch(error => toast(error.message));
  });

  $('#refresh-orders-btn').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;

    try {
      await loadOrders();
      await loadMembership();
      renderCustomerOrders();

      const code = $('#track-code').value.trim().toUpperCase();
      if (code) await renderTrack(code);

      toast('Status pesanan diperbarui.');
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });

  function estimate(order) {
    const date = new Date(`${order.date}T00:00:00`);
    date.setDate(date.getDate() + (
      order.service === 'fast' ? 1 :
      order.service === 'deep' ? 3 : 7
    ));

    return date.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  }

  $('#track-btn').addEventListener('click', () => {
    const code = $('#track-code').value.trim().toUpperCase();
    if (code) {
      sessionStorage.setItem(KEY_CURRENT, code);
      renderTrack(code);
    }
  });

  $('#home-track-form').addEventListener('submit', event => {
    event.preventDefault();
    const code = $('#home-track-code').value.trim().toUpperCase();
    if (!code) return;
    sessionStorage.setItem(KEY_CURRENT, code);
    location.hash = '#lacak';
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

    if (!order || order.stage < 3 || order.cancelledAt) {
      box.innerHTML = '<div class="card"><p>Pesanan belum selesai atau tidak ditemukan. <a href="#lacak"><u>Lacak pesanan</u></a>.</p></div>';
      return;
    }

    box.innerHTML = `
      <div class="card">
        <h2>Pesanan ${esc(order.code)} selesai</h2>
        <div class="ba-grid">
          ${photoMarkup(order, 'before', true)}
          ${photoMarkup(order, 'after', true)}
        </div>
        <div class="ba-grid"><strong>Sebelum</strong><strong>Sesudah</strong></div>
        <button class="btn" id="confirm-btn" type="button" ${order.received ? 'disabled' : ''}>
          ${order.received ? 'Sudah dikonfirmasi' : 'Konfirmasi terima'}
        </button>
      </div>

      <div class="two-col mt-lg">
        <div class="card">
          <h3>Beri rating</h3>
          <div class="rating" id="rating">
            ${[1, 2, 3, 4, 5].map(number => `
              <button type="button" data-n="${number}" class="${number <= order.rating ? 'on' : ''}" aria-label="${number} bintang">★</button>
            `).join('')}
          </div>
          <label for="review-text">Ulasan</label>
          <textarea id="review-text" maxlength="1000" placeholder="Ceritakan hasil cuci sepatumu">${esc(order.review)}</textarea>
          <label for="review-photo-input">Foto hasil (JPEG, PNG, atau WebP, maks. 3 MB)</label>
          <input type="file" id="review-photo-input" accept="image/jpeg,image/png,image/webp">
          <div class="review-photo-preview mt-sm">${photoMarkup(order, 'review')}</div>
          <button class="btn btn-outline btn-sm mt-sm" id="review-photo-btn" type="button">Unggah foto ulasan</button>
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

    activateOrderPhotos(box);
    selectedRating = order.rating;

    $('#rating').addEventListener('click', event => {
      const button = event.target.closest('[data-n]');
      if (!button) return;

      selectedRating = Number(button.dataset.n);
      $$('#rating button').forEach(item => {
        item.classList.toggle('on', Number(item.dataset.n) <= selectedRating);
      });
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

    $('#confirm-btn').onclick = () => saveOrder(
      { received: true },
      'Penerimaan dikonfirmasi.'
    );

    $('#review-btn').onclick = () => {
      if (!selectedRating) {
        toast('Pilih rating bintang terlebih dahulu.');
        return;
      }

      saveOrder(
        { rating: selectedRating, review: $('#review-text').value.trim() },
        'Terima kasih atas ulasanmu.'
      );
    };

    $('#review-photo-btn').onclick = async event => {
      const button = event.currentTarget;
      const file = $('#review-photo-input').files[0];
      if (!file) {
        toast('Pilih foto hasil terlebih dahulu.');
        return;
      }
      if (file.size > 3 * 1024 * 1024) {
        toast('Ukuran foto maksimal 3 MB.');
        return;
      }

      button.disabled = true;
      try {
        await api(`/api/orders/${encodeURIComponent(order.code)}/photos/review`, {
          method: 'POST',
          body: file,
          headers: { 'Content-Type': file.type }
        });
        await loadOrders();
        toast('Foto ulasan berhasil diunggah.');
        await renderResult();
      } catch (error) {
        toast(error.message);
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    };

    $('#claim-btn').onclick = () => saveOrder(
      { claim: $('#claim-text').value.trim() },
      'Klaim dicatat untuk ditinjau admin.'
    );

    $('#reorder-btn').onclick = () => {
      draft = {
        service: order.service,
        material: order.material,
        qty: order.qty,
        address: order.address
      };
      location.hash = '#pesan';
    };
  }

  async function renderAdmin() {
    if (!['staff', 'admin'].includes(currentUser.role)) {
      location.hash = '#beranda';
      return;
    }

    const isAdmin = currentUser.role === 'admin';
    $('#admin-tabs').hidden = false;
    if (!isAdmin) adminTab = 'orders';
    $('#admin-sidebar-caption').textContent = isAdmin ? 'ADMIN PANEL' : 'PANEL STAF';

    $$('#admin-tabs [data-admin-tab]').forEach(button => {
      button.hidden = !isAdmin && button.dataset.adminTab !== 'orders';
      button.setAttribute('aria-selected', String(button.dataset.adminTab === adminTab));
    });

    const pageTitles = {
      dashboard: 'Dashboard',
      orders: 'Kelola pesanan',
      customers: 'Pelanggan',
      services: 'Layanan',
      reports: 'Laporan',
      reviews: 'Ulasan',
      staff: 'Staf',
      settings: 'Pengaturan toko'
    };
    $('#admin-page-title').textContent = pageTitles[adminTab] || 'Panel admin';

    const content = $('#admin-content');

    if (adminTab === 'orders') {
      await loadOrders();

      content.innerHTML = `
        ${isAdmin ? `<div class="card">
          <h2>Undang staf</h2>
          <p>Token undangan hanya ditampilkan sekali dan berlaku selama 7 hari.</p>
          <button class="btn" id="invite-staff-btn" data-invite-staff type="button">Buat undangan staf</button>
          <p class="error" id="invite-error" role="alert"></p>
          <div id="invite-output" hidden></div>
        </div>` : ''}
        <div class="admin-orders" id="admin-orders"></div>`;

      const list = $('#admin-orders', content);

      list.innerHTML = orders.length ? orders.map(order => {
        const service = serviceFor(order.service);
        const serviceName = service ? service.name : order.service;

        const serviceOptions = SERVICES.filter(item => item.active).map(item =>
          `<option value="${esc(item.id)}" ${item.id === order.service ? 'selected' : ''}>${esc(item.name)}</option>`
        );

        if (service && !service.active) {
          serviceOptions.unshift(
            `<option value="${esc(service.id)}" selected disabled>${esc(service.name)} (nonaktif)</option>`
          );
        }

        return `
          <article class="card admin-order" data-order-code="${esc(order.code)}">
            <div class="admin-order-details">
              <h2>${esc(order.code)} · ${statusLabel(order.stage, order.cancelledAt)}</h2>
              <p>
                ${esc(serviceName)} × ${order.qty} · ${rupiah(order.total)} ·
                ${esc(order.method)} · Pembayaran ${order.paid ? 'lunas' : 'belum lunas'}
              </p>
              ${order.memberDiscount ? `<p>Diskon member: ${rupiah(order.memberDiscount)}</p>` : ''}
              <p><strong>${order.stage === 0
                ? `Alamat jemput · ${esc(order.date)} ${esc(order.time)}`
                : order.stage === 2
                  ? 'Alamat antar pelanggan'
                  : 'Alamat pelanggan'}</strong><br>${esc(order.address)}</p>

              ${order.claim ? `
                <p><strong>Klaim (${esc(claimStatusLabel(order.claimStatus))}):</strong> ${esc(order.claim)}</p>
              ` : ''}

              ${isAdmin ? `
                <details class="mt-sm">
                  <summary>Edit detail pesanan</summary>
                  <div class="admin-service">
                    <label>Layanan<select data-order-service>${serviceOptions.join('')}</select></label>
                    <label>Bahan<select data-order-material>
                      ${['Canvas', 'Kulit', 'Suede', 'Mesh / Knit', 'Lainnya'].map(material =>
                        `<option ${material === order.material ? 'selected' : ''}>${esc(material)}</option>`
                      ).join('')}
                    </select></label>
                    <label>Jumlah<input type="number" data-order-qty min="1" max="10" value="${order.qty}"></label>
                    <label>Metode<select data-order-method>
                      ${['QRIS', 'E-wallet', 'Transfer bank'].map(method =>
                        `<option ${method === order.method ? 'selected' : ''}>${esc(method)}</option>`
                      ).join('')}
                    </select></label>
                    <label>Tanggal jemput<input type="date" data-order-date value="${esc(order.date)}"></label>
                    <label>Jam jemput<input type="time" data-order-time value="${esc(order.time)}"></label>
                    <label class="wide">Alamat<input type="text" data-order-address maxlength="400" value="${esc(order.address)}"></label>
                  </div>
                  <button class="btn btn-sm" data-save-order type="button" ${order.cancelledAt ? 'disabled' : ''}>Simpan perubahan</button>
                </details>
              ` : ''}

              ${isAdmin && order.claim ? `
                <div class="actions">
                  <label>Status klaim<select data-claim-status>
                    ${['pending', 'resolved', 'rejected'].map(status =>
                      `<option value="${status}" ${status === order.claimStatus ? 'selected' : ''}>${claimStatusLabel(status)}</option>`
                    ).join('')}
                  </select></label>
                  <button class="btn btn-outline btn-sm" data-save-claim type="button">Simpan status klaim</button>
                </div>
              ` : ''}

                  <div class="admin-photo">
                    <div>
                  ${photoMarkup(order, 'before')}
                  <input type="file" data-photo-input="before" accept="image/jpeg,image/png,image/webp">
                  <button class="btn btn-outline btn-sm" data-upload-photo="before" type="button">Unggah foto sebelum</button>
                </div>
                <div>
                  ${photoMarkup(order, 'after')}
                  <input type="file" data-photo-input="after" accept="image/jpeg,image/png,image/webp">
                  <button class="btn btn-outline btn-sm" data-upload-photo="after" type="button">Unggah foto sesudah</button>
                </div>
                <div>
                  ${photoMarkup(order, 'pickup')}
                  <input type="file" data-photo-input="pickup" accept="image/jpeg,image/png,image/webp">
                  <button class="btn btn-outline btn-sm" data-upload-photo="pickup" type="button">Unggah bukti jemput</button>
                </div>
                <div>
                  ${photoMarkup(order, 'delivery')}
                  <input type="file" data-photo-input="delivery" accept="image/jpeg,image/png,image/webp">
                  <button class="btn btn-outline btn-sm" data-upload-photo="delivery" type="button">Unggah bukti antar</button>
                </div>
              </div>

              <details class="tracking-editor mt-md">
                <summary>${isAdmin ? 'Pengaturan perjalanan lanjutan' : 'Riwayat perjalanan kurir'}</summary>
                ${isAdmin ? `
                  <div class="admin-service">
                    <label>Tahap<select data-tracking-type>
                      <option value="courier_assigned">Kurir ditugaskan</option>
                      <option value="pickup_en_route">Kurir menuju lokasi jemput</option>
                      <option value="picked_up">Sepatu sudah dijemput</option>
                      <option value="arrived_at_workshop">Tiba di workshop</option>
                      <option value="cleaning_started">Pembersihan dimulai</option>
                      <option value="quality_check">Pemeriksaan kualitas</option>
                      <option value="out_for_delivery">Kurir mengantar kembali</option>
                      <option value="delivered">Sepatu sudah diantar</option>
                      <option value="note">Pembaruan lainnya</option>
                    </select></label>
                    <label>Nama kurir<input type="text" data-courier-name maxlength="100"></label>
                    <label>Kontak kurir<input type="text" data-courier-phone maxlength="30"></label>
                    <label>Lokasi<input type="text" data-tracking-location maxlength="200" placeholder="Contoh: Area kampus"></label>
                    <label>Latitude (opsional)<input type="number" data-tracking-latitude min="-90" max="90" step="any"></label>
                    <label>Longitude (opsional)<input type="number" data-tracking-longitude min="-180" max="180" step="any"></label>
                    <label class="wide">Catatan<input type="text" data-tracking-note maxlength="500"></label>
                  </div>
                  <button class="btn btn-outline btn-sm" data-save-tracking type="button" ${order.cancelledAt ? 'disabled' : ''}>Simpan pembaruan kurir</button>
                ` : ''}
                <button class="btn btn-outline btn-sm mt-sm" data-load-tracking type="button">Lihat riwayat kurir</button>
                <div class="admin-tracking-events" data-order-tracking-events="${esc(order.code)}" hidden></div>
              </details>
            </div>

            <div class="admin-order-actions">
              ${(order.stage === 0 || order.stage === 2) && !order.cancelledAt
                ? `<button class="btn" data-start-courier-leg="${order.stage === 0 ? 'pickup' : 'delivery'}" type="button"
                    ${courierGpsOrder ? 'disabled' : ''}
                    ${courierGpsOrder && courierGpsOrder !== order.code ? 'title="Hentikan GPS pesanan lain terlebih dahulu."' : ''}>
                    ${courierGpsOrder === order.code
                      ? 'GPS kurir sedang dibagikan'
                      : order.stage === 0
                        ? order.pickupEnRoute ? 'Lanjutkan GPS penjemputan' : 'Mulai jemput & beri tahu pelanggan'
                        : order.deliveryEnRoute ? 'Lanjutkan GPS pengantaran' : 'Mulai antar & beri tahu pelanggan'}
                  </button>
                  `
                : ''}
              ${(order.stage === 0 || order.stage === 2) && !order.cancelledAt
                ? '<small class="gps-consent-hint">Izinkan akses GPS saat diminta dan biarkan halaman kurir tetap terbuka selama perjalanan.</small>'
                : ''}
              ${courierGpsOrder === order.code
                ? '<button class="btn btn-outline btn-sm" data-stop-gps type="button">Hentikan berbagi GPS</button>'
                : ''}
              ${order.stage === 2 && !order.cancelledAt
                ? `<button class="btn btn-sm" data-mark-delivered type="button">Konfirmasi selesai diantar</button>`
                : `<button class="btn btn-sm" data-admin-order="${esc(order.code)}" type="button"
                    ${order.stage >= 3 || order.cancelledAt ? 'disabled' : ''}>
                    ${order.cancelledAt ? 'Dibatalkan' : order.stage >= 3 ? 'Selesai' : order.stage === 0 ? 'Konfirmasi sudah dijemput' : 'Majukan status'}
                  </button>`}
              ${isAdmin && !order.cancelledAt
                ? `<button class="btn btn-outline btn-sm" data-cancel-order type="button">Batalkan</button>`
                : ''}
              ${isAdmin
                ? `<button class="btn btn-outline btn-sm" data-delete-order type="button">Hapus permanen</button>`
                : ''}
            </div>
          </article>`;
      }).join('') : '<div class="card"><p>Belum ada pesanan.</p></div>';

      activateOrderPhotos(content);
      return;
    }

    if (!isAdmin) return;

    if (adminTab === 'reviews') {
      const { reviews } = await api('/api/admin/reviews');
      content.innerHTML = reviews.length
        ? `<div class="admin-review-list">${reviews.map(review => `
            <article class="card admin-review">
              <div class="head">
                <strong>Pesanan ${esc(review.code)}</strong>
                <span class="stars" aria-label="${review.rating} dari 5 bintang">
                  ${'★'.repeat(review.rating)}${'☆'.repeat(5 - review.rating)}
                </span>
              </div>
              <p>${esc(review.review)}</p>
              <small>${esc(dateTime(review.createdAt))}</small>
              ${review.photoToken ? `
                <img class="review-photo" loading="lazy"
                  src="/api/reviews/${encodeURIComponent(review.photoToken)}/photo"
                  alt="Foto hasil pelanggan">` : '<p class="hint">Tidak ada foto hasil.</p>'}
            </article>`).join('')}</div>`
        : '<div class="card"><p>Belum ada ulasan pelanggan.</p></div>';
      return;
    }

    if (adminTab === 'dashboard') {
      const [dashboardResult] = await Promise.all([
        api('/api/admin/dashboard'),
        loadOrders()
      ]);
      const { dashboard } = dashboardResult;
      const nonCancelledOrderCount = dashboard.byStage.reduce((total, count) => total + count, 0);
      const inProgressCount = dashboard.byStage.slice(0, 3).reduce((total, count) => total + count, 0);
      const recentOrders = orders.slice(0, 5);

      content.innerHTML = `
        <section class="admin-welcome-banner">
          <div class="admin-welcome-copy">
            <p class="eyebrow">RINGKASAN USAHA</p>
            <h2>Selamat datang, Admin!</h2>
            <p>Kelola layanan Quick Wash dengan mudah dan pantau pesanan dalam satu tempat.</p>
            <button class="admin-dashboard-action" type="button" data-admin-tab="orders">
              Lihat pesanan <span aria-hidden="true">→</span>
            </button>
          </div>
          <div class="admin-welcome-value">
            <span>Nilai pesanan aktif</span>
            <strong>${rupiah(dashboard.orderValue)}</strong>
          </div>
          <div class="admin-banner-art" aria-hidden="true">
            <img src="assets/sneaker-photo.png" alt="">
          </div>
          <small class="admin-banner-credit">
            <a href="https://commons.wikimedia.org/wiki/File:Shoes_sport-right.jpg" target="_blank" rel="noopener noreferrer">Foto: Walké / Karta24</a>
            · <a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 3.0</a>
          </small>
        </section>
        <div class="admin-dashboard-stats">
          <article class="admin-metric-card">
            <span class="admin-metric-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M5 8h14l1 13H4L5 8zM9 8V6a3 3 0 016 0v2"/></svg>
            </span>
            <div><span>Total pesanan</span><strong>${dashboard.orderCount}</strong></div>
          </article>
          <article class="admin-metric-card">
            <span class="admin-metric-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0112 0v1m2-9a3 3 0 100-6m1 9a5 5 0 014 5"/></svg>
            </span>
            <div><span>Total pelanggan</span><strong>${dashboard.customerCount}</strong></div>
          </article>
          <article class="admin-metric-card">
            <span class="admin-metric-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/><circle cx="12" cy="12" r="10"/></svg>
            </span>
            <div><span>Pesanan selesai</span><strong>${dashboard.byStage[3]}</strong></div>
          </article>
          <article class="admin-metric-card">
            <span class="admin-metric-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
            </span>
            <div><span>Sedang diproses</span><strong>${inProgressCount}</strong></div>
          </article>
        </div>
        <div class="admin-dashboard-panels">
          <section class="admin-dashboard-panel">
            <div class="admin-panel-heading">
              <h2>Pesanan terbaru</h2>
              <button class="admin-panel-link" type="button" data-admin-tab="orders">Lihat semua →</button>
            </div>
            ${recentOrders.length ? `
              <div class="admin-dashboard-table-wrap">
                <table class="admin-dashboard-table">
                  <thead><tr><th>No. pesanan</th><th>Layanan</th><th>Status</th><th>Tanggal</th><th>Total</th></tr></thead>
                  <tbody>
                    ${recentOrders.map(order => {
                      const service = serviceFor(order.service);
                      const statusClass = order.cancelledAt ? 'status-cancelled' : `status-${order.stage}`;
                      return `<tr>
                        <td>${esc(order.code)}</td>
                        <td>${esc(service ? service.name : order.service)}</td>
                        <td><span class="admin-order-status ${statusClass}">${esc(statusLabel(order.stage, order.cancelledAt))}</span></td>
                        <td>${esc(dateTime(order.createdAt))}</td>
                        <td>${rupiah(order.total)}</td>
                      </tr>`;
                    }).join('')}
                  </tbody>
                </table>
              </div>` : '<p class="admin-empty-state">Belum ada pesanan untuk ditampilkan.</p>'}
          </section>
          <section class="admin-dashboard-panel">
            <div class="admin-panel-heading">
              <h2>Status pesanan</h2>
              <p>${nonCancelledOrderCount} pesanan</p>
            </div>
            <div class="admin-stage-list">
              ${STAGES.map((stage, index) => {
                const count = dashboard.byStage[index];
                const percentage = nonCancelledOrderCount ? Math.round((count / nonCancelledOrderCount) * 100) : 0;
                return `<div class="admin-stage-row">
                  <span>${stage}</span><strong>${count}</strong>
                  <div class="admin-stage-track" role="progressbar" aria-label="${esc(stage)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percentage}">
                    <span style="width:${percentage}%"></span>
                  </div>
                </div>`;
              }).join('')}
            </div>
            <p class="admin-cancelled-note">Pesanan dibatalkan: <strong>${dashboard.cancelledCount}</strong></p>
          </section>
        </div>`;
      return;
    }

    if (adminTab === 'customers') {
      const { customers } = await api('/api/admin/customers');

      content.innerHTML = customers.length ? `
        <div class="card admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Email</th><th>Bergabung</th><th>Status</th>
                <th>Pesanan</th><th>Lunas & selesai</th><th>Reward</th>
                <th>Nilai pesanan</th><th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${customers.map(customer => `
                <tr>
                  <td>${esc(customer.email)}</td>
                  <td>${esc(customer.createdAt)}</td>
                  <td>${customer.active ? 'Aktif' : 'Nonaktif'}</td>
                  <td>${customer.orderCount}</td>
                  <td>${customer.completedOrders}</td>
                  <td>${customer.availableRewards} tersedia</td>
                  <td>${rupiah(customer.orderValue)}</td>
                  <td>
                    <button class="btn btn-outline btn-sm"
                      data-toggle-customer="${esc(customer.id)}"
                      data-next-active="${!customer.active}" type="button">
                      ${customer.active ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>` : '<div class="card"><p>Belum ada pelanggan terdaftar.</p></div>';
      return;
    }

    if (adminTab === 'services') {
      const { services } = await api('/api/admin/services');

      content.innerHTML = `
        <p class="hint">Admin dapat mengubah nama, deskripsi, harga, dan status layanan. Minimal satu layanan harus aktif.</p>
        <form class="card" id="new-service-form">
          <h2>Tambah layanan</h2>
          <div class="admin-service">
            <label>Nama layanan<input type="text" name="name" maxlength="80" required></label>
            <label>Harga per pasang<input type="number" name="price" min="1" max="10000000" step="1" required></label>
            <label class="wide">Deskripsi<textarea name="description" maxlength="255"></textarea></label>
          </div>
          <button class="btn btn-sm" type="submit">Tambah layanan</button>
        </form>

        ${services.map(service => `
          <article class="card admin-service" data-service-id="${esc(service.id)}">
            <div><label>Nama layanan<input type="text" data-service-name maxlength="80" value="${esc(service.name)}"></label></div>
            <div><label>Harga per pasang<input type="number" data-service-price min="1" max="10000000" step="1" value="${service.price}"></label></div>
            <div class="wide"><label>Deskripsi<textarea data-service-description maxlength="255">${esc(service.description)}</textarea></label></div>
            <label><input type="checkbox" data-service-active ${service.active ? 'checked' : ''}> Aktif untuk pesanan baru</label>
            <button class="btn btn-sm" data-save-service type="button">Simpan layanan</button>
          </article>
        `).join('')}`;
      return;
    }

    if (adminTab === 'staff') {
      const { staff } = await api('/api/admin/staff');

      content.innerHTML = staff.length ? `
        <div class="card admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Email staf</th><th>Bergabung</th><th>Status</th><th>Aksi</th></tr></thead>
            <tbody>
              ${staff.map(member => `
                <tr>
                  <td>${esc(member.email)}</td>
                  <td>${esc(member.createdAt)}</td>
                  <td>${member.active ? 'Aktif' : 'Nonaktif'}</td>
                  <td>
                    <button class="btn btn-outline btn-sm"
                      data-toggle-staff="${esc(member.id)}"
                      data-next-active="${!member.active}" type="button">
                      ${member.active ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>` : '<div class="card"><p>Belum ada akun staf. Gunakan undangan pada tab Pesanan.</p></div>';
      return;
    }

    if (adminTab === 'settings') {
      content.innerHTML = `
        <form class="card" id="shop-settings-form">
          <h2>Informasi usaha</h2>
          <label>Nama usaha<input type="text" name="shopName" maxlength="100" required value="${esc(shopSettings.shop_name || '')}"></label>
          <label>Nomor kontak / WhatsApp<input type="text" name="contactPhone" maxlength="40" value="${esc(shopSettings.contact_phone || '')}"></label>
          <label>Alamat workshop<textarea name="workshopAddress" maxlength="300">${esc(shopSettings.workshop_address || '')}</textarea></label>
          <label>Jadwal jemput<textarea name="pickupSchedule" maxlength="255">${esc(shopSettings.pickup_schedule || '')}</textarea></label>
          <button class="btn mt-sm" type="submit">Simpan pengaturan</button>
        </form>`;
      return;
    }

    if (adminTab === 'reports') {
      const { period, reports, summary } = await api('/api/admin/reports?period=month');

      const periodLabel = period === 'day' ? 'Hari' : period === 'year' ? 'Tahun' : 'Bulan';

      content.innerHTML = `
        <div class="card">
          <h2>Laporan Penghasilan</h2>
          <p class="hint">Ringkasan pendapatan per ${periodLabel.toLowerCase()} (12 data terakhir).</p>
          <div class="report-period">
            <button class="btn btn-outline btn-sm" data-report-period="day">Hari</button>
            <button class="btn btn-outline btn-sm" data-report-period="month">Bulan</button>
            <button class="btn btn-outline btn-sm" data-report-period="year">Tahun</button>
          </div>
          ${reports.length ? `
            <div class="admin-table-wrap">
              <table class="admin-table">
                <thead>
                  <tr><th>${periodLabel}</th><th>Pesanan</th><th>Selesai</th><th>Pendapatan</th></tr>
                </thead>
                <tbody>
                  ${reports.map(r => `
                    <tr>
                      <td>${esc(r.label)}</td>
                      <td>${r.orderCount}</td>
                      <td>${r.completedCount}</td>
                      <td>${rupiah(r.revenue)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>` : '<p>Belum ada data pesanan untuk dilaporkan.</p>'}
        </div>

        <div class="card mt-sm">
          <h2>Laporan Laba dan Rugi</h2>
          <p class="hint">Pendapatan dikurangi pengeluaran operasional.</p>
          <div class="pl-grid">
            <div class="pl-card">
              <div class="pl-value">${rupiah(summary.totalRevenue)}</div>
              <div class="pl-label">Total Pendapatan</div>
            </div>
            <div class="pl-card pl-card-expense">
              <div class="pl-value">${rupiah(summary.totalExpenses)}</div>
              <div class="pl-label">Total Pengeluaran</div>
            </div>
            <div class="pl-card pl-card-profit ${summary.profitStatus === 'laba' ? 'pl-card-profit-pos' : summary.profitStatus === 'rugi' ? 'pl-card-profit-neg' : 'pl-card-profit-neg'}">
              <div class="pl-value">${rupiah(summary.netProfit)}</div>
              <div class="pl-label">${summary.profitStatus === 'laba' ? 'Laba Bersih' : summary.profitStatus === 'rugi' ? 'Rugi Bersih' : 'Impang'}</div>
            </div>
          </div>
          <div class="profit-status">
            <span class="status-badge status-${summary.profitStatus}">${summary.profitStatus === 'laba' ? '📈 LABA' : summary.profitStatus === 'rugi' ? '📉 RUGI' : '➖ IMPANG'}</span>
            ${summary.breakEvenMonths ? `<span class="estimate">Estimasi balik modal dalam <strong>${summary.breakEvenMonths} bulan</strong> (berdasarkan rata-rata ${rupiah(Math.round(summary.avgMonthlyNet))}/bulan).</span>` : ''}
            ${!summary.breakEvenMonths && summary.profitStatus === 'rugi' ? '<span class="estimate">Estimasi tidak tersedia (rata-rata bulanan masih deficit).</span>' : ''}
          </div>
          <table class="admin-table mt-sm">
            <thead>
              <tr><th>Metrik</th><th>Nilai</th></tr>
            </thead>
            <tbody>
              <tr><td>Total pesanan</td><td>${summary.orderCount}</td></tr>
              <tr><td>Pesanan selesai</td><td>${summary.completedCount}</td></tr>
              <tr><td>Total pendapatan</td><td>${rupiah(summary.totalRevenue)}</td></tr>
              <tr><td>Total pengeluaran</td><td>${rupiah(summary.totalExpenses)}</td></tr>
              <tr><td>Rata-rata bersih per ${periodLabel.toLowerCase()}</td><td>${rupiah(Math.round(summary.avgMonthlyNet))}</td></tr>
              <tr><td><strong>Laba / (rugi) bersih</strong></td><td><strong>${rupiah(summary.netProfit)}</strong></td></tr>
            </tbody>
          </table>
        </div>`;
      return;
    }

    if (adminTab === 'expenses') {
      const { expenses } = await api('/api/admin/expenses');

      content.innerHTML = `
        <div class="card">
          <h2>Pengelolaan Pengeluaran</h2>
          <p class="hint">Catat biaya operasional untuk perhitungan laba rugi.</p>
          <form class="card" id="new-expense-form" novalidate>
            <h3>Tambah pengeluaran</h3>
            <label>Kategori
              <select name="category" required>
                <option value="Bahan pembersih">Bahan pembersih</option>
                <option value="Listrik">Listrik</option>
                <option value="Air">Air</option>
                <option value="Gaji staf">Gaji staf</option>
                <option value="Sewa">Sewa</option>
                <option value="Transportasi">Transportasi</option>
                <option value="Lainnya">Lainnya</option>
              </select>
            </label>
            <label>Deskripsi<input type="text" name="description" maxlength="255" required></label>
            <label>Jumlah (Rp)<input type="number" name="amount" min="1" max="1000000000" step="1" required></label>
            <label>Tanggal<input type="date" name="incurred_at" required></label>
            <button class="btn btn-sm" type="submit">Simpan pengeluaran</button>
          </form>
        </div>

        ${expenses.length ? `
          <div class="card admin-table-wrap mt-sm">
            <table class="admin-table">
              <thead>
                <tr><th>Tanggal</th><th>Kategori</th><th>Deskripsi</th><th>Jumlah</th><th>Dibuat oleh</th><th>Aksi</th></tr>
              </thead>
              <tbody>
                ${expenses.map(e => `
                  <tr>
                    <td>${esc(e.incurredAt)}</td>
                    <td>${esc(e.category)}</td>
                    <td>${esc(e.description)}</td>
                    <td>${rupiah(e.amount)}</td>
                    <td>${esc(e.createdByEmail)}</td>
                    <td>
                      <button class="btn btn-outline btn-sm" data-edit-expense="${esc(e.id)}" type="button">Ubah</button>
                      <button class="btn btn-outline btn-sm btn-delete" data-delete-expense="${esc(e.id)}" type="button">Hapus</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div class="card mt-sm" id="edit-expense-form-wrap" hidden>
            <h3>Ubah pengeluaran</h3>
            <form id="edit-expense-form" novalidate>
              <input type="hidden" name="id">
              <label>Kategori
                <select name="category" required>
                  <option value="Bahan pembersih">Bahan pembersih</option>
                  <option value="Listrik">Listrik</option>
                  <option value="Air">Air</option>
                  <option value="Gaji staf">Gaji staf</option>
                  <option value="Sewa">Sewa</option>
                  <option value="Transportasi">Transportasi</option>
                  <option value="Lainnya">Lainnya</option>
                </select>
              </label>
              <label>Deskripsi<input type="text" name="description" maxlength="255" required></label>
              <label>Jumlah (Rp)<input type="number" name="amount" min="1" max="1000000000" step="1" required></label>
              <label>Tanggal<input type="date" name="incurred_at" required></label>
              <button class="btn btn-sm" type="submit">Simpan perubahan</button>
              <button class="btn btn-outline btn-sm" type="button" id="cancel-edit-expense">Batal</button>
            </form>
          </div>` : '<div class="card"><p>Belum ada data pengeluaran.</p></div>'}`;
      return;
    }
  }

  $('#admin-tabs').addEventListener('click', event => {
    const button = event.target.closest('[data-admin-tab]');
    if (!button || (currentUser.role !== 'admin' && button.dataset.adminTab !== 'orders')) return;

    adminTab = button.dataset.adminTab;
    renderAdmin().catch(error => toast(error.message));
  });

  $('#admin-content').addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;

    try {
      if (button.dataset.adminTab === 'orders') {
        adminTab = 'orders';
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-invite-staff')) {
        const { token, expiresInDays } = await api('/api/auth/invitations', {
          method: 'POST',
          body: JSON.stringify({})
        });

        const output = $('#invite-output');
        output.hidden = false;
        output.innerHTML = `<p>Salin kode ini dan berikan kepada staf. Berlaku ${expiresInDays} hari:</p><code></code> <button class="btn btn-outline btn-sm" data-copy-invite type="button">Salin kode</button>`;
        $('code', output).textContent = token;
        return;
      }

      if (button.hasAttribute('data-copy-invite')) {
        await navigator.clipboard.writeText($('code', $('#invite-output')).textContent);
        toast('Kode undangan disalin.');
        return;
      }

      if (button.dataset.toggleCustomer) {
        const active = button.dataset.nextActive === 'true';

        if (!active && !window.confirm('Nonaktifkan akun pelanggan ini? Pelanggan tidak dapat masuk sampai diaktifkan kembali.')) return;

        await api(`/api/admin/customers/${encodeURIComponent(button.dataset.toggleCustomer)}`, {
          method: 'PATCH',
          body: JSON.stringify({ active })
        });

        toast(active ? 'Akun pelanggan diaktifkan.' : 'Akun pelanggan dinonaktifkan.');
        await renderAdmin();
        return;
      }

      if (button.dataset.toggleStaff) {
        const active = button.dataset.nextActive === 'true';

        if (!active && !window.confirm('Nonaktifkan akun staf ini?')) return;

        await api(`/api/admin/staff/${encodeURIComponent(button.dataset.toggleStaff)}`, {
          method: 'PATCH',
          body: JSON.stringify({ active })
        });

        toast(active ? 'Akun staf diaktifkan.' : 'Akun staf dinonaktifkan.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-mark-delivered')) {
        const card = button.closest('[data-order-code]');
        const code = card.dataset.orderCode;
        button.disabled = true;
        await api(`/api/orders/${encodeURIComponent(code)}/tracking`, {
          method: 'POST',
          body: JSON.stringify({
            type: 'delivered',
            courierName: 'Kurir Quick Wash',
            note: 'Pesanan telah diantar kepada pelanggan.'
          })
        });

        if (courierGpsOrder === code) await stopCourierGps();
        toast('Pesanan ditandai selesai diantar.');
        await renderAdmin();
        return;
      }

      if (button.dataset.adminOrder) {
        const order = orders.find(item => item.code === button.dataset.adminOrder);
        if (!order) return;

        button.disabled = true;

        const { order: updated } = await api(`/api/orders/${encodeURIComponent(order.code)}`, {
          method: 'PATCH',
          body: JSON.stringify({ stage: order.stage + 1 })
        });

        updateOrder(updated);
        if (
          updated.stage > order.stage &&
          order.stage === 0 &&
          courierGpsOrder === order.code
        ) {
          await stopCourierGps();
        }
        toast(`Status diperbarui: ${statusLabel(updated.stage, updated.cancelledAt)}`);
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-save-order')) {
        const card = button.closest('[data-order-code]');
        const body = {
          service: $('[data-order-service]', card).value,
          material: $('[data-order-material]', card).value,
          qty: Number($('[data-order-qty]', card).value),
          method: $('[data-order-method]', card).value,
          date: $('[data-order-date]', card).value,
          time: $('[data-order-time]', card).value,
          address: $('[data-order-address]', card).value
        };

        button.disabled = true;

        const { order } = await api(`/api/admin/orders/${encodeURIComponent(card.dataset.orderCode)}`, {
          method: 'PATCH',
          body: JSON.stringify(body)
        });

        updateOrder(order);
        toast('Detail pesanan diperbarui.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-cancel-order')) {
        const card = button.closest('[data-order-code]');
        if (!window.confirm(`Batalkan pesanan ${card.dataset.orderCode}?`)) return;

        if (courierGpsOrder === card.dataset.orderCode) await stopCourierGps();
        await api(`/api/admin/orders/${encodeURIComponent(card.dataset.orderCode)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({})
        });

        toast('Pesanan dibatalkan.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-delete-order')) {
        const card = button.closest('[data-order-code]');

        if (!window.confirm(`Hapus permanen pesanan ${card.dataset.orderCode} beserta foto terkait? Tindakan ini tidak dapat dibatalkan.`)) return;

        await api(`/api/admin/orders/${encodeURIComponent(card.dataset.orderCode)}`, {
          method: 'DELETE',
          body: JSON.stringify({})
        });

        toast('Pesanan dihapus permanen.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-save-claim')) {
        const card = button.closest('[data-order-code]');

        await api(`/api/admin/orders/${encodeURIComponent(card.dataset.orderCode)}/claim`, {
          method: 'PATCH',
          body: JSON.stringify({
            claimStatus: $('[data-claim-status]', card).value
          })
        });

        toast('Status klaim diperbarui.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-save-tracking')) {
        const card = button.closest('[data-order-code]');
        const body = {
          type: $('[data-tracking-type]', card).value,
          courierName: $('[data-courier-name]', card).value,
          courierPhone: $('[data-courier-phone]', card).value,
          location: $('[data-tracking-location]', card).value,
          latitude: $('[data-tracking-latitude]', card).value,
          longitude: $('[data-tracking-longitude]', card).value,
          note: $('[data-tracking-note]', card).value
        };

        button.disabled = true;
        await api(`/api/orders/${encodeURIComponent(card.dataset.orderCode)}/tracking`, {
          method: 'POST',
          body: JSON.stringify(body)
        });

        if (
          body.type === 'delivered' &&
          courierGpsOrder === card.dataset.orderCode
        ) {
          await stopCourierGps();
        }
        toast('Pembaruan perjalanan kurir disimpan.');
        await renderAdmin();
        return;
      }

      if (button.dataset.startCourierLeg) {
        const card = button.closest('[data-order-code]');
        const code = card.dataset.orderCode;
        const leg = button.dataset.startCourierLeg;
        const customerUpdate = leg === 'delivery'
          ? 'kurir sedang mengantar sepatu'
          : 'kurir menuju lokasi jemput';
        if (courierGpsOrder && courierGpsOrder !== code) {
          throw new Error('Hentikan GPS pesanan lain terlebih dahulu.');
        }

        button.disabled = true;
        let gpsError = null;
        try {
          startCourierGps(code);
        } catch (error) {
          await stopCourierGps(false);
          gpsError = error;
        }

        let legResult;
        try {
          legResult = await api(
            `/api/orders/${encodeURIComponent(code)}/${leg}`,
            {
              method: 'POST',
              body: JSON.stringify({})
            }
          );
        } catch (error) {
          if (courierGpsOrder === code) await stopCourierGps();
          throw error;
        }

        toast(gpsError
          ? `Pelanggan diberi tahu ${customerUpdate}, tetapi GPS belum aktif: ${gpsError.message}`
          : legResult.alreadyStarted
            ? `Pelanggan sudah menerima status ${customerUpdate}. GPS live dilanjutkan.`
            : `Pelanggan diberi tahu ${customerUpdate}. Izinkan akses lokasi untuk berbagi GPS.`);
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-stop-gps')) {
        await stopCourierGps();
        toast('Berbagi GPS live dihentikan.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-load-tracking')) {
        const card = button.closest('[data-order-code]');
        const container = $('[data-order-tracking-events]', card);
        container.hidden = !container.hidden;
        if (!container.hidden && container.dataset.loaded !== 'true') {
          await renderTrackingEvents(card.dataset.orderCode, container);
          container.dataset.loaded = 'true';
        }
        button.textContent = container.hidden ? 'Lihat riwayat kurir' : 'Sembunyikan riwayat kurir';
        return;
      }

      if (button.dataset.uploadPhoto) {
        const card = button.closest('[data-order-code]');
        const input = $(`[data-photo-input="${button.dataset.uploadPhoto}"]`, card);
        const file = input.files[0];

        if (!file) {
          toast('Pilih foto terlebih dahulu.');
          return;
        }

        if (file.size > 3 * 1024 * 1024) {
          toast('Ukuran foto maksimal 3 MB.');
          return;
        }

        button.disabled = true;

        await api(`/api/orders/${encodeURIComponent(card.dataset.orderCode)}/photos/${button.dataset.uploadPhoto}`, {
          method: 'POST',
          body: file,
          headers: { 'Content-Type': file.type }
        });

        toast('Foto berhasil disimpan.');
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-save-service')) {
        const card = button.closest('[data-service-id]');
        const body = {
          name: $('[data-service-name]', card).value,
          description: $('[data-service-description]', card).value,
          price: Number($('[data-service-price]', card).value),
          active: $('[data-service-active]', card).checked
        };

        button.disabled = true;

        await api(`/api/admin/services/${encodeURIComponent(card.dataset.serviceId)}`, {
          method: 'PATCH',
          body: JSON.stringify(body)
        });

        await loadServices();
        toast('Layanan berhasil diperbarui.');
        await renderAdmin();
      }

      if (button.hasAttribute('data-report-period')) {
        adminTab = 'reports';
        await renderAdmin();
        return;
      }

      if (button.hasAttribute('data-edit-expense')) {
        const id = button.getAttribute('data-edit-expense');
        const { expenses } = await api('/api/admin/expenses');
        const expense = expenses.find(e => e.id === id);
        if (!expense) return toast('Pengeluaran tidak ditemukan.');
        const wrap = $('#edit-expense-form-wrap');
        const form = $('#edit-expense-form');
        wrap.hidden = false;
        form.elements.namedItem('id').value = expense.id;
        form.elements.namedItem('category').value = expense.category;
        form.elements.namedItem('description').value = expense.description;
        form.elements.namedItem('amount').value = expense.amount;
        form.elements.namedItem('incurred_at').value = expense.incurredAt;
        return;
      }

      if (button.id === 'cancel-edit-expense') {
        $('#edit-expense-form-wrap').hidden = true;
        return;
      }

      if (button.hasAttribute('data-delete-expense')) {
        if (!confirm('Hapus pengeluaran ini?')) return;
        const id = button.getAttribute('data-delete-expense');
        await api(`/api/admin/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Pengeluaran dihapus.');
        await renderAdmin();
        return;
      }
    } catch (error) {
      toast(error.message);
      if (button.isConnected) button.disabled = false;
    }
  });

  $('#admin-content').addEventListener('submit', async event => {
    const form = event.target;
    if (!['new-service-form', 'shop-settings-form'].includes(form.id)) return;

    event.preventDefault();

    const button = $('button[type="submit"]', form);
    if (button) button.disabled = true;

    try {
      if (form.id === 'new-service-form') {
        await api('/api/admin/services', {
          method: 'POST',
          body: JSON.stringify({
            name: form.elements.namedItem('name').value,
            description: form.elements.namedItem('description').value,
            price: Number(form.elements.namedItem('price').value)
          })
        });

        await loadServices();
        toast('Layanan baru ditambahkan.');
        await renderAdmin();
        return;
      }

      if (form.id === 'new-expense-form') {
        await api('/api/admin/expenses', {
          method: 'POST',
          body: JSON.stringify({
            category: form.elements.namedItem('category').value,
            description: form.elements.namedItem('description').value,
            amount: Number(form.elements.namedItem('amount').value),
            incurred_at: form.elements.namedItem('incurred_at').value
          })
        });

        toast('Pengeluaran berhasil ditambahkan.');
        await renderAdmin();
        return;
      }

      if (form.id === 'edit-expense-form') {
        await api(`/api/admin/expenses/${encodeURIComponent(form.elements.namedItem('id').value)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            category: form.elements.namedItem('category').value,
            description: form.elements.namedItem('description').value,
            amount: Number(form.elements.namedItem('amount').value),
            incurred_at: form.elements.namedItem('incurred_at').value
          })
        });

        $('#edit-expense-form-wrap').hidden = true;
        toast('Pengeluaran berhasil diperbarui.');
        await renderAdmin();
        return;
      }

      await api('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          shopName: form.elements.namedItem('shopName').value,
          contactPhone: form.elements.namedItem('contactPhone').value,
          workshopAddress: form.elements.namedItem('workshopAddress').value,
          pickupSchedule: form.elements.namedItem('pickupSchedule').value
        })
      });

      await loadSettings();
      toast('Pengaturan toko disimpan.');
      await renderAdmin();
    } catch (error) {
      toast(error.message);
      if (button && button.isConnected) button.disabled = false;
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

  const ANCHORS = ['layanan', 'cara-kerja', 'garansi', 'review', 'tentang', 'faq'];

  async function route() {
    if (!currentUser) return;

    let hash = location.hash.replace('#', '') || 'beranda';
    let anchor = null;

    if (currentUser.role !== 'customer' && hash !== 'admin') {
      hash = 'admin';
      history.replaceState(null, '', '#admin');
    } else if (currentUser.role === 'customer' && hash === 'admin') {
      hash = 'beranda';
      history.replaceState(null, '', '#beranda');
    }

    if (ANCHORS.includes(hash)) {
      anchor = hash;
      hash = 'beranda';
    }

    if (!VIEWS[hash] ||
        (hash === 'admin' && !['staff', 'admin'].includes(currentUser.role)) ||
        (hash === 'hasil' && currentUser.role !== 'customer') ||
        (['pesan', 'bayar'].includes(hash) && currentUser.role !== 'customer')) {
      hash = 'beranda';
    }

    if (hash !== 'lacak') stopTrackingPoll();
    if (hash !== 'admin' && courierGpsOrder) {
      await stopCourierGps();
    }

    Object.entries(VIEWS).forEach(([key, id]) => {
      $('#' + id).hidden = key !== hash;
    });

    try {
      if (['pesan', 'bayar'].includes(hash)) await loadServices();
      if (hash === 'beranda') await renderReviews();
      if (hash === 'pesan') {
        restoreDraft();
        await loadMembership();
      }
      if (hash === 'bayar') {
        await loadMembership();
        renderPayment();
      }

      if (hash === 'lacak') {
        await loadOrders();
        if (currentUser.role === 'customer') await loadMembership();
        renderCustomerOrders();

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

  $$('[data-auth-mode]').forEach(button => {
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
      const { user } = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(body)
      });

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
      stopTrackingPoll();
      if (courierGpsOrder) await stopCourierGps();
      await api('/api/auth/logout', {
        method: 'POST',
        body: JSON.stringify({})
      });

      currentUser = null;
      orders = [];
      SERVICES = [];
      shopSettings = {};
      adminTab = 'orders';
      draft = null;
      membership = {
        completedOrders: 0,
        ordersToNextReward: 10,
        availableRewards: 0,
        nextRewardMilestone: null
      };
      form.reset();

      const deepService = $('#service-radios input[value="deep"]');
      if (deepService) deepService.checked = true;

      updateSummary();
      sessionStorage.removeItem(KEY_CURRENT);
      $('#admin-content').replaceChildren();
      $('#app-shell').hidden = true;
      document.body.classList.remove('admin-mode');
      $('#auth-gate').hidden = false;
      setAuthMode('login');
      location.hash = '';
    } catch (error) {
      toast(error.message);
    }
  });

  /* FAQ AI Chat (floating bubble WhatsApp style) */
  (function initFaqChat() {
    const bubble = $('#ai-bubble');
    const panel = $('#ai-chat-panel');
    const closeBtn = $('#ai-chat-close');
    const chatForm = $('#ai-chat-form');
    const chatInput = $('#ai-chat-input');
    const chatSend = $('#ai-chat-send');
    const chatMessages = $('#ai-chat-messages');
    const quickChips = $$('#faq-quick .faq-chip');

    if (!bubble || !panel || !chatForm || !chatInput || !chatMessages) return;

    let isOpen = false;

    function togglePanel() {
      isOpen = !isOpen;
      panel.hidden = !isOpen;
      if (isOpen) chatInput.focus();
    }

    bubble.addEventListener('click', togglePanel);
    closeBtn.addEventListener('click', () => {
      isOpen = false;
      panel.hidden = true;
    });

    function renderMessage(text, isBot) {
      const div = document.createElement('div');
      div.className = `faq-msg ${isBot ? 'faq-msg-bot' : 'faq-msg-user'}`;
      const bubbleEl = document.createElement('div');
      bubbleEl.className = 'faq-msg-bubble';
      bubbleEl.textContent = text;
      div.appendChild(bubbleEl);
      chatMessages.appendChild(div);
      scrollFaqToBottom();
    }

    function scrollFaqToBottom() {
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    async function sendMessage(text) {
      renderMessage(text, false);
      chatInput.value = '';

      const typing = document.createElement('div');
      typing.className = 'faq-msg faq-msg-bot';
      const bubbleTyping = document.createElement('div');
      bubbleTyping.className = 'faq-msg-bubble faq-typing';
      bubbleTyping.textContent = 'Mengetik...';
      typing.appendChild(bubbleTyping);
      chatMessages.appendChild(typing);
      scrollFaqToBottom();

      try {
        const { reply } = await api('/api/faq/chat', {
          method: 'POST',
          body: JSON.stringify({ message: text })
        });
        typing.remove();
        renderMessage(reply, true);
      } catch (error) {
        typing.remove();
        renderMessage('Maaf, layanan chat tidak dapat dihubungi saat ini. Coba lagi nanti atau hubungi admin Quick Wash.', true);
      }
    }

    chatForm.addEventListener('submit', async event => {
      event.preventDefault();
      const text = chatInput.value.trim();
      if (!text) return;
      chatSend.disabled = true;
      await sendMessage(text);
      chatSend.disabled = false;
    });

    chatInput.addEventListener('keypress', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        chatForm.dispatchEvent(new Event('submit'));
      }
    });

    quickChips.forEach(chip => {
      chip.addEventListener('click', () => {
        const q = chip.getAttribute('data-q');
        if (q) {
          togglePanel();
          sendMessage(q);
        }
      });
    });
  })();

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
