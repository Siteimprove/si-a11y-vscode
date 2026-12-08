#!/usr/bin/env node
// Logging pass-through for the bundled si-a11y MCP server.
//
// VS Code spawns MCP servers itself, so the extension never sees whether the
// agent actually called a tool. This proxy sits between VS Code and the real
// server, forwards stdio byte-for-byte, and appends one line per JSON-RPC
// request to a local log file — proof of exactly which tools ran, and when.
//
// The log is a local file only (SI_A11Y_LOG). Nothing leaves the machine.
//
// Type-checked with `npm run typecheck` (tsconfig.json beside this file, strict).
"use strict";

const { spawn } = require("child_process");
const { appendFileSync, mkdirSync, readFileSync } = require("fs");
const { constants: osConstants } = require("os");
const { dirname, join } = require("path");

const LOG = process.env.SI_A11Y_LOG;
const ENGINE = process.env.SI_A11Y_ENGINE;

/** @param {string} line */
function log(line) {
  if (!LOG) return;
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    appendFileSync(LOG, `${new Date().toISOString()} [mcp] ${line}\n`);
  } catch {
    // logging must never break the server
  }
}

if (!ENGINE) {
  log("FATAL: SI_A11Y_ENGINE not set");
  process.exit(1);
}

/**
 * "engine <version> at <path>", the version read from the engine package's own
 * package.json, two directories up from bin/mcp.js. This process is the one every
 * tool call that follows in the log goes to, so the start line is the record of
 * which engine answered them: after the 1.8.17 upgrade on 19 October 2026 the log
 * held a `server started (pid N)` from the 1.8.16 host's proxy and another from
 * 1.8.17's, and nothing in it said which engine served the `coverage` call between
 *. Unreadable is said as unreadable, with the reason, never guessed.
 * @param {string} engine
 */
function engineIdentity(engine) {
  try {
    const pkg = /** @type {unknown} */ (JSON.parse(readFileSync(join(dirname(dirname(engine)), "package.json"), "utf8")));
    if (pkg && typeof pkg === "object" && "version" in pkg && typeof pkg.version === "string") {
      return `engine ${pkg.version} at ${engine}`;
    }
    return `engine version unreadable (package.json carries no version) at ${engine}`;
  } catch (e) {
    return `engine version unreadable (${e instanceof Error ? e.message : String(e)}) at ${engine}`;
  }
}

const child = spawn(process.execPath, [ENGINE], { stdio: ["pipe", "pipe", "inherit"] });
log(`server started (pid ${child.pid}, ${engineIdentity(ENGINE)})`);

child.stdout.pipe(process.stdout);
child.on("error", (e) => {
  log(`server failed to start: ${e.message}`);
  process.exit(1);
});

// Exit the way the server did. A child killed by a signal has code null and
// a signal name; `code ?? 0` turned that into a clean exit 0, so VS Code saw a
// server that had "stopped normally" when it had in fact been killed. The
// shell convention is 128 + the signal number (SIGTERM → 143).
child.on("exit", (code, signal) => {
  if (signal) {
    const status = 128 + (osConstants.signals[signal] || 0);
    log(`server exited (signal ${signal}) → exit ${status}`);
    process.exit(status);
  }
  log(`server exited (${code})`);
  process.exit(code ?? 0);
});

// VS Code stops an MCP server by signalling the process it spawned — this one.
// Forward the signal so the real server is stopped too, instead of being left
// running with its stdin open; if it has not gone after a grace period, kill
// it. Exiting then follows the server's own exit above.
const GRACE_MS = 5000;
/** @type {NodeJS.Signals[]} */
const FORWARDED = ["SIGTERM", "SIGINT"];
for (const sig of FORWARDED) {
  process.on(sig, () => {
    log(`${sig} received — forwarding to server (pid ${child.pid})`);
    const sent = child.kill(sig);
    if (!sent) {
      // Already gone: the exit handler has run or is about to.
      return;
    }
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        log(`server still running ${GRACE_MS} ms after ${sig} — sending SIGKILL`);
        child.kill("SIGKILL");
      }
    }, GRACE_MS).unref();
  });
}

// MCP stdio transport is newline-delimited JSON. Tap requests, forward bytes.
// Every request line ends with the pid of the server this proxy forwards to,
// the same pid the `server started` line above carries, so a call can be
// attributed to a server when several are alive: after the 1.8.18 upgrade on
// 19 October 2026 eight si-a11y servers from five versions were running under
// VS Code's Copilot host, which starts one per definition and stops none, and
// the log could name the engine of every server started but not the server
// that took a given call.
const SERVER = `[server pid ${child.pid}]`;
let buffer = "";
process.stdin.on("data", (chunk) => {
  child.stdin.write(chunk);
  buffer += chunk.toString("utf8");
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (!msg.method) continue; // responses are not proof of anything
      if (msg.method === "tools/call") {
        const name = msg.params && msg.params.name;
        const args = msg.params && msg.params.arguments ? Object.keys(msg.params.arguments).join(",") : "";
        log(`tools/call ${name} (args: ${args || "none"}) ${SERVER}`);
      } else {
        log(`${msg.method} ${SERVER}`);
      }
    } catch {
      log("unparseable request line");
    }
  }
});
process.stdin.on("end", () => child.stdin.end());
