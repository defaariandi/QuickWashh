'use strict';

const ORDERS_PER_REWARD = 10;
const MEMBER_DISCOUNT_RATE = 0.1;

function memberProgress(completedOrders, reservedMilestones = []) {
  const completed = Math.max(0, Math.floor(Number(completedOrders) || 0));
  const earnedMilestones = Math.floor(completed / ORDERS_PER_REWARD);
  const reserved = new Set(reservedMilestones.map(Number));
  let availableRewards = 0;
  let nextRewardMilestone = null;

  for (let milestone = 1; milestone <= earnedMilestones; milestone += 1) {
    if (reserved.has(milestone)) continue;
    availableRewards += 1;
    if (nextRewardMilestone === null) nextRewardMilestone = milestone;
  }

  return {
    completedOrders: completed,
    ordersToNextReward: ORDERS_PER_REWARD - (completed % ORDERS_PER_REWARD),
    availableRewards,
    nextRewardMilestone
  };
}

function memberDiscount(total) {
  const amount = Math.floor(Number(total));
  if (!Number.isSafeInteger(amount) || amount <= 1) return 0;
  return Math.min(amount - 1, Math.max(1, Math.round(amount * MEMBER_DISCOUNT_RATE)));
}

module.exports = {
  ORDERS_PER_REWARD,
  memberProgress,
  memberDiscount
};
