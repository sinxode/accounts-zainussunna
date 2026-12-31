import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { app } from '../src/index.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('OAuth 2.1 Discovery, DCR, Authorization & MCP Security', () => {
  it('GET /health returns healthy status with oauthEnabled: true', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe('ok');
    expect(body.oauthEnabled).toBe(true);
    expect(body.transport).toBe('streamable-http');
  });

  it('exposes accurate OAuth 2.1 protected resource & authorization server metadata', async () => {
    const pr = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
    expect(pr.status).toBe(200);
    const prJson = (await pr.json()) as any;
    expect(prJson.resource).toMatch(/\/mcp$/);

    const as = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    expect(as.status).toBe(200);
    const asJson = (await as.json()) as any;
    expect(asJson.authorization_endpoint).toMatch(/\/oauth\/authorize$/);
    expect(asJson.token_endpoint).toMatch(/\/oauth\/token$/);
    expect(asJson.registration_endpoint).toMatch(/\/oauth\/register$/);
    expect(asJson.code_challenge_methods_supported).toContain('S256');
  });

  it('registers ChatGPT redirect URIs via DCR and rejects untrusted redirect URIs', async () => {
    const good = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ChatGPT Test',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      }),
    });
    expect(good.status).toBe(201);
    const goodJson = (await good.json()) as any;
    expect(goodJson.client_id).toMatch(/^zls_client_/);

    const bad = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Evil Client',
        redirect_uris: ['https://evil.example.com/steal'],
      }),
    });
    expect(bad.status).toBe(400);
  });

  it('renders ZLS sign-in page on valid PKCE /oauth/authorize request and rejects missing PKCE', async () => {
    const noPkce = await fetch(`${baseUrl}/oauth/authorize?redirect_uri=https://chatgpt.com/cb`);
    expect(noPkce.status).toBe(400);

    const ok = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=test&redirect_uri=https://chatgpt.com/cb&code_challenge=abc123&code_challenge_method=S256`
    );
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain('Authorize ChatGPT MCP');
  });

  it('rejects unauthenticated POST /mcp and POST /api/ai/chat with 401', async () => {
    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(401);

    const ai = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hi' }),
    });
    expect(ai.status).toBe(401);
  });
});
