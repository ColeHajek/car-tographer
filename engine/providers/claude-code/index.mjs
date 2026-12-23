// Provider: Claude Code CLI (`claude -p`) on the user's own Claude subscription. The FIRST adapter; everything
// Claude-specific lives in this file.
//
// Terms (see docs/RESPONSIBLE_USE.md): this app only runs the user's own, unmodified, locally installed `claude`
// CLI, which the user signed in to themselves. It never reads, copies or passes OAuth tokens or ~/.claude
// credentials, never runs `claude login` / `setup-token`, never sets CLAUDE_CODE_OAUTH_TOKEN, never uses --bare
// (which ignores the subscription login) and does not use the Agent SDK with subscription auth.
// Fallback: if the user has ANTHROPIC_API_KEY in their own environment and is not signed in (or chooses
// auth: "api_key"), the key is passed through to the CLI. It is never stored or written anywhere.
import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { ENGINE, runDir } from "../../lib/store.mjs";
import { validateModel } from "../validate.mjs";

// Defense in depth: the server already validates request fields; the provider refuses anything else too.
function checkModel(model) { const e = validateModel(model, "claude-code"); if (e) throw new Error(e); }

const IS_WIN = process.platform === "win32";

// Resolve the executable once. The CLI is ALWAYS started without a shell (no `shell: true`), so no argument is ever
// parsed by cmd.exe:
//   - native installer: claude.exe, spawned directly;
//   - npm install on Windows: claude.cmd is a cmd-shim wrapper. We read the shim to find the target it launches
//     (a .js entry point, run with this Node; or a native .exe) and start that directly. A .cmd/.bat we cannot
//     resolve is refused with a clear problem instead of falling back to a shell.
let resolved = null;
export function resolveShim(cmdFile) {
  let txt;
  try { txt = fs.readFileSync(cmdFile, "utf8"); } catch { return null; }
  const dir = path.dirname(cmdFile);
  // cmd-shim writes the target as "%dp0%\<relative path>" (older: "%~dp0\<path>"); the last such path is the target.
  const hits = [...txt.matchAll(/"%(?:~?dp0)%?\\([^"%\r\n]+?\.(?:js|cjs|mjs|exe))"/gi)].map((m) => m[1]);
  const rel = hits.at(-1);
  if (!rel) return null;
  const target = path.resolve(dir, ...rel.split(/[\\/]+/));          // the shim writes Windows separators
  if (!target.startsWith(dir + path.sep) || !fs.existsSync(target)) return null;   // must stay beside the shim
  return /\.exe$/i.test(target) ? { file: target, pre: [] } : { file: process.execPath, pre: [target] };
}
export function findClaude({ env = process.env, isWin = IS_WIN } = {}) {
  let file = env.CAR_TOGRAPHER_CLAUDE || "claude";
  if (isWin && !env.CAR_TOGRAPHER_CLAUDE) {
    outer: for (const d of (env.PATH || env.Path || "").split(path.delimiter)) for (const e of [".exe", ".cmd", ".bat"]) {
      const f = path.join(d, "claude" + e);
      if (d && fs.existsSync(f)) { file = f; break outer; }
    }
  }
  if (isWin && /\.(cmd|bat)$/i.test(file)) {
    const r = resolveShim(file);
    return r ? { ...r, via: file } : { error: `found ${path.basename(file)} but could not resolve what it launches; set CAR_TOGRAPHER_CLAUDE to the claude.exe or cli.js path` };
  }
  if (/\.(c|m)?js$/i.test(file)) return { file: process.execPath, pre: [file] };   // CAR_TOGRAPHER_CLAUDE=<path to cli.js>
  return { file, pre: [] };
}
function claudeCmd() {
  if (!resolved) resolved = findClaude();
  if (resolved.error) throw new Error(resolved.error);
  return resolved;
}

let authCache = null;
function childEnv(auth) {
  const env = { ...process.env };
  const useKey = auth === "api_key" || (auth !== "subscription" && authCache && !authCache.loggedIn && !!env.ANTHROPIC_API_KEY);
  if (!useKey) delete env.ANTHROPIC_API_KEY;   // otherwise the key silently overrides the subscription
  return env;
}

function exec(args) {
  return new Promise((resolve) => {
    let c;
    try { c = claudeCmd(); } catch (e) { return resolve({ ok: false, stdout: "", error: e.message }); }
    execFile(c.file, [...c.pre, ...args], { timeout: 20000, shell: false, windowsHide: true, env: childEnv("subscription") },
      (err, stdout) => resolve({ ok: !err, stdout: String(stdout || "") }));
  });
}

async function doctor() {
  const out = { provider: "claude-code", ok: false, claude: null, loggedIn: false, authMethod: null, subscription: null,
    apiKeyInEnv: !!process.env.ANTHROPIC_API_KEY, problems: [] };
  const v = await exec(["--version"]);
  if (!v.ok) {
    if (v.error) { out.problems.push(v.error); return out; }
    out.problems.push("Claude Code is not installed. Install it with the official installer (https://claude.com/claude-code), then open a terminal, run `claude` and sign in yourself.");
    return out;
  }
  out.claude = v.stdout.trim();
  const s = await exec(["auth", "status"]);     // the CLI's own status command; we keep only these fields
  try { const j = JSON.parse(s.stdout); Object.assign(out, { loggedIn: !!j.loggedIn, authMethod: j.authMethod ?? null, subscription: j.subscriptionType ?? null }); } catch { /* older CLI */ }
  authCache = { loggedIn: out.loggedIn };
  if (!out.loggedIn && !out.apiKeyInEnv) out.problems.push("Not signed in. Open a terminal, run `claude`, and sign in with your Claude Pro or Max account (Car-tographer never signs in for you).");
  if (!out.loggedIn && out.apiKeyInEnv) out.problems.push("Not signed in; ANTHROPIC_API_KEY from your environment will be used (billed to that API account).");
  if (out.loggedIn && out.apiKeyInEnv) out.problems.push("ANTHROPIC_API_KEY is set; Car-tographer hides it from Claude so your subscription is used (choose auth: api_key to use the key).");
  out.ok = out.loggedIn || out.apiKeyInEnv;
  return out;
}

function spawnClaude(args, stdinText, { auth, onLine, signal, logFile, cwd = ENGINE }) {
  const c = claudeCmd();
  const child = spawn(c.file, [...c.pre, ...args], { cwd, env: childEnv(auth), shell: false, windowsHide: true });
  const log = logFile ? fs.createWriteStream(logFile, { flags: "a" }) : null;
  const kill = () => { try { child.kill(); } catch { /* gone */ } };
  signal?.addEventListener("abort", kill, { once: true });
  child.stdin.end(stdinText);
  readline.createInterface({ input: child.stdout }).on("line", (l) => { log?.write(l + "\n"); onLine?.(l); });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; log?.write("[stderr] " + d); });
  return new Promise((resolve) => child.on("close", (code) => { log?.end(); signal?.removeEventListener("abort", kill); resolve({ code, stderr: stderr.slice(-2000) }); }));
}

const BASE_ARGS = ["--permission-mode", "dontAsk", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"];

// files: [{ dir, name }] lets the model READ exactly those files (e.g. a PDF or image the user uploaded), nothing else:
// the child runs in that folder with only Read(./<name>) allowed; no web, shell or other tools exist.
async function complete({ system, messages }, { model = "sonnet", auth, signal, files = [] } = {}) {
  checkModel(model);
  // Everything goes on stdin (a long multi-line --system-prompt argument breaks under claude.cmd on Windows).
  const convo = system + "\n\n---\n\n" + messages.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`).join("\n\n");
  let out = "";
  const fileArgs = files.length ? ["--tools", "Read", "--allowedTools", files.map((x) => `Read(./${x.name})`).join(",")] : ["--tools", ""];
  const r = await spawnClaude(["-p", "--output-format", "json", ...fileArgs, "--no-chrome", "--model", model,
    ...BASE_ARGS], convo, { auth, signal, cwd: files[0]?.dir ?? ENGINE, onLine: (l) => { out += l; } });
  let j = null;
  try { j = JSON.parse(out); } catch { /* not json */ }
  if (r.code !== 0 || !j) throw new Error(`claude exited ${r.code}: ${(j?.result || r.stderr || out).slice(0, 300)}`);
  const u = j.usage ?? {};
  return { text: j.result, usage: { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 } };
}

// The only browser is the engine's own Playwright browser, reached through our MCP tool server: robots.txt, delays,
// page caps, block detection and the private-network guard are all enforced in code. Claude Code's own browser
// integration is always off (--no-chrome) and no other browser tools are allowed.
const MCP_NAME = "car-tographer";   // the engine's own tool server, as Claude Code sees it (tool prefix mcp__car-tographer__)

async function runAgent({ brief, toolset, onEvent = () => {}, signal, opts = {} }) {
  checkModel(opts.model);
  const spec = { ...toolset.spec, browser: "neutral" };
  const dir = runDir(spec.runId);
  const tag = spec.role === "scan" ? `scan_${spec.batch}` : spec.role;
  const cfgFile = path.join(dir, `mcp_${tag}.json`);
  fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { [MCP_NAME]: { type: "stdio", command: process.execPath,
    args: [path.join(ENGINE, "tools", "mcp-server.mjs")],
    env: { CAR_TOGRAPHER_RUN: spec.runId, CAR_TOGRAPHER_ROLE: spec.role, CAR_TOGRAPHER_BATCH: spec.batch ?? "", CAR_TOGRAPHER_BROWSER: spec.browser, CAR_TOGRAPHER_HEADLESS: spec.headless ? "1" : "0" } } } }, null, 2));
  // Tool names come from the neutral registry; we only learn them to build the allow-list.
  const { toolSchemas } = await import("../../tools/registry.mjs");
  const names = toolSchemas(spec).map((t) => `mcp__${MCP_NAME}__${t.name}`);
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--tools", "",
    "--allowedTools", names.join(","),
    "--mcp-config", cfgFile, ...BASE_ARGS, "--no-chrome",
    "--append-system-prompt", `The tools named in the brief are provided as mcp__${MCP_NAME}__<name>.`];
  if (opts.model) args.push("--model", opts.model);
  let finalText = "";
  const r = await spawnClaude(args, brief, { auth: opts.auth, signal, logFile: opts.logFile, onLine: (l) => {
    let ev; try { ev = JSON.parse(l); } catch { return; }
    if (ev.type === "rate_limit_event") {
      const w = ev.rate_limit_info?.unifiedWindows ?? {};
      onEvent({ type: "usage", five_hour: w.five_hour?.utilization, seven_day: w.seven_day?.utilization, status: ev.rate_limit_info?.status, resets_at: w.five_hour?.resetsAt });
    } else if (ev.type === "assistant") {
      for (const c of ev.message?.content ?? []) {
        if (c.type === "tool_use") onEvent({ type: "tool", tool: c.name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, ""), args: { url: c.input?.url } });
        if (c.type === "text" && c.text.trim()) onEvent({ type: "text", text: c.text.trim().slice(0, 300) });
      }
    } else if (ev.type === "result") {
      finalText = ev.result ?? "";
      if (ev.usage) onEvent({ type: "usage", tokens: { input: ev.usage.input_tokens + (ev.usage.cache_read_input_tokens ?? 0) + (ev.usage.cache_creation_input_tokens ?? 0), output: ev.usage.output_tokens } });
    }
  } });
  onEvent({ type: "done", ok: r.code === 0, detail: r.code === 0 ? undefined : r.stderr.slice(0, 300) });
  return { text: finalText, stopped: signal?.aborted ? "aborted" : undefined };
}

export default { name: "claude-code", doctor, complete, runAgent, capabilities: { planUsage: true, images: true } };
