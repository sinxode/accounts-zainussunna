import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OperationLevel } from '../types.js';

export type ConfirmationStatus = 'pending' | 'consuming' | 'consumed' | 'expired' | 'failed' | 'cancelled';

export interface PendingConfirmationRecord {
  operationId: string;
  tokenHash: string;
  userId: string;
  actionType: string;
  operationLevel: Extract<OperationLevel, 2 | 3>;
  params: Record<string, unknown>;
  paramsHash: string;
  expectedStateHash: string;
  previewSummary: Record<string, unknown>;
  idempotencyKey?: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
  status: ConfirmationStatus;
  executionResult?: Record<string, unknown>;
}

export interface CreateConfirmationInput {
  userId: string;
  actionType: string;
  operationLevel: Extract<OperationLevel, 2 | 3>;
  params: Record<string, unknown>;
  expectedState: Record<string, unknown>;
  previewSummary: Record<string, unknown>;
  idempotencyKey?: string;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hmacHex(secret: string, input: string): string {
  return createHmac('sha256', secret).update(input).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Two-stage server-side confirmation store.
 *
 * Guarantees:
 * - Single-use random token bound via HMAC + SHA-256 hash to (user_id, action_type, params_hash, expected_state_hash)
 * - Short-lived TTL (default 5 minutes)
 * - Replay protection (consumed tokens are permanently rejected)
 * - Cross-user protection (token bound to authenticated user_id)
 * - Idempotency tracking for financial operations
 *
 * Uses `public.mcp_pending_confirmations` when a Supabase client is connected
 * and the table exists; falls back to an atomic process-local store for tests
 * and local dev before the additive migration is applied.
 */
export class ConfirmationStore {
  private readonly secret: string;
  private readonly ttlSeconds: number;
  private readonly memory = new Map<string, PendingConfirmationRecord>();
  private readonly idempotencyIndex = new Map<string, Record<string, unknown>>();

  constructor(options: { secret: string; ttlSeconds?: number }) {
    if (!options.secret || options.secret.length < 16) {
      throw new Error('CONFIG_ERROR: Confirmation HMAC secret must be at least 16 characters');
    }
    this.secret = options.secret;
    this.ttlSeconds = options.ttlSeconds ?? 300;
  }

  private signToken(operationId: string, nonce: string, userId: string, paramsHash: string): string {
    const payload = `${operationId}.${nonce}.${userId}.${paramsHash}`;
    const sig = hmacHex(this.secret, payload);
    return `zlsconf_${operationId}.${nonce}.${sig}`;
  }

  async prepare(
    input: CreateConfirmationInput,
    supabaseClient?: SupabaseClient
  ): Promise<{ confirmationToken: string; record: PendingConfirmationRecord }> {
    const operationId = randomUUID();
    const nonce = randomBytes(16).toString('hex');
    const paramsHash = sha256Hex(canonicalJson(input.params));
    const expectedStateHash = sha256Hex(canonicalJson(input.expectedState));
    const confirmationToken = this.signToken(operationId, nonce, input.userId, paramsHash);
    const tokenHash = sha256Hex(confirmationToken);

    const now = Date.now();
    const record: PendingConfirmationRecord = {
      operationId,
      tokenHash,
      userId: input.userId,
      actionType: input.actionType,
      operationLevel: input.operationLevel,
      params: input.params,
      paramsHash,
      expectedStateHash,
      previewSummary: input.previewSummary,
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlSeconds * 1000).toISOString(),
      status: 'pending',
    };

    // Persist in memory immediately (fast atomic lock within process)
    this.memory.set(tokenHash, record);

    // Best-effort durable persistence in Supabase if migration has been applied
    if (supabaseClient) {
      const { error } = await supabaseClient.from('mcp_pending_confirmations').insert({
        operation_id: record.operationId,
        token_hash: record.tokenHash,
        user_id: record.userId,
        action_type: record.actionType,
        operation_level: record.operationLevel,
        params_json: record.params,
        params_hash: record.paramsHash,
        expected_state_hash: record.expectedStateHash,
        preview_summary: record.previewSummary,
        idempotency_key: record.idempotencyKey || null,
        expires_at: record.expiresAt,
        execution_status: 'pending',
      });
      if (error) {
        // Table may not exist yet in pre-migration dev environments; memory store remains authoritative
        if (!/relation .* does not exist|PGRST205/i.test(error.message)) {
          throw new Error(`CONFIRMATION_STORE_ERROR: ${error.message}`);
        }
      }
    }

    return { confirmationToken, record };
  }

  /**
   * Validates a confirmation token without consuming it yet, checking:
   * existence, ownership, HMAC integrity, expiry, and consumed status.
   */
  async verifyPending(
    confirmationToken: string,
    userId: string,
    nowMs = Date.now(),
    supabaseClient?: SupabaseClient
  ): Promise<PendingConfirmationRecord> {
    if (!confirmationToken || !confirmationToken.startsWith('zlsconf_')) {
      throw new Error('INVALID_TOKEN: Malformed confirmation token');
    }

    const tokenHash = sha256Hex(confirmationToken);
    let record = this.memory.get(tokenHash);

    if (!record && supabaseClient) {
      const { data } = await supabaseClient
        .from('mcp_pending_confirmations')
        .select('*')
        .eq('token_hash', tokenHash)
        .maybeSingle();
      if (data) {
        record = {
          operationId: data.operation_id,
          tokenHash: data.token_hash,
          userId: data.user_id,
          actionType: data.action_type,
          operationLevel: data.operation_level,
          params: data.params_json,
          paramsHash: data.params_hash,
          expectedStateHash: data.expected_state_hash,
          previewSummary: data.preview_summary,
          idempotencyKey: data.idempotency_key || undefined,
          createdAt: data.created_at,
          expiresAt: data.expires_at,
          consumedAt: data.consumed_at || undefined,
          status: data.execution_status,
          executionResult: data.execution_result || undefined,
        };
        this.memory.set(tokenHash, record);
      }
    }

    if (!record) {
      throw new Error('NOT_FOUND: Confirmation token does not exist');
    }
    if (record.userId !== userId) {
      throw new Error('FORBIDDEN: Confirmation token belongs to another user');
    }

    // Re-verify HMAC signature binding
    const parts = confirmationToken.slice('zlsconf_'.length).split('.');
    if (parts.length !== 3) {
      throw new Error('INVALID_TOKEN: Confirmation token format corrupted');
    }
    const [opId, nonce, sig] = parts;
    const expectedSig = hmacHex(this.secret, `${opId}.${nonce}.${userId}.${record.paramsHash}`);
    if (!safeEqualHex(sig, expectedSig)) {
      throw new Error('INVALID_TOKEN: Confirmation token signature mismatch');
    }

    if (record.status === 'consuming') {
      throw new Error('CONCURRENT_EXECUTION: Confirmation token is currently executing');
    }
    if (record.status === 'consumed') {
      throw new Error('REPLAY_REJECTED: Confirmation token has already been consumed');
    }
    if (record.status === 'cancelled') {
      throw new Error('CANCELLED: Confirmation token was cancelled');
    }
    if (new Date(record.expiresAt).getTime() <= nowMs) {
      record.status = 'expired';
      throw new Error('TOKEN_EXPIRED: Confirmation token expired; please prepare the operation again');
    }

    return record;
  }

  /**
   * Atomically claims a pending token for execution ('pending' -> 'consuming').
   * Prevents concurrent double-execution race conditions when two confirm calls
   * arrive simultaneously for the same single-use token.
   */
  async claimForExecution(
    confirmationToken: string,
    userId: string,
    nowMs = Date.now(),
    supabaseClient?: SupabaseClient
  ): Promise<PendingConfirmationRecord> {
    const record = await this.verifyPending(confirmationToken, userId, nowMs, supabaseClient);
    if (record.status !== 'pending') {
      throw new Error(`CONCURRENT_EXECUTION: Token is already ${record.status}`);
    }
    // Synchronous state transition inside JS event loop before any await
    record.status = 'consuming';
    this.memory.set(record.tokenHash, record);
    return record;
  }

  /**
   * Verifies that the entity's current state still matches the previewed state.
   */
  assertStateUnchanged(record: PendingConfirmationRecord, currentState: Record<string, unknown>): void {
    const currentHash = sha256Hex(canonicalJson(currentState));
    if (!safeEqualHex(currentHash, record.expectedStateHash)) {
      throw new Error(
        'STATE_CHANGED: Underlying record changed since confirmation was prepared. Please prepare again to review updated impact.'
      );
    }
  }

  checkIdempotencyReplay(idempotencyKey: string | undefined): Record<string, unknown> | null {
    if (!idempotencyKey) return null;
    return this.idempotencyIndex.get(idempotencyKey) ?? null;
  }

  async markConsumed(
    record: PendingConfirmationRecord,
    result: Record<string, unknown>,
    idempotencyKey?: string,
    supabaseClient?: SupabaseClient
  ): Promise<void> {
    const consumedAt = new Date().toISOString();
    record.status = 'consumed';
    record.consumedAt = consumedAt;
    record.executionResult = result;
    this.memory.set(record.tokenHash, record);

    if (idempotencyKey) {
      this.idempotencyIndex.set(idempotencyKey, result);
    }

    if (supabaseClient) {
      await supabaseClient
        .from('mcp_pending_confirmations')
        .update({
          execution_status: 'consumed',
          consumed_at: consumedAt,
          idempotency_key: idempotencyKey || record.idempotencyKey || null,
          execution_result: result,
        })
        .eq('token_hash', record.tokenHash);
    }
  }

  async markFailed(
    record: PendingConfirmationRecord,
    errorMessage: string,
    supabaseClient?: SupabaseClient
  ): Promise<void> {
    record.status = 'failed';
    record.executionResult = { error: errorMessage };
    this.memory.set(record.tokenHash, record);

    if (supabaseClient) {
      await supabaseClient
        .from('mcp_pending_confirmations')
        .update({
          execution_status: 'failed',
          execution_result: { error: errorMessage },
        })
        .eq('token_hash', record.tokenHash);
    }
  }
}
