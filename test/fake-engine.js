#!/usr/bin/env node
// A stand-in MCP server for the proxy tests. FAKE_ENGINE_MODE:
//   sleep        stay up until signalled (the default)
//   self-signal  kill itself with SIGTERM after a moment (a crashing server)
//   exit-3       exit with code 3 after a moment
//   ignore-term  stay up and ignore SIGTERM, so the proxy's forwarded signal stops
//                nothing and its 5 s SIGKILL fallback is what ends the server (K10)
"use strict";
process.stdin.resume();
const mode = process.env.FAKE_ENGINE_MODE || "sleep";
if (mode === "self-signal") setTimeout(() => process.kill(process.pid, "SIGTERM"), 200);
else if (mode === "exit-3") setTimeout(() => process.exit(3), 200);
else {
  if (mode === "ignore-term") {
    // The handler is in place only once this process has booted, some 40 ms after
    // spawn, and a SIGTERM forwarded before then kills it by default. The ready line
    // tells the test the handler is installed; the proxy forwards it on its stdout.
    process.on("SIGTERM", () => {});
    process.stdout.write("ready\n");
  }
  setInterval(() => {}, 1000);
}
