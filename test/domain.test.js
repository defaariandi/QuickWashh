'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeEmail, parseOrder, validPassword } = require('../lib/domain');

const validOrder = {
  service: 'deep',
  material: 'Canvas',
  qty: 2,
  address: 'Jalan Melati 10',
  date: '2030-01-15',
  time: '09:30',
  method: 'QRIS'
};

test('normalizes email and enforces a usable password length', () => {
  assert.equal(normalizeEmail('  WASH@EXAMPLE.COM '), 'wash@example.com');
  assert.equal(validPassword('a-long-passphrase'), true);
  assert.equal(validPassword('short'), false);
  assert.equal(validPassword('x'.repeat(129)), false);
});

test('validates order inputs and calculates price on the server', () => {
  assert.deepEqual(parseOrder(validOrder, '2029-12-31').value.total, 90000);
  assert.deepEqual(parseOrder(validOrder, '2029-12-31', { deep: 50000 }).value.total, 100000);
  assert.ok(parseOrder(validOrder, '2029-12-31', {}).error);
  assert.ok(parseOrder({ ...validOrder, qty: 11 }, '2029-12-31').error);
  assert.ok(parseOrder({ ...validOrder, date: '2030-02-30' }, '2029-12-31').error);
  assert.ok(parseOrder({ ...validOrder, date: '2029-12-30' }, '2029-12-31').error);
  assert.ok(parseOrder({ ...validOrder, time: '25:70' }, '2029-12-31').error);
  assert.ok(parseOrder({ ...validOrder, service: 'unknown' }, '2029-12-31').error);
});
