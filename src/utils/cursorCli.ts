import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { CLI } from '../constants.js';

export function getCursorCommandCandidates(): string[] {
  const candidates = [
    process.env.CURSOR_AGENT_BIN,
    CLI.COMMANDS.CURSOR_AGENT,
    'agent',
    join(homedir(), '.local', 'bin', 'cursor-agent'),
    join(homedir(), '.local', 'bin', 'agent'),
  ];

  return candidates.filter((candidate): candidate is string => !!candidate);
}

export function getCursorCommand(): string {
  const candidates = getCursorCommandCandidates();
  const absoluteMatch = candidates.find(candidate => candidate.startsWith('/') && existsSync(candidate));
  return absoluteMatch ?? candidates[0] ?? CLI.COMMANDS.CURSOR_AGENT;
}
