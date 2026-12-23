// The agent's tools, defined once in plain JSON Schema with plain handlers, for ANY model provider.
//   - In-process providers (OpenAI-compatible, local models) call the handlers directly.
//   - The Claude Code provider reaches the same handlers through tools/mcp-server.mjs (MCP over stdio).
// A toolset is created for one role in one run: "discover" (find dealers) or "scan" (one batch of dealers).
// Browser tools exist only when the run uses the neutral browser; every browser call goes through browser/policy.mjs.
import fs from "node:fs";
import path from "node:path";
import { runDir, writeRows, writeDealers } from "../lib/store.mjs";
import { FIELDS } from "../lib/schema.mjs";
import { siteOf } from "../browser/policy.mjs";

const rowProps = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, { type: ["string", "number"] }]));

const BROWSER_TOOLS = [
  { name: "open_page", description: "Open a web page (GET only) in the browser. Enforces robots.txt, a delay of 5+ seconds between pages on a site, a 40-page cap per site and the blocklist. If it answers blocked, record the dealer as BLOCKED and move on; never retry a blocked site.",
    input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false } },
  { name: "get_text", description: "Text of the current page, then hidden text such as collapsed disclaimers. Long pages come in parts: call again with the next offset while 'more' is true.",
    input_schema: { type: "object", properties: { offset: { type: "integer", minimum: 0 }, max_chars: { type: "integer", minimum: 1000, maximum: 40000 }, include_hidden: { type: "boolean" } }, additionalProperties: false } },
  { name: "list_links", description: "Links on the current page, optionally filtered by a case-insensitive regular expression matched against link text or URL (e.g. \"special|offer|lease|incentive\").",
    input_schema: { type: "object", properties: { match: { type: "string" } }, additionalProperties: false } },
  { name: "screenshot", description: "Screenshot of the current page at a scroll position. Use only when prices are in images.",
    input_schema: { type: "object", properties: { scroll_y: { type: "integer", minimum: 0 }, full_page: { type: "boolean" } }, additionalProperties: false } },
];

/**
 * @param {{runId:string, role:"discover"|"scan", batch?:string, browser?:"neutral"|"none", headless?:boolean}} spec
 * @returns {{tools: Array<{name,description,input_schema,handler:(args)=>Promise<{ok:boolean,text:string,image?:{data:string,mime:string}}>}>, close:()=>Promise<void>}}
 */
export function makeToolset(spec) {
  const dir = runDir(spec.runId);
  let browserP = null;
  let dealers = null;
  if (spec.role === "scan") {
    if (!/^[A-Z]$/.test(spec.batch || "")) throw new Error("scan toolset needs a batch letter");
    dealers = JSON.parse(fs.readFileSync(path.join(dir, `dealers_${spec.batch}.json`), "utf8"));
  }
  const getBrowser = () => browserP ??= import("../browser/playwright.mjs").then((m) => m.createPlaywrightBrowser({
    headless: !!spec.headless,
    allowedSites: dealers ? new Set(dealers.flatMap((d) => [d.website, d.specials_url].filter(Boolean).map(siteOf))) : null,
    shotsDir: path.join(dir, "screenshots", spec.role === "scan" ? spec.batch : "discover"),
  }));
  const asText = (o) => ({ ok: o.ok !== false, text: typeof o === "string" ? o : JSON.stringify(o, null, 1) });

  const tools = [];
  if (spec.role === "scan") {
    tools.push({ name: "get_dealers", description: "The dealers assigned to you (id, name, website).",
      input_schema: { type: "object", properties: {}, additionalProperties: false },
      handler: async () => asText(dealers) });
    tools.push({ name: "add_rows", description: "Record offer rows (one call per dealer). If any row is invalid the whole call is rejected with 'NOTHING WRITTEN' and a list of problems: fix them and re-send the whole array.",
      input_schema: { type: "object", properties: { rows: { type: "array", items: { type: "object", properties: rowProps } } }, required: ["rows"], additionalProperties: false },
      handler: async ({ rows }) => { const r = writeRows(dir, spec.batch, rows); return { ok: r.ok, text: r.message }; } });
  } else {
    tools.push({ name: "add_dealers", description: "Record dealers found in the manufacturer's official dealer locator. Ids are assigned for you; duplicate websites are rejected.",
      input_schema: { type: "object", properties: { dealers: { type: "array", items: { type: "object", properties: Object.fromEntries(["name", "city", "state", "zip", "lat", "lng", "distance_miles", "website", "specials_url", "phone", "platform", "notes"].map((k) => [k, { type: ["string", "number"] }])) } } }, required: ["dealers"], additionalProperties: false },
      handler: async ({ dealers: ds }) => { const r = writeDealers(dir, ds); return { ok: r.ok, text: r.message }; } });
  }
  if ((spec.browser ?? "neutral") === "neutral") {
    for (const t of BROWSER_TOOLS) {
      tools.push({ ...t, handler: async (args) => {
        const b = await getBrowser();
        const res = await b[t.name](args || {});
        if (res.image_base64) {
          const { image_base64, mime, ...rest } = res;
          return { ok: true, text: JSON.stringify(rest), image: { data: image_base64, mime } };
        }
        return asText(res);
      } });
    }
  }
  return { tools, close: async () => { if (browserP) (await browserP.catch(() => null))?.close(); } };
}

/** Tool definitions only (no handlers), e.g. to list in docs or send to a provider. */
export const toolSchemas = (spec) => makeToolset(spec).tools.map(({ handler, ...t }) => t);
