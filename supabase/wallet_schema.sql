-- =============================================================================
-- BigDaddy Casino - Supabase HTTPS Auth & Wallet Schema + Atomic RPC Functions
-- Game engines run on the Render backend; ONLY Login/Auth & Wallet live here.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Wallets & Double-Entry Ledger
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE,
  wallet_type TEXT NOT NULL CHECK (wallet_type IN ('TREASURY', 'SUPER_ADMIN', 'ADMIN', 'PLAYER', 'GAME_POOL', 'ESCROW')),
  game_id TEXT,
  balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
  reserved_balance BIGINT NOT NULL DEFAULT 0 CHECK (reserved_balance >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON public.wallets (user_id);
CREATE INDEX IF NOT EXISTS idx_wallets_type ON public.wallets (wallet_type);

CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  source_wallet_id TEXT REFERENCES public.wallets (id),
  target_wallet_id TEXT REFERENCES public.wallets (id),
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.wallet_ledger (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES public.wallet_transactions (id),
  wallet_id TEXT NOT NULL REFERENCES public.wallets (id),
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount BIGINT NOT NULL CHECK (amount > 0),
  balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
  description TEXT NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_wallet_ts ON public.wallet_ledger (wallet_id, timestamp DESC);

-- -----------------------------------------------------------------------------
-- 2. Hierarchical Users, Sessions & Token Requests (Supabase HTTPS Login/Auth)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.app_users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('OWNER', 'SUPER_ADMIN', 'ADMIN', 'PLAYER')),
  parent_id TEXT,
  referral_code TEXT UNIQUE,
  referred_by TEXT,
  upi_id TEXT,
  upi_qr_code TEXT,
  payment_account_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_users_username_lower ON public.app_users (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_app_users_parent_id ON public.app_users (parent_id);

CREATE TABLE IF NOT EXISTS public.app_sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.app_users (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_user_id ON public.app_sessions (user_id);

CREATE TABLE IF NOT EXISTS public.token_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES public.app_users (id) ON DELETE CASCADE,
  requester_username TEXT NOT NULL,
  requester_role TEXT NOT NULL,
  approver_id TEXT NOT NULL REFERENCES public.app_users (id) ON DELETE CASCADE,
  approver_username TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  note TEXT,
  proof_screenshot TEXT,
  decision_note TEXT,
  transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_token_requests_created_at ON public.token_requests (created_at DESC);

-- Enable Row Level Security
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.token_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow wallet reads" ON public.wallets;
CREATE POLICY "Allow wallet reads" ON public.wallets FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow ledger reads" ON public.wallet_ledger;
CREATE POLICY "Allow ledger reads" ON public.wallet_ledger FOR SELECT USING (true);

-- -----------------------------------------------------------------------------
-- 3. Wallet RPC Functions
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.wallet_execute_transfer(
  p_source_wallet_id TEXT,
  p_target_wallet_id TEXT,
  p_amount BIGINT,
  p_type TEXT,
  p_idempotency_key TEXT,
  p_description TEXT DEFAULT 'Wallet transfer',
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_existing_tx RECORD;
  v_src RECORD;
  v_dst RECORD;
  v_tx_id TEXT;
  v_new_src_balance BIGINT;
  v_new_dst_balance BIGINT;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Transfer amount must be positive';
  END IF;

  IF p_source_wallet_id = p_target_wallet_id THEN
    RAISE EXCEPTION 'Source and target wallets cannot be identical';
  END IF;

  SELECT * INTO v_existing_tx
  FROM public.wallet_transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT balance INTO v_new_src_balance FROM public.wallets WHERE id = p_source_wallet_id;
    SELECT balance INTO v_new_dst_balance FROM public.wallets WHERE id = p_target_wallet_id;
    RETURN jsonb_build_object(
      'id', v_existing_tx.id,
      'idempotencyKey', v_existing_tx.idempotency_key,
      'type', v_existing_tx.type,
      'amount', v_existing_tx.amount::text,
      'sourceWalletId', v_existing_tx.source_wallet_id,
      'targetWalletId', v_existing_tx.target_wallet_id,
      'status', v_existing_tx.status,
      'sourceBalance', COALESCE(v_new_src_balance, 0)::text,
      'targetBalance', COALESCE(v_new_dst_balance, 0)::text
    );
  END IF;

  IF p_source_wallet_id < p_target_wallet_id THEN
    SELECT * INTO v_src FROM public.wallets WHERE id = p_source_wallet_id FOR UPDATE;
    SELECT * INTO v_dst FROM public.wallets WHERE id = p_target_wallet_id FOR UPDATE;
  ELSE
    SELECT * INTO v_dst FROM public.wallets WHERE id = p_target_wallet_id FOR UPDATE;
    SELECT * INTO v_src FROM public.wallets WHERE id = p_source_wallet_id FOR UPDATE;
  END IF;

  IF v_src.id IS NULL THEN
    RAISE EXCEPTION 'Source wallet not found: %', p_source_wallet_id;
  END IF;
  IF v_dst.id IS NULL THEN
    RAISE EXCEPTION 'Target wallet not found: %', p_target_wallet_id;
  END IF;
  IF v_src.balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance: available %, required %', v_src.balance, p_amount;
  END IF;

  v_new_src_balance := v_src.balance - p_amount;
  v_new_dst_balance := v_dst.balance + p_amount;
  v_tx_id := 'tx-' || replace(gen_random_uuid()::text, '-', '');

  UPDATE public.wallets SET balance = v_new_src_balance, updated_at = NOW() WHERE id = v_src.id;
  UPDATE public.wallets SET balance = v_new_dst_balance, updated_at = NOW() WHERE id = v_dst.id;

  INSERT INTO public.wallet_transactions (
    id, idempotency_key, type, amount, source_wallet_id, target_wallet_id, status, metadata
  ) VALUES (
    v_tx_id, p_idempotency_key, p_type, p_amount, v_src.id, v_dst.id, 'COMPLETED', COALESCE(p_metadata, '{}'::jsonb)
  );

  INSERT INTO public.wallet_ledger (id, transaction_id, wallet_id, direction, amount, balance_after, description)
  VALUES
    ('led-' || replace(gen_random_uuid()::text, '-', ''), v_tx_id, v_src.id, 'DEBIT', p_amount, v_new_src_balance, p_description),
    ('led-' || replace(gen_random_uuid()::text, '-', ''), v_tx_id, v_dst.id, 'CREDIT', p_amount, v_new_dst_balance, p_description);

  RETURN jsonb_build_object(
    'id', v_tx_id,
    'idempotencyKey', p_idempotency_key,
    'type', p_type,
    'amount', p_amount::text,
    'sourceWalletId', v_src.id,
    'targetWalletId', v_dst.id,
    'status', 'COMPLETED',
    'sourceBalance', v_new_src_balance::text,
    'targetBalance', v_new_dst_balance::text
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.wallet_execute_transfer(TEXT, TEXT, BIGINT, TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.wallet_ensure_user(
  p_user_id TEXT,
  p_wallet_type TEXT DEFAULT 'PLAYER'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_wallet RECORD;
  v_wallet_id TEXT;
BEGIN
  IF p_user_id IS NULL OR length(trim(p_user_id)) = 0 THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  SELECT * INTO v_wallet FROM public.wallets WHERE user_id = p_user_id;
  IF FOUND THEN
    RETURN row_to_json(v_wallet)::jsonb;
  END IF;

  v_wallet_id := 'wallet-user-' || p_user_id;
  INSERT INTO public.wallets (id, user_id, wallet_type, game_id, balance, reserved_balance)
  VALUES (v_wallet_id, p_user_id, p_wallet_type, NULL, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_wallet FROM public.wallets WHERE user_id = p_user_id;
  RETURN row_to_json(v_wallet)::jsonb;
END;
$$;

GRANT EXECUTE ON FUNCTION public.wallet_ensure_user(TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. Auth & Hierarchy Helper Functions (Supabase HTTPS Login)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._format_app_user(u public.app_users)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'id', u.id,
    'username', u.username,
    'email', u.email,
    'role', u.role,
    'parentId', u.parent_id,
    'referralCode', u.referral_code,
    'referredBy', u.referred_by,
    'upiId', u.upi_id,
    'upiQrCode', u.upi_qr_code,
    'paymentAccountName', u.payment_account_name,
    'createdAt', u.created_at,
    'updatedAt', u.updated_at
  );
$$;

CREATE OR REPLACE FUNCTION public._format_wallet(w public.wallets)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'id', w.id,
    'userId', w.user_id,
    'walletType', w.wallet_type,
    'gameId', w.game_id,
    'balance', w.balance::text,
    'reservedBalance', w.reserved_balance::text,
    'createdAt', w.created_at,
    'updatedAt', w.updated_at
  );
$$;

CREATE OR REPLACE FUNCTION public.auth_login(
  p_username TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_user public.app_users%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_token TEXT;
BEGIN
  SELECT * INTO v_user
  FROM public.app_users
  WHERE LOWER(username) = LOWER(TRIM(COALESCE(p_username, '')))
     OR LOWER(email) = LOWER(TRIM(COALESCE(p_username, '')))
  LIMIT 1;

  IF NOT FOUND OR v_user.password_hash <> crypt(COALESCE(p_password, ''), v_user.password_hash) THEN
    RAISE EXCEPTION 'Invalid username or password';
  END IF;

  IF v_user.role = 'OWNER' THEN
    SELECT * INTO v_wallet FROM public.wallets WHERE id = 'wallet-system-treasury';
  ELSE
    PERFORM public.wallet_ensure_user(v_user.id, v_user.role);
    SELECT * INTO v_wallet FROM public.wallets WHERE user_id = v_user.id;
  END IF;

  v_token := 'sb-' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO public.app_sessions (token, user_id, expires_at)
  VALUES (v_token, v_user.id, NOW() + INTERVAL '7 days');

  RETURN jsonb_build_object(
    'token', v_token,
    'user', public._format_app_user(v_user),
    'wallet', CASE WHEN v_wallet.id IS NOT NULL THEN public._format_wallet(v_wallet) ELSE NULL END
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_login(TEXT, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_verify_session(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_user public.app_users%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
BEGIN
  SELECT * INTO v_session
  FROM public.app_sessions
  WHERE token = TRIM(COALESCE(p_token, ''))
    AND expires_at > NOW()
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_TOKEN';
  END IF;

  SELECT * INTO v_user FROM public.app_users WHERE id = v_session.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND_OR_DISABLED';
  END IF;

  IF v_user.role = 'OWNER' THEN
    SELECT * INTO v_wallet FROM public.wallets WHERE id = 'wallet-system-treasury';
  ELSE
    PERFORM public.wallet_ensure_user(v_user.id, v_user.role);
    SELECT * INTO v_wallet FROM public.wallets WHERE user_id = v_user.id;
  END IF;

  RETURN jsonb_build_object(
    'user', public._format_app_user(v_user),
    'wallet', CASE WHEN v_wallet.id IS NOT NULL THEN public._format_wallet(v_wallet) ELSE NULL END
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_verify_session(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_logout(p_token TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  DELETE FROM public.app_sessions WHERE token = TRIM(COALESCE(p_token, ''));
  RETURN TRUE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_logout(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_register_referral(
  p_username TEXT,
  p_email TEXT,
  p_password TEXT,
  p_referral_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_referrer public.app_users%ROWTYPE;
  v_new_id TEXT;
  v_ref_code TEXT;
  v_user public.app_users%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_token TEXT;
BEGIN
  SELECT * INTO v_referrer
  FROM public.app_users
  WHERE UPPER(referral_code) = UPPER(TRIM(COALESCE(p_referral_code, '')))
  LIMIT 1;

  IF NOT FOUND OR v_referrer.parent_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or inactive referral code';
  END IF;

  IF EXISTS (SELECT 1 FROM public.app_users WHERE LOWER(username) = LOWER(TRIM(p_username))) THEN
    RAISE EXCEPTION 'Username is already taken';
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_users WHERE LOWER(email) = LOWER(TRIM(p_email))) THEN
    RAISE EXCEPTION 'Email is already registered';
  END IF;

  v_new_id := 'user-' || replace(gen_random_uuid()::text, '-', '');
  v_ref_code := 'BD' || UPPER(SUBSTRING(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  INSERT INTO public.app_users (id, username, email, password_hash, role, parent_id, referral_code, referred_by)
  VALUES (
    v_new_id,
    TRIM(p_username),
    LOWER(TRIM(p_email)),
    crypt(p_password, gen_salt('bf', 10)),
    'PLAYER',
    v_referrer.parent_id,
    v_ref_code,
    v_referrer.id
  )
  RETURNING * INTO v_user;

  PERFORM public.wallet_ensure_user(v_user.id, 'PLAYER');
  SELECT * INTO v_wallet FROM public.wallets WHERE user_id = v_user.id;

  v_token := 'sb-' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO public.app_sessions (token, user_id, expires_at)
  VALUES (v_token, v_user.id, NOW() + INTERVAL '7 days');

  RETURN jsonb_build_object(
    'message', 'Account successfully registered via referral',
    'token', v_token,
    'user', public._format_app_user(v_user),
    'wallet', public._format_wallet(v_wallet)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_register_referral(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_create_user(
  p_token TEXT,
  p_username TEXT,
  p_email TEXT,
  p_password TEXT,
  p_role TEXT,
  p_initial_tokens BIGINT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_creator public.app_users%ROWTYPE;
  v_new_id TEXT;
  v_ref_code TEXT;
  v_user public.app_users%ROWTYPE;
  v_creator_wallet_id TEXT;
  v_target_wallet public.wallets%ROWTYPE;
  v_tx_type TEXT;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_creator FROM public.app_users WHERE id = v_session.user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Creator not found'; END IF;

  IF v_creator.role = 'OWNER' AND p_role <> 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'Owner can only create Super Admin accounts';
  ELSIF v_creator.role = 'SUPER_ADMIN' AND p_role <> 'ADMIN' THEN
    RAISE EXCEPTION 'Super Admin can only create Admin accounts';
  ELSIF v_creator.role = 'ADMIN' AND p_role <> 'PLAYER' THEN
    RAISE EXCEPTION 'Admin can only create Player accounts';
  ELSIF v_creator.role = 'PLAYER' THEN
    RAISE EXCEPTION 'Players cannot create other accounts directly';
  END IF;

  IF EXISTS (SELECT 1 FROM public.app_users WHERE LOWER(username) = LOWER(TRIM(p_username))) THEN
    RAISE EXCEPTION 'Username is already taken';
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_users WHERE LOWER(email) = LOWER(TRIM(p_email))) THEN
    RAISE EXCEPTION 'Email is already registered';
  END IF;

  v_new_id := 'user-' || replace(gen_random_uuid()::text, '-', '');
  v_ref_code := CASE WHEN p_role = 'PLAYER' THEN 'BD' || UPPER(SUBSTRING(replace(gen_random_uuid()::text, '-', ''), 1, 6)) ELSE NULL END;

  INSERT INTO public.app_users (id, username, email, password_hash, role, parent_id, referral_code)
  VALUES (v_new_id, TRIM(p_username), LOWER(TRIM(p_email)), crypt(p_password, gen_salt('bf', 10)), p_role, v_creator.id, v_ref_code)
  RETURNING * INTO v_user;

  PERFORM public.wallet_ensure_user(v_user.id, p_role);
  SELECT * INTO v_target_wallet FROM public.wallets WHERE user_id = v_user.id;

  IF COALESCE(p_initial_tokens, 0) > 0 THEN
    IF v_creator.role = 'OWNER' THEN
      v_creator_wallet_id := 'wallet-system-treasury';
      v_tx_type := 'TREASURY_TO_ROLE';
    ELSIF v_creator.role = 'SUPER_ADMIN' THEN
      SELECT id INTO v_creator_wallet_id FROM public.wallets WHERE user_id = v_creator.id;
      v_tx_type := 'ROLE_TO_ROLE';
    ELSE
      SELECT id INTO v_creator_wallet_id FROM public.wallets WHERE user_id = v_creator.id;
      v_tx_type := 'ROLE_TO_PLAYER';
    END IF;

    PERFORM public.wallet_execute_transfer(
      v_creator_wallet_id,
      v_target_wallet.id,
      p_initial_tokens,
      v_tx_type,
      'INIT_TOKEN_' || v_user.id,
      'Initial balance from ' || v_creator.username || ' to new ' || p_role || ' ' || v_user.username,
      jsonb_build_object('creatorId', v_creator.id, 'newUserId', v_user.id)
    );
    SELECT * INTO v_target_wallet FROM public.wallets WHERE user_id = v_user.id;
  END IF;

  RETURN jsonb_build_object(
    'message', p_role || ' account created successfully',
    'user', public._format_app_user(v_user),
    'wallet', public._format_wallet(v_target_wallet)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_create_user(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_get_users(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_req public.app_users%ROWTYPE;
  v_result JSONB;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_req FROM public.app_users WHERE id = v_session.user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found'; END IF;

  SELECT COALESCE(jsonb_agg(
    public._format_app_user(u) || jsonb_build_object('wallet', CASE WHEN w.id IS NOT NULL THEN public._format_wallet(w) ELSE NULL END)
    ORDER BY u.created_at ASC
  ), '[]'::jsonb) INTO v_result
  FROM public.app_users u
  LEFT JOIN public.wallets w ON w.user_id = u.id
  WHERE
    v_req.role = 'OWNER'
    OR (v_req.role = 'SUPER_ADMIN' AND (u.parent_id = v_req.id OR u.parent_id IN (SELECT id FROM public.app_users WHERE parent_id = v_req.id)))
    OR (v_req.role = 'ADMIN' AND u.parent_id = v_req.id)
    OR (v_req.role = 'PLAYER' AND u.id = v_req.id);

  RETURN jsonb_build_object('users', v_result);
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_get_users(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_get_admin_payment_info(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_user public.app_users%ROWTYPE;
  v_admin public.app_users%ROWTYPE;
  v_upi TEXT;
  v_name TEXT;
  v_qr TEXT;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_user FROM public.app_users WHERE id = v_session.user_id;

  IF v_user.parent_id IS NOT NULL THEN
    SELECT * INTO v_admin FROM public.app_users WHERE id = v_user.parent_id AND role IN ('ADMIN', 'SUPER_ADMIN');
  END IF;
  IF v_admin.id IS NULL THEN
    SELECT * INTO v_admin FROM public.app_users WHERE username = 'admin_bravo' LIMIT 1;
  END IF;

  v_upi := COALESCE(v_admin.upi_id, 'admin.bravo@oksbi');
  v_name := COALESCE(v_admin.payment_account_name, COALESCE(v_admin.username, 'Admin Bravo') || ' Official Agent');
  v_qr := COALESCE(v_admin.upi_qr_code, 'https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=upi://pay?pa=' || v_upi);

  RETURN jsonb_build_object(
    'adminId', v_admin.id,
    'adminUsername', COALESCE(v_admin.username, 'admin_bravo'),
    'upiId', v_upi,
    'upiQrCode', v_qr,
    'paymentAccountName', v_name
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_get_admin_payment_info(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.auth_update_payment_details(
  p_token TEXT,
  p_upi_id TEXT DEFAULT NULL,
  p_upi_qr_code TEXT DEFAULT NULL,
  p_payment_account_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_user public.app_users%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;

  UPDATE public.app_users
  SET
    upi_id = COALESCE(NULLIF(TRIM(p_upi_id), ''), upi_id),
    upi_qr_code = COALESCE(NULLIF(TRIM(p_upi_qr_code), ''), upi_qr_code),
    payment_account_name = COALESCE(NULLIF(TRIM(p_payment_account_name), ''), payment_account_name),
    updated_at = NOW()
  WHERE id = v_session.user_id
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'message', 'Payment details successfully updated',
    'user', public._format_app_user(v_user)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auth_update_payment_details(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. Token Request RPCs (Supabase HTTPS)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.wallet_create_token_request(
  p_token TEXT,
  p_amount BIGINT,
  p_note TEXT DEFAULT NULL,
  p_proof_screenshot TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_req_user public.app_users%ROWTYPE;
  v_approver public.app_users%ROWTYPE;
  v_req public.token_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_req_user FROM public.app_users WHERE id = v_session.user_id;

  IF v_req_user.role = 'OWNER' THEN
    RAISE EXCEPTION 'Owner holds the Treasury and does not request tokens';
  END IF;

  IF v_req_user.role = 'SUPER_ADMIN' THEN
    SELECT * INTO v_approver FROM public.app_users WHERE role = 'OWNER' LIMIT 1;
  ELSE
    SELECT * INTO v_approver FROM public.app_users WHERE id = v_req_user.parent_id;
  END IF;

  IF v_approver.id IS NULL THEN
    RAISE EXCEPTION 'Responsible approver not found';
  END IF;

  INSERT INTO public.token_requests (
    id, requester_id, requester_username, requester_role, approver_id, approver_username, amount, status, note, proof_screenshot
  ) VALUES (
    'req-' || replace(gen_random_uuid()::text, '-', ''),
    v_req_user.id,
    v_req_user.username,
    v_req_user.role,
    v_approver.id,
    v_approver.username,
    p_amount,
    'PENDING',
    p_note,
    p_proof_screenshot
  )
  RETURNING * INTO v_req;

  RETURN jsonb_build_object(
    'message', 'Token request submitted successfully',
    'request', jsonb_build_object(
      'id', v_req.id,
      'requesterId', v_req.requester_id,
      'requesterUsername', v_req.requester_username,
      'requesterRole', v_req.requester_role,
      'approverId', v_req.approver_id,
      'approverUsername', v_req.approver_username,
      'amount', v_req.amount::text,
      'status', v_req.status,
      'note', v_req.note,
      'proofScreenshot', v_req.proof_screenshot,
      'createdAt', v_req.created_at
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.wallet_create_token_request(TEXT, BIGINT, TEXT, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.wallet_list_token_requests(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_user public.app_users%ROWTYPE;
  v_rows JSONB;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_user FROM public.app_users WHERE id = v_session.user_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'requesterId', r.requester_id,
    'requesterUsername', r.requester_username,
    'requesterRole', r.requester_role,
    'approverId', r.approver_id,
    'approverUsername', r.approver_username,
    'amount', r.amount::text,
    'status', r.status,
    'note', r.note,
    'proofScreenshot', r.proof_screenshot,
    'decisionNote', r.decision_note,
    'transactionId', r.transaction_id,
    'createdAt', r.created_at,
    'resolvedAt', r.resolved_at
  ) ORDER BY r.created_at DESC), '[]'::jsonb) INTO v_rows
  FROM public.token_requests r
  WHERE
    v_user.role = 'OWNER'
    OR (v_user.role IN ('SUPER_ADMIN', 'ADMIN') AND (r.approver_id = v_user.id OR r.requester_id = v_user.id))
    OR (v_user.role = 'PLAYER' AND r.requester_id = v_user.id);

  RETURN jsonb_build_object('requests', v_rows);
END;
$$;

GRANT EXECUTE ON FUNCTION public.wallet_list_token_requests(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.wallet_approve_token_request(
  p_token TEXT,
  p_request_id TEXT,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_approver public.app_users%ROWTYPE;
  v_req public.token_requests%ROWTYPE;
  v_src_wallet_id TEXT;
  v_dst_wallet_id TEXT;
  v_tx JSONB;
  v_tx_type TEXT;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_approver FROM public.app_users WHERE id = v_session.user_id;

  IF v_approver.role = 'PLAYER' THEN RAISE EXCEPTION 'Players cannot approve token requests'; END IF;

  SELECT * INTO v_req FROM public.token_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Token request not found'; END IF;
  IF v_req.status <> 'PENDING' THEN RAISE EXCEPTION 'Request already processed'; END IF;
  IF v_req.approver_id <> v_approver.id AND v_approver.role <> 'OWNER' THEN
    RAISE EXCEPTION 'Not authorized to approve this request';
  END IF;

  IF v_approver.role = 'OWNER' THEN
    v_src_wallet_id := 'wallet-system-treasury';
    v_tx_type := 'TREASURY_TO_ROLE';
  ELSE
    SELECT id INTO v_src_wallet_id FROM public.wallets WHERE user_id = v_approver.id;
    v_tx_type := CASE WHEN v_approver.role = 'SUPER_ADMIN' THEN 'ROLE_TO_ROLE' ELSE 'ROLE_TO_PLAYER' END;
  END IF;

  SELECT id INTO v_dst_wallet_id FROM public.wallets WHERE user_id = v_req.requester_id;

  v_tx := public.wallet_execute_transfer(
    v_src_wallet_id,
    v_dst_wallet_id,
    v_req.amount,
    v_tx_type,
    'APPROVE_REQ_' || v_req.id,
    'Token Request #' || v_req.id || ' Approved by ' || v_approver.username,
    jsonb_build_object('requestId', v_req.id, 'decisionNote', p_decision_note)
  );

  UPDATE public.token_requests
  SET status = 'APPROVED', decision_note = p_decision_note, transaction_id = v_tx->>'id', resolved_at = NOW()
  WHERE id = v_req.id;

  RETURN jsonb_build_object('message', 'Token request approved', 'transaction', v_tx);
END;
$$;

GRANT EXECUTE ON FUNCTION public.wallet_approve_token_request(TEXT, TEXT, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.wallet_reject_token_request(
  p_token TEXT,
  p_request_id TEXT,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_session public.app_sessions%ROWTYPE;
  v_approver public.app_users%ROWTYPE;
  v_req public.token_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.app_sessions WHERE token = p_token AND expires_at > NOW();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TOKEN'; END IF;
  SELECT * INTO v_approver FROM public.app_users WHERE id = v_session.user_id;

  IF v_approver.role = 'PLAYER' THEN RAISE EXCEPTION 'Players cannot reject token requests'; END IF;

  SELECT * INTO v_req FROM public.token_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Token request not found'; END IF;
  IF v_req.status <> 'PENDING' THEN RAISE EXCEPTION 'Request already processed'; END IF;
  IF v_req.approver_id <> v_approver.id AND v_approver.role <> 'OWNER' THEN
    RAISE EXCEPTION 'Not authorized to reject this request';
  END IF;

  UPDATE public.token_requests
  SET status = 'REJECTED', decision_note = p_decision_note, resolved_at = NOW()
  WHERE id = v_req.id;

  RETURN jsonb_build_object('message', 'Token request rejected');
END;
$$;

GRANT EXECUTE ON FUNCTION public.wallet_reject_token_request(TEXT, TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Seed Default Hierarchy Users & System Wallets (10B strict supply invariant)
-- -----------------------------------------------------------------------------

INSERT INTO public.app_users (id, username, email, password_hash, role, parent_id, referral_code, upi_id, upi_qr_code, payment_account_name)
VALUES
  ('user-owner-001', 'owner', 'owner@bigdaddy.casino', crypt('Owner@1234', gen_salt('bf', 10)), 'OWNER', NULL, NULL, NULL, NULL, NULL),
  ('user-superadmin-001', 'superadmin_alpha', 'superadmin@bigdaddy.casino', crypt('SuperAdmin@1234', gen_salt('bf', 10)), 'SUPER_ADMIN', 'user-owner-001', NULL, NULL, NULL, NULL),
  ('user-admin-001', 'admin_bravo', 'admin@bigdaddy.casino', crypt('Admin@1234', gen_salt('bf', 10)), 'ADMIN', 'user-superadmin-001', NULL, 'admin.bravo@oksbi', 'https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=upi://pay?pa=admin.bravo@oksbi%26pn=BigDaddy%20Admin%20Bravo%26cu=INR', 'BigDaddy Admin Bravo Official'),
  ('user-player-001', 'player_charlie', 'charlie@gmail.com', crypt('Player@1234', gen_salt('bf', 10)), 'PLAYER', 'user-admin-001', 'BIGDADDY777', NULL, NULL, NULL),
  ('user-player-test', 'testplayer', 'testplayer@bigdaddy.casino', crypt('Test@1234', gen_salt('bf', 10)), 'PLAYER', 'user-admin-001', 'TEST777', NULL, NULL, NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.wallets (id, user_id, wallet_type, game_id, balance, reserved_balance)
VALUES
  ('wallet-system-treasury', NULL, 'TREASURY', NULL, 9981940000, 0),
  ('wallet-system-escrow', NULL, 'ESCROW', NULL, 0, 0),
  ('wallet-pool-aviator', NULL, 'GAME_POOL', 'game-aviator', 2000000, 0),
  ('wallet-pool-roulette', NULL, 'GAME_POOL', 'game-roulette', 2000000, 0),
  ('wallet-pool-teen-patti', NULL, 'GAME_POOL', 'game-teen-patti', 2000000, 0),
  ('wallet-pool-dice', NULL, 'GAME_POOL', 'game-dice', 2000000, 0),
  ('wallet-pool-dragon-tiger', NULL, 'GAME_POOL', 'game-dragon-tiger', 2000000, 0),
  ('wallet-pool-andar-bahar', NULL, 'GAME_POOL', 'game-andar-bahar', 2000000, 0),
  ('wallet-user-user-superadmin-001', 'user-superadmin-001', 'SUPER_ADMIN', NULL, 4000000, 0),
  ('wallet-user-user-admin-001', 'user-admin-001', 'ADMIN', NULL, 940000, 0),
  ('wallet-user-user-player-001', 'user-player-001', 'PLAYER', NULL, 10000, 0),
  ('wallet-user-user-player-test', 'user-player-test', 'PLAYER', NULL, 50000, 0)
ON CONFLICT (id) DO NOTHING;
