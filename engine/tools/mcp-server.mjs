#!/usr/bin/env node
// MCP stdio transport for the neutral toolset (tools/registry.mjs). Used only by the Claude Code provider:
// `claude -p --mcp-config runs/<id>/mcp_<role>.json` starts this process. The tools and their rules live in the
// registry, not here. Role, run and batch come from env vars written into the per-run config, so the model
// cannot point the tools at another run or batch. Protocol: newline-delimited JSON-RPC 2.0, no dependencies.
import readline from "node:readline";
import { makeToolset } from "./registry.mjs";
import { env } from "../lib/env.mjs";

const toolset = makeToolset({
  runId: env("RUN") || "",
  role: env("ROLE") || "scan",
  batch: env("BATCH") || undefined,
  browser: env("BROWSER") || "neutral",
  headless: env("HEADLESS") === "1",
});
const byName = new Map(toolset.tools.map((t) => [t.name, t]));

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2025-06-18",
      capabilities: { tools: {} }, serverInfo: { name: "cartographer", version: "0.2.0" } } });
  } else if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: toolset.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) } });
  } else if (method === "tools/call") {
    const t = byName.get(params?.name);
    let res;
    try { res = t ? await t.handler(params?.arguments || {}) : { ok: false, text: `unknown tool ${params?.name}` }; }
    catch (e) { res = { ok: false, text: `error: ${e.message}` }; }
    const content = [{ type: "text", text: res.text }];
    if (res.image) content.push({ type: "image", data: res.image.data, mimeType: res.image.mime });
    send({ jsonrpc: "2.0", id, result: { content, isError: !res.ok } });
  } else if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
  } else {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  }
});
const shutdown = async () => { await toolset.close(); process.exit(0); };
rl.on("close", shutdown);
process.on("SIGTERM", shutdown);
