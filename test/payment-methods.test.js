'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { enabledPaymentsFor } = require('../lib/payment-methods');

test('maps each checkout category to the configured Midtrans channels', () => {
  assert.deepEqual(enabledPaymentsFor('QRIS'), ['qris']);
  assert.ok(enabledPaymentsFor('E-wallet').includes('gopay'));
  assert.ok(enabledPaymentsFor('E-wallet').includes('shopeepay'));
  assert.ok(enabledPaymentsFor('Transfer bank').includes('bca_va'));
  assert.ok(enabledPaymentsFor('Transfer bank').includes('bni_va'));
  assert.equal(enabledPaymentsFor('unknown'), null);
});
