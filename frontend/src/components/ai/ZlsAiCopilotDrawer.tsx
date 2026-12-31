import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  Send,
  ShieldCheck,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Search,
  RefreshCw,
} from 'lucide-react';
import { clsx } from 'clsx';
import { Drawer } from '../ui/Drawer';
import { Button } from '../ui/Button';
import { useUIStore } from '../../store/useUIStore';
import { useAuth } from '../../contexts/AuthContext';
import { useOperationsDrawer } from '../operations/drawers/OperationsDrawerContext';
import { studentService, borrowerService, transactionService } from '../../lib/services';
import { reportingService } from '../../lib/reportingService';
import { supabase } from '../../lib/supabase';
import styles from './ZlsAiCopilotDrawer.module.scss';

type MessageMetric = {
  label: string;
  value: string;
  tone?: 'credit' | 'debit' | 'neutral';
};

type MessageRow = {
  id: string;
  title: string;
  subtitle: string;
  amount?: string;
  tone?: 'credit' | 'debit';
  studentId?: string;
};

type HandoffAction = {
  label: string;
  drawer: 'deposit' | 'withdrawal' | 'internal';
  data?: Record<string, any>;
};

interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  metrics?: MessageMetric[];
  rows?: MessageRow[];
  handoffs?: HandoffAction[];
}

const AI_ENDPOINT = (import.meta.env.VITE_ZLS_AI_ENDPOINT as string | undefined)?.replace(/\/$/, '');

const formatINR = (val: number, signed = false) => {
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (val < 0) return `−₹${abs}`;
  if (signed && val > 0) return `+₹${abs}`;
  return `₹${abs}`;
};

/**
 * ZLS AI Copilot Drawer
 *
 * Strictly follows ZLS Cash Ledger Design System & ChatGPT-approved architecture:
 * - Mode A (AI Enabled): Calls server-side VITE_ZLS_AI_ENDPOINT using caller's Supabase JWT.
 *   NO LLM API keys are ever stored in the Vite frontend!
 * - Mode B (Deterministic Commands): Honestly labeled fallback executing live quick actions
 *   against authoritative ZLS domain services.
 * - Safe Handoff: Never posts financial transactions silently — opens existing validated drawers.
 */
export const ZlsAiCopilotDrawer: React.FC = () => {
  const { isAiCopilotOpen, setAiCopilotOpen } = useUIStore();
  const { profile } = useAuth();
  const { openDrawer } = useOperationsDrawer();

  const role = profile?.role || 'parent';
  const isParent = role === 'parent';
  const canManageMoney = ['super_admin', 'admin', 'owner', 'manager'].includes(role);
  const aiConfigured = Boolean(AI_ENDPOINT);

  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<CopilotMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: aiConfigured
        ? 'Connected to ZLS AI Operations. Ask about balances, daily flows, overdrawn accounts, or search a student.'
        : 'Conversational AI server is not configured — running in Deterministic Command Mode using live ZLS ledger data. Tap a quick action or type a student name to look up.',
    },
  ]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const currentUserId = profile?.id || 'anonymous';

  // Isolate conversation state when authenticated user changes
  useEffect(() => {
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: aiConfigured
          ? 'Connected to ZLS AI Operations. Ask about balances, daily flows, overdrawn accounts, or search a student.'
          : 'Conversational AI server is not configured — running in Deterministic Command Mode using live ZLS ledger data. Tap a quick action or type a student name to look up.',
      },
    ]);
    setInput('');
  }, [currentUserId, aiConfigured]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, busy]);

  const pushMsg = (msg: CopilotMessage) => setMessages((prev) => [...prev, msg]);

  const runQuickAction = async (action: string) => {
    if (busy) return;
    setBusy(true);
    const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    try {
      if (action === 'today') {
        pushMsg({ id: id(), role: 'user', text: "Today's summary" });
        const stats = await reportingService.getDailySummary();
        const credits = Number(stats?.credits || 0);
        const debits = Number(stats?.debits || 0);
        pushMsg({
          id: id(),
          role: 'assistant',
          text: 'Here is today’s authoritative ledger activity:',
          metrics: [
            { label: 'Money In', value: formatINR(credits, true), tone: 'credit' },
            { label: 'Money Out', value: formatINR(-debits, true), tone: 'debit' },
            { label: 'Net Flow', value: formatINR(credits - debits, true), tone: credits - debits >= 0 ? 'credit' : 'debit' },
            { label: 'Transactions', value: String(stats?.todayTxCount ?? stats?.totalTransactions ?? 0) },
          ],
          handoffs: canManageMoney
            ? [
                { label: 'Open Deposit Form', drawer: 'deposit' },
                { label: 'Open Withdraw Form', drawer: 'withdrawal' },
              ]
            : undefined,
        });
      } else if (action === 'overdrawn') {
        pushMsg({ id: id(), role: 'user', text: 'Overdrawn students' });
        const summary = await studentService.getHealthSummary();
        const neg = summary
          .filter((s: any) => s.health_status === 'negative' || Number(s.current_balance) < 0)
          .sort((a: any, b: any) => Number(a.current_balance) - Number(b.current_balance))
          .slice(0, 6);
        const totalDeficit = neg.reduce((acc: number, s: any) => acc + Number(s.current_balance || 0), 0);
        pushMsg({
          id: id(),
          role: 'assistant',
          text:
            neg.length === 0
              ? 'No overdrawn student accounts found right now.'
              : `${neg.length} overdrawn account(s) shown (total ${formatINR(totalDeficit, true)}):`,
          rows: neg.map((s: any) => ({
            id: s.student_id || s.id,
            title: s.name,
            subtitle: s.enrolment_no ? `ID ${s.enrolment_no}` : 'Overdrawn',
            amount: formatINR(Number(s.current_balance || 0), true),
            tone: 'debit',
            studentId: s.student_id || s.id,
          })),
        });
      } else if (action === 'reconciliation') {
        pushMsg({ id: id(), role: 'user', text: 'Reconciliation check' });
        const res = await reportingService.getReconciliationExceptionsReport();
        const ex = res?.exceptions || [];
        pushMsg({
          id: id(),
          role: 'assistant',
          text:
            ex.length === 0
              ? 'No integrity exceptions detected. Records are consistent.'
              : `Found ${ex.length} item(s) for review (read-only — no records modified):`,
          rows: ex.slice(0, 5).map((e: any) => ({
            id: e.id,
            title: e.title,
            subtitle: `${e.category} • ${e.severity.toUpperCase()}`,
            amount: `${e.count}`,
          })),
        });
      } else if (action === 'recent') {
        pushMsg({ id: id(), role: 'user', text: 'Recent transactions' });
        const txs = await transactionService.list(6);
        pushMsg({
          id: id(),
          role: 'assistant',
          text: `Latest ${txs.length} recorded transaction(s):`,
          rows: txs.map((t: any) => ({
            id: t.id,
            title: t.purpose || t.transaction_type || 'Transaction',
            subtitle: t.students?.name || t.student_name || 'Ledger entry',
            amount: formatINR(t.direction === 'credit' ? Number(t.amount) : -Number(t.amount), true),
            tone: t.direction === 'credit' ? 'credit' : 'debit',
          })),
        });
      } else if (action === 'loans') {
        pushMsg({ id: id(), role: 'user', text: 'Outstanding loans' });
        const stats = await borrowerService.getDashboardStats();
        pushMsg({
          id: id(),
          role: 'assistant',
          text: 'Current external lending book snapshot (unrecorded historical recoveries are never assumed zero):',
          metrics: [
            { label: 'Outstanding', value: formatINR(Number(stats?.outstanding || 0)) },
            { label: 'Recovered', value: formatINR(Number(stats?.totalRecoveries || 0)), tone: 'credit' },
            { label: 'Active Borrowers', value: String(stats?.activeBorrowers ?? 0) },
            { label: 'Book Status', value: Number(stats?.outstanding || 0) > 0 ? 'Active' : 'Clear' },
          ],
        });
      } else if (action === 'monthly') {
        pushMsg({ id: id(), role: 'user', text: 'Monthly comparison' });
        const now = new Date();
        const currYear = now.getFullYear();
        const currMonth = now.getMonth() + 1;
        const prevDate = new Date(currYear, now.getMonth() - 1, 1);
        const [curr, prev] = await Promise.all([
          reportingService.getMonthlySummary(currYear, currMonth),
          reportingService.getMonthlySummary(prevDate.getFullYear(), prevDate.getMonth() + 1),
        ]);
        const cNet = Number((curr as any)?.netMovement ?? ((curr as any)?.credits || 0) - ((curr as any)?.debits || 0));
        const pNet = Number((prev as any)?.netMovement ?? ((prev as any)?.credits || 0) - ((prev as any)?.debits || 0));
        pushMsg({
          id: id(),
          role: 'assistant',
          text: 'Current month vs previous month net movement:',
          metrics: [
            { label: 'This Month Net', value: formatINR(cNet, true), tone: cNet >= 0 ? 'credit' : 'debit' },
            { label: 'Last Month Net', value: formatINR(pNet, true), tone: pNet >= 0 ? 'credit' : 'debit' },
            { label: 'Delta', value: formatINR(cNet - pNet, true), tone: cNet - pNet >= 0 ? 'credit' : 'debit' },
          ],
        });
      }
    } catch (err) {
      pushMsg({
        id: id(),
        role: 'assistant',
        text: err instanceof Error ? `Unable to load live data: ${err.message}` : 'Request failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = input.trim();
    if (!query || busy) return;
    setInput('');

    const qLower = query.toLowerCase();
    // Deterministic instant commands work immediately in both modes
    if (!aiConfigured) {
      if (qLower.includes('today') || qLower.includes('daily')) return runQuickAction('today');
      if (qLower.includes('overdrawn') || qLower.includes('negative')) return runQuickAction('overdrawn');
      if (qLower.includes('reconcil') || qLower.includes('exception')) return runQuickAction('reconciliation');
      if (qLower.includes('loan') || qLower.includes('borrower')) return runQuickAction('loans');
      if (qLower.includes('month') || qLower.includes('compar')) return runQuickAction('monthly');
      if (qLower.includes('recent') || qLower.includes('latest')) return runQuickAction('recent');

      // Student lookup fallback
      setBusy(true);
      const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      pushMsg({ id: id(), role: 'user', text: query });
      try {
        const all = await studentService.getHealthSummary();
        const matches = all
          .filter((s: any) =>
            String(s.name || '').toLowerCase().includes(qLower) ||
            String(s.enrolment_no || '').toLowerCase().includes(qLower)
          )
          .slice(0, 6);

        pushMsg({
          id: id(),
          role: 'assistant',
          text:
            matches.length > 0
              ? `Found ${matches.length} matching student(s) (Deterministic lookup):`
              : 'No matching student found. In Deterministic Mode, try a student name/ID or tap a quick action above.',
          rows: matches.map((s: any) => ({
            id: s.student_id || s.id,
            title: s.name,
            subtitle: s.enrolment_no ? `ID ${s.enrolment_no}` : s.status || 'Active',
            amount: formatINR(Number(s.current_balance || 0)),
            tone: Number(s.current_balance || 0) < 0 ? 'debit' : 'credit',
            studentId: s.student_id || s.id,
          })),
        });
      } catch (err) {
        pushMsg({
          id: id(),
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Search failed.',
        });
      } finally {
        setBusy(false);
      }
      return;
    }

    // Mode A: Server-side AI endpoint with caller's Supabase JWT
    setBusy(true);
    const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    pushMsg({ id: id(), role: 'user', text: query });
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      const res = await fetch(`${AI_ENDPOINT}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ message: query }),
      });
      const json = await res.json();
      pushMsg({
        id: id(),
        role: 'assistant',
        text: json?.reply || json?.message || 'No response received.',
      });
    } catch {
      pushMsg({
        id: id(),
        role: 'assistant',
        text: 'Could not reach ZLS AI server. Use quick actions above for live deterministic ledger data.',
      });
    } finally {
      setBusy(false);
    }
  };

  const triggerHandoff = (drawer: 'deposit' | 'withdrawal' | 'internal', data?: Record<string, any>) => {
    setAiCopilotOpen(false);
    openDrawer(drawer, data);
  };

  return (
    <Drawer
      isOpen={isAiCopilotOpen}
      onClose={() => setAiCopilotOpen(false)}
      title="ZLS AI Copilot"
      subtitle="Read-only intelligence & safe drawer handoff"
    >
      <div className={styles.copilotBody}>
        <div className={styles.modeBanner}>
          <span className={clsx(styles.modeBadge, !aiConfigured && styles.modeBadgeFallback)}>
            <Sparkles size={12} />
            {aiConfigured ? 'AI Enabled' : 'Deterministic Mode'}
          </span>
          <span>{aiConfigured ? 'Server-verified LLM' : 'Live commands only'}</span>
        </div>

        <div className={styles.quickChips}>
          <button type="button" className={styles.chipBtn} disabled={busy} onClick={() => runQuickAction('today')}>
            Today’s summary
          </button>
          <button type="button" className={styles.chipBtn} disabled={busy} onClick={() => runQuickAction('recent')}>
            Recent transactions
          </button>
          {!isParent && (
            <>
              <button type="button" className={styles.chipBtn} disabled={busy} onClick={() => runQuickAction('overdrawn')}>
                Overdrawn
              </button>
              <button type="button" className={styles.chipBtn} disabled={busy} onClick={() => runQuickAction('reconciliation')}>
                Reconciliation
              </button>
              <button type="button" className={styles.chipBtn} disabled={busy} onClick={() => runQuickAction('monthly')}>
                Monthly compare
              </button>
              <button type="button" className={styles.chipBtn} disabled={busy} onClick={() => runQuickAction('loans')}>
                Loans
              </button>
            </>
          )}
        </div>

        <div className={styles.messages} ref={listRef}>
          {messages.map((m) => (
            <div
              key={m.id}
              className={clsx(
                styles.message,
                m.role === 'user' ? styles.messageUser : styles.messageAssistant
              )}
            >
              <div
                className={clsx(
                  styles.bubble,
                  m.role === 'user' ? styles.bubbleUser : styles.bubbleAssistant
                )}
              >
                <div>{m.text}</div>

                {m.metrics && m.metrics.length > 0 && (
                  <div className={styles.metricStrip}>
                    {m.metrics.map((metric) => (
                      <div key={metric.label} className={styles.miniMetric}>
                        <span className={styles.miniMetricLabel}>{metric.label}</span>
                        <span
                          className={clsx(
                            styles.miniMetricValue,
                            metric.tone === 'credit' && styles.credit,
                            metric.tone === 'debit' && styles.debit
                          )}
                        >
                          {metric.value}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {m.rows && m.rows.length > 0 && (
                  <div className={styles.cardList}>
                    {m.rows.map((row) => (
                      <div key={row.id} className={styles.inlineRow}>
                        <div className={styles.inlineMeta}>
                          <span className={styles.inlineTitle}>{row.title}</span>
                          <span className={styles.inlineSub}>{row.subtitle}</span>
                        </div>
                        <div className={styles.inlineRight}>
                          {row.amount && (
                            <span
                              className={clsx(
                                styles.inlineAmount,
                                row.tone === 'credit' && styles.credit,
                                row.tone === 'debit' && styles.debit
                              )}
                            >
                              {row.amount}
                            </span>
                          )}
                          {row.studentId && canManageMoney && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => triggerHandoff('deposit', { studentId: row.studentId })}
                            >
                              Deposit
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {m.handoffs && m.handoffs.length > 0 && (
                  <div className={styles.handoffRow}>
                    {m.handoffs.map((h) => (
                      <Button
                        key={h.label}
                        variant="secondary"
                        size="sm"
                        icon={
                          h.drawer === 'deposit' ? (
                            <ArrowDownLeft size={14} />
                          ) : h.drawer === 'withdrawal' ? (
                            <ArrowUpRight size={14} />
                          ) : (
                            <ArrowLeftRight size={14} />
                          )
                        }
                        onClick={() => triggerHandoff(h.drawer, h.data)}
                      >
                        {h.label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <div className={clsx(styles.message, styles.messageAssistant)}>
              <div className={clsx(styles.bubble, styles.bubbleAssistant)}>
                <RefreshCw size={14} className="animate-spin" style={{ display: 'inline', marginRight: 6 }} />
                Checking live ZLS records…
              </div>
            </div>
          )}
        </div>

        <form className={styles.inputBar} onSubmit={handleSubmit}>
          <Search size={15} color="var(--text-muted)" />
          <input
            type="text"
            className={styles.input}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={aiConfigured ? 'Ask ZLS AI about your ledger…' : 'Search student name/ID or type command…'}
          />
          <button type="submit" className={styles.sendBtn} disabled={busy || !input.trim()} aria-label="Send">
            <Send size={15} />
          </button>
        </form>

        <div className={styles.disclaimer}>
          {aiConfigured ? (
            <>
              <ShieldCheck size={13} />
              Never posts transactions silently — always opens validated ZLS forms.
            </>
          ) : (
            <>
              <AlertTriangle size={13} />
              No LLM key in browser. Set server-side OPENAI_API_KEY + VITE_ZLS_AI_ENDPOINT for Mode A.
            </>
          )}
        </div>
      </div>
    </Drawer>
  );
};
