import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { recordToolAudit } from '../audit/auditLogger.js';
import { assertToolPermission, getAllowedToolsForRole, TOOL_PERMISSION_REGISTRY } from '../permissions/rbac.js';
import { ZlsOperationsService } from '../services/zlsOperations.js';
import { AuthenticatedZlsUser } from '../types.js';
import { uuidSchema } from '../validation/safety.js';

function jsonContent(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorContent(err: unknown) {
  const message = err instanceof Error ? err.message : 'Unexpected tool error';
  const code = message.includes(':') ? message.split(':')[0] : 'INTERNAL_ERROR';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: code, message }, null, 2) }],
  };
}

function wrapTool<T extends Record<string, unknown>>(
  user: AuthenticatedZlsUser,
  toolName: string,
  handler: (args: T) => Promise<unknown>
) {
  return async (args: T) => {
    const started = Date.now();
    const meta = TOOL_PERMISSION_REGISTRY[toolName];
    try {
      assertToolPermission(user, toolName);
      const result = await handler(args);
      recordToolAudit({
        correlationId: user.correlationId,
        toolName,
        userId: user.userId,
        role: user.role,
        level: meta?.level ?? 1,
        status: 'ok',
        durationMs: Date.now() - started,
        args,
      });
      return jsonContent(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      const isDenied = msg.startsWith('FORBIDDEN') || msg.startsWith('UNAUTHENTICATED');
      recordToolAudit({
        correlationId: user.correlationId,
        toolName,
        userId: user.userId,
        role: user.role,
        level: meta?.level ?? 1,
        status: isDenied ? 'denied' : 'error',
        durationMs: Date.now() - started,
        args,
        errorCode: msg.includes(':') ? msg.split(':')[0] : 'ERROR',
      });
      return errorContent(err);
    }
  };
}

export function registerAllTools(
  server: McpServer,
  ops: ZlsOperationsService,
  user: AuthenticatedZlsUser
): void {
  // ---------- MODULE A: STUDENTS ----------

  server.tool(
    'zls_list_students',
    'List students within caller scope (parents only see linked children). Returns paginated student IDs, names, statuses, and exact INR/paise balances.',
    {
      status: z.enum(['all', 'active', 'archived']).optional(),
      health: z.enum(['all', 'positive', 'negative', 'zero']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_list_students', (args) => ops.listStudents(args))
  );

  server.tool(
    'zls_search_students',
    'Normalized & phonetic student search supporting South Indian/Islamic spelling variations (e.g., Muhammed/Muhammad). Discovery only — always pass exact UUID to write tools.',
    {
      query: z.string().min(1).max(120),
      limit: z.number().int().min(1).max(25).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_search_students', (args) => ops.searchStudents(args))
  );

  server.tool(
    'zls_get_student_profile',
    'Get authoritative profile and current balance for a student UUID.',
    { studentId: uuidSchema },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_student_profile', (args) => ops.getStudentProfile(args.studentId))
  );

  server.tool(
    'zls_get_student_balance',
    'Get exact paise-level current balance for an authorized student UUID.',
    { studentId: uuidSchema },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_student_balance', async (args) => {
      const p = await ops.getStudentProfile(args.studentId);
      return { studentId: p.student.id, name: p.student.name, balance: p.balance };
    })
  );

  server.tool(
    'zls_get_student_transactions',
    'Get paginated chronological transactions for an authorized student UUID.',
    {
      studentId: uuidSchema,
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_student_transactions', (args) => ops.getStudentTransactions(args))
  );

  server.tool(
    'zls_explain_balance_change',
    'Chronologically explain how a student reached their current balance using exact paise arithmetic. Never fabricates missing opening balances.',
    {
      studentId: uuidSchema,
      limit: z.number().int().min(1).max(200).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_explain_balance_change', (args) =>
      ops.explainBalanceChange(args.studentId, args.limit)
    )
  );

  server.tool(
    'zls_prepare_create_student',
    'Stage 1 (Level 2 Write): Validate and preview creating a new student record. Returns a single-use confirmation token.',
    {
      name: z.string().min(2).max(120),
      enrolment_no: z.string().max(40).optional(),
      notes: z.string().max(300).optional(),
    },
    { readOnlyHint: false, destructiveHint: false },
    wrapTool(user, 'zls_prepare_create_student', (args) => ops.prepareCreateStudent(args))
  );

  server.tool(
    'zls_prepare_update_student',
    'Stage 1 (Level 2 Write): Validate and preview updating student master details (e.g., name/status). Requires exact student UUID and returns a single-use confirmation token.',
    {
      studentId: uuidSchema,
      name: z.string().min(2).max(120).optional(),
      status: z.enum(['active', 'archived']).optional(),
      notes: z.string().max(300).optional(),
    },
    { readOnlyHint: false, destructiveHint: false },
    wrapTool(user, 'zls_prepare_update_student', (args) => ops.prepareUpdateStudent(args))
  );

  // ---------- MODULE B: TRANSACTIONS ----------

  server.tool(
    'zls_list_transactions',
    'List ledger transactions with optional student, direction, date range (Asia/Kolkata), and pagination filters.',
    {
      studentId: uuidSchema.optional(),
      direction: z.enum(['credit', 'debit']).optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_list_transactions', (args) => ops.listTransactions(args))
  );

  server.tool(
    'zls_search_transactions',
    'Search transactions by purpose/description within caller authorized scope.',
    {
      query: z.string().min(1).max(120),
      limit: z.number().int().min(1).max(100).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_search_transactions', (args) => ops.searchTransactions(args.query, args.limit))
  );

  server.tool(
    'zls_get_transaction',
    'Get full details of a transaction including reversal linkage.',
    { transactionId: uuidSchema },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_transaction', (args) => ops.getTransaction(args.transactionId))
  );

  server.tool(
    'zls_prepare_deposit',
    'Stage 1 (Level 3 Financial): Prepare a student deposit (credit). Validates rules and returns expected balance + single-use confirmation token. Does NOT post money.',
    {
      studentId: uuidSchema,
      amount: z.number().positive(),
      purpose: z.string().min(2).max(200),
    },
    { readOnlyHint: false, destructiveHint: false },
    wrapTool(user, 'zls_prepare_deposit', (args) => ops.prepareDeposit(args))
  );

  server.tool(
    'zls_prepare_withdrawal',
    'Stage 1 (Level 3 Financial): Prepare a student withdrawal (debit). Shows overdraw warning if balance will go negative. Does NOT post money.',
    {
      studentId: uuidSchema,
      amount: z.number().positive(),
      purpose: z.string().min(2).max(200),
    },
    { readOnlyHint: false, destructiveHint: false },
    wrapTool(user, 'zls_prepare_withdrawal', (args) => ops.prepareWithdrawal(args))
  );

  server.tool(
    'zls_prepare_internal_transfer',
    'Stage 1 (Level 3 Financial): Prepare an atomic student-to-student transfer showing before/after balances for both students.',
    {
      lenderStudentId: uuidSchema,
      borrowerStudentId: uuidSchema,
      amount: z.number().positive(),
      purpose: z.string().min(2).max(200),
    },
    { readOnlyHint: false, destructiveHint: false },
    wrapTool(user, 'zls_prepare_internal_transfer', (args) => ops.prepareInternalTransfer(args))
  );

  server.tool(
    'zls_prepare_reverse_transaction',
    'Stage 1 (Level 3 Financial): Prepare a non-destructive compensating reversal linked to an original transaction. Requires reason >= 10 chars.',
    {
      transactionId: uuidSchema,
      reason: z.string().min(10).max(300),
    },
    { readOnlyHint: false, destructiveHint: true },
    wrapTool(user, 'zls_prepare_reverse_transaction', (args) => ops.prepareReverseTransaction(args))
  );

  // ---------- MODULE C: LOANS ----------

  server.tool(
    'zls_prepare_record_repayment',
    'Stage 1 (Level 3 Financial): Prepare recording an external borrower loan recovery via rpc_record_borrower_recovery.',
    {
      loanId: uuidSchema,
      amount: z.number().positive(),
      recoveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      notes: z.string().max(300).optional(),
    },
    { readOnlyHint: false, destructiveHint: false },
    wrapTool(user, 'zls_prepare_record_repayment', (args) => ops.prepareRecordRepayment(args))
  );

  server.tool(
    'zls_list_loans',
    'List external borrower loans with principal, recovered, and outstanding amounts.',
    {
      onlyOutstanding: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_list_loans', (args) => ops.listLoans(args.onlyOutstanding, args.limit))
  );

  server.tool(
    'zls_get_outstanding_loans',
    'Get only active/outstanding borrower loans with historical recovery disclaimers.',
    { limit: z.number().int().min(1).max(100).optional() },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_outstanding_loans', (args) => ops.listLoans(true, args.limit))
  );

  // ---------- MODULE D: ANALYTICS & INTELLIGENCE ----------

  server.tool(
    'zls_get_dashboard_summary',
    'Get authoritative ZLS dashboard summary scoped to the caller role (parents see linked children only).',
    {},
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_dashboard_summary', () => ops.getDashboardSummary())
  );

  server.tool(
    'zls_get_daily_summary',
    'Get daily inflows, outflows, reversals, and net movement for a date in Asia/Kolkata.',
    { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_daily_summary', (args) => ops.getDailySummary(args.date))
  );

  server.tool(
    'zls_get_monthly_summary',
    'Get monthly inflows, outflows, net movement, and transaction count with exact IST boundaries.',
    {
      year: z.number().int().min(2000).max(2100),
      month: z.number().int().min(1).max(12),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_monthly_summary', (args) => ops.getMonthlySummary(args.year, args.month))
  );

  server.tool(
    'zls_compare_periods',
    'Compare inflows, outflows, net movement, and counts between two date ranges with paise-exact deltas.',
    {
      startA: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endA: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      startB: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endB: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_compare_periods', (args) => ops.comparePeriods(args))
  );

  server.tool(
    'zls_get_negative_balances',
    'List students currently holding negative/overdrawn balances sorted by largest deficit.',
    { limit: z.number().int().min(1).max(100).optional() },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_negative_balances', (args) => ops.getNegativeBalances(args.limit))
  );

  server.tool(
    'zls_get_reconciliation_exceptions',
    'Detect ledger integrity anomalies (missing operation IDs, reversal mismatches, overdrawn accounts) with evidence only — never auto-repairs.',
    {},
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_reconciliation_exceptions', () => ops.getReconciliationExceptions())
  );

  // ---------- MODULE E: REPORTS ----------

  server.tool(
    'zls_generate_student_report',
    'Generate a structured student statement and balance explanation report.',
    {
      studentId: uuidSchema,
      limit: z.number().int().min(1).max(200).optional(),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_generate_student_report', (args) =>
      ops.explainBalanceChange(args.studentId, args.limit)
    )
  );

  server.tool(
    'zls_generate_monthly_report',
    'Generate a structured monthly cashbook summary report for the specified year and month.',
    {
      year: z.number().int().min(2000).max(2100),
      month: z.number().int().min(1).max(12),
    },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_generate_monthly_report', (args) =>
      ops.getMonthlySummary(args.year, args.month)
    )
  );

  // ---------- MODULE F & G: USERS, AUDIT & SYSTEM ----------

  server.tool(
    'zls_get_current_user_permissions',
    'Return authenticated user role, scope, and permitted MCP tools.',
    {},
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_current_user_permissions', async () => ({
      userId: user.userId,
      fullName: user.fullName,
      role: user.role,
      rawRole: user.rawRole,
      correlationId: user.correlationId,
      allowedTools: getAllowedToolsForRole(user.role).map((t) => ({
        name: t.name,
        module: t.module,
        level: t.level,
        isWrite: t.isWrite,
      })),
    }))
  );

  server.tool(
    'zls_prepare_assign_role',
    'Stage 1 (Level 3 Admin): Prepare assigning a user role (owner/manager/staff) via trusted admin_set_user_role RPC. Owner/Super Admin only.',
    {
      targetUserId: uuidSchema,
      newRole: z.enum(['owner', 'manager', 'staff']),
    },
    { readOnlyHint: false, destructiveHint: true },
    wrapTool(user, 'zls_prepare_assign_role', (args) => ops.prepareAssignRole(args))
  );

  server.tool(
    'zls_list_users',
    'List ZLS user profiles (Super Admin only; never exposes password hashes or tokens).',
    { limit: z.number().int().min(1).max(100).optional() },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_list_users', (args) => ops.listUsers(args.limit))
  );

  server.tool(
    'zls_get_audit_history',
    'Read immutable ZLS audit logs (read-only; audit history can never be modified or deleted).',
    { limit: z.number().int().min(1).max(100).optional() },
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_audit_history', (args) => ops.getAuditHistory(args.limit))
  );

  server.tool(
    'zls_get_system_status',
    'Return ZLS MCP server health, timezone, and caller authorization status.',
    {},
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_system_status', async () => ({
      status: 'healthy',
      server: 'zls-mcp-server',
      version: '1.0.0',
      userRole: user.role,
      correlationId: user.correlationId,
      timestamp: new Date().toISOString(),
    }))
  );

  server.tool(
    'zls_get_available_modules',
    'List active ZLS MCP modules and permissions available to the caller.',
    {},
    { readOnlyHint: true, idempotentHint: true },
    wrapTool(user, 'zls_get_available_modules', async () => {
      const allowed = getAllowedToolsForRole(user.role);
      const modules = Array.from(new Set(allowed.map((t) => t.module)));
      return { role: user.role, modules, toolCount: allowed.length };
    })
  );

  // ---------- STAGE 2: GENERIC CONFIRM & EXECUTE ----------

  server.tool(
    'zls_confirm_operation',
    'Stage 2 (Commit): Verify single-use confirmation token, caller identity, expiry, unchanged entity state, and idempotency key, then execute the authoritative ZLS RPC.',
    {
      confirmationToken: z.string().min(10),
      idempotencyKey: uuidSchema.optional(),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    wrapTool(user, 'zls_confirm_operation', (args) => ops.confirmOperation(args))
  );
}
