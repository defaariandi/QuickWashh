'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { identifyImage } = require('../lib/image-validation');

test('identifies supported image signatures and rejects unsupported data', () => {
  assert.equal(identifyImage(Buffer.from([0xff, 0xd8, 0xff, 0x00])), 'image/jpeg');
  assert.equal(identifyImage(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'image/png');
  assert.equal(identifyImage(Buffer.from('RIFF0000WEBP')), 'image/webp');
  assert.equal(identifyImage(Buffer.from('not an image')), null);
  assert.equal(identifyImage(null), null);
});
