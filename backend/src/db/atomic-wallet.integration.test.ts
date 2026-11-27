import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const enabled = process.env.SUPABASE_ATOMIC_TESTS === '1';

test('Supabase atomic wallet RPC: concurrency, idempotency, and rollback', { skip: !enabled }, async () => {
  let baseUrl = String(process.env.SUPABASE_URL || '');
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  const apiKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  assert.ok(baseUrl.startsWith('https://'), 'SUPABASE_URL must be an HTTPS project URL');
  assert.ok(apiKey, 'SUPABASE_SERVICE_ROLE_KEY is required when SUPABASE_ATOMIC_TESTS=1');

  const headers = {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const prefix = `atomic-test:${randomUUID()}`;
  const ids = {
    concurrentSource: `${prefix}:concurrent-source`,
    concurrentTarget: `${prefix}:concurrent-target`,
    retrySource: `${prefix}:retry-source`,
    retryTarget: `${prefix}:retry-target`,
    rollbackSource: `${prefix}:rollback-source`,
    rollbackTarget: `${prefix}:rollback-target`,
  };
  const keys = [`${prefix}:retry`, `${prefix}:rollback`, ...Array.from({ length: 20 }, (_, i) => `${prefix}:parallel:${i}`)];

  async function api(path: string, method = 'GET', body?: unknown, prefer?: string) {
    const response = await fetch(`${baseUrl}/rest/v1/${path}`, {
      method,
      headers: { ...headers, ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: response.ok, status: response.status, data };
  }

  async function createWallet(id: string, balance: string) {
    const result = await api('wallets', 'POST', {
      id,
      user_id: null,
      wallet_type: 'ATOMIC_TEST',
      game_id: null,
      balance,
      reserved_balance: '0',
    }, 'return=representation');
    assert.equal(result.ok, true, `test wallet insert failed: ${JSON.stringify(result.data)}`);
  }

  function rpcBody(source: string, target: string, amount: string, key: string, suffix: string): Record<string, unknown> {
    const timestamp = new Date().toISOString();
    return {
      p_transaction_id: `tx-${prefix}-${suffix}`,
      p_idempotency_key: key,
      p_type: 'ATOMIC_TEST_TRANSFER',
      p_amount: amount,
      p_source_wallet_id: source,
      p_target_wallet_id: target,
      p_metadata: { testRun: prefix },
      p_timestamp: timestamp,
      p_debit_entry_id: `debit-${prefix}-${suffix}`,
      p_debit_description: 'Atomic integration test debit',
      p_credit_entry_id: `credit-${prefix}-${suffix}`,
      p_credit_description: 'Atomic integration test credit',
    };
  }

  async function rpc(body: Record<string, unknown>) {
    return api('rpc/execute_wallet_transfer', 'POST', body);
  }

  async function balance(id: string): Promise<string> {
    const result = await api(`wallets?id=eq.${encodeURIComponent(id)}&select=balance`);
    assert.equal(result.ok, true, `wallet read failed: ${JSON.stringify(result.data)}`);
    return String(result.data?.[0]?.balance ?? '');
  }

  async function count(path: string): Promise<number> {
    const result = await api(path);
    assert.equal(result.ok, true, `count query failed: ${JSON.stringify(result.data)}`);
    return Array.isArray(result.data) ? result.data.length : 0;
  }

  try {
    await createWallet(ids.concurrentSource, '1000');
    await createWallet(ids.concurrentTarget, '0');
    await createWallet(ids.retrySource, '100');
    await createWallet(ids.retryTarget, '0');
    await createWallet(ids.rollbackSource, '50');
    await createWallet(ids.rollbackTarget, '0');

    const parallel = await Promise.all(keys.slice(2).map(async (key, i) => {
      const result = await rpc(rpcBody(ids.concurrentSource, ids.concurrentTarget, '100', key, `parallel-${i}`));
      return result.ok;
    }));
    assert.equal(parallel.filter(Boolean).length, 10, 'exactly ten 100-token transfers should succeed from a 1000-token source');
    assert.equal(await balance(ids.concurrentSource), '0');
    assert.equal(await balance(ids.concurrentTarget), '1000');
    assert.equal(await count(`wallet_transactions?idempotency_key=like.${encodeURIComponent(prefix)}%25&select=id`), 10);
    assert.equal(await count(`ledger_entries?wallet_id=in.(${encodeURIComponent(ids.concurrentSource)},${encodeURIComponent(ids.concurrentTarget)})&select=id`), 20);

    const retryKey = keys[0];
    const first = await rpc(rpcBody(ids.retrySource, ids.retryTarget, '10', retryKey, 'retry-first'));
    const second = await rpc(rpcBody(ids.retrySource, ids.retryTarget, '10', retryKey, 'retry-second'));
    assert.equal(first.ok, true, `initial idempotent transfer failed: ${JSON.stringify(first.data)}`);
    assert.equal(second.ok, true, `retry should return the original transfer: ${JSON.stringify(second.data)}`);
    assert.equal(second.data?.duplicate, true);
    assert.equal(await balance(ids.retrySource), '90');
    assert.equal(await balance(ids.retryTarget), '10');

    const mismatched = await rpc(rpcBody(ids.retrySource, ids.retryTarget, '11', retryKey, 'retry-mismatch'));
    assert.equal(mismatched.ok, false, 'reusing an idempotency key with a different amount must fail');
    assert.equal(await balance(ids.retrySource), '90');
    assert.equal(await balance(ids.retryTarget), '10');

    const rollback = rpcBody(ids.rollbackSource, ids.rollbackTarget, '10', keys[1], 'rollback');
    rollback.p_credit_entry_id = null;
    const failed = await rpc(rollback);
    assert.equal(failed.ok, false, 'invalid credit ledger row must fail the entire transfer');
    assert.equal(await balance(ids.rollbackSource), '50', 'failed transaction must restore source balance');
    assert.equal(await balance(ids.rollbackTarget), '0', 'failed transaction must restore target balance');
    assert.equal(await count(`wallet_transactions?idempotency_key=eq.${encodeURIComponent(keys[1])}&select=id`), 0);
  } finally {
    const walletFilter = `in.(${Object.values(ids).map(encodeURIComponent).join(',')})`;
    await api(`ledger_entries?wallet_id=${walletFilter}`, 'DELETE');
    await api(`wallet_transactions?idempotency_key=like.${encodeURIComponent(prefix)}%25`, 'DELETE');
    await api(`wallets?id=${walletFilter}`, 'DELETE');
  }
});
