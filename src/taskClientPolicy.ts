/**
 * Some MCP hosts (notably Cursor) enforce a short HTTP timeout on tools/call while the subprocess
 * may run for many minutes. For those clients we auto-upgrade eligible tools to task-backed
 * execution when the client did not explicitly send task augmentation.
 */

function normalizeClientName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const t = name.trim();
  return t ? t.toLowerCase() : undefined;
}

/**
 * Returns true when tools/call should use the server's task path even if the client omitted `params.task`.
 */
export function prefersAutomaticToolTasks(clientName: string | undefined): boolean {
  const n = normalizeClientName(clientName);
  if (!n) return false;
  if (n === 'cursor') return true;

  const raw = process.env.AGENTMUX_AUTO_TASK_CLIENTS;
  if (!raw) return false;
  for (const part of raw.split(',')) {
    const p = part.trim().toLowerCase();
    if (!p) continue;
    if (p === 'all') return true;
    if (p === n) return true;
  }
  return false;
}

export function shouldAdvertiseTaskRequiredForListTools(
  clientName: string | undefined,
  tool: { execution?: { taskSupport?: string }; timeoutClass?: string },
): boolean {
  if (!prefersAutomaticToolTasks(clientName)) return false;
  if (tool.execution?.taskSupport !== 'optional') return false;
  if (tool.timeoutClass !== 'ask') return false;
  return true;
}
