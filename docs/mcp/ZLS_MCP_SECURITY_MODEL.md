# ZLS MCP Security Model

1. **Per-User Identity:** No shared service-role key is ever used for normal MCP operations. Requests require `Authorization: Bearer <supabase_user_jwt>` and run under PostgreSQL RLS + `auth.uid()`.
2. **Independent Revocation:** `POST /oauth/revoke` revokes `mcp_connector_grants` rows for the caller without disabling standard ZLS web/mobile login.
3. **Two-Stage Confirmation Replay Protection:**
   - Stage 1 generates `zlsconf_<opId>.<nonce>.<hmac>`.
   - Token is bound to `(userId, actionType, paramsHash, expectedStateHash)` with 5-minute TTL.
   - Stage 2 rejects cross-user, tampered, expired, replayed, and state-changed tokens.
4. **Prompt Injection Defense:** Database-sourced strings (student names, purposes, notes) are stripped of control characters, length-bounded, and accompanied by `PROMPT_INJECTION_NOTICE`.
5. **Secret Redaction:** `redactSensitive` strips passwords, tokens, JWTs, API keys, OTPs, and hashes from structured logs.
6. **Frontend Secret Isolation:** `OPENAI_API_KEY` lives strictly inside `zls-mcp-server/.env` and is NEVER placed in `frontend/.env` or Vite bundles.
