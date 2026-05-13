import type { Logger } from './logger.js';
import type { ListRootsResult } from '@modelcontextprotocol/sdk/types.js';

export type ToolTimeoutClass = 'ask' | 'help' | 'none';

export interface ToolExecutionContext {
  signal?: AbortSignal;
  onProgress?: (newOutput: string) => void;
  timeoutMs?: number;
  killGraceMs?: number;
  /** MCP host client from initialize (used to avoid delegating to the same CLI category as the caller). */
  clientName?: string;
  /**
   * When true, exit code 0 is treated as success even if stdout is empty while stderr has content.
   * Used for CLIs like `wt switch` that may print only to stderr on success.
   */
  allowNoStdoutOnSuccess?: boolean;
  cwd?: string;
  projectRoots?: ListRootsResult['roots'];
  env?: NodeJS.ProcessEnv;
  requestId?: string | number;
  taskId?: string;
  logger?: Logger;
}
