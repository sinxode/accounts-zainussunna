import { describe, it, expect } from 'vitest';
import {
  toPaise,
  fromPaise,
  sumPaise,
  formatINR,
  getDayBoundsIso,
  getMonthBounds,
  isValidTwoDecimalPositive,
} from '../src/validation/money.js';
import { rankStudentMatches, normalizeName } from '../src/validation/names.js';
import { redactSensitive, sanitizeUntrustedText } from '../src/validation/safety.js';
import { assertToolPermission, normalizeRole, getAllowedToolsForRole } from '../src/permissions/rbac.js';
import { ConfirmationStore } from '../src/confirmations/confirmationStore.js';
import { AuthenticatedZlsUser } from '../src/types.js';

function makeUser(role: AuthenticatedZlsUser['role'], userId = '11111111-1111-1111-1111-111111111111'): AuthenticatedZlsUser {
  return {
    userId,
    role,
    rawRole: role,
    isActive: true,
    accessToken: 'fake-jwt',
    correlationId: 'test-corr-id',
  };
}

describe('Paise-exact money arithmetic & IST boundaries', () => {
  it('avoids floating point drift on 0.10 + 0.20', () => {
    const total = sumPaise([0.1, 0.2]);
    expect(total).toBe(30);
    expect(fromPaise(total)).toBe(0.3);
  });

  it('formats signed INR correctly with Indian grouping', () => {
    expect(formatINR(132766.27, true)).toBe('+₹1,32,766.27');
    expect(formatINR(-3977.61, true)).toBe('−₹3,977.61');
    expect(toPaise('5000.55')).toBe(500055);
  });

  it('validates positive amounts with max 2 decimals', () => {
    expect(isValidTwoDecimalPositive(100)).toBe(true);
    expect(isValidTwoDecimalPositive(100.25)).toBe(true);
    expect(isValidTwoDecimalPositive(0)).toBe(false);
    expect(isValidTwoDecimalPositive(-50)).toBe(false);
    expect(isValidTwoDecimalPositive(10.123)).toBe(false);
  });

  it('computes explicit Asia/Kolkata date & month bounds', () => {
    const day = getDayBoundsIso('2026-12-31', 'Asia/Kolkata');
    expect(day.startIso).toBe('2026-12-31T00:00:00.000+05:30');
    expect(day.endIso).toBe('2026-12-31T23:59:59.999+05:30');

    const feb = getMonthBounds(2024, 2, 'Asia/Kolkata');
    expect(feb.startDate).toBe('2024-02-01');
    expect(feb.endDate).toBe('2024-02-29');
  });
});

describe('Smart phonetic & normalized student search', () => {
  const sample = [
    { id: 'u1', name: 'Muhammad Sinan', enrolment_no: '216', status: 'active', current_balance: 1500 },
    { id: 'u2', name: 'Muhammed Sinan K', enrolment_no: '217', status: 'active', current_balance: -500 },
    { id: 'u3', name: 'Fatima Zahra', enrolment_no: '301', status: 'active', current_balance: 200 },
  ];

  it('matches Muhammed against Muhammad with high confidence', () => {
    expect(normalizeName('Muhammed')).toBe('muhammad');
    const results = rankStudentMatches('Muhammed Sinan', sample);
    expect(results[0].id).toBe('u1');
    expect(results[0].confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('matches Fathima against Fatima', () => {
    const results = rankStudentMatches('Fathima Zahra', sample);
    expect(results[0].id).toBe('u3');
    expect(results[0].matchReason).toBe('normalized');
  });

  it('matches exact enrolment number cleanly', () => {
    const results = rankStudentMatches('217', sample);
    expect(results[0].id).toBe('u2');
    expect(results[0].matchReason).toBe('exact_enrolment');
  });
});

describe('RBAC & per-tool permission matrix', () => {
  it('maps legacy roles cleanly', () => {
    expect(normalizeRole('owner')).toBe('super_admin');
    expect(normalizeRole('manager')).toBe('admin');
    expect(normalizeRole('staff')).toBe('faculty');
    expect(normalizeRole('parent')).toBe('parent');
  });

  it('denies financial writes and global analytics to Parent', () => {
    const parent = makeUser('parent');
    expect(() => assertToolPermission(parent, 'zls_prepare_deposit')).toThrow(/FORBIDDEN/);
    expect(() => assertToolPermission(parent, 'zls_get_negative_balances')).toThrow(/FORBIDDEN/);
    expect(() => assertToolPermission(parent, 'zls_list_users')).toThrow(/FORBIDDEN/);
    expect(() => assertToolPermission(parent, 'zls_confirm_operation')).toThrow(/FORBIDDEN/);
    expect(assertToolPermission(parent, 'zls_get_student_balance').isWrite).toBe(false);
  });

  it('denies writes to Faculty while allowing read-only reports', () => {
    const faculty = makeUser('faculty');
    expect(() => assertToolPermission(faculty, 'zls_prepare_withdrawal')).toThrow(/FORBIDDEN/);
    expect(() => assertToolPermission(faculty, 'zls_prepare_update_student')).toThrow(/FORBIDDEN/);
    expect(assertToolPermission(faculty, 'zls_get_daily_summary').isWrite).toBe(false);
  });

  it('denies role assignment to Admin but allows it to Super Admin', () => {
    const admin = makeUser('admin');
    const superAdmin = makeUser('super_admin');
    expect(() => assertToolPermission(admin, 'zls_prepare_assign_role')).toThrow(/FORBIDDEN/);
    expect(assertToolPermission(superAdmin, 'zls_prepare_assign_role').level).toBe(3);
    expect(getAllowedToolsForRole('super_admin').length).toBeGreaterThan(
      getAllowedToolsForRole('parent').length
    );
  });
});

describe('ConfirmationStore two-stage safety & replay protection', () => {
  const secret = 'test-hmac-secret-must-be-long-enough-1234';

  it('prepares, verifies, consumes once, and rejects replay', async () => {
    const store = new ConfirmationStore({ secret, ttlSeconds: 300 });
    const { confirmationToken, record } = await store.prepare({
      userId: 'user-a',
      actionType: 'deposit',
      operationLevel: 3,
      params: { studentId: 's1', amount: 500, purpose: 'Fees' },
      expectedState: { currentBalancePaise: 10000 },
      previewSummary: { amount: 500 },
    });

    const verified = await store.verifyPending(confirmationToken, 'user-a');
    expect(verified.operationId).toBe(record.operationId);

    store.assertStateUnchanged(verified, { currentBalancePaise: 10000 });
    await store.markConsumed(verified, { ok: true }, 'idem-key-1');

    // Replay must fail
    await expect(store.verifyPending(confirmationToken, 'user-a')).rejects.toThrow(/REPLAY_REJECTED/);
    // Idempotency lookup must return original result
    expect(store.checkIdempotencyReplay('idem-key-1')).toEqual({ ok: true });
  });

  it('rejects cross-user confirmation, tampered tokens, expired tokens, and changed state', async () => {
    const store = new ConfirmationStore({ secret, ttlSeconds: 60 });
    const { confirmationToken, record } = await store.prepare({
      userId: 'user-a',
      actionType: 'withdrawal',
      operationLevel: 3,
      params: { studentId: 's1', amount: 200, purpose: 'Books' },
      expectedState: { currentBalancePaise: 50000 },
      previewSummary: { amount: 200 },
    });

    // Cross-user
    await expect(store.verifyPending(confirmationToken, 'user-b')).rejects.toThrow(/FORBIDDEN/);

    // State changed
    expect(() => store.assertStateUnchanged(record, { currentBalancePaise: 40000 })).toThrow(/STATE_CHANGED/);

    // Tampered signature
    const tampered = confirmationToken.slice(0, -1) + (confirmationToken.endsWith('a') ? 'b' : 'a');
    await expect(store.verifyPending(tampered, 'user-a')).rejects.toThrow(/NOT_FOUND|INVALID_TOKEN/);

    // Expired
    const futureMs = Date.now() + 120_000;
    await expect(store.verifyPending(confirmationToken, 'user-a', futureMs)).rejects.toThrow(/TOKEN_EXPIRED/);
  });
});

describe('Security redaction & prompt-injection hygiene', () => {
  it('redacts sensitive fields recursively', () => {
    const cleaned = redactSensitive({
      studentName: 'Ali',
      accessToken: 'secret-jwt',
      nested: { passwordHash: 'abc', api_key: 'xyz', amount: 100 },
    });
    expect(cleaned.accessToken).toBe('[REDACTED]');
    expect(cleaned.nested.passwordHash).toBe('[REDACTED]');
    expect(cleaned.nested.api_key).toBe('[REDACTED]');
    expect(cleaned.nested.amount).toBe(100);
  });

  it('strips control chars and truncates untrusted text', () => {
    const clean = sanitizeUntrustedText('  Hello\u0000World  ', 50);
    expect(clean).toBe('HelloWorld');
  });
});
