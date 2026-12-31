# ZLS MCP — ChatGPT Connection & Setup Guide

## 1. Local Development Setup
```bash
cd zls-mcp-server
cp .env.example .env
# Fill SUPABASE_URL, SUPABASE_ANON_KEY, CONFIRMATION_HMAC_SECRET
npm install
npm run build
npm run dev
```
Health check: `GET http://localhost:8787/health`  
Streamable HTTP MCP endpoint: `POST http://localhost:8787/mcp`

## 2. Local `stdio` Mode (MCP Inspector)
```bash
export ZLS_USER_JWT="<your-supabase-user-access-token>"
npm --prefix zls-mcp-server run start:stdio
```

## 3. Remote HTTPS Deployment for ChatGPT Connector
1. Deploy `zls-mcp-server` to a secure HTTPS host (e.g., Railway, Fly.io, Render, or Cloud Run) with `NODE_ENV=production`, `PUBLIC_BASE_URL=https://mcp.zainussunnaacademy.com`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CONFIRMATION_HMAC_SECRET`, and optional server-side `OPENAI_API_KEY`.
2. In ChatGPT Developer/Connector Settings, register:
   - MCP Endpoint URL: `https://<your-deployed-host>/mcp`
   - OAuth Discovery: `https://<your-deployed-host>/.well-known/oauth-protected-resource`
3. Apply `supabase/migrations/20261231000000_mcp_confirmations_and_tokens.sql` on **staging first**, verify UAT, then promote to production.
4. Set `VITE_ZLS_AI_ENDPOINT=https://<your-deployed-host>` in Vercel to upgrade the Dashboard AI Copilot from **Deterministic Mode** to **Mode A (AI Enabled)**.

## 4. Revoking Access
Call `POST /oauth/revoke` with the user's Bearer token. Normal ZLS web/mobile login remains unaffected.
