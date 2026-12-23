// Provider interface: the only place the engine knows which LLM it is talking to.
//
// A provider is a plain object:
//   name: string
//   doctor(): Promise<{ ok: boolean, problems: string[], ...details }>
//       Setup check for the install flow and GET /api/health. Never returns credentials or account emails.
//   complete({ system, messages }, opts?): Promise<{ text: string }>
//       Chat. messages = [{ role: "user" | "assistant", content: string }]. No tools.
//   runAgent({ brief, toolset, onEvent, signal, opts }): Promise<{ text: string, stopped?: string }>
//       Run one agent to completion on a plain-markdown brief with the given tools.
//       toolset = { spec, create }:
//         spec   = { runId, role: "discover" | "scan", batch?, browser: "neutral" | "none", headless? } (serializable),
//         create = () => makeToolset(spec) (tools/registry.mjs): [{ name, description, input_schema (JSON Schema),
//                  handler(args) -> { ok, text, image? } }] plus close().
//       In-process providers call create() and run the tool loop themselves. Providers that run tools out of
//       process (Claude Code via MCP) use spec to start tools/mcp-server.mjs.
//       onEvent gets normalized events only:
//         { type: "tool", tool, args }      a tool call (args may be trimmed)
//         { type: "text", text }            model text
//         { type: "usage", five_hour?, seven_day?, tokens? }   plan utilization (0-1) or token counts
//         { type: "done", ok, detail? }
//       signal: AbortSignal; abort means stop now and return.
//   capabilities: { planUsage: boolean, images: boolean }
//
// The engine core (pipeline, prompts, tools, validation, ranking, data format) is provider-neutral; parallelism is
// run by the engine's own orchestrator (server/pipeline.mjs), never by provider features such as subagents.
import claudeCode from "./claude-code/index.mjs";
import openaiCompatible from "./openai-compatible/index.mjs";
import { validateModel } from "./validate.mjs";
import { env } from "../lib/env.mjs";

export { validateModel };

const PROVIDERS = { "claude-code": claudeCode, "openai-compatible": openaiCompatible };

export function getProvider(name = env("PROVIDER") || "claude-code") {
  const p = typeof name === "string" && Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : null;   // not "constructor" etc.
  if (!p) throw new Error(`unknown provider "${name}" (have: ${Object.keys(PROVIDERS).join(", ")})`);
  return p;
}
export const providerNames = () => Object.keys(PROVIDERS);

// Request-supplied provider and model names are checked here, once, for every endpoint (model rules: validate.mjs).
export function validateProvider(name) {
  if (name === undefined || name === null || name === "") return null;
  return typeof name === "string" && Object.hasOwn(PROVIDERS, name) ? null : `provider: one of ${providerNames().join(", ")}`;
}
/** Both checks for a request body ({ provider, model }); returns a list of error strings. */
export function validateLlmParams(b = {}) {
  const errs = [];
  const pe = validateProvider(b.provider);
  if (pe) errs.push(pe);
  else { const me = validateModel(b.model, b.provider); if (me) errs.push(me); }
  return errs;
}
