import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ZlsMcpConfig } from '../config.js';
import { createCorrelationId } from '../audit/auditLogger.js';
import { normalizeRole } from '../permissions/rbac.js';
import { AnyZlsRole, AuthenticatedZlsUser } from '../types.js';

/**
 * Creates a request-scoped Supabase client strictly bound to the caller's JWT.
 * PostgreSQL Row-Level Security (RLS) and `auth.uid()` enforce every role and
 * parent-child boundary natively inside the database.
 *
 * SECURITY RULE: Never use the Supabase service-role key for normal MCP operations.
 */
export function createUserScopedSupabaseClient(
  config: ZlsMcpConfig,
  accessToken: string
): SupabaseClient {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error('CONFIG_ERROR: SUPABASE_URL and SUPABASE_ANON_KEY must be configured');
  }
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

/**
 * Verifies the caller's Supabase access token and resolves their authoritative
 * ZLS profile & canonical role from `public.profiles`.
 */
export async function authenticateSupabaseBearer(
  config: ZlsMcpConfig,
  accessToken: string,
  correlationId = createCorrelationId()
): Promise<{ user: AuthenticatedZlsUser; client: SupabaseClient }> {
  const client = createUserScopedSupabaseClient(config, accessToken);

  const { data: userData, error: userErr } = await client.auth.getUser(accessToken);
  if (userErr || !userData?.user) {
    throw new Error('UNAUTHENTICATED: Invalid or expired access token');
  }

  const userId = userData.user.id;
  const { data: profile, error: profileErr } = await client
    .from('profiles')
    .select('id, full_name, role, is_active')
    .eq('id', userId)
    .single();

  if (profileErr || !profile) {
    throw new Error('UNAUTHENTICATED: ZLS user profile not found');
  }

  if (profile.is_active === false) {
    throw new Error('FORBIDDEN: ZLS user account is deactivated');
  }

  const rawRole = (profile.role || 'parent') as AnyZlsRole;

  return {
    client,
    user: {
      userId,
      email: userData.user.email,
      fullName: profile.full_name || userData.user.email || 'ZLS User',
      rawRole,
      role: normalizeRole(rawRole),
      isActive: true,
      accessToken,
      correlationId,
    },
  };
}
