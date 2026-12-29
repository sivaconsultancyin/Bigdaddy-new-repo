-- Increase the BigDaddy virtual-token supply from 10 billion to 1 trillion.
-- Mint only the 990 billion-token difference into Treasury. Player balances are untouched.
-- reserved_balance is a separately tracked held amount, so supply accounting includes it.

DO $token_supply_mint$
DECLARE
  v_existing public.wallet_transactions%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_current_supply NUMERIC(30,2);
  v_mint_amount CONSTANT NUMERIC(30,2) := 990000000000.00;
  v_expected_treasury_before CONSTANT NUMERIC(30,2) := 9992740000.00;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('TOKEN_SUPPLY_MINT:TARGET_1_TRILLION_V1', 0));

  SELECT * INTO v_existing
  FROM public.wallet_transactions
  WHERE idempotency_key = 'TOKEN_SUPPLY_MINT:TARGET_1_TRILLION_V1';

  IF FOUND THEN
    IF v_existing.type IS DISTINCT FROM 'TOKEN_SUPPLY_MINT'
       OR v_existing.amount IS DISTINCT FROM v_mint_amount
       OR v_existing.source_wallet_id IS NOT NULL
       OR v_existing.target_wallet_id IS DISTINCT FROM 'wallet-system-treasury'
       OR NOT EXISTS (
         SELECT 1 FROM public.ledger_entries le
         WHERE le.transaction_id = v_existing.id
           AND le.wallet_id = 'wallet-system-treasury'
           AND le.direction = 'CREDIT'
           AND le.amount = v_mint_amount
       ) THEN
      RAISE EXCEPTION 'TOKEN_SUPPLY_MINT_EXISTING_TRANSACTION_MISMATCH';
    END IF;
  ELSE
    -- Freeze wallet balances while checking the supply and applying the mint.
    PERFORM 1 FROM public.wallets ORDER BY id FOR UPDATE;

    SELECT COALESCE(SUM(balance + reserved_balance), 0)::NUMERIC(30,2)
      INTO v_current_supply
    FROM public.wallets;

    IF v_current_supply IS DISTINCT FROM 10000000000.00::NUMERIC(30,2) THEN
      RAISE EXCEPTION 'TOKEN_SUPPLY_PRECONDITION_FAILED: expected 10000000000.00, found %',
        v_current_supply;
    END IF;

    SELECT * INTO v_treasury
    FROM public.wallets
    WHERE id = 'wallet-system-treasury'
      AND wallet_type = 'TREASURY'
    FOR UPDATE;

    IF NOT FOUND OR v_treasury.balance IS DISTINCT FROM v_expected_treasury_before THEN
      RAISE EXCEPTION 'TOKEN_SUPPLY_TREASURY_PRECONDITION_FAILED';
    END IF;

    UPDATE public.wallets
      SET balance = balance + v_mint_amount,
          updated_at = NOW()
      WHERE id = v_treasury.id
      RETURNING * INTO v_treasury;

    INSERT INTO public.wallet_transactions (
      id, idempotency_key, type, amount, source_wallet_id, target_wallet_id,
      status, metadata, created_at
    ) VALUES (
      'tx-token-supply-mint-1t-v1',
      'TOKEN_SUPPLY_MINT:TARGET_1_TRILLION_V1',
      'TOKEN_SUPPLY_MINT',
      v_mint_amount,
      NULL,
      v_treasury.id,
      'COMPLETED',
      jsonb_build_object(
        'reason', 'Increase virtual token supply from 10 billion to 1 trillion',
        'previousTotalSupply', '10000000000.00',
        'targetTotalSupply', '1000000000000.00',
        'mintedTo', 'TREASURY_ONLY',
        'playerBalancesChanged', false
      ),
      NOW()
    );

    INSERT INTO public.ledger_entries (
      id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
    ) VALUES (
      'led-token-supply-mint-1t-v1',
      'tx-token-supply-mint-1t-v1',
      v_treasury.id,
      'CREDIT',
      v_mint_amount,
      v_treasury.balance,
      'Owner-approved virtual token supply increase: Treasury mint to 1 trillion total supply',
      NOW()
    );
  END IF;
END;
$token_supply_mint$;
