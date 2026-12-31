# ZLS MCP Per-Tool Permission Matrix

Canonical role mapping: `owner` → `super_admin`, `manager` → `admin`, `staff` → `faculty`, `parent` → `parent`.

| Tool / Resource | Super Admin | Admin | Faculty | Parent |
|---|:---:|:---:|:---:|:---:|
| `zls_list_students` | All | All | All | Linked children only |
| `zls_search_students` | All | All | All | Linked children only |
| `zls_get_student_profile` | All | All | All | Linked children only |
| `zls_get_student_balance` | All | All | All | Linked children only |
| `zls_get_student_transactions` | All | All | All | Linked children only |
| `zls_explain_balance_change` | All | All | All | Linked children only |
| `zls_list_transactions` | All | All | All | Linked children only |
| `zls_get_dashboard_summary` | Global | Global | Global | Linked children only |
| `zls_get_daily_summary` | Yes | Yes | Yes | Denied |
| `zls_get_monthly_summary` | Yes | Yes | Yes | Denied |
| `zls_compare_periods` | Yes | Yes | Yes | Denied |
| `zls_get_negative_balances` | Yes | Yes | Yes | Denied |
| `zls_get_reconciliation_exceptions` | Yes | Yes | Yes | Denied |
| `zls_list_loans` / `zls_get_outstanding_loans` | Yes | Yes | Yes | Denied |
| `zls_get_audit_history` | Yes | Yes | Denied | Denied |
| `zls_list_users` | Yes | Denied | Denied | Denied |
| `zls_prepare_update_student` | Yes | Yes | Denied | Denied |
| `zls_prepare_deposit` / `withdrawal` / `internal_transfer` / `reverse_transaction` | Yes | Yes | Denied | Denied |
| `zls_confirm_operation` | Yes | Yes | Denied | Denied |
| `zls_prepare_assign_role` | Yes | Denied | Denied | Denied |
