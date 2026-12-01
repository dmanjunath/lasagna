import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Development only: one headless `claude -p` call on the developer's own
 * Claude Code login (their subscription). Never reached in production
 * (`assertDevOnly`). The only file that starts the CLI, and only lib/llm.ts
 * imports it (llm-boundary.test.ts), so every call still passes the scrub.
 *
 * Not the Agent SDK and not `--bare`: both read ANTHROPIC_API_KEY only. The
 * child gets no ANTHROPIC_API_KEY either, so it can never bill API credit.
 * It runs in an empty temp directory with no settings, no built-in tools, no
 * skills and only the MCP servers passed, so nothing of this repo or of the
 * developer's own setup reaches the model.
 */

export interface ClaudeCliCall {
  /** The user turn, sent on stdin. */
  prompt: string;
  system?: string;
  /** A model alias (opus, sonnet) or full name. */
  model?: string;
  /** The answer's JSON Schema: the CLI validates the final answer against it. */
  jsonSchema?: object;
  /** { mcpServers: { name: { type: 'http', url } } } */
  mcpConfig?: object;
  /** Tool names the model may call without a prompt, such as mcp__plan__get_goals. */
  allowedTools?: string[];
  /** Start a new session with this id (so it can be resumed). */
  sessionId?: string;
  /** Continue this session (a retry). */
  resume?: string;
  timeoutMs?: number;
}

export interface ClaudeCliResult {
  sessionId: string;
  /** The answer as text: the structured output as JSON when a schema was given. */
  text: string;
  structured: unknown;
  numTurns: number;
  durationMs: number;
  /** What the CLI says the call would cost at list price. Not billed on a subscription. */
  notionalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  model: string;
}

export type ClaudeCliSpawner = (
  bin: string,
  args: string[],
  opts: { stdin: string; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export function assertDevOnly(): void {
  if (process.env.NODE_ENV === 'production' || process.env.K_SERVICE) {
    throw new Error('The Claude Code CLI provider is for local development only.');
  }
}

/** CLAUDE_BIN, else the local install, else `claude` on PATH. */
export function claudeBin(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const local = join(homedir(), '.claude', 'local', 'claude');
  return existsSync(local) ? local : 'claude';
}

export function cliModel(): string {
  return process.env.CLAUDE_CLI_MODEL || 'opus';
}

export function buildArgs(call: ClaudeCliCall): string[] {
  const args = [
    '-p',
    '--output-format', 'json',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--model', call.model ?? cliModel(),
  ];
  if (call.system) args.push('--system-prompt', call.system);
  if (call.jsonSchema) args.push('--json-schema', JSON.stringify(call.jsonSchema));
  if (call.mcpConfig) args.push('--mcp-config', JSON.stringify(call.mcpConfig));
  if (call.allowedTools && call.allowedTools.length > 0) args.push('--allowedTools', call.allowedTools.join(','));
  if (call.resume) args.push('--resume', call.resume);
  else if (call.sessionId) args.push('--session-id', call.sessionId);
  else args.push('--no-session-persistence');
  return args;
}

const defaultSpawner: ClaudeCliSpawner = (bin, args, opts) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(opts.stdin);
  });

let spawner: ClaudeCliSpawner = defaultSpawner;

/** Tests replace the process with a fake. Null restores the real one. */
export function setClaudeCliSpawner(fn: ClaudeCliSpawner | null): void {
  spawner = fn ?? defaultSpawner;
}

let workDir: string | null = null;

/** One call. Throws when the CLI fails or reports an error. */
export async function runClaudeCli(call: ClaudeCliCall): Promise<ClaudeCliResult> {
  assertDevOnly();
  workDir ??= mkdtempSync(join(tmpdir(), 'lasagna-claude-cli-'));
  const { ANTHROPIC_API_KEY: _key, ...env } = process.env;
  const started = Date.now();
  const out = await spawner(claudeBin(), buildArgs(call), { stdin: call.prompt, cwd: workDir, env, timeoutMs: call.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(out.stdout.trim()) as Record<string, unknown>;
  } catch {
    throw new Error(`claude -p exited ${out.code} without a JSON result: ${(out.stderr || out.stdout).slice(0, 500)}`);
  }
  if (parsed.is_error === true || out.code !== 0) {
    throw new Error(`claude -p failed (${String(parsed.subtype ?? out.code)}): ${String(parsed.result ?? out.stderr).slice(0, 500)}`);
  }
  const usage = (parsed.usage ?? {}) as Record<string, number | undefined>;
  const models = Object.keys((parsed.modelUsage ?? {}) as Record<string, unknown>);
  const structured = parsed.structured_output ?? null;
  return {
    sessionId: String(parsed.session_id ?? call.resume ?? call.sessionId ?? ''),
    text: structured != null ? JSON.stringify(structured) : String(parsed.result ?? ''),
    structured,
    numTurns: Number(parsed.num_turns ?? 0),
    durationMs: Number(parsed.duration_ms ?? Date.now() - started),
    notionalCostUsd: Number(parsed.total_cost_usd ?? 0),
    inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    model: models[0] ?? call.model ?? cliModel(),
  };
}
