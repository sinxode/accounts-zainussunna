# ZLS MCP Tool, Resource & Prompt Reference

## Tools (29 Registered)

### Module A — Students
| Tool | Level | Write | Confirmation | Description |
|---|---:|---|---|---|
| `zls_list_students` | 1 | No | No | Paginated list scoped by RLS |
| `zls_search_students` | 1 | No | No | Phonetic/normalized ranked search (discovery only) |
| `zls_get_student_profile` | 1 | No | No | Profile + authoritative balance |
| `zls_get_student_balance` | 1 | No | No | Exact paise-level balance |
| `zls_get_student_transactions` | 1 | No | No | Paginated chronological student ledger |
| `zls_explain_balance_change` | 1 | No | No | Chronological balance explanation (no fabricated opening balance) |
| `zls_prepare_update_student` | 2 | Yes | Token | Stage 1 preview for student name/status/category update |

### Module B — Transactions
| Tool | Level | Write | Confirmation | Description |
|---|---:|---|---|---|
| `zls_list_transactions` | 1 | No | No | Filter by student, direction, IST date range |
| `zls_search_transactions` | 1 | No | No | Search by purpose/description |
| `zls_get_transaction` | 1 | No | No | Full record + reversal linkage |
| `zls_prepare_deposit` | 3 | Yes | Token | Stage 1 deposit preview |
| `zls_prepare_withdrawal` | 3 | Yes | Token | Stage 1 withdrawal preview + overdraw warning |
| `zls_prepare_internal_transfer` | 3 | Yes | Token | Stage 1 atomic student-to-student transfer |
| `zls_prepare_reverse_transaction` | 3 | Yes | Token | Stage 1 compensating reversal (reason >= 10 chars) |

### Module C — Loans
| Tool | Level | Write | Confirmation |
|---|---:|---|---|
| `zls_list_loans` | 1 | No | No |
| `zls_get_outstanding_loans` | 1 | No | No |

### Module D — Analytics & Intelligence
| Tool | Level | Write | Confirmation |
|---|---:|---|---|
| `zls_get_dashboard_summary` | 1 | No | No |
| `zls_get_daily_summary` | 1 | No | No |
| `zls_get_monthly_summary` | 1 | No | No |
| `zls_compare_periods` | 1 | No | No |
| `zls_get_negative_balances` | 1 | No | No |
| `zls_get_reconciliation_exceptions` | 1 | No | No |

### Module E, F, G & Stage 2 Commit
| Tool | Level | Write | Confirmation |
|---|---:|---|---|
| `zls_generate_student_report` | 1 | No | No |
| `zls_generate_monthly_report` | 1 | No | No |
| `zls_get_current_user_permissions` | 1 | No | No |
| `zls_list_users` | 1 | No | No |
| `zls_get_audit_history` | 1 | No | No |
| `zls_get_system_status` | 1 | No | No |
| `zls_get_available_modules` | 1 | No | No |
| `zls_confirm_operation` | 3 | Yes | Single-use HMAC token + idempotency key |

## Resources (5)
- `zls://schema/overview`
- `zls://dashboard/summary` (role-scoped)
- `zls://accounts/health` (role-scoped)
- `zls://financial/period-summary` (staff-only)
- `zls://system/available-modules`

## Prompts (6)
- `daily-reconciliation`, `overdrawn-audit`, `monthly-closing-check`, `student-financial-review`, `loan-outstanding-review`, `transaction-investigation`
