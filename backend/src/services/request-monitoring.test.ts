import assert from 'node:assert/strict';
import test from 'node:test';
import { isExpectedValidationProbe, isLoginPath } from './request-monitoring';

test('recognizes mounted auth validation-only probes', () => {
  for (const path of ['/login', '/register-referral', '/create-user', '/auth/login', '/auth/register-referral', '/auth/create-user']) {
    assert.equal(isExpectedValidationProbe(path, 400), true, path);
    assert.equal(isExpectedValidationProbe(path, 422), true, path);
  }
});

test('does not suppress real auth failures or unrelated validation errors', () => {
  assert.equal(isExpectedValidationProbe('/login', 401), false);
  assert.equal(isExpectedValidationProbe('/login', 500), false);
  assert.equal(isExpectedValidationProbe('/wallet/transfer', 400), false);
  assert.equal(isExpectedValidationProbe('/games/roulette/bet', 422), false);
});

test('keeps genuine invalid-credential login failures observable', () => {
  assert.equal(isLoginPath('/login'), true);
  assert.equal(isLoginPath('/auth/login'), true);
  assert.equal(isLoginPath('/register-referral'), false);
  assert.equal(isLoginPath('/wallet/transfer'), false);
});
