import test from 'node:test';
import assert from 'node:assert/strict';
import { addRupees, formatINR, fromPaise, multiplyRupees, multiplyRupeesByBps, subtractRupees, toPaise } from '../../../shared/src/utils/money';
import { createWithdrawalSchema } from '../../../shared/src/schemas';

test('rupee parsing and formatting preserve exact paise', () => {
  assert.equal(toPaise('86080'), 8608000n);
  assert.equal(toPaise('10.25'), 1025n);
  assert.equal(fromPaise(1025n), '10.25');
  assert.equal(formatINR('86080.45'), '₹86,080.45');
});

test('addition and subtraction are exact across decimal boundaries', () => {
  assert.equal(addRupees('10.25', '0.15'), '10.40');
  assert.equal(subtractRupees('10.25', '0.15'), '10.10');
});

test('multipliers preserve paise with explicit half-up rounding', () => {
  assert.equal(multiplyRupeesByBps('10.00', 16400), '16.40');
  assert.equal(multiplyRupees('10.25', 2), '20.50');
  assert.equal(multiplyRupeesByBps('0.01', 15000), '0.02');
});

test('invalid precision and malformed values are rejected', () => {
  assert.throws(() => toPaise('1.001'), /INVALID_RUPEE_AMOUNT/);
  assert.throws(() => toPaise('₹10'), /INVALID_RUPEE_AMOUNT/);
});


test('game payout regression vectors preserve paise for Dice and Dragon Tiger', () => {
  assert.equal(multiplyRupees('10.25', 2), '20.50');
  assert.equal(multiplyRupees('10.25', 9), '92.25');
  assert.equal(multiplyRupees('0.01', 9), '0.09');
});

test('Andar Bahar fractional multipliers round half-up to paise', () => {
  assert.equal(multiplyRupeesByBps('10.25', 19000), '19.48');
  assert.equal(multiplyRupeesByBps('10.25', 19500), '19.99');
  assert.equal(multiplyRupeesByBps('10.25', 20000), '20.50');
  assert.equal(multiplyRupeesByBps('0.01', 19500), '0.02');
});

test('withdrawal validation accepts exact rupee decimals without passing them to BigInt', () => {
  const parsed = createWithdrawalSchema.safeParse({ amount: '8135.40', upiId: 'player@oksbi' });
  assert.equal(parsed.success, true);
  assert.equal(toPaise(parsed.success ? parsed.data.amount : '0'), 813540n);
  assert.equal(createWithdrawalSchema.safeParse({ amount: '8135.400', upiId: 'player@oksbi' }).success, false);
});
