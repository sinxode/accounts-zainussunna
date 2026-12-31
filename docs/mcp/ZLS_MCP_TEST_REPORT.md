# ZLS MCP & Dashboard AI — Test & Verification Report

**Date:** 2026-12-31  
**Environment:** Local build & isolated unit tests (zero production writes)

## Automated Test Results (`zls-mcp-server`)
- `npm --prefix zls-mcp-server run build` (`tsc -p tsconfig.json`): **PASS (0 errors)**
- `npm --prefix zls-mcp-server test` (`vitest run`): **PASS — 15/15 tests passed (115ms)**
  - Paise-exact arithmetic (`0.10 + 0.20 === 30 paise`), signed INR formatting, 2-decimal validation
  - `Asia/Kolkata` day & leap-year month bounds
  - Phonetic & normalized student search (`Muhammed`→`Muhammad`, `Fathima`→`Fatima`, exact enrolment match)
  - RBAC matrix (legacy role mapping, Parent read-only isolation, Faculty write denial, Admin role-change denial, Super Admin full access)
  - Two-stage ConfirmationStore (prepare/verify/consume, replay rejection, idempotency replay, cross-user rejection, state-change rejection, signature tampering, TTL expiry)
  - Secret redaction & prompt-injection control-char stripping

## Honest Status Disclosure
- **Production DB/Schema:** Untouched. Migration `20261231000000_mcp_confirmations_and_tokens.sql` is created locally only.
- **Remote ChatGPT Connector URL:** Not yet deployed to a public HTTPS host — ready for deployment using `docs/mcp/ZLS_MCP_CHATGPT_SETUP.md`.
- **Dashboard AI Copilot:** Integrated and builds cleanly; runs in **Deterministic Mode** until `VITE_ZLS_AI_ENDPOINT` + server-side `OPENAI_API_KEY` are configured.
