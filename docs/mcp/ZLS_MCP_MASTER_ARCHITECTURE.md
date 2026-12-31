# ZLS AI Operations MCP Server — Master Architecture

**Status:** M1–M7 Implemented & Verified Locally (Not Deployed to Production)  
**Timezone Standard:** `Asia/Kolkata` (`+05:30`)  
**Currency Precision:** Integer Paise internally (`toPaise` / `fromPaise`), formatted `en-IN` INR.

## 1. Architecture Overview

```text
ChatGPT (Remote HTTPS)           ZLS Dashboard AI Copilot (Slide-Over Drawer)
         │                                     │
         ▼                                     ▼
  OAuth 2.1 / Bearer JWT          Supabase User Session JWT
         │                                     │
         └──────────────►  ZLS MCP Server  ◄───┘
                     (@modelcontextprotocol/sdk)
                     Streamable HTTP (/mcp) + stdio
                                │
                 Shared ZLS Operations Layer
               (zls-mcp-server/src/services/zlsOperations.ts)
                                │
         Validation · RBAC · 2-Stage Confirmations · Audit Log
                                │
              Request-Scoped Supabase Client (User JWT)
                                │
                PostgreSQL RLS + auth.uid() + RPCs
```

## 2. Key Architectural Decisions (Co-designed with ChatGPT)
1. **No separate `backend/` needed:** Supabase PostgreSQL already hosts hardened `SECURITY DEFINER` RPCs (`rpc_post_transaction`, `rpc_reverse_transaction`, `rpc_post_internal_transfer`, `rpc_repay_internal_loan`, `rpc_record_borrower_recovery`, `admin_set_user_role`).
2. **Zero Shared Service Account:** Every request constructs a per-user Supabase client using the caller's Bearer JWT so PostgreSQL RLS enforces `super_admin`, `admin`, `faculty`, and `parent` isolation natively.
3. **Two-Stage Confirmation Model:** Typed `zls_prepare_*` tools (Stage 1) issue a single-use HMAC-bound confirmation token (5-minute TTL) stored with `(user_id, action_type, params_hash, expected_state_hash)`. Generic `zls_confirm_operation` (Stage 2) verifies integrity, ownership, expiry, unchanged entity state, and idempotency key before invoking the authoritative RPC.
4. **Smart Phonetic Disambiguation:** Handles South Indian/Islamic name variants (`Muhammed`/`Muhammad`, `Fathima`/`Fatima`, `Abdul`/`Abd`). Fuzzy matches are strictly discovery-only; writes require an exact student UUID.
5. **Financial Integrity Intelligence:** `zls_explain_balance_change` and `zls_get_reconciliation_exceptions` provide evidence-backed diagnostics without fabricating opening balances or auto-modifying records.
6. **Dashboard AI Copilot (Dual Mode):**
   - **Mode A (AI Enabled):** Server-side `POST /api/ai/chat` with `OPENAI_API_KEY` strictly on server (never in Vite frontend).
   - **Mode B (Deterministic Commands):** Honestly labeled live quick-actions (`Today's summary`, `Overdrawn`, `Reconciliation`, `Monthly compare`, `Recent transactions`, `Loans`) + exact student lookup.
   - **1-Tap Safe Handoff:** Opens existing validated `DepositDrawer`, `WithdrawalDrawer`, or `InternalTransferDrawer` — never posts silently.

## 3. Repository Additions
- `zls-mcp-server/` — Standalone TypeScript MCP server (Streamable HTTP + `stdio`)
- `supabase/migrations/20261231000000_mcp_confirmations_and_tokens.sql` — Additive migration (NOT applied to prod)
- `frontend/src/components/ai/ZlsAiCopilotDrawer.tsx` + `.module.scss`
- Compact `Ask AI` pill button in `frontend/src/pages/Dashboard.tsx` Hero card
