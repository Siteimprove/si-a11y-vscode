// The superseded extension folders beside the running one are made visible (J19).
//
// What this pins: VS Code names an extension's folder `<publisher>.<name>-<version>`
// and keeps a superseded one on disk until it is fully quit (Reload Window is not
// enough), so several `siteimprove.si-a11y-<version>` folders sit under
// ~/.vscode/extensions at once and nothing in a folder's name says which one runs.
// Found in QA of 1.8.17 on 19 October 2026: nine such folders beside the running one,
// none listed in .obsolete, and Copilot, with rule 8 ("never read package.json under
// an extensions folder") in its context, answered "1.8.1, engine 1.1.1, from the
// installed package.json files". A model's adherence to a rule cannot be tested; the
// extension can make the trap visible: one `[superseded]` line in the activity log at
// every activation, naming the count and the versions, and one notification per
// extension version, stored in globalState. It deletes nothing.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace } = require("./vscode-stub.js");

const VERSION = require("../package.json").version;

/**
 * A fake extensions folder: the running extension's folder plus whatever siblings
 * the test names. Returns the running folder's path (the extensionPath) and the root.
 */
function extensionsFolder(siblings, { running = `siteimprove.si-a11y-${VERSION}` } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-extensions-")));
  const own = path.join(root, running);
  fs.mkdirSync(own);
  for (const s of siblings) {
    if (s === running) throw new Error(`fixture error: ${s} is the running folder`);
    fs.mkdirSync(path.join(root, s));
  }
  return { root, own };
}
const logOf = (storage) => fs.readFileSync(path.join(storage, "si-a11y.log"), "utf8");

test("supersededFolders lists the other si-a11y extension folders by version, in version order, and nothing else", async () => {
  const { root, own } = extensionsFolder(["siteimprove.si-a11y-1.8.12", "siteimprove.si-a11y-1.8.1", "siteimprove.si-a11y-1.8.9", "other.extension-2.0.0", "siteimprove.si-a11y-helper-1.0.0"]);
  fs.writeFileSync(path.join(root, "siteimprove.si-a11y-1.0.0"), "a file, not a folder");
  fs.writeFileSync(path.join(root, ".obsolete"), "{}");
  const { extension } = loadExtension({ extensionPath: own });
  const found = await extension.__test.supersededFolders(own);
  assert.deepEqual(found, { parent: root, versions: ["1.8.1", "1.8.9", "1.8.12", "helper-1.0.0"] }, "the running folder is excluded by name; files and other publishers' folders are not counted; 1.8.9 sorts before 1.8.12");
  await removeWorkspace(root);
});

test("activation logs the superseded folders with their count and versions and shows the notification once per extension version; a second activation logs again and shows nothing (J19)", async () => {
  const { root, own } = extensionsFolder(["siteimprove.si-a11y-1.8.1", "siteimprove.si-a11y-1.8.12", "siteimprove.si-a11y-1.8.16"]);
  const storage = path.join(root, ".storage");
  const first = loadExtension({ extensionPath: own, storageRoot: storage });
  first.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  first.extension.activate(first.context);
  await first.extension.__test.pendingActivation();

  const line = logOf(storage).split("\n").find((l) => l.includes("[superseded]"));
  assert.ok(line, `an activation writes a [superseded] line:\n${logOf(storage)}`);
  assert.ok(line.includes(`[superseded] 3 other si-a11y extension folder(s) beside the running ${VERSION} in ${root}: 1.8.1, 1.8.12, 1.8.16`), line);
  assert.match(line, /nothing is deleted/);

  const notices = first.vscode.__state.messages.filter((m) => m.message.includes("superseded"));
  assert.equal(notices.length, 1, `one notification:\n${JSON.stringify(first.vscode.__state.messages, null, 2)}`);
  assert.equal(notices[0].kind, "info");
  assert.match(notices[0].message, /^si-a11y: 3 superseded si-a11y extension folders are still on disk beside the running /);
  assert.ok(notices[0].message.includes(VERSION) && notices[0].message.includes("1.8.1, 1.8.12, 1.8.16"), notices[0].message);
  assert.match(notices[0].message, /An agent that reads the disk may report one of those versions/);
  assert.match(notices[0].message, /Quit VS Code fully \(Reload Window is not enough\)/);
  assert.match(notices[0].message, /si-a11y deletes nothing/);
  assert.equal(first.globalMemento.get(first.extension.__test.SUPERSEDED_NOTICE_STATE_KEY), VERSION, "the version the notice was shown for is recorded in globalState");
  // The toast hides itself and a reload clears the Notification Center (QA of
  // 1.8.18 could not say afterwards whether it had appeared), so the log says it.
  assert.equal(logOf(storage).split("\n").filter((l) => l.endsWith(`[superseded] notice shown for ${VERSION}`)).length, 1, `the log records that the notice went out:\n${logOf(storage)}`);

  // Every folder is still there: the extension deletes nothing.
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith("siteimprove.")).sort(), ["siteimprove.si-a11y-1.8.1", "siteimprove.si-a11y-1.8.12", "siteimprove.si-a11y-1.8.16", `siteimprove.si-a11y-${VERSION}`]);

  // The same machine again (globalState persists): the log line, not the notice.
  const second = loadExtension({ extensionPath: own, storageRoot: storage, globalMemento: first.globalMemento });
  second.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  second.extension.activate(second.context);
  await second.extension.__test.pendingActivation();
  assert.equal(logOf(storage).split("\n").filter((l) => l.includes("[superseded] 3 other")).length, 2, "every activation logs the scan");
  assert.equal(second.vscode.__state.messages.filter((m) => m.message.includes("superseded")).length, 0, "the notice was shown for this version already");
  assert.equal(logOf(storage).split("\n").filter((l) => l.endsWith(`[superseded] notice already shown for ${VERSION}, not repeated`)).length, 1, "and the log says why nothing was shown");
  assert.equal(logOf(storage).split("\n").filter((l) => l.endsWith(`[superseded] notice shown for ${VERSION}`)).length, 1, "the first activation's line is still the only 'shown'");

  // A notice recorded for an earlier version does not count: the next version says it again.
  const third = loadExtension({ extensionPath: own, storageRoot: storage, globalMemento: new Map([[first.extension.__test.SUPERSEDED_NOTICE_STATE_KEY, "1.8.16"]]) });
  third.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  third.extension.activate(third.context);
  await third.extension.__test.pendingActivation();
  assert.equal(third.vscode.__state.messages.filter((m) => m.message.includes("superseded")).length, 1);
  assert.equal(third.globalMemento.get(third.extension.__test.SUPERSEDED_NOTICE_STATE_KEY), VERSION);
  assert.equal(logOf(storage).split("\n").filter((l) => l.endsWith(`[superseded] notice shown for ${VERSION}`)).length, 2, "shown again for the new version, and logged again");
  await removeWorkspace(root);
});

test("one superseded folder is said in the singular", async () => {
  const { root, own } = extensionsFolder(["siteimprove.si-a11y-1.8.16"]);
  const storage = path.join(root, ".storage");
  const { vscode, extension, context } = loadExtension({ extensionPath: own, storageRoot: storage });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.pendingActivation();
  const notice = vscode.__state.messages.find((m) => m.message.includes("superseded"));
  assert.match(notice.message, /^si-a11y: 1 superseded si-a11y extension folder is still on disk beside the running /);
  await removeWorkspace(root);
});

test("no superseded folder: the log says so and nothing is shown or recorded", async () => {
  const { root, own } = extensionsFolder(["other.extension-2.0.0"]);
  const storage = path.join(root, ".storage");
  const { vscode, extension, context, globalMemento } = loadExtension({ extensionPath: own, storageRoot: storage });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.pendingActivation();
  assert.match(logOf(storage), new RegExp(`\\[superseded\\] no other si-a11y extension folder beside the running ${VERSION.replace(/\./g, "\\.")} in `));
  assert.doesNotMatch(logOf(storage), /notice shown|notice already shown/, "no notice line when there was nothing to say");
  assert.equal(vscode.__state.messages.filter((m) => m.message.includes("superseded")).length, 0);
  assert.equal(globalMemento.get(extension.__test.SUPERSEDED_NOTICE_STATE_KEY), undefined);
  await removeWorkspace(root);
});

test("an extensions folder that cannot be listed is logged with the reason, and activation carries on", async () => {
  const gone = path.join(fs.realpathSync(os.tmpdir()), "si-a11y-no-such-root-" + process.pid, `siteimprove.si-a11y-${VERSION}`);
  const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-superseded-storage-")));
  const { vscode, extension, context } = loadExtension({ extensionPath: gone, storageRoot: storage });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.pendingActivation();
  assert.match(logOf(storage), /\[superseded\] could not list the extensions folder .*si-a11y-no-such-root-\d+: ENOENT/);
  assert.equal(vscode.__state.messages.filter((m) => m.message.includes("superseded")).length, 0);
  assert.ok(vscode.__state.mcpProviders.length === 1, "the rest of activation ran");
  await removeWorkspace(storage);
});
