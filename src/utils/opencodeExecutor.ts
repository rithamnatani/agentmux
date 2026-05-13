import { executeCommand } from './commandExecutor.js';
import { CLI } from '../constants.js';
import { ToolExecutionContext } from '../execution.js';

export async function executeOpencodeCLI(
  prompt: string,
  model: string,
  variantOrContext?: string | ToolExecutionContext,
  maybeContext?: ToolExecutionContext,
): Promise<string> {
  const variant = typeof variantOrContext === 'string' ? variantOrContext : undefined;
  const context = typeof variantOrContext === 'string' ? maybeContext : variantOrContext;
  const args: string[] = [
    CLI.OPENCODE_SUBCOMMANDS.RUN,
    prompt,
    CLI.OPENCODE_FLAGS.MODEL, model,
  ];

  if (variant) {
    args.push('--variant', variant);
  }

  return executeCommand(CLI.COMMANDS.OPENCODE, args, context);
}
