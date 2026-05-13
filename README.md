# AgentMux MCP

[![npm version](https://img.shields.io/npm/v/@rithamnatani/agentmux)](https://www.npmjs.com/package/@rithamnatani/agentmux)
[![Tests](https://img.shields.io/github/actions/workflow/status/rithamnatani/agentmux/tests.yml?branch=main&label=tests)](https://github.com/rithamnatani/agentmux/actions/workflows/tests.yml)
[![Scan](https://img.shields.io/github/actions/workflow/status/rithamnatani/agentmux/scan.yml?branch=main&label=security%20scan)](https://github.com/rithamnatani/agentmux/actions/workflows/scan.yml)
[![GitHub release](https://img.shields.io/github/v/release/rithamnatani/agentmux)](https://github.com/rithamnatani/agentmux/releases/latest)
[![Node](https://img.shields.io/node/v/@rithamnatani/agentmux)](https://www.npmjs.com/package/@rithamnatani/agentmux)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

**An MCP server that lets Claude, Gemini, Codex, and OpenCode call each other as tools.**

```
Claude:   "Hey Gemini, what do you think about this code?"
Gemini:   "It's mass. Let me ask Codex for a second opinion."
Codex:    "You're both wrong. Here's the fix."
OpenCode: "I checked with three providers. They all agree with Codex."
```

---

## One-Line Install (macOS / Linux)

```bash
curl -fsSL https://raw.githubusercontent.com/rithamnatani/agentmux/main/install.sh | bash
```

Detects which AI CLIs you have installed and configures AgentMux for them automatically.

- Claude Code is configured to use a per-user local HTTP service on `127.0.0.1`
- Gemini CLI, Codex CLI, and OpenCode keep using stdio/local config by default
- The installer may update client config files on your behalf

---

## What It Does

AgentMux sits between your AI clients and bridges them via the [Model Context Protocol](https://modelcontextprotocol.io/). Install it once, and whichever AI you're talking to gains the ability to call the others.

- **Claude** can ask Gemini, Codex, OpenCode, or Cursor Agent for help
- **Gemini** can delegate to Claude, Codex, OpenCode, or Cursor Agent
- **Codex** can consult Claude, Gemini, OpenCode, or Cursor Agent
- **OpenCode** can call Claude, Gemini, Codex, or Cursor Agent (across 75+ providers)
- **Cursor** (via MCP) can call the other CLIs; Ask-Cursor is hidden there so the router never delegates back into the same host
- Each client's own tools are hidden (no talking to yourself, that's weird)
- Auto-detects which CLIs you have installed — only shows what's available

---

## Why AgentMux Exists

AgentMux is a hard fork focused on using the AI subscriptions you already pay for as one coordinated coding system.

Many developers have access to several capable CLIs at once: ChatGPT/Codex, Gemini, Claude, OpenCode provider accounts, Cursor, Copilot, or student plans. Switching between them by hand is slow and lossy. AgentMux lets one host act as the orchestrator while the other CLIs become callable subagents with isolated worktrees, recoverable run records, and tiered routing.

The stdio install paths use `@latest`, so those clients pick up new releases automatically. Claude Code's managed HTTP service intentionally runs from a stable installed runtime instead of a transient `npx` cache; rerun the installer or `agentmux service refresh --configure-claude` after upgrading.

The default tiers are intentionally only a starting point. Real setups differ by subscription, quota, client support, local credentials, and model availability, so the router can be overridden with a local JSON config.

---

## Prerequisites

You need **Node.js >= 20** and at least **one** of these CLIs installed:

| CLI | Install |
|-----|---------|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code/overview) | `npm install -g @anthropic-ai/claude-code` |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `npm install -g @google/gemini-cli` |
| [Codex CLI](https://github.com/openai/codex) | `npm install -g @openai/codex` |
| [OpenCode](https://opencode.ai) | `curl -fsSL https://opencode.ai/install | bash` |

> AgentMux is most useful with two or more CLIs installed. With only one, the install still works, but there may be nothing to bridge yet.

---

## Manual Installation

Prefer to install per-client yourself? Each command is one line.

### Claude Code

Recommended for Claude Code stability:

```bash
npm install -g @rithamnatani/agentmux
agentmux service install --configure-claude
```

This installs a per-user background service that listens only on `127.0.0.1`, configures Claude Code to use AgentMux over HTTP, and keeps the underlying server alive even if Claude drops a stdio subprocess.

The managed service installs as a per-user login/background service:

- macOS: `launchd` LaunchAgent
- Ubuntu/Debian: `systemd --user`
- Windows: Scheduled Task at user logon

Security model:

- Listens only on `127.0.0.1`
- Uses `Authorization: Bearer <token>` for every HTTP MCP request
- Stores generated service artifacts in a user-owned service directory

Operational notes:

- `agentmux service install` refuses transient `npx` runtimes; use a global install or a stable local checkout
- Generated service state includes an env file you can edit if your local AI CLIs require additional credentials or PATH entries
- On Linux, the default `systemd --user` service follows your login session; enable `linger` yourself only if you intentionally want it to stay up after logout

Legacy stdio installation is still available:

```bash
claude mcp add --scope user AgentMux -- npx -y @rithamnatani/agentmux@latest
```

<details>
<summary>Claude Desktop (JSON config)</summary>

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS:

```json
{
  "mcpServers": {
    "AgentMux": {
      "command": "npx",
      "args": ["-y", "@rithamnatani/agentmux@latest"]
    }
  }
}
```

Restart Claude Desktop completely after saving.
</details>

---

### Gemini CLI

```bash
gemini mcp add --scope user AgentMux npx -y @rithamnatani/agentmux@latest
```

<details>
<summary>Manual config (~/.gemini/settings.json)</summary>

```json
{
  "mcpServers": {
    "AgentMux": {
      "command": "npx",
      "args": ["-y", "@rithamnatani/agentmux@latest"]
    }
  }
}
```
</details>

---

### Codex CLI

```bash
codex mcp add AgentMux -- npx -y @rithamnatani/agentmux@latest
```

<details>
<summary>Manual config (~/.codex/config.toml) or pass --mcp-config</summary>

```bash
codex --mcp-config mcp.json
```

Where `mcp.json` contains:

```json
{
  "mcpServers": {
    "AgentMux": {
      "command": "npx",
      "args": ["-y", "@rithamnatani/agentmux@latest"]
    }
  }
}
```
</details>

---

### Cursor

Use [Cursor MCP](https://cursor.com/docs/mcp) with a stdio server entry in **`~/.cursor/mcp.json`** (Linux/WSL global), **`%USERPROFILE%\.cursor\mcp.json`** (Windows global), or **`.cursor/mcp.json`** (project).

**Local checkout** (this repo only; runs the code you just built—`${workspaceFolder}` is the opened project root):

```json
{
  "mcpServers": {
    "AgentMux": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/dist/index.js"]
    }
  }
}
```

Run `npm run build` whenever you change TypeScript so `dist/index.js` stays in sync. This repo’s [`.cursor/mcp.json`](.cursor/mcp.json) points at a **local** `dist` build.

**Windows Cursor (desktop app) + repo only in WSL:** you do **not** need to copy the tree onto NTFS for MCP to work. Put this in **`%USERPROFILE%\.cursor\mcp.json`** (for example `C:\Users\Admin\.cursor\mcp.json`) so the server starts inside WSL against your Linux checkout:

```json
{
  "mcpServers": {
    "AgentMux": {
      "type": "stdio",
      "command": "wsl.exe",
      "args": ["-e", "node", "/home/rthm/dev/agentmux/dist/index.js"]
    }
  }
}
```

Default WSL distro must have Node 20+, your CLIs, and a built `dist/` at that path (`wsl -e` runs non-interactively in the default distro).

**Your own npm package (optional):** yes, the normal toolchain is `npm login`, change `"name"` in `package.json` to a scope you own (e.g. `@yourname/agentmux`), then `npm publish` from a clean `npm run build`. Cursor can then use `"command": "npx", "args": ["-y", "@yourname/agentmux@latest"]` on any machine without a git checkout. Publishing requires npm credentials; nothing here can log in for you.

Node.js 20+ must be on your `PATH`. Install at least one other CLI (Gemini, Codex, OpenCode, Claude, …) so AgentMux registers bridge tools. When the MCP session is hosted by Cursor, **Ask-Cursor** is omitted from the tool list and the smart router skips Cursor-backed candidates so the agent does not spawn a nested Cursor run against itself.

**Long-running tools (Ask-*, smart router tiers):** Cursor often enforces a short wait on plain `tools/call`. For the Cursor MCP client, AgentMux **automatically uses MCP task execution** (same as an explicit task request) so work continues in the background and the UI polls for completion instead of hitting that wall. Other hosts are unchanged unless you set `AGENTMUX_AUTO_TASK_CLIENTS` to a comma-separated list of `clientInfo.name` values (use `all` to opt every client in).

**WSL vs Windows:** If the Cursor app runs on Windows but your CLIs live in WSL, the MCP subprocess must still reach `node`/`npx` and those binaries—point `command`/`args` at WSL (for example `wsl.exe` plus your Linux command) or open the folder as a [WSL remote workspace](https://cursor.com/docs) so stdio runs in Linux.

**Router tiers:** AgentMux ships with default `Ask-Trivial`, `Ask-Low`, `Ask-Medium`, `Ask-High`, `Ask-Crucial`, and huge-context tiers, but those defaults are not meant to be universal. Set `AGENTMUX_ROUTER_CONFIG` to a JSON file to override any tier with the models and CLIs available in your own subscriptions.

```json
{
  "medium": [
    {
      "label": "My OpenCode medium model",
      "toolName": "Ask-OpenCode",
      "backend": "opencode",
      "model": "provider/model-name",
      "extraArgs": { "variant": "xhigh" }
    },
    {
      "label": "Gemini fallback",
      "toolName": "Ask-Gemini",
      "backend": "gemini",
      "model": "gemini-3.1-pro-preview"
    }
  ]
}
```

---

### OpenCode

OpenCode's `mcp add` command is interactive, so add AgentMux to `~/.config/opencode/opencode.json` directly:

```json
{
  "mcp": {
    "AgentMux": {
      "type": "local",
      "command": ["npx", "-y", "@rithamnatani/agentmux@latest"]
    }
  }
}
```

If the file already exists, merge the `"AgentMux"` entry into the existing `"mcp"` object.

---

### Any Other MCP Client

AgentMux supports both stdio and Streamable HTTP.

For stdio-capable clients, point them at:

```
npx -y @rithamnatani/agentmux@latest
```

For a managed local HTTP service, install AgentMux globally and run:

```bash
agentmux service install
```

The service listens on `127.0.0.1` only and exposes `/mcp` plus `/health`.

---

## Available Tools

Once connected, your AI client gains access to tools for the *other* CLIs (never its own):

| Tool | Description |
|------|-------------|
| `List-Gemini-Models` | List available Gemini models and their strengths |
| `Ask-Gemini` | Ask-Gemini a question or give it a task |
| `Fetch-Chunk` | Retrieve chunked responses from Gemini |
| `Gemini-Help` | Get Gemini CLI help info |
| `List-Codex-Models` | List available Codex models |
| `Ask-Codex` | Ask-Codex a question or give it a task |
| `Codex-Help` | Get Codex CLI help info |
| `List-Claude-Models` | List available Claude models |
| `Ask-Claude` | Ask-Claude a question or give it a task |
| `Claude-Help` | Get Claude Code CLI help info |
| `List-OpenCode-Models` | List available OpenCode models from all configured providers |
| `Ask-OpenCode` | Ask-OpenCode a question or give it a task |
| `OpenCode-Help` | Get OpenCode CLI help info |

---

## Task-Capable Ask Tools

The `Ask-*` tools still work as normal synchronous MCP tools, but they now also advertise optional task-based execution for MCP clients that support tasks.

- Task-capable clients can run long `Ask-*` calls using MCP tasks to avoid long blocking tool requests
- Older clients keep using the same `Ask-*` tools synchronously with no config changes
- `List-*`, `*-Help`, and `Fetch-Chunk` remain normal synchronous tools

---

## Usage Examples

Once installed, just talk naturally to your AI:

```
"Ask-Gemini what it thinks about this architecture"
"Have Codex review this function for performance issues"
"Get Claude's opinion on this error message"
"Use OpenCode to get a second opinion from Llama"
```

Or get a second opinion on anything:

```
"I want three perspectives on how to refactor this module —
 ask Gemini and Codex what they'd do differently"
```

---

## How It Works

```
┌─────────────┐     MCP (stdio)      ┌──────────────┐     CLI calls    ┌─────────────┐
│  Your AI    │ ◄──────────────────► │  AgentMux   │ ───────────────► │ Other AIs   │
│  Client     │                      │   server     │                  │ (CLI tools) │
└─────────────┘                      └──────────────┘                  └─────────────┘

1. Your AI client connects to AgentMux via MCP
2. AgentMux detects which CLIs are installed on your system
3. It registers tools for the OTHER clients (hides tools for the calling client)
4. When a tool is called, AgentMux executes the corresponding CLI command
5. Results flow back through MCP to your AI client
```

For Claude Code, AgentMux can also run as a local background HTTP service:

```
┌─────────────┐     MCP (HTTP)       ┌──────────────┐     CLI calls    ┌─────────────┐
│ Claude Code │ ◄──────────────────► │  AgentMux   │ ───────────────► │ Other AIs   │
│   Client    │    127.0.0.1 only    │   service    │                  │ (CLI tools) │
└─────────────┘                      └──────────────┘                  └─────────────┘
```

---

## Troubleshooting

**"No usable AI CLIs detected"**
Make sure at least one other CLI is installed and on your PATH:
```bash
which gemini && which codex && which claude && which opencode
```

**No tools showing up?**
If only your own CLI is installed, AgentMux hides it (no self-calls). Install a *different* CLI to enable cross-model collaboration.

**MCP server not responding?**
1. Check that Node.js >= 20 is installed
2. Run `npx -y @rithamnatani/agentmux@latest` directly to see if the stdio server starts
3. Restart your AI client completely

**Claude Code disconnecting after successful calls?**
Use the managed background service instead of the legacy stdio integration:

```bash
npm install -g @rithamnatani/agentmux
agentmux service install --configure-claude
agentmux service doctor
```

Helpful service commands:

- `agentmux service status`
- `agentmux service doctor`
- `agentmux service logs`
- `agentmux service refresh`
- `agentmux service uninstall`

**Need to tune timeouts or cleanup behavior?**
AgentMux supports these optional environment variables:

- `AGENTMUX_TRANSPORT` (`stdio` or `http`)
- `AGENTMUX_ASK_TIMEOUT_MS`
- `AGENTMUX_HELP_TIMEOUT_MS`
- `AGENTMUX_CLI_DETECT_TIMEOUT_MS`
- `AGENTMUX_KILL_GRACE_MS`
- `AGENTMUX_HTTP_HOST` (defaults to `127.0.0.1`)
- `AGENTMUX_HTTP_PORT` (defaults to `37420`)
- `AGENTMUX_HTTP_PATH` (defaults to `/mcp`)
- `AGENTMUX_HTTP_AUTH_TOKEN` (required for direct HTTP mode)
- `AGENTMUX_HTTP_SESSION_IDLE_MS`
- `AGENTMUX_LOG_PATH` (defaults to `~/.agentmux/logs/agentmux.log`)
- `AGENTMUX_LOG_LEVEL` (`error`, `info`, or `debug`; defaults to `debug` for the file log)
- `AGENTMUX_STDERR_LOG_LEVEL` (`silent`, `error`, `info`, or `debug`; defaults to `error`)
- `AGENTMUX_SERVICE_ROOT_DIR`
- `AGENTMUX_SERVICE_LOG_PATH`
- `AGENTMUX_SERVICE_ENV_PATH`
- `AGENTMUX_SERVICE_MANIFEST_PATH`
- `AGENTMUX_ROUTER_CONFIG` (JSON file overriding router tier candidates)

The server writes structured JSON-line logs to a single file destination, rotates them automatically for long-running service mode, and includes full prompt bodies for `Ask-*` requests so disconnects and crashes can be reconstructed after the fact.

---

## Development

```bash
git clone https://github.com/rithamnatani/agentmux.git
cd agentmux
npm install
npm run build
npm run dev
```
