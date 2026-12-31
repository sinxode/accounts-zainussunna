-- ==============================================================================
-- ZLS MCP FOUNDATION MIGRATION (Additive / Non-destructive)
-- Version: 20261231000000_mcp_confirmations_and_tokens.sql
-- Purpose:
--   1. Persistent server-side confirmation store for two-stage MCP writes
--      (Level 2 & Level 3 operations) with replay protection & state checks.
--   2. Scoped OAuth/Connector grants so ChatGPT MCP access can be revoked
--      independently without disabling normal ZLS login.
--   3. Strict RLS: users can only inspect/consume their own records.
-- NOTE: Do NOT apply directly to production without staging UAT verification.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.mcp_pending_confirmations (
  operation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  operation_level SMALLINT NOT NULL CHECK (operation_level IN (2, 3)),
  params_json JSONB NOT NULL,
  params_hash TEXT NOT NULL,
  expected_state_hash TEXT NOT NULL,
  preview_summary JSONB NOT NULL,
  idempotency_key UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  execution_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (execution_status IN ('pending', 'consumed', 'expired', 'failed', 'cancelled')),
  execution_result JSONB
);

CREATE INDEX IF NOT EXISTS idx_mcp_conf_user_status
  ON public.mcp_pending_confirmations (user_id, execution_status, expires_at);

CREATE INDEX IF NOT EXISTS idx_mcp_conf_idempotency
  ON public.mcp_pending_confirmations (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.mcp_pending_confirmations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own MCP confirmations" ON public.mcp_pending_confirmations;
CREATE POLICY "Users read own MCP confirmations" ON public.mcp_pending_confirmations
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users create own MCP confirmations" ON public.mcp_pending_confirmations;
CREATE POLICY "Users create own MCP confirmations" ON public.mcp_pending_confirmations
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users update own pending MCP confirmations" ON public.mcp_pending_confirmations;
CREATE POLICY "Users update own pending MCP confirmations" ON public.mcp_pending_confirmations
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Independent connector grants so ChatGPT access can be revoked without disabling ZLS login
CREATE TABLE IF NOT EXISTS public.mcp_connector_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  client_name TEXT NOT NULL DEFAULT 'chatgpt-mcp',
  token_jti_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['read'],
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_mcp_grants_user_active
  ON public.mcp_connector_grants (user_id, revoked_at)
  WHERE revoked_at IS NULL;

ALTER TABLE public.mcp_connector_grants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own MCP connector grants" ON public.mcp_connector_grants;
CREATE POLICY "Users manage own MCP connector grants" ON public.mcp_connector_grants
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
