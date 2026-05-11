import { z } from 'zod';
import { UnifiedTool } from './registry.js';
import { executeCursorCLI } from '../utils/cursorExecutor.js';
import { ERROR_MESSAGES } from '../constants.js';

const askCursorArgsSchema = z.object({
  prompt: z.string().min(1).describe("The question or task for Cursor Agent. REQUIRED — MUST be a non-empty string. Cursor has filesystem access in headless mode. Do NOT pre-read or inline file contents — just describe the task. For multi-minute work, run this tool via the host client's MCP task / background execution mode so it is not bound by interactive tool-call timeouts."),
  model: z.string().min(1).describe("REQUIRED — you MUST first call List-Cursor-Models, review the available model IDs, then select the best model for your task. Empty strings will be rejected."),
  force: z.boolean().default(false).describe("Optional. Pass --force so Cursor Agent can make direct file changes without confirmation. The smart subagent router enables this when isolation is on (default) so delegates can edit inside the Work Trunk worktree without prompts. For direct Ask-Cursor calls, enable only when the user explicitly wants edits or command execution."),
  trust: z.boolean().default(false).describe("Optional. Pass --trust for headless runs in a workspace that has not been trusted interactively. The smart subagent router enables this when isolation is on (default) because fresh worktrees are untrusted in Cursor until trusted. For direct Ask-Cursor calls, enable only when the user wants Cursor to operate in that workspace."),
  workspace: z.string().optional().describe("Optional. Workspace directory passed to Cursor Agent with --workspace. Defaults to the MCP server process working directory."),
});

export const askCursorTool: UnifiedTool = {
  name: "Ask-Cursor",
  description: "Ask Cursor Agent a question or give it a task. Cursor supports headless mode, model selection, and direct file changes with force enabled. You MUST call List-Cursor-Models first to select an appropriate model. When invoked via the smart subagent router with isolation enabled (the default), trust and force are set so headless runs work in the ephemeral worktree. This tool is long-running (often several minutes): invoke it through your MCP client's task or background mode when available so it is not limited by short interactive timeouts. If a timeout still occurs, the error includes a JSON block with run_id and stdout/stderr tails — call Get-Run with that run_id (or latest: true) to read the persisted run ledger entry.",
  zodSchema: askCursorArgsSchema,
  prompt: {
    description: "Execute 'cursor-agent --print --model <model> <prompt>' to get Cursor Agent's response.",
  },
  category: 'cursor',
  execution: { taskSupport: 'optional' },
  timeoutClass: 'ask',
  execute: async (args, context) => {
    const { prompt, model, force, trust, workspace } = args;

    if (!prompt?.trim()) {
      throw new Error(ERROR_MESSAGES.NO_PROMPT_PROVIDED);
    }

    const result = await executeCursorCLI(
      prompt as string,
      model as string,
      !!force,
      !!trust,
      workspace as string | undefined,
      context,
    );

    return `Cursor response:\n${result}`;
  }
};
