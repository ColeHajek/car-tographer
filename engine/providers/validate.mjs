import { env } from "../lib/env.mjs";
// Model-name allowlist, shared by the server (providers/index.mjs) and the providers themselves. No imports, so a
// provider can use it without a circular import. A model name can end up as a command-line argument (Claude Code),
// so only an allowlist of shapes is accepted: the Claude Code aliases, a "claude-..." model id, or (other providers)
// a plain model id. Never a space, quote, % or shell metacharacter.
const CLAUDE_ALIASES = ["haiku", "sonnet", "opus", "default", "opusplan"];
const MODEL_RE = {
  "claude-code": /^claude-[a-z0-9][a-z0-9.-]{0,62}$/,
  "openai-compatible": /^[A-Za-z0-9][\w.:/-]{0,63}$/,
};
export function validateModel(model, providerName) {
  if (model === undefined || model === null || model === "") return null;
  const prov = providerName || env("PROVIDER") || "claude-code";
  if (typeof model !== "string") return "model: a model name";
  if (prov === "claude-code" && (CLAUDE_ALIASES.includes(model) || MODEL_RE["claude-code"].test(model))) return null;
  if (prov !== "claude-code" && MODEL_RE[prov]?.test(model)) return null;
  return prov === "claude-code" ? `model: one of ${CLAUDE_ALIASES.join(", ")}, or a claude-... model id` : "model: a plain model id (letters, digits, . _ : / -)";
}
