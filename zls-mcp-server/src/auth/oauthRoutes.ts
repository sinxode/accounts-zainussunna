import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { ZlsMcpConfig } from '../config.js';
import {
  authenticateSupabaseBearer,
  createUserScopedSupabaseClient,
  extractBearerToken,
} from './supabaseAuth.js';
import { createClient } from '@supabase/supabase-js';

interface AuthCodeRecord {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  accessToken: string;
  refreshToken?: string;
  userId: string;
  expiresAt: number;
  used: boolean;
}

const authCodes = new Map<string, AuthCodeRecord>();
const usedCodeHashes = new Set<string>();
const registeredClients = new Map<string, { clientId: string; redirectUris: string[]; clientName: string }>();

function sealAuthCode(record: AuthCodeRecord, secret: string): string {
  const key = createHash('sha256').update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify({
    c: record.clientId,
    r: record.redirectUri,
    cc: record.codeChallenge,
    cm: record.codeChallengeMethod,
    s: record.scope,
    at: record.accessToken,
    rt: record.refreshToken,
    u: record.userId,
    e: record.expiresAt,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `zlscode_${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function openAuthCode(code: string, secret: string): AuthCodeRecord | null {
  if (!code.startsWith('zlscode_')) return null;
  const parts = code.slice('zlscode_'.length).split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const key = createHash('sha256').update(secret).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const p = JSON.parse(decrypted);
    return {
      code,
      clientId: p.c,
      redirectUri: p.r,
      codeChallenge: p.cc,
      codeChallengeMethod: p.cm,
      scope: p.s,
      accessToken: p.at,
      refreshToken: p.rt,
      userId: p.u,
      expiresAt: p.e,
      used: false,
    };
  } catch {
    return null;
  }
}

function base64UrlSha256(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

function isAllowedRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:') {
      return (
        parsed.hostname === 'chatgpt.com' ||
        parsed.hostname.endsWith('.chatgpt.com') ||
        parsed.hostname === 'openai.com' ||
        parsed.hostname.endsWith('.openai.com') ||
        parsed.hostname === 'accounts.zainussunnaacademy.com' ||
        parsed.hostname.endsWith('.vercel.app')
      );
    }
    if (parsed.protocol === 'http:') {
      return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    }
    return false;
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * OAuth 2.1 Authorization Server Bridge for ChatGPT Remote MCP Connector.
 *
 * Flow:
 * 1. ChatGPT discovers /.well-known/oauth-protected-resource & /.well-known/oauth-authorization-server
 * 2. Optional Dynamic Client Registration via POST /oauth/register
 * 3. User opens GET /oauth/authorize -> signs in with their real ZLS Supabase credentials (per-user identity!)
 * 4. Server authenticates with Supabase Auth, validates PKCE (S256) + redirect URI, issues single-use auth code
 * 5. ChatGPT calls POST /oauth/token with code + code_verifier -> receives user-scoped Supabase access_token
 * 6. Every /mcp call verifies the user's JWT and executes under PostgreSQL RLS + auth.uid()
 * 7. POST /oauth/revoke revokes connector grants without disabling normal ZLS login
 */
export function createOAuthRouter(config: ZlsMcpConfig): Router {
  const router = Router();

  router.get('/.well-known/oauth-protected-resource', (_req, res) => {
    res.json({
      resource: `${config.publicBaseUrl}/mcp`,
      authorization_servers: [config.publicBaseUrl],
      bearer_methods_supported: ['header'],
      scopes_supported: ['zls:read', 'zls:write:students', 'zls:write:financial', 'zls:admin'],
      resource_documentation: `${config.publicBaseUrl}/health`,
    });
  });

  router.get('/.well-known/oauth-authorization-server', (_req, res) => {
    res.json({
      issuer: config.publicBaseUrl,
      authorization_endpoint: `${config.publicBaseUrl}/oauth/authorize`,
      token_endpoint: `${config.publicBaseUrl}/oauth/token`,
      registration_endpoint: `${config.publicBaseUrl}/oauth/register`,
      revocation_endpoint: `${config.publicBaseUrl}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: ['zls:read', 'zls:write:students', 'zls:write:financial', 'zls:admin'],
    });
  });

  // Dynamic Client Registration (RFC 7591) for ChatGPT MCP Connectors
  router.post('/oauth/register', (req, res) => {
    const redirectUris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris.map(String) : [];
    const clientName = String(req.body?.client_name || 'chatgpt-mcp').slice(0, 80);

    if (redirectUris.length === 0 || !redirectUris.every(isAllowedRedirectUri)) {
      res.status(400).json({
        error: 'invalid_redirect_uri',
        error_description: 'Redirect URIs must be valid ChatGPT/OpenAI/ZLS HTTPS URLs or localhost.',
      });
      return;
    }

    const clientId = `zls_client_${randomBytes(12).toString('hex')}`;
    registeredClients.set(clientId, { clientId, redirectUris, clientName });

    res.status(201).json({
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  // Authorization Page (Per-User ZLS Sign-In)
  router.get('/oauth/authorize', (req, res) => {
    const clientId = String(req.query.client_id || '');
    const redirectUri = String(req.query.redirect_uri || '');
    const responseType = String(req.query.response_type || 'code');
    const state = String(req.query.state || '');
    const scope = String(req.query.scope || 'zls:read');
    const codeChallenge = String(req.query.code_challenge || '');
    const codeChallengeMethod = String(req.query.code_challenge_method || 'S256');

    if (responseType !== 'code' || !redirectUri || !isAllowedRedirectUri(redirectUri)) {
      res.status(400).send('Invalid OAuth request: missing or disallowed redirect_uri.');
      return;
    }

    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      res.status(400).send('PKCE with S256 code_challenge is required.');
      return;
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize ZLS MCP</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #EEF0EC; color: #0E1A14; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; padding:16px; }
    .card { background:#fff; border:1px solid #E8EBE5; border-radius:24px; padding:28px; width:100%; max-width:400px; box-shadow:0 10px 28px rgba(0,0,0,0.06); }
    .badge { display:inline-block; background:#DDF3E4; color:#0B3B26; font-weight:600; font-size:12px; padding:4px 10px; border-radius:999px; margin-bottom:12px; }
    h1 { font-size:20px; margin:0 0 6px; }
    p { font-size:13px; color:#6B776F; margin:0 0 20px; line-height:1.45; }
    label { display:block; font-size:12px; font-weight:600; margin-bottom:6px; color:#2E3B34; }
    input[type=email], input[type=password] { width:100%; box-sizing:border-box; padding:12px 14px; border-radius:12px; border:1px solid #D6DAD3; background:#F5F6F3; font-size:14px; margin-bottom:14px; outline:none; }
    input:focus { border-color:#2A8A5E; box-shadow:0 0 0 3px #DDF3E4; }
    button { width:100%; padding:12px; border-radius:999px; border:none; background:#1A6B49; color:#fff; font-size:14px; font-weight:600; cursor:pointer; }
    button:hover { background:#12543A; }
    .note { margin-top:14px; font-size:11px; color:#6B776F; text-align:center; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Zainussunna Ledger System</span>
    <h1>Authorize ChatGPT MCP</h1>
    <p>Sign in with your own ZLS account. Access is strictly scoped to your ZLS role and Row-Level Security policies.</p>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="scope" value="${escapeHtml(scope)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <label for="email">ZLS Email</label>
      <input id="email" name="email" type="email" required autocomplete="username" placeholder="you@zainussunnaacademy.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="••••••••" />
      <button type="submit">Sign In &amp; Authorize</button>
    </form>
    <div class="note">Financial writes always require explicit confirmation. You can revoke access anytime via /oauth/revoke.</div>
  </div>
</body>
</html>`);
  });

  // Authorization Form Submission -> Supabase Sign-In -> Single-Use Auth Code
  router.post('/oauth/authorize', async (req, res) => {
    const clientId = String(req.body?.client_id || '');
    const redirectUri = String(req.body?.redirect_uri || '');
    const state = String(req.body?.state || '');
    const scope = String(req.body?.scope || 'zls:read');
    const codeChallenge = String(req.body?.code_challenge || '');
    const codeChallengeMethod = String(req.body?.code_challenge_method || 'S256');
    const email = String(req.body?.email || '').trim();
    const password = String(req.body?.password || '');

    if (!redirectUri || !isAllowedRedirectUri(redirectUri) || !codeChallenge || codeChallengeMethod !== 'S256') {
      res.status(400).send('Invalid OAuth authorization parameters.');
      return;
    }

    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      res.status(500).send('Supabase environment is not configured on this MCP server.');
      return;
    }

    try {
      const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data?.session?.access_token || !data?.user?.id) {
        res.status(401).send('Authentication failed. Please go back and check your ZLS credentials.');
        return;
      }

      const rawRecord: AuthCodeRecord = {
        code: '',
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        userId: data.user.id,
        expiresAt: Date.now() + 120_000, // 2-minute TTL
        used: false,
      };
      const code = sealAuthCode(rawRecord, config.confirmationHmacSecret);
      rawRecord.code = code;
      authCodes.set(code, rawRecord);

      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      if (state) target.searchParams.set('state', state);
      res.redirect(302, target.toString());
    } catch {
      res.status(500).send('Authorization error. Please try again.');
    }
  });

  // Token Exchange Endpoint (PKCE S256 verification + refresh_token support)
  router.post('/oauth/token', async (req, res) => {
    const grantType = String(req.body?.grant_type || '');

    if (grantType === 'authorization_code') {
      const code = String(req.body?.code || '');
      const codeVerifier = String(req.body?.code_verifier || '');
      const redirectUri = String(req.body?.redirect_uri || '');

      const codeHash = createHash('sha256').update(code).digest('hex');
      if (usedCodeHashes.has(codeHash)) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code already used.' });
        return;
      }

      const record = authCodes.get(code) || openAuthCode(code, config.confirmationHmacSecret);
      if (!record || record.used || record.expiresAt < Date.now()) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code invalid or expired.' });
        return;
      }
      if (redirectUri && record.redirectUri !== redirectUri) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Redirect URI mismatch.' });
        return;
      }
      const computed = base64UrlSha256(codeVerifier);
      if (computed !== record.codeChallenge) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE code_verifier mismatch.' });
        return;
      }

      record.used = true;
      usedCodeHashes.add(codeHash);
      authCodes.set(code, record);

      res.json({
        access_token: record.accessToken,
        refresh_token: record.refreshToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: record.scope,
      });
      return;
    }

    if (grantType === 'refresh_token') {
      const refreshToken = String(req.body?.refresh_token || '');
      if (!refreshToken || !config.supabaseUrl || !config.supabaseAnonKey) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Missing refresh_token.' });
        return;
      }
      const supabase = createUserScopedSupabaseClient(config, '');
      const { data, error } = await supabase.auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data?.session?.access_token) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'Refresh token invalid or expired.' });
        return;
      }
      res.json({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        token_type: 'Bearer',
        expires_in: data.session.expires_in ?? 3600,
      });
      return;
    }

    res.status(400).json({ error: 'unsupported_grant_type' });
  });

  // Independent Grant Revocation (does NOT disable normal ZLS login)
  router.post('/oauth/revoke', async (req, res) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        res.status(401).json({ error: 'unauthorized', message: 'Bearer token required to revoke grant' });
        return;
      }
      const { user, client } = await authenticateSupabaseBearer(config, token);
      await client
        .from('mcp_connector_grants')
        .update({ revoked_at: new Date().toISOString() })
        .eq('user_id', user.userId)
        .is('revoked_at', null);

      res.json({
        revoked: true,
        userId: user.userId,
        note: 'ChatGPT MCP connector grants revoked. Normal ZLS login remains unaffected.',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Revocation failed';
      res.status(400).json({ error: 'revocation_failed', message });
    }
  });

  return router;
}
