import express from 'express';
import cors from 'cors';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { authenticateSupabaseBearer, extractBearerToken } from './auth/supabaseAuth.js';
import { createOAuthRouter } from './auth/oauthRoutes.js';
import { ConfirmationStore } from './confirmations/confirmationStore.js';
import { createZlsMcpServer } from './server/createMcpServer.js';
import { createCorrelationId } from './audit/auditLogger.js';
import { ZlsOperationsService } from './services/zlsOperations.js';

const config = loadConfig();
const confirmations = new ConfirmationStore({
  secret: config.confirmationHmacSecret,
  ttlSeconds: config.confirmationTtlSeconds,
});

// Simple per-IP in-memory sliding window rate limiter
const hits = new Map<string, number[]>();
function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const list = (hits.get(ip) || []).filter((ts) => now - ts < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > config.rateLimitPerMinute;
}

async function startStdio() {
  process.env.MCP_TRANSPORT = 'stdio';
  const token = process.env.ZLS_USER_JWT;
  if (!token) {
    console.error('ZLS_USER_JWT environment variable is required for stdio mode.');
    process.exit(1);
  }
  const { user, client } = await authenticateSupabaseBearer(config, token);
  const server = createZlsMcpServer({ config, user, supabaseClient: client, confirmations });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export function buildHttpApp() {
  const a = express();
  a.use(express.json({ limit: '1mb' }));
  a.use(express.urlencoded({ extended: false }));
  a.use(
    cors({
      origin: (origin, cb) => {
        if (
          !origin ||
          origin === config.publicBaseUrl ||
          origin.endsWith('.vercel.app') && origin.includes('zls-mcp-server') ||
          config.allowedOrigins.includes(origin) ||
          config.nodeEnv !== 'production'
        ) {
          cb(null, true);
          return;
        }
        cb(new Error('CORS origin not allowed'));
      },
      credentials: true,
    })
  );

  // Health endpoint (public, zero secrets)
  a.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'zls-ai-operations-mcp',
      version: '1.0.0',
      transport: 'streamable-http',
      timezone: config.timezone,
      aiModeAEnabled: Boolean(config.openAiApiKey),
      oauthEnabled: true,
      timestamp: new Date().toISOString(),
    });
  });

  // OAuth 2.1 Discovery, DCR, Authorization Code + PKCE (S256), Token Exchange, Revocation
  a.use(createOAuthRouter(config));

  // Authenticated Streamable HTTP MCP Endpoint
  a.post('/mcp', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (isRateLimited(ip)) {
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many requests' });
      return;
    }

    const correlationId = (req.headers['x-correlation-id'] as string) || createCorrelationId();
    res.setHeader('x-correlation-id', correlationId);

    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({
        error: 'UNAUTHENTICATED',
        message: 'Authorization: Bearer <supabase_user_jwt> is required',
        correlationId,
      });
      return;
    }

    try {
      const { user, client } = await authenticateSupabaseBearer(config, token, correlationId);
      const server = createZlsMcpServer({ config, user, supabaseClient: client, confirmations });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'MCP request failed';
      const status = message.startsWith('UNAUTHENTICATED') ? 401 : message.startsWith('FORBIDDEN') ? 403 : 500;
      if (!res.headersSent) {
        res.status(status).json({ error: message.split(':')[0] || 'ERROR', message, correlationId });
      }
    }
  });

  // Dashboard AI Mode A endpoint (server-side LLM key only — NEVER expose OPENAI_API_KEY in frontend)
  a.post('/api/ai/chat', async (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Bearer token required' });
      return;
    }

    try {
      const { user, client } = await authenticateSupabaseBearer(config, token);
      if (!config.openAiApiKey) {
        res.json({
          mode: 'deterministic',
          aiAvailable: false,
          message:
            'Conversational LLM is not configured on this server (OPENAI_API_KEY unset). Please use deterministic ZLS commands & quick actions.',
        });
        return;
      }

      const ops = new ZlsOperationsService({
        client,
        user,
        confirmations,
        timezone: config.timezone,
        maxPageSize: config.maxPageSize,
      });

      const userMessage = String(req.body?.message || '').trim().slice(0, 1000);
      const contextSummary = await ops.getDashboardSummary();

      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openAiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openAiModel,
          messages: [
            {
              role: 'system',
              content:
                'You are ZLS AI Copilot for the Zainussunna Ledger System. Answer concisely and accurately using ONLY verified figures provided. Never invent balances or silently post financial transactions. Role: ' +
                user.role +
                '. Live summary JSON: ' +
                JSON.stringify(contextSummary),
            },
            { role: roleText(req.body?.role), content: userMessage },
          ],
          max_tokens: 450,
          temperature: 0.2,
        }),
      });

      if (!response.ok) {
        throw new Error(`LLM_ERROR: Provider returned HTTP ${response.status}`);
      }

      const json = (await response.json()) as any;
      const reply = json?.choices?.[0]?.message?.content || 'No response generated.';
      res.json({ mode: 'ai', aiAvailable: true, reply, contextSummary });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI request failed';
      res.status(500).json({ error: 'AI_ERROR', message });
    }
  });

  return a;
}

function roleText(_r: unknown): 'user' {
  return 'user';
}

export const app = buildHttpApp();

if (process.argv.includes('--stdio')) {
  startStdio().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else if (!process.env.VERCEL && !process.env.VITEST) {
  app.listen(config.port, () => {
    console.log(
      `ZLS AI Operations MCP Server listening on ${config.publicBaseUrl} (endpoint: /mcp, health: /health, modeA: ${
        config.openAiApiKey ? 'enabled' : 'deterministic-fallback'
      })`
    );
  });
}
