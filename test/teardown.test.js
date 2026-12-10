// si-a11y VS Code extension: a test's teardown waits for the extension's pending work.
//
// CI on 27 October 2026 (Node 22, Linux) failed one refresh test with
// "ENOTEMPTY: directory not empty, rmdir" from fs.rmSync: the test had called
// refreshSteering after its last pendingActivation(), that call queued an append to
// the activity log inside the temp folder, and the teardown removed the folder while
// the append was in flight. macOS never lost that race; Linux's recursive remove
// reports it. The J21 lesson applies to teardown as it did to assertions: wait for the
// work, never for an interval. vscode-stub.js exports removeWorkspace(...dirs), which
// awaits every loaded extension's pendingActivation() and then removes with retries;
// this test keeps every other test on it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const here = __dirname;
// proxy.test.js drives mcp-log-proxy.js as a child process and loads no extension; the
// proxy writes its log synchronously and has exited before the folder goes.
const ALLOWED = new Set(["proxy.test.js"]);

test("no test removes a temp folder with fs.rmSync directly; every teardown goes through removeWorkspace (J21)", () => {
  const offenders = [];
  for (const name of fs.readdirSync(here).filter((n) => n.endsWith(".test.js") && !ALLOWED.has(n))) {
    const lines = fs.readFileSync(path.join(here, name), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (/fs\.rmSync\(\w+, \{ recursive: true/.test(line)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], "route the teardown through removeWorkspace from vscode-stub.js");
});

test("removeWorkspace waits for every loaded extension before removing, and retries the removal", () => {
  const stub = fs.readFileSync(path.join(here, "vscode-stub.js"), "utf8");
  const body = stub.slice(stub.indexOf("async function removeWorkspace("), stub.indexOf("function loadExtension("));
  assert.match(body, /for \(const ext of loadedExtensions\)[\s\S]*await ext\.__test\.pendingActivation\(\)/, "waits on each loaded extension");
  assert.match(body, /maxRetries: \d+/, "removes with retries");
  assert.match(stub, /loadedExtensions\.push\(extension\)/, "loadExtension registers every instance");
});
