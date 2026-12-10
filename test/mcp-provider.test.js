// After an upgrade, VS Code is told the MCP server definition changed (J18).
//
// What this pins: VS Code owns the MCP server process. It spawns mcp-log-proxy.js
// from the definition the extension provides and keeps that process for as long as
// it likes, across an extension host restart and a window reload. The emitter for
// `onDidChangeMcpServerDefinitions` was created and never fired, so after an upgrade
// nothing told VS Code the engine behind the definition had changed. Found in QA of
// 1.8.17 on 19 October 2026: 1.8.17 activated in the playground at 15:03:10Z, the
// first `tools/call coverage` at 15:03:24Z was served by the proxy the 1.8.16 host
// had started at 14:11:04Z (engine 1.1.10), and the 1.8.17 server started only at
// 15:03:52Z. "Ask the running engine" (J11, J13) answered with the superseded one.
//
// Every activation records the engine identity (extension version, bundled engine
// version, path of bin/mcp.js) in workspaceState and fires the event when the record
// differs or is missing; a matching record fires nothing, so a plain reload does not
// restart a server that is already the right one. The stub subscribes at
// registration, as VS Code does, and counts the firings.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace } = require("./vscode-stub.js");

const VERSION = require("../package.json").version;
const BUNDLED = require("../engine/package.json").version;

function storage() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-mcp-")));
}
const readLog = (dir) => fs.readFileSync(path.join(dir, "si-a11y.log"), "utf8");

test("the identity recorded at activation is the extension version, the bundled engine's version and the path of bin/mcp.js, and the definition carries the engine version", async () => {
  const dir = storage();
  const { vscode, extension, context, memento } = loadExtension({ storageRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(extension.__test.bundledEngineVersion(context), BUNDLED, "read from the bundled engine's own package.json, the engine the definition starts");
  assert.match(BUNDLED, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(memento.get(extension.__test.MCP_ENGINE_STATE_KEY), {
    extension: VERSION,
    engine: BUNDLED,
    server: extension.__test.enginePaths(context).mcp,
  });

  assert.equal(vscode.__state.mcpProviders.length, 1, "one provider registered");
  const { id, provider } = vscode.__state.mcpProviders[0];
  assert.equal(id, "si-a11y.engine");
  const [definition] = provider.provideMcpServerDefinitions();
  assert.equal(definition.label, "si-a11y");
  assert.deepEqual(definition.args, [path.join(context.extensionPath, "mcp-log-proxy.js")]);
  assert.equal(definition.env.SI_A11Y_ENGINE, extension.__test.enginePaths(context).mcp);
  assert.equal(definition.env.SI_A11Y_HOST, "vscode", "the server's usage events name this host; the Kiro and Claude Code flags were the only pinned provenance until 19 November 2026");
  assert.equal(definition.version, BUNDLED, "VS Code's own comparison of definitions sees an engine change through `version` too");
  await removeWorkspace(dir);
});

test("a recorded identity from a previous version fires onDidChangeMcpServerDefinitions once, the log names old and new engine, and the record is replaced (J18)", async () => {
  const dir = storage();
  const { vscode, extension, context, memento } = loadExtension({ storageRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  // What 1.8.17's activation would have left, had it recorded anything: the previous
  // extension folder, the previous engine.
  const previousServer = extension.__test.enginePaths(context).mcp.replace(/si-a11y-vscode/, "siteimprove.si-a11y-1.8.17");
  memento.set(extension.__test.MCP_ENGINE_STATE_KEY, { extension: "1.8.17", engine: "1.1.10", server: previousServer });

  extension.activate(context);

  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.mcpProviders[0].changes, 1, "VS Code was told the definition changed, exactly once");
  const log = readLog(dir);
  assert.match(log, new RegExp(`\\[mcp\\] engine changed 1\\.1\\.10 -> ${BUNDLED.replace(/\./g, "\\.")} \\(extension 1\\.8\\.17 -> ${VERSION.replace(/\./g, "\\.")}\\): asked VS Code to restart the server`), log);
  assert.deepEqual(memento.get(extension.__test.MCP_ENGINE_STATE_KEY), { extension: VERSION, engine: BUNDLED, server: extension.__test.enginePaths(context).mcp });
  await removeWorkspace(dir);
});

test("an unchanged identity fires nothing: a reload of the same version does not restart a server that is already the right one", async () => {
  const dir = storage();
  const first = loadExtension({ storageRoot: dir });
  first.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  first.extension.activate(first.context);
  await first.extension.__test.pendingActivation();
  const recorded = first.memento.get(first.extension.__test.MCP_ENGINE_STATE_KEY);

  // The same window again (workspaceState survives a reload): the record is what
  // the first activation left.
  const second = loadExtension({ storageRoot: dir });
  second.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  second.memento.set(second.extension.__test.MCP_ENGINE_STATE_KEY, recorded);
  second.extension.activate(second.context);
  await second.extension.__test.pendingActivation();

  assert.equal(second.vscode.__state.mcpProviders[0].changes, 0, "nothing changed, so VS Code was not asked to restart anything");
  const log = readLog(dir);
  assert.match(log, new RegExp(`\\[mcp\\] engine ${BUNDLED.replace(/\./g, "\\.")} \\(extension ${VERSION.replace(/\./g, "\\.")}\\) unchanged since the previous activation in this window: the server definition stands`), log);
  assert.equal(log.match(/asked VS Code to restart/g).length, 1, `only the first activation (no record yet) asked for a restart:\n${log}`);
  await removeWorkspace(dir);
});

test("no recorded identity fires the event too: an upgrade from 1.8.17 or older left no record, and that is the case the defect was found in", async () => {
  const dir = storage();
  const { vscode, extension, context, memento } = loadExtension({ storageRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  assert.equal(memento.get(extension.__test.MCP_ENGINE_STATE_KEY), undefined);

  extension.activate(context);

  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.mcpProviders[0].changes, 1);
  assert.match(readLog(dir), /\[mcp\] engine .* no engine recorded by a previous activation in this window \(an upgrade from 1\.8\.17 or older, or a new window\): asked VS Code to restart the server/);
  await removeWorkspace(dir);
});

test("a malformed record is treated as none, not as a match, and is replaced", async () => {
  const dir = storage();
  const { vscode, extension, context, memento } = loadExtension({ storageRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  memento.set(extension.__test.MCP_ENGINE_STATE_KEY, "1.8.17");

  extension.activate(context);

  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.mcpProviders[0].changes, 1);
  assert.deepEqual(memento.get(extension.__test.MCP_ENGINE_STATE_KEY), { extension: VERSION, engine: BUNDLED, server: extension.__test.enginePaths(context).mcp });
  await removeWorkspace(dir);
});

test("a bundle whose package.json cannot be read records the engine as \"unknown\", never a guess from the extension version", async () => {
  const dir = storage();
  const fake = path.resolve(__dirname, "fake-extension");
  const { vscode, extension, context, memento } = loadExtension({ storageRoot: dir, extensionPath: fake });
  assert.ok(!fs.existsSync(extension.__test.enginePaths(context).packageJson), "the fixture has no engine package.json");
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.pendingActivation();
  assert.equal(memento.get(extension.__test.MCP_ENGINE_STATE_KEY).engine, "unknown");
  assert.notEqual(memento.get(extension.__test.MCP_ENGINE_STATE_KEY).engine, VERSION);
  await removeWorkspace(dir);
});
