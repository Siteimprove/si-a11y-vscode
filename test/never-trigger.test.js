// The never-trigger rule is the engine's, not a copy (I3).
//
// What this pins: the extension, the Claude Code hook and the engine each had
// their own "a lockfile, tsconfig, *.config.*, a dotfile never triggers a
// re-check" rule, and they had drifted — only the engine knew the second
// *.config.* form. The rule now lives in the engine's src/related-rules.json;
// the extension reads it from its bundled engine, and this file checks that its
// reading of the data agrees with the engine's own function on a fixed list.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const { loadExtension, removeWorkspace } = require("./vscode-stub.js");

const SOURCE_ENGINE = path.resolve(__dirname, "..", "..", "packages", "si-a11y");
// In the extension's own repository there is no packages/si-a11y: the bundled engine
// stands in (same layout), and the reason-for-reason comparison below says it did not run.
const WORKSPACE_ENGINE = fs.existsSync(SOURCE_ENGINE) ? SOURCE_ENGINE : path.resolve(__dirname, "..", "engine");
const WS = path.resolve("/ws");
const P = (...p) => path.normalize(path.join(WS, ...p));
const NAMES = ["package-lock.json", "tsconfig.app.json", "vite.config.ts", "vite.config.ts.timestamp-1.mjs", ".env", ".vscode/settings.json", "tokens.css", "data.json"];

/** The extension loaded over an extension directory whose bundled engine is the workspace engine. */
function overWorkspaceEngine() {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-ext-"));
  // The source package has the bundle's layout (bin/, src/, guidance/), so it can stand
  // where the extension expects its engine/.
  fs.symlinkSync(WORKSPACE_ENGINE, path.join(ext, "engine"), "dir");
  const loaded = loadExtension({ extensionPath: ext });
  const rules = loaded.extension.__test.loadRelatedRules(loaded.context);
  return { ...loaded, rules, cleanup: () => removeWorkspace(ext) };
}

test("the extension classifies a fixed list of saved files exactly as the engine does", async (t) => {
  const l = overWorkspaceEngine();
  t.after(l.cleanup);
  assert.ok(l.rules.length >= 5, "the rules were read from the engine's related-rules.json");
  const ours = l.extension.__test.neverTriggerReason;

  // Hard expectations first, so the test has teeth even where the engine's
  // module cannot be imported.
  for (const f of ["package-lock.json", "tsconfig.app.json", "vite.config.ts", ".env"]) assert.equal(typeof ours(P(f), WS), "string", f);
  assert.equal(typeof ours(P(".vscode", "settings.json"), WS), "string", "under a workspace dot-directory");
  assert.equal(ours(P(".vscode", "settings.json"), undefined), null, "without a root only the basename rules apply");
  assert.equal(ours(P("tokens.css"), WS), null);
  assert.equal(ours(P("data.json"), WS), null);
  const hidden = path.resolve("/home/u/.local/ws");
  assert.equal(ours(path.join(hidden, "src", "tokens.ts"), hidden), null, "the dot-directory rule is judged below the workspace folder");

  // Then, reason for reason, against the engine's own function.
  if (!fs.existsSync(path.join(WORKSPACE_ENGINE, "node_modules"))) {
    t.diagnostic("packages/si-a11y has no node_modules here (run npm ci there): the engine comparison was not run");
    return;
  }
  const engine = await import(pathToFileURL(path.join(WORKSPACE_ENGINE, "src", "related.js")).href);
  for (const f of NAMES) {
    assert.equal(ours(P(f), WS), engine.neverTriggerReason(P(f), WS), `${f} (with a root)`);
    assert.equal(ours(P(f), undefined), engine.neverTriggerReason(P(f), undefined), `${f} (no root)`);
    assert.equal(ours(P(f), WS) === null, engine.triggerKind(P(f), WS).kind !== "never", `${f}: never iff the engine says never`);
  }
  assert.equal(NAMES.filter((f) => ours(P(f), WS) !== null).length, 5, "five of the eight are never-triggers");
});

test("an engine bundle without related-rules.json leaves every support-file save a trigger, as before the rule existed", async () => {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-ext-norules-"));
  try {
    const l = loadExtension({ extensionPath: ext });
    assert.deepEqual(l.extension.__test.loadRelatedRules(l.context), []);
    assert.equal(l.extension.__test.neverTriggerReason(P("package-lock.json"), WS), null);
  } finally {
    await removeWorkspace(ext);
  }
});
