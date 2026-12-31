import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ZlsMcpConfig } from '../config.js';
import { ConfirmationStore } from '../confirmations/confirmationStore.js';
import { registerAllPrompts } from '../prompts/index.js';
import { registerAllResources } from '../resources/index.js';
import { ZlsOperationsService } from '../services/zlsOperations.js';
import { registerAllTools } from '../tools/index.js';
import { AuthenticatedZlsUser } from '../types.js';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface CreateMcpServerArgs {
  config: ZlsMcpConfig;
  user: AuthenticatedZlsUser;
  supabaseClient: SupabaseClient;
  confirmations: ConfirmationStore;
}

export function createZlsMcpServer({
  config,
  user,
  supabaseClient,
  confirmations,
}: CreateMcpServerArgs): McpServer {
  const server = new McpServer({
    name: 'zls-ai-operations-mcp',
    version: '1.0.0',
  });

  const ops = new ZlsOperationsService({
    client: supabaseClient,
    user,
    confirmations,
    timezone: config.timezone,
    maxPageSize: config.maxPageSize,
  });

  registerAllTools(server, ops, user);
  registerAllResources(server, ops, user, config.timezone);
  registerAllPrompts(server);

  return server;
}
