import { AnyZlsRole, AuthenticatedZlsUser, CanonicalRole, ToolRegistryMeta } from '../types.js';

const ALL_ROLES: CanonicalRole[] = ['super_admin', 'admin', 'faculty', 'parent'];
const STAFF_ROLES: CanonicalRole[] = ['super_admin', 'admin', 'faculty'];
const FINANCIAL_ADMIN_ROLES: CanonicalRole[] = ['super_admin', 'admin'];
const SUPER_ADMIN_ONLY: CanonicalRole[] = ['super_admin'];

export function normalizeRole(rawRole: string | null | undefined): CanonicalRole {
  switch (rawRole) {
    case 'super_admin':
    case 'owner':
      return 'super_admin';
    case 'admin':
    case 'manager':
      return 'admin';
    case 'faculty':
    case 'staff':
      return 'faculty';
    case 'parent':
    default:
      return 'parent';
  }
}

export function canAccessFinancialWrites(role: AnyZlsRole): boolean {
  return FINANCIAL_ADMIN_ROLES.includes(normalizeRole(role));
}

export function isSuperAdmin(role: AnyZlsRole): boolean {
  return normalizeRole(role) === 'super_admin';
}

export const TOOL_PERMISSION_REGISTRY: Record<string, ToolRegistryMeta> = {
  // Module A — Students
  zls_list_students: {
    name: 'zls_list_students',
    module: 'students',
    description: 'List students within caller scope (parents only see linked children).',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_search_students: {
    name: 'zls_search_students',
    module: 'students',
    description: 'Normalized & phonetic student search returning ranked candidate UUIDs.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_get_student_profile: {
    name: 'zls_get_student_profile',
    module: 'students',
    description: 'Get student profile, current authoritative balance, and summary.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_get_student_balance: {
    name: 'zls_get_student_balance',
    module: 'students',
    description: 'Get exact paise-level balance for an authorized student UUID.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_get_student_transactions: {
    name: 'zls_get_student_transactions',
    module: 'students',
    description: 'Get paginated chronological transactions for an authorized student.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_explain_balance_change: {
    name: 'zls_explain_balance_change',
    module: 'analytics',
    description: 'Chronologically explain how a student reached their current balance (paise-exact).',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_prepare_create_student: {
    name: 'zls_prepare_create_student',
    module: 'students',
    description: 'Stage 1: Validate and prepare creating a new student record.',
    level: 2,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },
  zls_prepare_update_student: {
    name: 'zls_prepare_update_student',
    module: 'students',
    description: 'Stage 1: Validate and prepare updating student master fields (e.g., name). Requires exact UUID.',
    level: 2,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },

  // Module B — Transactions
  zls_list_transactions: {
    name: 'zls_list_transactions',
    module: 'transactions',
    description: 'List transactions with filters (student, direction, date range, pagination).',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_search_transactions: {
    name: 'zls_search_transactions',
    module: 'transactions',
    description: 'Search transactions by purpose/description/ID within caller scope.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_get_transaction: {
    name: 'zls_get_transaction',
    module: 'transactions',
    description: 'Get full transaction details including reversal linkage.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_prepare_deposit: {
    name: 'zls_prepare_deposit',
    module: 'transactions',
    description: 'Stage 1: Prepare a validated student deposit (credit). Does NOT post money.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },
  zls_prepare_withdrawal: {
    name: 'zls_prepare_withdrawal',
    module: 'transactions',
    description: 'Stage 1: Prepare a validated student withdrawal (debit). Does NOT post money.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },
  zls_prepare_internal_transfer: {
    name: 'zls_prepare_internal_transfer',
    module: 'transactions',
    description: 'Stage 1: Prepare an atomic student-to-student internal transfer.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },
  zls_prepare_reverse_transaction: {
    name: 'zls_prepare_reverse_transaction',
    module: 'transactions',
    description: 'Stage 1: Prepare a compensating reversal linked to an original transaction with mandatory reason.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },

  // Module C — Loans & Borrowers
  zls_list_loans: {
    name: 'zls_list_loans',
    module: 'loans',
    description: 'List external borrower loans and internal student loans.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },
  zls_get_outstanding_loans: {
    name: 'zls_get_outstanding_loans',
    module: 'loans',
    description: 'List active loans with outstanding balances and aging disclaimers.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },
  zls_prepare_record_repayment: {
    name: 'zls_prepare_record_repayment',
    module: 'loans',
    description: 'Stage 1: Prepare an internal loan repayment or external borrower recovery.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },

  // Module D — Analytics & Intelligence
  zls_get_dashboard_summary: {
    name: 'zls_get_dashboard_summary',
    module: 'analytics',
    description: 'Authoritative dashboard summary (scoped by role; parents see linked children only).',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_get_daily_summary: {
    name: 'zls_get_daily_summary',
    module: 'analytics',
    description: 'Daily inflows, outflows, reversals, and net movement for a calendar date in Asia/Kolkata.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },
  zls_get_monthly_summary: {
    name: 'zls_get_monthly_summary',
    module: 'analytics',
    description: 'Monthly inflows, outflows, net movement, and transaction counts.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },
  zls_compare_periods: {
    name: 'zls_compare_periods',
    module: 'analytics',
    description: 'Compare two date ranges with paise-exact deltas.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },
  zls_get_negative_balances: {
    name: 'zls_get_negative_balances',
    module: 'analytics',
    description: 'List students currently holding negative/overdrawn balances.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },
  zls_get_reconciliation_exceptions: {
    name: 'zls_get_reconciliation_exceptions',
    module: 'analytics',
    description: 'Detect integrity anomalies without auto-modifying historical records.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },

  // Module E — Reports
  zls_generate_student_report: {
    name: 'zls_generate_student_report',
    module: 'reports',
    description: 'Generate structured student statement/balance report for a bounded date range.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
    parentScoped: true,
  },
  zls_generate_monthly_report: {
    name: 'zls_generate_monthly_report',
    module: 'reports',
    description: 'Generate structured monthly cashbook summary report.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: STAFF_ROLES,
  },

  // Module F — Users & Roles
  zls_get_current_user_permissions: {
    name: 'zls_get_current_user_permissions',
    module: 'users',
    description: 'Return current authenticated user role and accessible tools.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
  },
  zls_list_users: {
    name: 'zls_list_users',
    module: 'users',
    description: 'List ZLS user profiles (no password hashes, tokens, or secrets).',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: SUPER_ADMIN_ONLY,
  },
  zls_prepare_assign_role: {
    name: 'zls_prepare_assign_role',
    module: 'users',
    description: 'Stage 1: Prepare changing a user role via trusted admin_set_user_role RPC.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: SUPER_ADMIN_ONLY,
  },

  // Module G — Audit & System
  zls_get_audit_history: {
    name: 'zls_get_audit_history',
    module: 'audit',
    description: 'Read immutable audit logs (cannot modify or delete).',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },
  zls_get_system_status: {
    name: 'zls_get_system_status',
    module: 'system',
    description: 'Health check and active module availability for caller.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
  },
  zls_get_available_modules: {
    name: 'zls_get_available_modules',
    module: 'system',
    description: 'List modules and tools permitted for the authenticated caller.',
    level: 1,
    isWrite: false,
    requiresConfirmation: false,
    allowedRoles: ALL_ROLES,
  },

  // Stage 2 — Generic Confirmation Commit Tool
  zls_confirm_operation: {
    name: 'zls_confirm_operation',
    module: 'confirmations',
    description: 'Stage 2: Verify single-use confirmation token, state hash, and idempotency key, then execute prepared operation.',
    level: 3,
    isWrite: true,
    requiresConfirmation: true,
    allowedRoles: FINANCIAL_ADMIN_ROLES,
  },
};

export function assertToolPermission(user: AuthenticatedZlsUser, toolName: string): ToolRegistryMeta {
  const meta = TOOL_PERMISSION_REGISTRY[toolName];
  if (!meta) {
    throw new Error(`UNKNOWN_TOOL: Tool "${toolName}" is not registered`);
  }
  if (!user.isActive) {
    throw new Error('FORBIDDEN: User account is deactivated');
  }
  if (!meta.allowedRoles.includes(user.role)) {
    throw new Error(
      `FORBIDDEN: Role "${user.role}" is not permitted to invoke "${toolName}" (requires: ${meta.allowedRoles.join(', ')})`
    );
  }
  return meta;
}

export function getAllowedToolsForRole(role: CanonicalRole): ToolRegistryMeta[] {
  return Object.values(TOOL_PERMISSION_REGISTRY).filter((t) => t.allowedRoles.includes(role));
}
