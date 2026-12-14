'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { memberProgress, memberDiscount } = require('../lib/loyalty');

test('awards one available milestone per ten completed paid orders', () => {
  assert.deepEqual(memberProgress(9), {
    completedOrders: 9,
    ordersToNextReward: 1,
    availableRewards: 0,
    nextRewardMilestone: null
  });
  assert.deepEqual(memberProgress(20, [1]), {
    completedOrders: 20,
    ordersToNextReward: 10,
    availableRewards: 1,
    nextRewardMilestone: 2
  });
});

test('calculates a rounded ten-percent discount without making an order free', () => {
  assert.equal(memberDiscount(100000), 10000);
  assert.equal(memberDiscount(15), 2);
  assert.equal(memberDiscount(1), 0);
});
