import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAllowedToolsForRole } from '../permissions/rbac.js';
import { ZlsOperationsService } from '../services/zlsOperations.js';
import { AuthenticatedZlsUser } from '../types.js';
import { todayInTimezone } from '../validation/money.js';

export function registerAllResources(
  server: McpServer,
  ops: ZlsOperationsService,
  user: AuthenticatedZlsUser,
  timezone = 'Asia/Kolkata'
): void {
  server.resource(
    'zls-schema-overview',
    'zls://schema/overview',
    { mimeType: 'application/json', description: 'High-level ZLS ledger domain schema and RPC catalog.' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              system: 'Zainussunna Ledger System (ZLS)',
              backend: 'Supabase PostgreSQL + RLS + SECURITY DEFINER RPCs',
              tables: [
                'profiles',
                'parent_students',
                'students',
                'transactions',
                'internal_loans',
                'internal_loan_repayments',
                'borrowers',
                'borrower_loans',
                'recoveries',
                'audit_logs',
              ],
              views: ['student_balances', 'student_ledger_view'],
              authoritativeRpcs: [
                'rpc_post_transaction',
                'rpc_post_bulk_transactions',
                'rpc_reverse_transaction',
                'rpc_post_internal_transfer',
                'rpc_repay_internal_loan',
                'rpc_record_borrower_recovery',
                'admin_set_user_role',
              ],
            },
            null,
            2
          ),
        },
      ],
    })
  );

  server.resource(
    'zls-dashboard-summary',
    'zls://dashboard/summary',
    { mimeType: 'application/json', description: 'Role-scoped dashboard summary (parents see linked children only).' },
    async (uri) => {
      const summary = await ops.getDashboardSummary();
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) }],
      };
    }
  );

  server.resource(
    'zls-accounts-health',
    'zls://accounts/health',
    { mimeType: 'application/json', description: 'Overdrawn & account health summary (staff roles only).' },
    async (uri) => {
      if (user.role === 'parent') {
        const own = await ops.getDashboardSummary();
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify({ scope: 'linked_children_only', summary: own }, null, 2),
            },
          ],
        };
      }
      const neg = await ops.getNegativeBalances(25);
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(neg, null, 2) }],
      };
    }
  );

  server.resource(
    'zls-financial-period-summary',
    'zls://financial/period-summary',
    { mimeType: 'application/json', description: 'Current month financial summary in Asia/Kolkata.' },
    async (uri) => {
      if (user.role === 'parent') {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify({ error: 'FORBIDDEN', message: 'Global period summary is restricted to staff roles.' }),
            },
          ],
        };
      }
      const today = todayInTimezone(timezone);
      const [y, m] = today.split('-').map(Number);
      const summary = await ops.getMonthlySummary(y, m);
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) }],
      };
    }
  );

  server.resource(
    'zls-available-modules',
    'zls://system/available-modules',
    { mimeType: 'application/json', description: 'Modules and tools accessible to the authenticated caller.' },
    async (uri) => {
      const tools = getAllowedToolsForRole(user.role);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ role: user.role, toolCount: tools.length, tools: tools.map((t) => t.name) }, null, 2),
          },
        ],
      };
    }
  );
}
