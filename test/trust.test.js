// Workspace Trust gating, driven through the vscode stub against a real temp
// folder. The rule: in Restricted Mode nothing is written into the workspace —
// no instructions file, no AGENTS.md, no .vscode/settings.json, no
// .a11y-local.json — and the deferred prompt runs when trust is granted.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace: teardown } = require("./vscode-stub.js");

function tempWorkspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-trust-")));
  // Since D10 auto-install only considers a folder with a package.json a project.
  fs.writeFileSync(path.join(dir, "package.json"), '{ "name": "t", "private": true }\n');
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><html lang=en><head><title>t</title></head><body><main><h1>x</h1></main></body></html>");
  return dir;
}

const WRITTEN_BY_INSTALL = [
  ".github/instructions/si-a11y-accessibility.instructions.md",
  ".github/copilot-instructions.md",
  "AGENTS.md",
  ".vscode/settings.json",
  ".a11y-local.json",
];

function writtenFiles(dir) {
  return WRITTEN_BY_INSTALL.filter((rel) => fs.existsSync(path.join(dir, rel)));
}

const settle = () => new Promise((r) => setTimeout(r, 50));

// activate() appends to .storage/si-a11y.log asynchronously and swallows the
// outcome; removing the directory while that write lands failed with ENOTEMPTY
// about one run in four. The tests await pendingActivation() before calling
// this, so the writes have landed; the timed retry stays as the last resort.
async function removeWorkspace(dir) {
  for (let attempt = 0; ; attempt++) {
    await settle();
    try {
      await teardown(dir);
      return;
    } catch (e) {
      if (attempt >= 5 || e.code !== "ENOTEMPTY") throw e;
    }
  }
}

test("Restricted Mode: autoInstall writes nothing, asks nothing, records no decline, and logs why", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context, memento } = loadExtension({ workspaceRoot: dir });
  vscode.__state.isTrusted = false;
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "always";
  vscode.__state.settings["si-a11y.autoInstallEnforcement"] = true;

  extension.activate(context);

  await extension.__test.pendingActivation();

  assert.deepEqual(writtenFiles(dir), [], "no file may be written into an untrusted workspace");
  assert.equal(vscode.__state.messages.length, 0, "no prompt in Restricted Mode — it is deferred, not asked");
  // Activation records this machine's engine path (I2) and the engine behind the
  // MCP server definition (J18); nothing about the install.
  assert.deepEqual([...memento.keys()].sort(), [extension.__test.ENGINE_PATH_STATE_KEY, extension.__test.MCP_ENGINE_STATE_KEY].sort(), "no accepted/declined key is recorded for a question never asked");
  assert.ok(
    vscode.__state.outputLines.some((l) => /Restricted Mode/.test(l) && /not written until the folder is trusted/.test(l)),
    `the output channel must say the install is deferred:\n${vscode.__state.outputLines.join("\n")}`,
  );
  assert.equal(extension.__test.workspaceTrusted(), false);

  // Trust granted mid-session: the deferred install runs without a reload.
  vscode.__grantTrust();
  await extension.__test.pendingActivation();
  assert.deepEqual(
    writtenFiles(dir).sort(),
    WRITTEN_BY_INSTALL.slice().sort(),
    "after trust is granted the 'always' install writes every steering file plus enforcement",
  );
  await removeWorkspace(dir);
});

test("Restricted Mode: the manual install command refuses with a message instead of writing", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir });
  vscode.__state.isTrusted = false;
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await vscode.__state.commands["si-a11y.installCopilotInstructions"]();
  assert.deepEqual(writtenFiles(dir), []);
  assert.equal(vscode.__state.messages.length, 1);
  assert.match(vscode.__state.messages[0].message, /Restricted Mode/);
  await removeWorkspace(dir);
});

test("Restricted Mode: the self-healing watcher does not reinstall deleted steering files", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context, memento } = loadExtension({ workspaceRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "always";
  extension.activate(context);
  await extension.__test.pendingActivation();
  assert.ok(writtenFiles(dir).includes("AGENTS.md"), "trusted: installed");

  // The folder is now opened in Restricted Mode (a different window, say) and a
  // scaffolder deletes the files.
  vscode.__state.isTrusted = false;
  for (const rel of WRITTEN_BY_INSTALL) fs.rmSync(path.join(dir, rel), { force: true });
  const watcher = vscode.__state.watchers.find((w) => /AGENTS\.md/.test(w.glob));
  watcher.del.fire(vscode.Uri.file(path.join(dir, "AGENTS.md")));
  await extension.__test.pendingActivation();
  assert.deepEqual(writtenFiles(dir), [], "healing must not write into an untrusted folder");
  assert.ok(memento.size > 0, "the earlier acceptance is still remembered for when trust returns");
  await removeWorkspace(dir);
});

test("writeInstructions itself refuses an untrusted workspace, whoever calls it", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir });
  vscode.__state.isTrusted = false;
  extension.activate(context);
  await assert.rejects(
    extension.__test.writeInstructions(context, vscode.__state.workspaceFolders[0]),
    /untrusted workspace/,
  );
  assert.deepEqual(writtenFiles(dir), []);
  await removeWorkspace(dir);
});

test("a VS Code without Workspace Trust (isTrusted undefined) behaves as trusted", () => {
  const { vscode, extension } = loadExtension({});
  Object.defineProperty(vscode.workspace, "isTrusted", { get: () => undefined, configurable: true });
  assert.equal(extension.__test.workspaceTrusted(), true);
});

test("workspaceState reads never throw out of the extension", () => {
  const { extension } = loadExtension({});
  const broken = {
    workspaceState: {
      get() {
        throw new Error("memento unavailable");
      },
    },
  };
  assert.equal(extension.__test.stateGet(broken, "si-a11y.declined:x"), undefined);
  assert.equal(extension.__test.stateGet(undefined, "k"), undefined);
});
