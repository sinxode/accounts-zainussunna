export type CanonicalRole = 'super_admin' | 'admin' | 'faculty' | 'parent';
export type LegacyRole = 'owner' | 'manager' | 'staff';
export type AnyZlsRole = CanonicalRole | LegacyRole;

export type OperationLevel = 1 | 2 | 3;

export interface AuthenticatedZlsUser {
  userId: string;
  email?: string;
  fullName?: string;
  rawRole: AnyZlsRole;
  role: CanonicalRole;
  isActive: boolean;
  accessToken: string;
  correlationId: string;
  tokenJti?: string;
}

export interface MoneyValue {
  paise: number;
  rupees: number;
  formatted: string;
  currency: 'INR';
}

export interface ToolAuditEntry {
  correlationId: string;
  toolName: string;
  userId: string;
  role: CanonicalRole;
  level: OperationLevel;
  status: 'ok' | 'denied' | 'error';
  durationMs: number;
  timestamp: string;
  argsSummary: Record<string, unknown>;
  errorCode?: string;
}

export type ToolModule =
  | 'students'
  | 'transactions'
  | 'loans'
  | 'analytics'
  | 'reports'
  | 'users'
  | 'audit'
  | 'system'
  | 'confirmations';

export interface ToolRegistryMeta {
  name: string;
  module: ToolModule;
  description: string;
  level: OperationLevel;
  isWrite: boolean;
  requiresConfirmation: boolean;
  allowedRoles: CanonicalRole[];
  parentScoped?: boolean;
}
