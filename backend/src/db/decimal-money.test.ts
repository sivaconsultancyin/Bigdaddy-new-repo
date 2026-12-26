import test from 'node:test';
import assert from 'node:assert/strict';
import { mapWalletRow, mapTransactionRow, mapLedgerRow } from './mappers';

test('wallet mapper preserves paise from PostgreSQL NUMERIC strings', () => {
  const wallet = mapWalletRow({ id:'w', wallet_type:'PLAYER', balance:'86080.45', reserved_balance:'0.05' });
  assert.equal(wallet.balance, '86080.45');
  assert.equal(wallet.reservedBalance, '0.05');
});

test('transaction and ledger mappers do not truncate fractional rupees', () => {
  const tx = mapTransactionRow({ id:'t', idempotency_key:'i', type:'BET', amount:'10.25' });
  const entry = mapLedgerRow({ id:'l', transaction_id:'t', wallet_id:'w', direction:'DEBIT', amount:'10.25', balance_after:'86070.20', description:'bet' });
  assert.equal(tx.amount, '10.25');
  assert.equal(entry.amount, '10.25');
  assert.equal(entry.balanceAfter, '86070.20');
});
