#!/usr/bin/env node
// One command for non-technical users:  node engine/bin/car-tographer.mjs
//   car-tographer            check setup, start the local server, open the browser
//   car-tographer doctor     check setup only
//   car-tographer --dry-run  start with fictional demo data (no Claude usage)
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getProvider } from "../providers/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const port = 4317;

// Checks only. It never signs in for the user, never runs `claude login` or `setup-token`, never touches credentials.
const d = await getProvider().doctor();
console.log(`Node ${process.version}`);
console.log(`Model provider: ${d.provider}`);
if (d.provider === "claude-code") {
  console.log(d.claude ? `Claude Code ${d.claude}` : "Claude Code: not found");
  console.log(`Signed in: ${d.loggedIn ? `yes (${d.authMethod}${d.subscription ? `, ${d.subscription} plan` : ""})` : "no"}`);
}
for (const p of d.problems) console.log("  ! " + p);
let pw = true;
try { await import("playwright-core"); } catch { pw = false; }
console.log(pw ? "Browser layer: ready (uses your installed Google Chrome, in a separate signed-out profile)" : "  ! Browser layer missing: run `npm install` in the engine folder.");
if (args[0] === "doctor") process.exit(d.ok && pw ? 0 : 1);
if (!dry && (!d.ok || !pw)) {
  console.log("\nFix the items above, then run this again. To look around first with demo data: car-tographer --dry-run");
  process.exit(1);
}

const server = spawn(process.execPath, [path.join(HERE, "..", "server", "index.js"), ...(dry ? ["--dry-run"] : []), "--port", String(port)], { stdio: "inherit" });
const url = `http://127.0.0.1:${port}/`;
setTimeout(() => {
  const opener = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(opener[0], opener[1], { stdio: "ignore", detached: true }).on("error", () => console.log(`Open ${url} in your browser.`)).unref();
}, 800);
server.on("exit", (code) => process.exit(code ?? 0));
