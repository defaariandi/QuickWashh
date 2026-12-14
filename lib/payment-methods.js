'use strict';

const MIDTRANS_PAYMENT_CHANNELS = Object.freeze({
  QRIS: Object.freeze(['qris']),
  'E-wallet': Object.freeze(['gopay', 'shopeepay', 'dana']),
  'Transfer bank': Object.freeze([
    'bca_va',
    'bni_va',
    'bri_va',
    'permata_va',
    'other_va',
    'echannel'
  ])
});

function enabledPaymentsFor(method) {
  return MIDTRANS_PAYMENT_CHANNELS[method] || null;
}

module.exports = {
  enabledPaymentsFor
};
