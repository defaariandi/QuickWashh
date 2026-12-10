'use strict';

const SERVICES = Object.freeze({ fast: 25000, deep: 45000, repaint: 85000 });
const MATERIALS = new Set(['Canvas', 'Kulit', 'Suede', 'Mesh / Knit', 'Lainnya']);
const PAYMENT_METHODS = new Set(['QRIS', 'E-wallet', 'Transfer bank']);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function validPassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 128;
}

function parseOrder(input, minimumDate, services = SERVICES) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Data pesanan belum valid atau belum lengkap.' };
  }
  const { service, material, qty, address, date, time, method } = input;
  const validDate = typeof date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date &&
    date >= minimumDate;
  const validTime = typeof time === 'string' &&
    /^\d{2}:\d{2}$/.test(time) &&
    Number(time.slice(0, 2)) <= 23 &&
    Number(time.slice(3, 5)) <= 59;
  if (!services || !Object.hasOwn(services, service) || !MATERIALS.has(material) ||
      !Number.isInteger(qty) || qty < 1 || qty > 10 ||
      typeof address !== 'string' || address.trim().length < 5 || address.trim().length > 400 ||
      !validDate || !validTime || !PAYMENT_METHODS.has(method)) {
    return { error: 'Data pesanan belum valid atau belum lengkap.' };
  }
  return {
    value: {
      service,
      material,
      qty,
      address: address.trim(),
      date,
      time,
      method,
      total: services[service] * qty
    }
  };
}

module.exports = { EMAIL_PATTERN, SERVICES, normalizeEmail, parseOrder, validPassword };
