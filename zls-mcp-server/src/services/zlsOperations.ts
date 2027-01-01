import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AuthenticatedZlsUser } from '../types.js';
import { ConfirmationStore } from '../confirmations/confirmationStore.js';
import {
  fromPaise,
  getDayBoundsIso,
  getMonthBounds,
  isValidTwoDecimalPositive,
  money,
  sumPaise,
  todayInTimezone,
  toPaise,
} from '../validation/money.js';
import { rankStudentMatches } from '../validation/names.js';
import { clampLimit, PROMPT_INJECTION_NOTICE, sanitizeUntrustedText } from '../validation/safety.js';

export interface ZlsOperationsContext {
  client: SupabaseClient;
  user: AuthenticatedZlsUser;
  confirmations: ConfirmationStore;
  timezone: string;
  maxPageSize: number;
}

/**
 * Shared ZLS Operations Layer.
 *
 * All database operations execute strictly under the caller's Supabase JWT
 * (RLS + auth.uid()). Financial mutations ALWAYS invoke authoritative
 * PostgreSQL SECURITY DEFINER RPCs — never direct table balance edits.
 */
export class ZlsOperationsService {
  constructor(private readonly ctx: ZlsOperationsContext) {}

  private get db() {
    return this.ctx.client;
  }

  private get tz() {
    return this.ctx.timezone;
  }

  // ---------- MODULE A: STUDENTS ----------

  async listStudents(params: { status?: string; health?: string; limit?: number; offset?: number }) {
    const limit = clampLimit(params.limit, this.ctx.maxPageSize, 25);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));

    let query = this.db
      .from('student_health')
      .select('id, name, enrolment_no, status, current_balance, health_status, last_transaction_date', { count: 'exact' })
      .order('name', { ascending: true })
      .range(offset, offset + limit - 1);

    if (params.status && params.status !== 'all') {
      query = query.eq('status', params.status);
    }
    if (params.health === 'negative') {
      query = query.lt('current_balance', 0);
    } else if (params.health === 'positive') {
      query = query.gt('current_balance', 0);
    } else if (params.health === 'zero') {
      query = query.eq('current_balance', 0);
    }

    const { data, error, count } = await query;
    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    return {
      notice: PROMPT_INJECTION_NOTICE,
      total: count ?? data?.length ?? 0,
      limit,
      offset,
      students: (data || []).map((s) => ({
        id: s.id,
        name: sanitizeUntrustedText(s.name),
        enrolment_no: s.enrolment_no,
        status: s.status,
        healthStatus: s.health_status,
        lastTransactionDate: s.last_transaction_date,
        balance: money(Number(s.current_balance || 0)),
      })),
    };
  }

  async searchStudents(params: { query: string; limit?: number }) {
    const limit = clampLimit(params.limit, 25, 10);
    const { data, error } = await this.db
      .from('student_health')
      .select('id, name, enrolment_no, status, current_balance')
      .limit(500);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    const candidates = (data || []).map((s) => ({
      id: s.id as string,
      name: sanitizeUntrustedText(s.name),
      enrolment_no: s.enrolment_no as string | null,
      status: s.status as string,
      current_balance: Number(s.current_balance || 0),
    }));

    const ranked = rankStudentMatches(params.query, candidates, limit);
    const isAmbiguous =
      ranked.length > 1 &&
      ranked[0].confidence < 0.99 &&
      ranked[0].confidence - ranked[1].confidence < 0.1;

    return {
      notice: PROMPT_INJECTION_NOTICE,
      query: params.query,
      matchCount: ranked.length,
      isAmbiguous,
      disambiguationRule:
        'Fuzzy/phonetic matches are for discovery only. Always use an exact student UUID before preparing any write operation.',
      matches: ranked.map((m) => ({
        id: m.id,
        name: m.name,
        enrolment_no: m.enrolment_no,
        status: m.status,
        matchReason: m.matchReason,
        confidence: m.confidence,
        balance: money(m.current_balance || 0),
      })),
    };
  }

  async getStudentProfile(studentId: string) {
    const { data: student, error } = await this.db
      .from('students')
      .select('id, name, enrolment_no, status, notes, created_at')
      .eq('id', studentId)
      .single();

    if (error || !student) throw new Error('NOT_FOUND: Student not found or not authorized for your account');

    const { data: balanceRow } = await this.db
      .from('student_balances')
      .select('current_balance, last_transaction_date, transaction_count')
      .eq('student_id', studentId)
      .maybeSingle();

    return {
      notice: PROMPT_INJECTION_NOTICE,
      student: {
        id: student.id,
        name: sanitizeUntrustedText(student.name),
        enrolment_no: student.enrolment_no,
        status: student.status,
        notes: sanitizeUntrustedText(student.notes),
        created_at: student.created_at,
        transactionCount: Number(balanceRow?.transaction_count || 0),
        lastTransactionDate: balanceRow?.last_transaction_date || null,
      },
      balance: money(Number(balanceRow?.current_balance || 0)),
    };
  }

  async getStudentTransactions(params: { studentId: string; limit?: number; offset?: number }) {
    const limit = clampLimit(params.limit, this.ctx.maxPageSize, 25);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));

    const { data, error, count } = await this.db
      .from('transactions')
      .select(
        'id, student_id, transaction_type, direction, amount, purpose, transaction_date, is_reversed, reversal_reason, operation_id',
        { count: 'exact' }
      )
      .eq('student_id', params.studentId)
      .order('transaction_date', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    return {
      notice: PROMPT_INJECTION_NOTICE,
      total: count ?? data?.length ?? 0,
      limit,
      offset,
      transactions: (data || []).map((t) => ({
        id: t.id,
        type: t.transaction_type,
        direction: t.direction,
        amount: money(t.direction === 'credit' ? Number(t.amount) : -Number(t.amount), true),
        purpose: sanitizeUntrustedText(t.purpose),
        date: t.transaction_date,
        isReversed: Boolean(t.is_reversed),
        reversalReason: sanitizeUntrustedText(t.reversal_reason),
        operationId: t.operation_id,
      })),
    };
  }

  async explainBalanceChange(studentId: string, limit = 50) {
    const profile = await this.getStudentProfile(studentId);
    const safeLimit = clampLimit(limit, 200, 50);

    const { data: txs, error } = await this.db
      .from('transactions')
      .select('id, transaction_type, direction, amount, purpose, transaction_date, is_reversed')
      .eq('student_id', studentId)
      .order('transaction_date', { ascending: true })
      .limit(safeLimit);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    let creditsPaise = 0;
    let debitsPaise = 0;
    let reversalsCount = 0;
    let runningPaise = 0;

    const timeline = (txs || []).map((t) => {
      const amtPaise = toPaise(Number(t.amount));
      const signedPaise = t.direction === 'credit' ? amtPaise : -amtPaise;
      if (t.direction === 'credit') creditsPaise += amtPaise;
      else debitsPaise += amtPaise;
      if (t.transaction_type === 'reversal') reversalsCount += 1;
      runningPaise += signedPaise;

      return {
        id: t.id,
        date: t.transaction_date,
        type: t.transaction_type,
        direction: t.direction,
        purpose: sanitizeUntrustedText(t.purpose, 120),
        delta: money(fromPaise(signedPaise), true),
        runningBalance: money(fromPaise(runningPaise)),
        isReversed: Boolean(t.is_reversed),
        isCompensatingReversal: t.transaction_type === 'reversal',
      };
    });

    const recordedPaise = profile.balance.paise;
    const differencePaise = recordedPaise - runningPaise;

    return {
      notice: PROMPT_INJECTION_NOTICE,
      student: profile.student,
      hasVerifiedOpeningBalance: false,
      openingBalanceNote:
        'Historical inception opening balances are not fabricated. Timeline reflects recorded ledger transactions only.',
      totals: {
        totalCredits: money(fromPaise(creditsPaise), true),
        totalDebits: money(-fromPaise(debitsPaise), true),
        netCalculatedFromTimeline: money(fromPaise(runningPaise), true),
        authoritativeRecordedBalance: profile.balance,
        difference: money(fromPaise(differencePaise), true),
        reversalsCount,
        isExactMatch: differencePaise === 0,
      },
      timelineCount: timeline.length,
      timeline,
    };
  }

  // ---------- MODULE B: TRANSACTIONS ----------

  async listTransactions(params: {
    studentId?: string;
    direction?: 'credit' | 'debit';
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }) {
    const limit = clampLimit(params.limit, this.ctx.maxPageSize, 25);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));

    let query = this.db
      .from('transactions')
      .select(
        'id, student_id, transaction_type, direction, amount, purpose, transaction_date, is_reversed, operation_id, students(name, enrolment_no)',
        { count: 'exact' }
      )
      .order('transaction_date', { ascending: false })
      .range(offset, offset + limit - 1);

    if (params.studentId) query = query.eq('student_id', params.studentId);
    if (params.direction) query = query.eq('direction', params.direction);
    if (params.startDate) query = query.gte('transaction_date', getDayBoundsIso(params.startDate, this.tz).startIso);
    if (params.endDate) query = query.lte('transaction_date', getDayBoundsIso(params.endDate, this.tz).endIso);

    const { data, error, count } = await query;
    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    return {
      notice: PROMPT_INJECTION_NOTICE,
      timezone: this.tz,
      total: count ?? data?.length ?? 0,
      limit,
      offset,
      transactions: (data || []).map((t: any) => ({
        id: t.id,
        studentId: t.student_id,
        studentName: sanitizeUntrustedText(t.students?.name),
        enrolmentNo: t.students?.enrolment_no,
        type: t.transaction_type,
        direction: t.direction,
        amount: money(t.direction === 'credit' ? Number(t.amount) : -Number(t.amount), true),
        purpose: sanitizeUntrustedText(t.purpose),
        date: t.transaction_date,
        isReversed: Boolean(t.is_reversed),
        operationId: t.operation_id,
      })),
    };
  }

  async searchTransactions(queryText: string, limit = 25) {
    const safeLimit = clampLimit(limit, this.ctx.maxPageSize, 25);
    const cleaned = queryText.trim().replace(/[%_,]/g, '');
    if (!cleaned) return { notice: PROMPT_INJECTION_NOTICE, matches: [] };

    const { data, error } = await this.db
      .from('transactions')
      .select(
        'id, student_id, transaction_type, direction, amount, purpose, transaction_date, is_reversed, students(name, enrolment_no)'
      )
      .ilike('purpose', `%${cleaned}%`)
      .order('transaction_date', { ascending: false })
      .limit(safeLimit);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    return {
      notice: PROMPT_INJECTION_NOTICE,
      query: cleaned,
      matches: (data || []).map((t: any) => ({
        id: t.id,
        studentId: t.student_id,
        studentName: sanitizeUntrustedText(t.students?.name),
        type: t.transaction_type,
        direction: t.direction,
        amount: money(t.direction === 'credit' ? Number(t.amount) : -Number(t.amount), true),
        purpose: sanitizeUntrustedText(t.purpose),
        date: t.transaction_date,
        isReversed: Boolean(t.is_reversed),
      })),
    };
  }

  async getTransaction(transactionId: string) {
    const { data, error } = await this.db
      .from('transactions')
      .select(
        'id, student_id, transaction_type, direction, amount, purpose, transaction_date, is_reversed, reversed_at, reversal_reason, operation_id, students(name, enrolment_no)'
      )
      .eq('id', transactionId)
      .single();

    if (error || !data) throw new Error('NOT_FOUND: Transaction not found or not authorized');
    const t: any = data;
    return {
      notice: PROMPT_INJECTION_NOTICE,
      transaction: {
        id: t.id,
        studentId: t.student_id,
        studentName: sanitizeUntrustedText(t.students?.name),
        enrolmentNo: t.students?.enrolment_no,
        type: t.transaction_type,
        direction: t.direction,
        amount: money(t.direction === 'credit' ? Number(t.amount) : -Number(t.amount), true),
        purpose: sanitizeUntrustedText(t.purpose),
        date: t.transaction_date,
        isReversed: Boolean(t.is_reversed),
        reversedAt: t.reversed_at,
        reversalReason: sanitizeUntrustedText(t.reversal_reason),
        reversalOfId: null,
        operationId: t.operation_id,
      },
    };
  }

  // ---------- MODULE C: LOANS ----------

  async listLoans(onlyOutstanding = false, limit = 50) {
    const safeLimit = clampLimit(limit, this.ctx.maxPageSize, 50);

    const { data: extLoans, error: extErr } = await this.db
      .from('borrower_loans')
      .select('id, borrower_id, loan_amount, status, loan_date, purpose, borrowers(name)')
      .order('loan_date', { ascending: false })
      .limit(safeLimit);

    if (extErr) throw new Error(`DB_ERROR: ${extErr.message}`);

    const { data: recoveries } = await this.db
      .from('recoveries')
      .select('loan_id, amount');

    const recoveredMap = new Map<string, number>();
    for (const r of recoveries || []) {
      recoveredMap.set(r.loan_id, (recoveredMap.get(r.loan_id) || 0) + toPaise(Number(r.amount || 0)));
    }

    const mapped = (extLoans || []).map((l: any) => {
      const principalPaise = toPaise(Number(l.loan_amount || 0));
      const recoveredPaise = recoveredMap.get(l.id) || 0;
      const outstandingPaise = Math.max(0, principalPaise - recoveredPaise);
      return {
        id: l.id,
        kind: 'external_borrower',
        borrowerId: l.borrower_id,
        borrowerName: sanitizeUntrustedText(l.borrowers?.name),
        principal: money(fromPaise(principalPaise)),
        recovered: money(fromPaise(recoveredPaise)),
        outstanding: money(fromPaise(outstandingPaise)),
        status: l.status,
        loanDate: l.loan_date,
        purpose: sanitizeUntrustedText(l.purpose),
      };
    });

    const filtered = onlyOutstanding ? mapped.filter((l) => l.outstanding.paise > 0) : mapped;

    return {
      notice: PROMPT_INJECTION_NOTICE,
      historicalDisclaimer:
        'Unrecorded historical recoveries are never assumed to mean no real-world repayment occurred.',
      count: filtered.length,
      totalOutstanding: money(fromPaise(filtered.reduce((acc, l) => acc + l.outstanding.paise, 0))),
      loans: filtered,
    };
  }

  // ---------- MODULE D: ANALYTICS & INTELLIGENCE ----------

  async getDashboardSummary() {
    const { data: balances, error } = await this.db
      .from('student_health')
      .select('id, name, status, current_balance');

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    const list = balances || [];
    const totalPaise = sumPaise(list.map((b) => Number(b.current_balance || 0)));
    const overdrawn = list.filter((b) => toPaise(Number(b.current_balance || 0)) < 0);
    const positive = list.filter((b) => toPaise(Number(b.current_balance || 0)) > 0);

    const today = todayInTimezone(this.tz);
    const { startIso, endIso } = getDayBoundsIso(today, this.tz);
    const { data: todayTxs } = await this.db
      .from('transactions')
      .select('direction, amount')
      .gte('transaction_date', startIso)
      .lte('transaction_date', endIso);

    let todayInPaise = 0;
    let todayOutPaise = 0;
    for (const t of todayTxs || []) {
      const p = toPaise(Number(t.amount || 0));
      if (t.direction === 'credit') todayInPaise += p;
      else todayOutPaise += p;
    }

    return {
      scope: this.ctx.user.role === 'parent' ? 'linked_children_only' : 'authorized_full_scope',
      timezone: this.tz,
      asOfDate: today,
      totalStudentAccounts: list.length,
      positiveAccounts: positive.length,
      overdrawnAccounts: overdrawn.length,
      totalBalance: money(fromPaise(totalPaise)),
      todayInflows: money(fromPaise(todayInPaise), true),
      todayOutflows: money(-fromPaise(todayOutPaise), true),
      todayNet: money(fromPaise(todayInPaise - todayOutPaise), true),
      todayTransactionCount: todayTxs?.length ?? 0,
    };
  }

  async getDailySummary(dateStr?: string) {
    const target = dateStr || todayInTimezone(this.tz);
    const bounds = getDayBoundsIso(target, this.tz);
    const { data, error } = await this.db
      .from('transactions')
      .select('direction, amount, is_reversed, transaction_type')
      .gte('transaction_date', bounds.startIso)
      .lte('transaction_date', bounds.endIso);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    let creditsPaise = 0;
    let debitsPaise = 0;
    let reversalsCount = 0;

    for (const t of data || []) {
      const p = toPaise(Number(t.amount || 0));
      if (t.direction === 'credit') creditsPaise += p;
      else debitsPaise += p;
      if (t.transaction_type === 'reversal') reversalsCount += 1;
    }

    return {
      date: bounds.date,
      timezone: bounds.timezone,
      boundaryStart: bounds.startIso,
      boundaryEnd: bounds.endIso,
      transactionCount: data?.length ?? 0,
      credits: money(fromPaise(creditsPaise), true),
      debits: money(-fromPaise(debitsPaise), true),
      netMovement: money(fromPaise(creditsPaise - debitsPaise), true),
      reversalsCount,
    };
  }

  async getMonthlySummary(year: number, month: number) {
    const bounds = getMonthBounds(year, month, this.tz);
    const { data, error } = await this.db
      .from('transactions')
      .select('direction, amount, is_reversed, transaction_type')
      .gte('transaction_date', bounds.startIso)
      .lte('transaction_date', bounds.endIso);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    let creditsPaise = 0;
    let debitsPaise = 0;
    let reversalsCount = 0;

    for (const t of data || []) {
      const p = toPaise(Number(t.amount || 0));
      if (t.direction === 'credit') creditsPaise += p;
      else debitsPaise += p;
      if (t.transaction_type === 'reversal') reversalsCount += 1;
    }

    return {
      year,
      month,
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      timezone: bounds.timezone,
      transactionCount: data?.length ?? 0,
      credits: money(fromPaise(creditsPaise), true),
      debits: money(-fromPaise(debitsPaise), true),
      netMovement: money(fromPaise(creditsPaise - debitsPaise), true),
      reversalsCount,
    };
  }

  async comparePeriods(params: {
    startA: string;
    endA: string;
    startB: string;
    endB: string;
  }) {
    const fetchRange = async (startDate: string, endDate: string) => {
      const { startIso } = getDayBoundsIso(startDate, this.tz);
      const { endIso } = getDayBoundsIso(endDate, this.tz);
      const { data, error } = await this.db
        .from('transactions')
        .select('direction, amount')
        .gte('transaction_date', startIso)
        .lte('transaction_date', endIso);
      if (error) throw new Error(`DB_ERROR: ${error.message}`);

      let creditsPaise = 0;
      let debitsPaise = 0;
      for (const t of data || []) {
        const p = toPaise(Number(t.amount || 0));
        if (t.direction === 'credit') creditsPaise += p;
        else debitsPaise += p;
      }
      return {
        startDate,
        endDate,
        count: data?.length ?? 0,
        creditsPaise,
        debitsPaise,
        netPaise: creditsPaise - debitsPaise,
      };
    };

    const [a, b] = await Promise.all([
      fetchRange(params.startA, params.endA),
      fetchRange(params.startB, params.endB),
    ]);

    return {
      timezone: this.tz,
      periodA: {
        startDate: a.startDate,
        endDate: a.endDate,
        transactionCount: a.count,
        credits: money(fromPaise(a.creditsPaise), true),
        debits: money(-fromPaise(a.debitsPaise), true),
        net: money(fromPaise(a.netPaise), true),
      },
      periodB: {
        startDate: b.startDate,
        endDate: b.endDate,
        transactionCount: b.count,
        credits: money(fromPaise(b.creditsPaise), true),
        debits: money(-fromPaise(b.debitsPaise), true),
        net: money(fromPaise(b.netPaise), true),
      },
      deltaBMinusA: {
        credits: money(fromPaise(b.creditsPaise - a.creditsPaise), true),
        debits: money(fromPaise(b.debitsPaise - a.debitsPaise), true),
        net: money(fromPaise(b.netPaise - a.netPaise), true),
        transactionCountDelta: b.count - a.count,
      },
    };
  }

  async getNegativeBalances(limit = 50) {
    const safeLimit = clampLimit(limit, this.ctx.maxPageSize, 50);
    const { data, error } = await this.db
      .from('student_health')
      .select('id, name, enrolment_no, status, current_balance')
      .lt('current_balance', 0)
      .order('current_balance', { ascending: true })
      .limit(safeLimit);

    if (error) throw new Error(`DB_ERROR: ${error.message}`);

    const totalDeficitPaise = sumPaise((data || []).map((s) => Number(s.current_balance || 0)));

    return {
      notice: PROMPT_INJECTION_NOTICE,
      count: data?.length ?? 0,
      totalDeficit: money(fromPaise(totalDeficitPaise), true),
      students: (data || []).map((s) => ({
        id: s.id,
        name: sanitizeUntrustedText(s.name),
        enrolment_no: s.enrolment_no,
        status: s.status,
        balance: money(Number(s.current_balance || 0), true),
      })),
    };
  }

  async getReconciliationExceptions() {
    const [txRes, balRes] = await Promise.all([
      this.db
        .from('transactions')
        .select('id, student_id, amount, direction, operation_id, is_reversed, transaction_type')
        .limit(1000),
      this.db.from('student_health').select('id, name, current_balance'),
    ]);

    if (txRes.error) throw new Error(`DB_ERROR: ${txRes.error.message}`);
    if (balRes.error) throw new Error(`DB_ERROR: ${balRes.error.message}`);

    const txs = txRes.data || [];
    const lackingOpId = txs.filter((t) => !t.operation_id).length;
    const legacyFlagged = txs.filter((t) => t.is_reversed && t.transaction_type !== 'reversal').length;
    const overdrawnCount = (balRes.data || []).filter((b) => Number(b.current_balance || 0) < 0).length;

    const exceptions: Array<{
      id: string;
      severity: 'critical' | 'warning' | 'info';
      category: string;
      title: string;
      count: number;
      proposedRemediation: string;
    }> = [];

    if (lackingOpId > 0) {
      exceptions.push({
        id: 'EXC-OP-ID',
        severity: 'info',
        category: 'Traceability',
        title: 'Legacy transactions lacking operation_id',
        count: lackingOpId,
        proposedRemediation:
          'Historical artifact — do NOT fabricate IDs. Modern RPCs enforce operation_id on all new multi-leg operations.',
      });
    }
    if (legacyFlagged > 0) {
      exceptions.push({
        id: 'EXC-REV-LINK',
        severity: 'warning',
        category: 'Reversal Integrity',
        title: 'Transactions marked reversed without linked compensating reversal row',
        count: legacyFlagged,
        proposedRemediation: 'Review in Reversal Center and verify physical/paper ledger before any committee adjustment.',
      });
    }
    if (overdrawnCount > 0) {
      exceptions.push({
        id: 'EXC-NEG-BAL',
        severity: 'warning',
        category: 'Negative Balances',
        title: 'Student accounts currently overdrawn',
        count: overdrawnCount,
        proposedRemediation: 'Notify responsible admin/parent and collect deposits to settle deficit balances.',
      });
    }

    return {
      generatedAt: new Date().toISOString(),
      autoRepaired: false,
      note: 'Exceptions are reported with evidence only. No historical records were modified.',
      scannedTransactions: txs.length,
      exceptions,
    };
  }

  // ---------- MODULE F & G: USERS & AUDIT ----------

  async listUsers(limit = 50) {
    const safeLimit = clampLimit(limit, 100, 50);
    const { data, error } = await this.db
      .from('profiles')
      .select('id, full_name, role, is_active, created_at')
      .order('created_at', { ascending: false })
      .limit(safeLimit);
    if (error) throw new Error(`DB_ERROR: ${error.message}`);
    return {
      users: (data || []).map((u) => ({
        id: u.id,
        fullName: sanitizeUntrustedText(u.full_name),
        role: u.role,
        isActive: u.is_active,
        createdAt: u.created_at,
      })),
    };
  }

  async getAuditHistory(limit = 30) {
    const safeLimit = clampLimit(limit, 100, 30);
    const { data, error } = await this.db
      .from('audit_logs')
      .select('id, user_id, action, entity, entity_id, old_values, new_values, created_at')
      .order('created_at', { ascending: false })
      .limit(safeLimit);
    if (error) throw new Error(`DB_ERROR: ${error.message}`);
    return { logs: data || [] };
  }

  // ---------- STAGE 1: PREPARE CONTROLLED & FINANCIAL WRITES ----------

  async prepareCreateStudent(params: { name: string; enrolment_no?: string; notes?: string }) {
    const cleanName = params.name.trim();
    if (cleanName.length < 2) {
      throw new Error('INVALID_ARGUMENT: Student name must be at least 2 characters');
    }
    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'create_student',
        operationLevel: 2,
        params: {
          name: cleanName,
          enrolment_no: params.enrolment_no?.trim() || null,
          notes: params.notes?.trim() || null,
        },
        expectedState: { name: cleanName, enrolment_no: params.enrolment_no?.trim() || null },
        previewSummary: {
          action: 'Create New Student Record',
          name: cleanName,
          enrolment_no: params.enrolment_no?.trim() || null,
          notes: params.notes?.trim() || null,
        },
      },
      this.db
    );
    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
    };
  }

  async prepareRecordRepayment(params: { loanId: string; amount: number; recoveryDate?: string; notes?: string }) {
    if (!isValidTwoDecimalPositive(params.amount)) {
      throw new Error('INVALID_ARGUMENT: Repayment amount must be positive with at most 2 decimal places');
    }
    const { data: loan, error } = await this.db
      .from('borrower_loans')
      .select('id, loan_amount, status, borrowers(name)')
      .eq('id', params.loanId)
      .single();
    if (error || !loan) {
      throw new Error('NOT_FOUND: Loan not found or not authorized');
    }
    const { data: recs } = await this.db.from('recoveries').select('amount').eq('loan_id', params.loanId);
    const recoveredPaise = sumPaise((recs || []).map((r: any) => Number(r.amount || 0)));
    const principalPaise = toPaise(Number((loan as any).loan_amount || 0));
    const outstandingPaise = Math.max(0, principalPaise - recoveredPaise);
    const amtPaise = toPaise(params.amount);
    if (amtPaise > outstandingPaise) {
      throw new Error(`INVALID_ARGUMENT: Amount exceeds outstanding balance of ${money(fromPaise(outstandingPaise)).formatted}`);
    }

    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'record_repayment',
        operationLevel: 3,
        params: {
          loanId: params.loanId,
          amount: params.amount,
          recoveryDate: params.recoveryDate || todayInTimezone(this.tz),
          notes: params.notes?.trim() || null,
        },
        expectedState: { loanId: params.loanId, outstandingPaise },
        previewSummary: {
          action: 'Record External Borrower Recovery',
          loanId: params.loanId,
          borrowerName: sanitizeUntrustedText((loan as any).borrowers?.name),
          amount: money(params.amount),
          currentOutstanding: money(fromPaise(outstandingPaise)),
          expectedOutstandingAfter: money(fromPaise(outstandingPaise - amtPaise)),
        },
      },
      this.db
    );
    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
    };
  }

  async prepareAssignRole(params: { targetUserId: string; newRole: 'owner' | 'manager' | 'staff' }) {
    const { data: target, error } = await this.db
      .from('profiles')
      .select('id, full_name, role, is_active')
      .eq('id', params.targetUserId)
      .single();
    if (error || !target) {
      throw new Error('NOT_FOUND: Target user profile not found');
    }
    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'assign_role',
        operationLevel: 3,
        params: { targetUserId: params.targetUserId, newRole: params.newRole },
        expectedState: { targetUserId: params.targetUserId, currentRole: target.role },
        previewSummary: {
          action: 'Assign User Role',
          targetUserId: params.targetUserId,
          fullName: sanitizeUntrustedText(target.full_name),
          beforeRole: target.role,
          afterRole: params.newRole,
        },
      },
      this.db
    );
    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
    };
  }

  async prepareUpdateStudent(params: { studentId: string; name?: string; status?: string; notes?: string }) {
    const current = await this.getStudentProfile(params.studentId);
    const proposed = {
      name: params.name?.trim() || current.student.name,
      status: params.status || current.student.status,
      notes: params.notes ?? current.student.notes,
    };
    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'update_student',
        operationLevel: 2,
        params: { studentId: params.studentId, ...proposed },
        expectedState: { name: current.student.name, status: current.student.status, notes: current.student.notes },
        previewSummary: {
          action: 'Update Student Master Record',
          studentId: params.studentId,
          before: { name: current.student.name, status: current.student.status, notes: current.student.notes },
          after: proposed,
        },
      },
      this.db
    );
    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
    };
  }

  async prepareDeposit(params: { studentId: string; amount: number; purpose: string }) {
    if (!isValidTwoDecimalPositive(params.amount)) {
      throw new Error('INVALID_ARGUMENT: Deposit amount must be positive with at most 2 decimal places');
    }
    if (!params.purpose.trim()) throw new Error('INVALID_ARGUMENT: Purpose is required');

    const current = await this.getStudentProfile(params.studentId);
    const expectedBalancePaise = current.balance.paise + toPaise(params.amount);

    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'deposit',
        operationLevel: 3,
        params: { studentId: params.studentId, amount: params.amount, purpose: params.purpose.trim() },
        expectedState: { studentId: params.studentId, currentBalancePaise: current.balance.paise },
        previewSummary: {
          action: 'Student Deposit (Credit)',
          studentId: params.studentId,
          studentName: current.student.name,
          amount: money(params.amount, true),
          purpose: params.purpose.trim(),
          currentBalance: current.balance,
          expectedBalanceAfter: money(fromPaise(expectedBalancePaise)),
        },
      },
      this.db
    );

    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
      warning: 'No money has been posted yet. Call zls_confirm_operation with explicit user confirmation.',
    };
  }

  async prepareWithdrawal(params: { studentId: string; amount: number; purpose: string }) {
    if (!isValidTwoDecimalPositive(params.amount)) {
      throw new Error('INVALID_ARGUMENT: Withdrawal amount must be positive with at most 2 decimal places');
    }
    if (!params.purpose.trim()) throw new Error('INVALID_ARGUMENT: Purpose is required');

    const current = await this.getStudentProfile(params.studentId);
    const expectedBalancePaise = current.balance.paise - toPaise(params.amount);

    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'withdrawal',
        operationLevel: 3,
        params: { studentId: params.studentId, amount: params.amount, purpose: params.purpose.trim() },
        expectedState: { studentId: params.studentId, currentBalancePaise: current.balance.paise },
        previewSummary: {
          action: 'Student Withdrawal (Debit)',
          studentId: params.studentId,
          studentName: current.student.name,
          amount: money(-params.amount, true),
          purpose: params.purpose.trim(),
          currentBalance: current.balance,
          expectedBalanceAfter: money(fromPaise(expectedBalancePaise)),
          willOverdraw: expectedBalancePaise < 0,
        },
      },
      this.db
    );

    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
      warning: 'No money has been posted yet. Call zls_confirm_operation with explicit user confirmation.',
    };
  }

  async prepareInternalTransfer(params: {
    lenderStudentId: string;
    borrowerStudentId: string;
    amount: number;
    purpose: string;
  }) {
    if (params.lenderStudentId === params.borrowerStudentId) {
      throw new Error('INVALID_ARGUMENT: Lender and borrower must be different students');
    }
    if (!isValidTwoDecimalPositive(params.amount)) {
      throw new Error('INVALID_ARGUMENT: Transfer amount must be positive with at most 2 decimal places');
    }

    const [lender, borrower] = await Promise.all([
      this.getStudentProfile(params.lenderStudentId),
      this.getStudentProfile(params.borrowerStudentId),
    ]);

    const amtPaise = toPaise(params.amount);

    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'internal_transfer',
        operationLevel: 3,
        params: {
          lenderStudentId: params.lenderStudentId,
          borrowerStudentId: params.borrowerStudentId,
          amount: params.amount,
          purpose: params.purpose.trim(),
        },
        expectedState: {
          lenderBalancePaise: lender.balance.paise,
          borrowerBalancePaise: borrower.balance.paise,
        },
        previewSummary: {
          action: 'Atomic Internal Student Transfer',
          lender: { id: lender.student.id, name: lender.student.name, before: lender.balance, after: money(fromPaise(lender.balance.paise - amtPaise)) },
          borrower: { id: borrower.student.id, name: borrower.student.name, before: borrower.balance, after: money(fromPaise(borrower.balance.paise + amtPaise)) },
          amount: money(params.amount),
          purpose: params.purpose.trim(),
        },
      },
      this.db
    );

    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
    };
  }

  async prepareReverseTransaction(params: { transactionId: string; reason: string }) {
    if (params.reason.trim().length < 10) {
      throw new Error('INVALID_ARGUMENT: Reversal reason must be at least 10 characters');
    }
    const existing = await this.getTransaction(params.transactionId);
    if (existing.transaction.isReversed) {
      throw new Error('ALREADY_REVERSED: This transaction has already been reversed');
    }
    if (existing.transaction.reversalOfId) {
      throw new Error('INVALID_OPERATION: Cannot reverse a compensating reversal entry');
    }

    const { confirmationToken, record } = await this.ctx.confirmations.prepare(
      {
        userId: this.ctx.user.userId,
        actionType: 'reverse_transaction',
        operationLevel: 3,
        params: { transactionId: params.transactionId, reason: params.reason.trim() },
        expectedState: { transactionId: params.transactionId, isReversed: false },
        previewSummary: {
          action: 'Compensating Reversal',
          originalTransaction: existing.transaction,
          reason: params.reason.trim(),
        },
      },
      this.db
    );

    return {
      stage: 'confirmation_required',
      confirmationToken,
      operationId: record.operationId,
      expiresAt: record.expiresAt,
      preview: record.previewSummary,
    };
  }

  // ---------- STAGE 2: GENERIC CONFIRM & EXECUTE ----------

  async confirmOperation(params: { confirmationToken: string; idempotencyKey?: string }) {
    const idempotencyKey = params.idempotencyKey || randomUUID();

    // Idempotency replay check
    const prior = this.ctx.confirmations.checkIdempotencyReplay(idempotencyKey);
    if (prior) {
      return { idempotentReplay: true, result: prior };
    }

    const record = await this.ctx.confirmations.claimForExecution(
      params.confirmationToken,
      this.ctx.user.userId,
      Date.now(),
      this.db
    );

    try {
      let rpcResult: Record<string, unknown>;

      if (record.actionType === 'create_student') {
        const { data, error } = await this.db
          .from('students')
          .insert({
            name: record.params.name,
            enrolment_no: record.params.enrolment_no || null,
            notes: record.params.notes || null,
            status: 'active',
          })
          .select('id, name, enrolment_no, status, notes')
          .single();
        if (error) throw new Error(`DB_ERROR: ${error.message}`);
        rpcResult = { success: true, createdStudent: data };
      } else if (record.actionType === 'record_repayment') {
        const { data, error } = await this.db.rpc('rpc_record_borrower_recovery', {
          p_loan_id: record.params.loanId,
          p_amount: record.params.amount,
          p_recovery_date: record.params.recoveryDate,
          p_notes: record.params.notes || null,
        });
        if (error) throw new Error(`RPC_ERROR: ${error.message}`);
        rpcResult = data as Record<string, unknown>;
      } else if (record.actionType === 'assign_role') {
        const { data, error } = await this.db.rpc('admin_set_user_role', {
          p_target_user_id: record.params.targetUserId,
          p_new_role: record.params.newRole,
        });
        if (error) throw new Error(`RPC_ERROR: ${error.message}`);
        rpcResult = data as Record<string, unknown>;
      } else if (record.actionType === 'update_student') {
        const studentId = String(record.params.studentId);
        const current = await this.getStudentProfile(studentId);
        this.ctx.confirmations.assertStateUnchanged(record, {
          name: current.student.name,
          status: current.student.status,
          notes: current.student.notes,
        });
        const { data, error } = await this.db
          .from('students')
          .update({
            name: record.params.name,
            status: record.params.status,
            notes: record.params.notes,
          })
          .eq('id', studentId)
          .select('id, name, status, notes')
          .single();
        if (error) throw new Error(`DB_ERROR: ${error.message}`);
        rpcResult = { success: true, updatedStudent: data };
      } else if (record.actionType === 'deposit') {
        const studentId = String(record.params.studentId);
        const current = await this.getStudentProfile(studentId);
        this.ctx.confirmations.assertStateUnchanged(record, {
          studentId,
          currentBalancePaise: current.balance.paise,
        });
        const { data, error } = await this.db.rpc('rpc_post_transaction', {
          p_student_id: studentId,
          p_transaction_type: 'deposit',
          p_direction: 'credit',
          p_amount: record.params.amount,
          p_purpose: record.params.purpose,
          p_idempotency_key: idempotencyKey,
          p_operation_id: record.operationId,
        });
        if (error) throw new Error(`RPC_ERROR: ${error.message}`);
        rpcResult = data as Record<string, unknown>;
      } else if (record.actionType === 'withdrawal') {
        const studentId = String(record.params.studentId);
        const current = await this.getStudentProfile(studentId);
        this.ctx.confirmations.assertStateUnchanged(record, {
          studentId,
          currentBalancePaise: current.balance.paise,
        });
        const { data, error } = await this.db.rpc('rpc_post_transaction', {
          p_student_id: studentId,
          p_transaction_type: 'withdrawal',
          p_direction: 'debit',
          p_amount: record.params.amount,
          p_purpose: record.params.purpose,
          p_idempotency_key: idempotencyKey,
          p_operation_id: record.operationId,
        });
        if (error) throw new Error(`RPC_ERROR: ${error.message}`);
        rpcResult = data as Record<string, unknown>;
      } else if (record.actionType === 'internal_transfer') {
        const lender = await this.getStudentProfile(String(record.params.lenderStudentId));
        const borrower = await this.getStudentProfile(String(record.params.borrowerStudentId));
        this.ctx.confirmations.assertStateUnchanged(record, {
          lenderBalancePaise: lender.balance.paise,
          borrowerBalancePaise: borrower.balance.paise,
        });
        const { data, error } = await this.db.rpc('rpc_post_internal_transfer', {
          p_lender_student_id: record.params.lenderStudentId,
          p_borrower_student_id: record.params.borrowerStudentId,
          p_amount: record.params.amount,
          p_purpose: record.params.purpose,
          p_operation_id: record.operationId,
          p_idempotency_key: idempotencyKey,
        });
        if (error) throw new Error(`RPC_ERROR: ${error.message}`);
        rpcResult = data as Record<string, unknown>;
      } else if (record.actionType === 'reverse_transaction') {
        const tx = await this.getTransaction(String(record.params.transactionId));
        this.ctx.confirmations.assertStateUnchanged(record, {
          transactionId: record.params.transactionId,
          isReversed: tx.transaction.isReversed,
        });
        const { data, error } = await this.db.rpc('rpc_reverse_transaction', {
          p_transaction_id: record.params.transactionId,
          p_reason: record.params.reason,
        });
        if (error) throw new Error(`RPC_ERROR: ${error.message}`);
        rpcResult = data as Record<string, unknown>;
      } else {
        throw new Error(`UNSUPPORTED_ACTION: "${record.actionType}" cannot be executed via confirm tool`);
      }

      await this.ctx.confirmations.markConsumed(record, rpcResult, idempotencyKey, this.db);
      return {
        executed: true,
        operationId: record.operationId,
        actionType: record.actionType,
        idempotencyKey,
        result: rpcResult,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Execution failed';
      await this.ctx.confirmations.markFailed(record, msg, this.db);
      throw err;
    }
  }
}
