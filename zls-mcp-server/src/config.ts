import dotenv from 'dotenv';

dotenv.config();

export interface ZlsMcpConfig {
  port: number;
  nodeEnv: string;
  publicBaseUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  confirmationHmacSecret: string;
  confirmationTtlSeconds: number;
  timezone: string;
  allowedOrigins: string[];
  rateLimitPerMinute: number;
  maxPageSize: number;
  openAiApiKey?: string;
  openAiModel: string;
}

export function loadConfig(): ZlsMcpConfig {
  const confirmationHmacSecret =
    process.env.CONFIRMATION_HMAC_SECRET || 'dev-only-ephemeral-secret-change-in-production-32b';

  return {
    port: Number(process.env.PORT || 8787),
    nodeEnv: process.env.NODE_ENV || 'development',
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || 'http://localhost:8787').replace(/\/$/, ''),
    supabaseUrl: (process.env.SUPABASE_URL || '').replace(/\/$/, ''),
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    confirmationHmacSecret,
    confirmationTtlSeconds: Math.max(60, Number(process.env.CONFIRMATION_TTL_SECONDS || 300)),
    timezone: process.env.ZLS_TIMEZONE || 'Asia/Kolkata',
    allowedOrigins: (
      process.env.ALLOWED_ORIGINS ||
      'https://chatgpt.com,https://accounts.zainussunnaacademy.com,http://localhost:5173'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    rateLimitPerMinute: Math.max(10, Number(process.env.RATE_LIMIT_PER_MINUTE || 120)),
    maxPageSize: Math.min(200, Math.max(10, Number(process.env.MAX_PAGE_SIZE || 100))),
    openAiApiKey: process.env.OPENAI_API_KEY || undefined,
    openAiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  };
}
