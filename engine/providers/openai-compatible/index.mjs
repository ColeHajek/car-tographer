// Provider: any OpenAI-compatible Chat Completions endpoint with function calling: OpenAI, a local model server
// (Ollama http://localhost:11434/v1, LM Studio http://localhost:1234/v1, llama.cpp server, vLLM), or another
// vendor's compatible endpoint. STATUS: written against the documented API, NOT yet run against any server.
//
// Config (environment only; CAR_TOGRAPHER_* names; keys are read from the user's environment and never stored or written):
//   CAR_TOGRAPHER_OPENAI_BASE_URL   default https://api.openai.com/v1
//   CAR_TOGRAPHER_OPENAI_MODEL      required, e.g. a vision-capable model with tool calling
//   CAR_TOGRAPHER_OPENAI_API_KEY    or OPENAI_API_KEY; optional for local servers
//   CAR_TOGRAPHER_OPENAI_VISION=0   if the model cannot take images (screenshots then come back as a note)
//
// Notes for whoever finishes this adapter:
//   - The tool loop below runs the neutral toolset in-process (no MCP needed).
//   - Small local models are often weak at long multi-step tool use; expect to tune max_steps and the brief,
//     and to keep get_text max_chars low for small context windows.
//   - There is no plan-usage signal; only token counts are reported (usage events with `tokens`).
//   - Images: OpenAI tool messages are text-only, so a screenshot is sent as a following user message with an
//     image_url data URL. Some local servers reject that; set CAR_TOGRAPHER_OPENAI_VISION=0.

import { env } from "../../lib/env.mjs";

const cfg = () => ({
  base: (env("OPENAI_BASE_URL") || "https://api.openai.com/v1").replace(/\/+$/, ""),
  model: env("OPENAI_MODEL") || "",
  key: env("OPENAI_API_KEY") || process.env.OPENAI_API_KEY || "",
  vision: env("OPENAI_VISION") !== "0",
});

async function chat(body, signal) {
  const c = cfg();
  const res = await fetch(`${c.base}/chat/completions`, {
    method: "POST", signal,
    headers: { "content-type": "application/json", ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) },
    body: JSON.stringify({ model: c.model, ...body }),
  });
  if (!res.ok) throw new Error(`${c.base} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function doctor() {
  const c = cfg();
  const out = { provider: "openai-compatible", ok: false, base_url: c.base, model: c.model || null, apiKey: !!c.key, problems: [] };
  if (!c.model) out.problems.push("Set CAR_TOGRAPHER_OPENAI_MODEL.");
  try {
    const res = await fetch(`${c.base}/models`, { headers: c.key ? { authorization: `Bearer ${c.key}` } : {}, signal: AbortSignal.timeout(8000) });
    if (!res.ok) out.problems.push(`${c.base}/models answered ${res.status}`);
  } catch (e) { out.problems.push(`cannot reach ${c.base}: ${e.message}`); }
  out.ok = !out.problems.length;
  return out;
}

async function complete({ system, messages }, { signal, files = [] } = {}) {
  const msgs = [{ role: "system", content: system }, ...messages];
  if (files.length) {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const parts = files.map((x) => {
      if (!/^image\//.test(x.mime ?? "")) throw new Error(`this provider can only read images, not ${x.mime}`);
      return { type: "image_url", image_url: { url: `data:${x.mime};base64,${readFileSync(join(x.dir, x.name)).toString("base64")}` } };
    });
    msgs.push({ role: "user", content: [{ type: "text", text: "Attached file(s):" }, ...parts] });
  }
  const j = await chat({ messages: msgs }, signal);
  return { text: j.choices?.[0]?.message?.content ?? "", usage: { input: j.usage?.prompt_tokens ?? 0, output: j.usage?.completion_tokens ?? 0 } };
}

async function runAgent({ brief, toolset, onEvent = () => {}, signal, opts = {} }) {
  const ts = toolset.create();
  const byName = new Map(ts.tools.map((t) => [t.name, t]));
  const tools = ts.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const messages = [{ role: "user", content: brief }];
  const maxSteps = opts.max_steps ?? 400;
  let text = "";
  try {
    for (let step = 0; step < maxSteps && !signal?.aborted; step++) {
      const j = await chat({ messages, tools, tool_choice: "auto" }, signal);
      if (j.usage) onEvent({ type: "usage", tokens: { input: j.usage.prompt_tokens, output: j.usage.completion_tokens } });
      const msg = j.choices?.[0]?.message;
      if (!msg) throw new Error("empty response");
      messages.push(msg);
      if (msg.content) { text = msg.content; onEvent({ type: "text", text: String(msg.content).slice(0, 300) }); }
      if (!msg.tool_calls?.length) break;
      const images = [];
      for (const call of msg.tool_calls) {
        let args = {};
        try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* bad JSON from the model */ }
        onEvent({ type: "tool", tool: call.function.name, args: { url: args.url } });
        const t = byName.get(call.function.name);
        const res = t ? await t.handler(args).catch((e) => ({ ok: false, text: `error: ${e.message}` })) : { ok: false, text: `unknown tool ${call.function.name}` };
        messages.push({ role: "tool", tool_call_id: call.id, content: res.text + (res.image && !cfg().vision ? " (screenshot taken, but this model cannot see images)" : "") });
        if (res.image && cfg().vision) images.push(res.image);
      }
      if (images.length) messages.push({ role: "user", content: [{ type: "text", text: "Screenshot(s) from your last tool call:" },
        ...images.map((im) => ({ type: "image_url", image_url: { url: `data:${im.mime};base64,${im.data}` } }))] });
    }
  } finally { await ts.close(); }
  onEvent({ type: "done", ok: !signal?.aborted });
  return { text, stopped: signal?.aborted ? "aborted" : undefined };
}

export default { name: "openai-compatible", doctor, complete, runAgent, capabilities: { planUsage: false, images: cfg().vision } };
