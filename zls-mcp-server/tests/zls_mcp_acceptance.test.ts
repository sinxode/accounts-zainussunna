import { describe, it, expect } from 'vitest';
import { ConfirmationStore } from '../src/confirmations/confirmationStore.js';
import { TOOL_PERMISSION_REGISTRY, assertToolPermission } from '../src/permissions/rbac.js';
import { ZlsOperationsService } from '../src/services/zlsOperations.js';
import { AuthenticatedZlsUser, CanonicalRole } from '../src/types.js';

function makeUser(role: CanonicalRole, userId = '11111111-1111-1111-1111-111111111111'): AuthenticatedZlsUser {
  return {
    userId,
    role,
    rawRole: role,
    isActive: true,
    accessToken: 'test-jwt',
    correlationId: `corr-${role}`,
  };
}

/**
 * Lightweight in-memory Supabase stub strictly for unit-testing ZlsOperationsService
 * accounting logic & reconciliation diagnostics (NOT a replacement for live DB/RLS tests).
 */
function createMockSupabase(fixtures: {
  students?: any[];
  balances?: any[];
  transactions?: any[];
}) {
  const makeQuery = (table: string) => {
    const state: { filters: Array<(row: any) => boolean>; singleMode?: 'single' | 'maybeSingle'; limit?: number } = {
      filters: [],
    };
    const rowsFor = () => {
      if (table === 'students') return fixtures.students || [];
      if (table === 'student_balances' || table === 'student_health') return fixtures.balances || [];
      if (table === 'transactions') return fixtures.transactions || [];
      return [];
    };
    const q: any = {
      select: () => q,
      eq: (col: string, val: any) => {
        state.filters.push((r) => r[col] === val);
        return q;
      },
      lt: (col: string, val: any) => {
        state.filters.push((r) => r[col] < val);
        return q;
      },
      gt: (col: string, val: any) => {
        state.filters.push((r) => r[col] > val);
        return q;
      },
      order: () => q,
      range: () => q,
      limit: (n: number) => {
        state.limit = n;
        return q;
      },
      single: () => {
        state.singleMode = 'single';
        return q;
      },
      maybeSingle: () => {
        state.singleMode = 'maybeSingle';
        return q;
      },
      then: (resolve: (v: any) => void) => {
        let out = rowsFor().filter((r) => state.filters.every((fn) => fn(r)));
        if (state.limit !== undefined) out = out.slice(0, state.limit);
        if (state.singleMode === 'single') {
          return resolve(out[0] ? { data: out[0], error: null } : { data: null, error: { message: 'Not found' } });
        }
        if (state.singleMode === 'maybeSingle') {
          return resolve({ data: out[0] ?? null, error: null });
        }
        return resolve({ data: out, error: null, count: out.length });
      },
    };
    return q;
  };
  return { from: (t: string) => makeQuery(t) } as any;
}

describe('Atomic Confirmation Concurrency & Race Protection', () => {
  it('allows EXACTLY ONE execution across 10 simultaneous confirm attempts', async () => {
    const store = new ConfirmationStore({ secret: 'concurrent-test-secret-0123456789', ttlSeconds: 300 });
    const { confirmationToken } = await store.prepare({
      userId: 'user-race',
      actionType: 'deposit',
      operationLevel: 3,
      params: { studentId: 's1', amount: 1000, purpose: 'Fee' },
      expectedState: { currentBalancePaise: 0 },
      previewSummary: { amount: 1000 },
    });

    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, () => store.claimForExecution(confirmationToken, 'user-race'))
    );
    const fulfilled = attempts.filter((a) => a.status === 'fulfilled');
    const rejected = attempts.filter((a) => a.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(9);
  });
});

describe('Full 29-tool RBAC matrix verification', () => {
  const allTools = Object.keys(TOOL_PERMISSION_REGISTRY);
  const roles: CanonicalRole[] = ['super_admin', 'admin', 'faculty', 'parent'];

  it('verifies every registered tool enforces its declared allowedRoles', () => {
    expect(allTools.length).toBeGreaterThanOrEqual(29);
    for (const toolName of allTools) {
      const meta = TOOL_PERMISSION_REGISTRY[toolName];
      for (const role of roles) {
        const user = makeUser(role);
        if (meta.allowedRoles.includes(role)) {
          expect(() => assertToolPermission(user, toolName)).not.toThrow();
        } else {
          expect(() => assertToolPermission(user, toolName)).toThrow(/FORBIDDEN/);
        }
      }
    }
  });

  it('rejects deactivated users across all tools', () => {
    const inactive: AuthenticatedZlsUser = { ...makeUser('super_admin'), isActive: false };
    for (const toolName of allTools) {
      expect(() => assertToolPermission(inactive, toolName)).toThrow(/FORBIDDEN/);
    }
  });
});

describe('Financial Reconciliation & Balance Explanation Intelligence', () => {
  it('explains mixed credits, debits, and compensating reversals to exact paise without inventing opening balance', async () => {
    const mockDb = createMockSupabase({
      students: [{ id: 'stu-1', name: 'Ali Hasan', enrolment_no: '101', category: 'hifz', status: 'active', created_at: '2026-01-01' }],
      balances: [{ student_id: 'stu-1', name: 'Ali Hasan', current_balance: 700.5 }],
      transactions: [
        { id: 't1', student_id: 'stu-1', transaction_type: 'deposit', direction: 'credit', amount: 1000.5, purpose: 'Initial Deposit', transaction_date: '2026-10-01T10:00:00Z', is_reversed: false, reversal_of_id: null },
        { id: 't2', student_id: 'stu-1', transaction_type: 'withdrawal', direction: 'debit', amount: 500, purpose: 'Books', transaction_date: '2026-10-02T10:00:00Z', is_reversed: true, reversal_of_id: null },
        { id: 't3', student_id: 'stu-1', transaction_type: 'reversal', direction: 'credit', amount: 500, purpose: 'Reversal of Books', transaction_date: '2026-10-03T10:00:00Z', is_reversed: false, reversal_of_id: 't2' },
        { id: 't4', student_id: 'stu-1', transaction_type: 'withdrawal', direction: 'debit', amount: 300, purpose: 'Uniform', transaction_date: '2026-10-04T10:00:00Z', is_reversed: false, reversal_of_id: null },
      ],
    });

    const ops = new ZlsOperationsService({
      client: mockDb,
      user: makeUser('admin'),
      confirmations: new ConfirmationStore({ secret: 'mock-secret-key-1234567890' }),
      timezone: 'Asia/Kolkata',
      maxPageSize: 100,
    });

    const explanation = await ops.explainBalanceChange('stu-1', 50);
    expect(explanation.hasVerifiedOpeningBalance).toBe(false);
    expect(explanation.totals.netCalculatedFromTimeline.paise).toBe(70050);
    expect(explanation.totals.authoritativeRecordedBalance.paise).toBe(70050);
    expect(explanation.totals.isExactMatch).toBe(true);
    expect(explanation.totals.reversalsCount).toBe(1);
    expect(explanation.totals.difference.paise).toBe(0);
  });

  it('detects negative balances and unlinked reversal anomalies without auto-repairing', async () => {
    const mockDb = createMockSupabase({
      balances: [
        { student_id: 's1', name: 'Overdrawn Student', current_balance: -450 },
        { student_id: 's2', name: 'Healthy Student', current_balance: 1200 },
      ],
      transactions: [
        { id: 't1', student_id: 's1', amount: 100, direction: 'debit', operation_id: null, is_reversed: true, reversal_of_id: null },
        { id: 't2', student_id: 's2', amount: 1200, direction: 'credit', operation_id: 'op-1', is_reversed: false, reversal_of_id: null },
      ],
    });

    const ops = new ZlsOperationsService({
      client: mockDb,
      user: makeUser('admin'),
      confirmations: new ConfirmationStore({ secret: 'mock-secret-key-1234567890' }),
      timezone: 'Asia/Kolkata',
      maxPageSize: 100,
    });

    const report = await ops.getReconciliationExceptions();
    expect(report.autoRepaired).toBe(false);
    expect(report.scannedTransactions).toBe(2);
    const ids = report.exceptions.map((e) => e.id);
    expect(ids).toContain('EXC-OP-ID');
    expect(ids).toContain('EXC-REV-LINK');
    expect(ids).toContain('EXC-NEG-BAL');
  });
});
