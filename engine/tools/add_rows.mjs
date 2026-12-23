#!/usr/bin/env node
// Validated row writer, CLI form (for testing and manual use). During a real run Claude calls the same code
// through the MCP tool server (tools/mcp-server.mjs), so no shell is needed on the user's machine.
// The whole batch is rejected if any row is invalid (nothing is half-written).
//
//   node tools/add_rows.mjs <run-id> <batch-letter>  < rows.json      (JSON array of offer rows)
//   node tools/add_rows.mjs <run-id> --dealers       < dealers.json   (JSON array of dealers)
//
// With bash, use a QUOTED heredoc so "$" is never expanded:  node tools/add_rows.mjs r1 A <<'JSON' ... JSON
import fs from "node:fs";
import { runDir, writeRows, writeDealers } from "../lib/store.mjs";

const [runId, which] = process.argv.slice(2);
if (!runId || !which) {
  console.log("usage: node tools/add_rows.mjs <run-id> <batch-letter|--dealers>  (JSON array on stdin)");
  process.exit(2);
}
let dir;
try { dir = runDir(runId); } catch (e) { console.log("NOTHING WRITTEN.\n" + e.message); process.exit(1); }
if (!fs.existsSync(dir)) { console.log(`NOTHING WRITTEN.\nno such run folder: runs/${runId}`); process.exit(1); }
let data;
try { data = JSON.parse(fs.readFileSync(0, "utf8")); } catch (e) { console.log("NOTHING WRITTEN.\nstdin is not valid JSON: " + e.message); process.exit(1); }
const res = which === "--dealers" ? writeDealers(dir, data) : writeRows(dir, which, data);
console.log(res.message);
process.exit(res.ok ? 0 : 1);
