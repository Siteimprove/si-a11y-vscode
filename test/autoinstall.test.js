// Auto-install and self-healing: what is written where, and when it is not.
//
// What this pins, from the playground on 17 October: the four steering files
// were moved out of the folder and VS Code recreated .github/, AGENTS.md and
// .vscode/ within minutes with no prompt, because the workspace had been
// accepted once; the prompt had named three of the five files it writes;
// .vscode/settings.json came back re-serialised; and a folder with no
// package.json (a checkout, a download) got the same treatment as a project.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace, Uri } = require("./vscode-stub.js");


const STEERING = [".github/instructions/si-a11y-accessibility.instructions.md", ".github/copilot-instructions.md", "AGENTS.md"];
const ALL = [...STEERING, ".vscode/settings.json", ".a11y-local.json"];

function tempWorkspace({ project = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-install-")));
  if (project) fs.writeFileSync(path.join(dir, "package.json"), '{ "name": "t", "private": true }\n');
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><html lang=en><head><title>t</title></head><body><main><h1>x</h1></main></body></html>");
  return dir;
}
const present = (dir) => ALL.filter((rel) => fs.existsSync(path.join(dir, rel)));
const remove = (dir, rel) => fs.rmSync(path.join(dir, rel), { recursive: true, force: true });

function load(dir, settings = {}, { answer } = {}) {
  const loaded = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  Object.assign(loaded.vscode.__state.settings, { "si-a11y.autoInstallInstructions": "prompt", ...settings });
  loaded.vscode.__state.answer = answer;
  loaded.folder = loaded.vscode.__state.workspaceFolders[0];
  loaded.fireDelete = async (rel) => {
    const w = loaded.vscode.__state.watchers.find((x) => /AGENTS\.md/.test(x.glob));
    w.del.fire(Uri.file(path.join(dir, rel)));
    // Wait for the heal the event queued, not for a guessed interval: 80 ms was
    // not always enough on a CI runner.
    await loaded.extension.__test.pendingHeals();
    await new Promise((r) => setImmediate(r));
  };
  return loaded;
}

async function cleanup(dir) {
  await removeWorkspace(dir);
}

test("the prompt names every file the install writes, including settings.json and .a11y-local.json, and offers a per-workspace opt-out", async () => {
  const dir = tempWorkspace();
  const l = load(dir, { "si-a11y.autoInstallEnforcement": true });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();

  assert.equal(l.vscode.__state.messages.length, 1);
  const { message, items } = l.vscode.__state.messages[0];
  for (const rel of ALL) assert.ok(message.includes(rel), `the prompt must name ${rel}:\n${message}`);
  assert.match(message, /\.vscode\/settings\.json \(chat\.useAgentsMdFile; existing keys/, "it says which settings key, and that it is the only one");
  assert.doesNotMatch(message, /enginePath/, "no machine path goes into any workspace file (I2)");
  assert.match(message, /existing keys and formatting are kept/);
  assert.deepEqual(items, ["Install", "Always (all workspaces)", "Not now", "Never for this workspace"]);
  assert.deepEqual(present(dir), [], "an unanswered prompt (dismissed) writes nothing");

  // Without enforcement the prompt does not claim it will write .a11y-local.json.
  const files = await l.extension.__test.filesInstallWrites(l.context, { ...l.folder });
  assert.equal(files.length, 5);
  l.vscode.__state.settings["si-a11y.autoInstallEnforcement"] = false;
  assert.equal((await l.extension.__test.filesInstallWrites(l.context, l.folder)).length, 4);
  await cleanup(dir);
});

test("Install writes the named files and nothing else, and the confirmation lists them", async () => {
  const dir = tempWorkspace();
  const l = load(dir, { "si-a11y.autoInstallEnforcement": true }, { answer: "Install" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  assert.deepEqual(present(dir).sort(), ALL.slice().sort());
  assert.equal(l.memento.get(l.extension.__test.keys.acceptedKey(l.folder)), true);
  const confirmation = l.vscode.__state.messages[1].message;
  for (const rel of ALL) assert.ok(confirmation.includes(rel), `the confirmation must name ${rel}:\n${confirmation}`);
  await cleanup(dir);
});

test("'Never for this workspace' is remembered: no files now, none under 'always' later, no healing, no stale-path repair", async () => {
  const dir = tempWorkspace();
  let l = load(dir, {}, { answer: "Never for this workspace" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  assert.deepEqual(present(dir), []);
  const never = l.extension.__test.keys.neverKey(l.folder);
  assert.equal(l.memento.get(never), true, "the opt-out is persisted in workspaceState");
  assert.equal(l.vscode.__state.messages.length, 1, "asked once");

  // Same workspace, fleet setting "always": still nothing, and the log says why.
  const memento = l.memento;
  l = load(dir, { "si-a11y.autoInstallInstructions": "always" });
  for (const [k, v] of memento) l.memento.set(k, v);
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  assert.deepEqual(present(dir), [], "'always' does not override a per-workspace Never");
  assert.equal(l.vscode.__state.messages.length, 0);

  // A deletion event in that workspace heals nothing, and a stale block is not repaired.
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "<!-- si-a11y:begin — managed by the Siteimprove Accessibility extension -->\nnode \"/gone/siteimprove.si-a11y-1.8.0/engine/node_modules/@siteimprove/si-a11y/bin/cli.js\" check x\n<!-- si-a11y:end -->\n");
  await l.fireDelete(".github/copilot-instructions.md");
  assert.deepEqual(present(dir), ["AGENTS.md"]);
  assert.deepEqual(await l.extension.__test.healStalePaths(l.context, [l.folder]), []);
  assert.match(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), /si-a11y-1\.8\.0/, "left exactly as it was");

  // The manual command is the user asking: it clears the opt-out and installs.
  await l.extension.__test.installCopilotInstructions(l.context);
  assert.deepEqual(present(dir).sort(), [...STEERING, ".vscode/settings.json"].sort());
  assert.equal(l.memento.get(never), undefined);
  await cleanup(dir);
});

test("a folder without package.json is skipped by auto-install in 'prompt' and 'always' mode, with a pointer to the command, which still installs there", async () => {
  const dir = tempWorkspace({ project: false });
  const l = load(dir, { "si-a11y.autoInstallInstructions": "always" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  assert.deepEqual(present(dir), [], "'always' must not write into a non-project folder");
  assert.equal(l.vscode.__state.messages.length, 0);
  assert.ok(
    l.vscode.__state.outputLines.some((x) => /has no package\.json/.test(x) && /Install Copilot accessibility instructions/.test(x)),
    l.vscode.__state.outputLines.join("\n"),
  );

  l.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  await l.extension.__test.autoInstall(l.context, [l.folder]);
  assert.equal(l.vscode.__state.messages.length, 0, "not even a prompt");

  await l.extension.__test.installCopilotInstructions(l.context);
  assert.deepEqual(present(dir).sort(), [...STEERING, ".vscode/settings.json"].sort(), "the explicit command installs anyway");
  await cleanup(dir);
});

test("healing: a deleted file is restored once; deleted again, it is the user's decision and stays deleted — through 'always' and activation too", async () => {
  const dir = tempWorkspace();
  const l = load(dir, {}, { answer: "Install" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  assert.deepEqual(present(dir).sort(), [...STEERING, ".vscode/settings.json"].sort());
  l.vscode.__state.answer = undefined; // the restore notice is dismissed
  const { healedKey, userDeletedKey } = l.extension.__test.keys;
  const agents = Uri.file(path.join(dir, "AGENTS.md"));

  // 1. AGENTS.md goes (a scaffolder, a stray rm): it comes back, once.
  remove(dir, "AGENTS.md");
  await l.fireDelete("AGENTS.md");
  assert.ok(fs.existsSync(path.join(dir, "AGENTS.md")), "restored after the first deletion");
  assert.equal(l.memento.get(healedKey(agents)), true);
  assert.ok(l.vscode.__state.outputLines.some((x) => /restored AGENTS\.md/.test(x) && /Deleting a restored file again stops it/.test(x)));
  const notice = l.vscode.__state.messages.at(-1);
  assert.equal(notice.kind, "warning");
  assert.deepEqual(notice.items, ["Don't restore again"]);

  // 2. The user deletes AGENTS.md again: it stays deleted and the decision is recorded.
  remove(dir, "AGENTS.md");
  await l.fireDelete("AGENTS.md");
  assert.ok(!fs.existsSync(path.join(dir, "AGENTS.md")), "a file deleted after being restored is not recreated");
  assert.equal(l.memento.get(userDeletedKey(agents)), true);
  assert.ok(l.vscode.__state.outputLines.some((x) => /AGENTS\.md .* deleted again after being restored/.test(x) && /Install Copilot accessibility instructions/.test(x)));

  // 3. Neither "always" mode nor a later heal brings it back; a directory wipe still heals the others.
  l.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "always";
  await l.extension.__test.autoInstall(l.context, [l.folder]);
  assert.ok(!fs.existsSync(path.join(dir, "AGENTS.md")), "'always' respects the user's deletion");
  remove(dir, ".github");
  await l.fireDelete(".github"); // one event for the directory, two steering files gone
  for (const rel of STEERING.slice(0, 2)) assert.ok(fs.existsSync(path.join(dir, rel)), `${rel}: first deletion is healed`);
  assert.ok(!fs.existsSync(path.join(dir, "AGENTS.md")), "…without recreating the one the user removed");
  const log = fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8");
  assert.match(log, /\[steering\] healed after deletion in .*: AGENTS\.md/);
  assert.match(log, /\[steering\] healed after deletion in .*: \.github\/instructions\/si-a11y-accessibility\.instructions\.md, \.github\/copilot-instructions\.md/);
  assert.match(log, /AGENTS\.md deleted again after a restore → not recreated \(user decision recorded\)/);

  // 4. The install command, run on purpose, clears the decision and writes it again.
  l.vscode.__state.answer = "Overwrite"; // the instructions file exists, so the command confirms first
  await l.extension.__test.installCopilotInstructions(l.context);
  assert.ok(fs.existsSync(path.join(dir, "AGENTS.md")));
  assert.equal(l.memento.get(userDeletedKey(agents)), undefined);
  await cleanup(dir);
});

test("healing happens only where the user chose Install or Always: 'Not now' is not an authorisation, and 'Don't restore again' opts the workspace out", async () => {
  // Declined: files that appear by other means (a teammate's commit) and then go are not restored.
  const dir = tempWorkspace();
  let l = load(dir, {}, { answer: "Not now" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  fs.mkdirSync(path.join(dir, ".github", "instructions"), { recursive: true });
  for (const rel of STEERING) fs.writeFileSync(path.join(dir, rel), "from a teammate\n");
  remove(dir, "AGENTS.md");
  await l.fireDelete("AGENTS.md");
  assert.ok(!fs.existsSync(path.join(dir, "AGENTS.md")), "declined workspace: nothing is healed");
  await cleanup(dir);

  // Installed, then "Don't restore again" on the restore notice: the workspace is opted out.
  const dir2 = tempWorkspace();
  l = load(dir2, {}, { answer: "Install" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  l.vscode.__state.answer = "Don't restore again";
  remove(dir2, "AGENTS.md");
  await l.fireDelete("AGENTS.md");
  assert.ok(fs.existsSync(path.join(dir2, "AGENTS.md")), "this first deletion was still restored");
  assert.equal(l.memento.get(l.extension.__test.keys.neverKey(l.folder)), true, "…but the button opted the workspace out");
  remove(dir2, "AGENTS.md");
  remove(dir2, ".github");
  await l.fireDelete("AGENTS.md");
  await l.fireDelete(".github");
  assert.deepEqual(present(dir2), [".vscode/settings.json"], "opted out: nothing more is written");
  await cleanup(dir2);
});

test(".vscode/settings.json keeps its formatting and comments: one line is added, nothing is re-serialised", async () => {
  const dir = tempWorkspace();
  fs.mkdirSync(path.join(dir, ".vscode"));
  const before = '{\n\t// Team settings — keep this comment\n\t"editor.tabSize": 4,\n\t"files.eol": "\\n",\n}\n';
  fs.writeFileSync(path.join(dir, ".vscode", "settings.json"), before);
  const l = load(dir, { "si-a11y.autoInstallInstructions": "always" });
  l.extension.activate(l.context);
  await l.extension.__test.pendingActivation();
  const after = fs.readFileSync(path.join(dir, ".vscode", "settings.json"), "utf8");
  assert.equal(
    after,
    '{\n\t// Team settings — keep this comment\n\t"editor.tabSize": 4,\n\t"files.eol": "\\n",\n\t"chat.useAgentsMdFile": true\n}\n',
    "one line added, and no engine path (I2)",
  );

  // A value the team already set is never overwritten — and nothing else is added.
  const teams = '{\n  "chat.useAgentsMdFile": false\n}\n';
  fs.writeFileSync(path.join(dir, ".vscode", "settings.json"), teams);
  await l.extension.__test.writeInstructions(l.context, l.folder);
  assert.equal(fs.readFileSync(path.join(dir, ".vscode", "settings.json"), "utf8"), teams);
  await cleanup(dir);
});
