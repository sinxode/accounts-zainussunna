import { randomUUID } from 'node:crypto';
import { ToolAuditEntry } from '../types.js';
import { redactSensitive } from '../validation/safety.js';

const MAX_RECENT_LOGS = 200;
const recentLogs: ToolAuditEntry[] = [];

export function createCorrelationId(): string {
  return `zls-mcp-${randomUUID()}`;
}

export function recordToolAudit(entry: Omit<ToolAuditEntry, 'timestamp' | 'argsSummary'> & { args: Record<string, unknown> }): ToolAuditEntry {
  const safeEntry: ToolAuditEntry = {
    correlationId: entry.correlationId,
    toolName: entry.toolName,
    userId: entry.userId,
    role: entry.role,
    level: entry.level,
    status: entry.status,
    durationMs: entry.durationMs,
    timestamp: new Date().toISOString(),
    argsSummary: redactSensitive(entry.args),
    errorCode: entry.errorCode,
  };

  recentLogs.unshift(safeEntry);
  if (recentLogs.length > MAX_RECENT_LOGS) {
    recentLogs.pop();
  }

  // Structured JSON log for observability without exposing secrets
  if (process.env.MCP_TRANSPORT !== 'stdio') {
    console.log(JSON.stringify({ source: 'zls-mcp', ...safeEntry }));
  }

  return safeEntry;
}

export function getRecentToolAuditLogs(limit = 50): ToolAuditEntry[] {
  return recentLogs.slice(0, Math.min(limit, MAX_RECENT_LOGS));
}
