import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/**
 * Reusable analysis prompts for ChatGPT MCP.
 * Prompts guide analysis ONLY — they never auto-execute financial writes.
 */
export function registerAllPrompts(server: McpServer): void {
  server.prompt(
    'daily-reconciliation',
    'Run a structured daily cashbook reconciliation summary for today (Asia/Kolkata).',
    {},
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Call zls_get_daily_summary and zls_get_reconciliation_exceptions. Present gross inflows, gross outflows, net movement, reversals, and any integrity exceptions clearly. Do not execute any write operations.',
          },
        },
      ],
    })
  );

  server.prompt(
    'overdrawn-audit',
    'Identify all students with negative balances and summarize recovery priorities.',
    {},
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Call zls_get_negative_balances. List the overdrawn students sorted by deficit magnitude, total deficit in INR, and recommend follow-up actions without modifying any records.',
          },
        },
      ],
    })
  );

  server.prompt(
    'monthly-closing-check',
    'Compare the current month against the previous month and inspect reconciliation health.',
    { year: z.string(), month: z.string() },
    ({ year, month }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Call zls_get_monthly_summary for year=${year}, month=${month}, plus zls_get_reconciliation_exceptions. Summarize cash inflows, outflows, net movement, reversal counts, and any audit blockers before closing the period.`,
          },
        },
      ],
    })
  );

  server.prompt(
    'student-financial-review',
    'Explain a student’s exact balance and chronological activity.',
    { studentQuery: z.string() },
    ({ studentQuery }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Search for student "${studentQuery}" using zls_search_students. If ambiguous, list candidates with UUIDs and ask me to pick one. Once unambiguous, call zls_explain_balance_change and summarize credits, debits, reversals, and exact balance.`,
          },
        },
      ],
    })
  );

  server.prompt(
    'loan-outstanding-review',
    'Summarize active external borrower loans and total outstanding receivables.',
    {},
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Call zls_get_outstanding_loans. Present total outstanding receivables, count of active loans, largest exposures, and include the historical recovery disclaimer.',
          },
        },
      ],
    })
  );

  server.prompt(
    'transaction-investigation',
    'Investigate a specific transaction and its reversal linkage.',
    { transactionId: z.string() },
    ({ transactionId }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Call zls_get_transaction for transactionId="${transactionId}". Summarize parties, direction, amount, date, purpose, reversal status, and operation ID traceability.`,
          },
        },
      ],
    })
  );
}
