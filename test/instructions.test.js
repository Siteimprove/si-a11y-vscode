// The generated steering files carry no machine path, and an upgrade repairs
// the ones that do.
//
// What this pins: 1.8.0 wrote `node "<extensionPath>/engine/…/bin/cli.js"` into
// AGENTS.md, .github/copilot-instructions.md and the scoped instructions file,
// and the install message said to commit them. extensionPath carries the
// version, so after the upgrade to 1.8.1 every one of those files in the
// playground pointed at a directory that no longer existed, and a teammate's
// copy never worked at all. 1.8.4 then wrote the path to .vscode/settings.json
// under si-a11y.enginePath — a file teams commit, so every checkout had it
// rewritten to its own machine (I2). No workspace file carries the path now: the
// output channel prints it at activation, and the instructions point there.
//
// And the repair cannot depend on the old path being dead (J10): VS Code keeps
// a superseded extension folder on disk, listed in ~/.vscode/extensions/.obsolete,
// until the next full restart, so for days after an upgrade the path 1.8.1 wrote
// still resolves and an agent following it runs the 1.8.1 engine. Every embedded
// engine path is from an old template, live or not, and every one is repaired.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace } = require("./vscode-stub.js");


function tempWorkspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-instr-")));
  fs.writeFileSync(path.join(dir, "package.json"), '{ "name": "t", "private": true }\n');
  return dir;
}

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");

const STEERING = [".github/instructions/si-a11y-accessibility.instructions.md", ".github/copilot-instructions.md", "AGENTS.md"];

// What 1.8.0 wrote: the block with the extension directory baked in. The engine's
// path inside an extension folder has had two shapes: the installed node_modules
// tree, which every version up to 1.8.25 shipped (OLD_CLI, what the files in
// existing workspaces carry), and the bundle at engine/bin/cli.js since 1.8.26
// (distribution stage 2). The repair must recognise both.
const OLD_EXT = "/Users/someone/.vscode/extensions/siteimprove.si-a11y-1.8.0";
const OLD_CLI = `${OLD_EXT}/engine/node_modules/@siteimprove/si-a11y/bin/cli.js`;
const BUNDLE_SHAPE_CLI = "/Users/someone/.vscode/extensions/siteimprove.si-a11y-1.8.26/engine/bin/cli.js";
const OLD_BLOCK = [
  "<!-- si-a11y:begin — managed by the Siteimprove Accessibility extension -->",
  "",
  "## Accessibility (si-a11y) — non-negotiable",
  "",
  "1. **Verify what you wrote, every time.** Run this in the terminal:",
  "",
  "   ```",
  `   node "${OLD_CLI}" check <path-to-file>`,
  "   ```",
  "",
  "<!-- si-a11y:end -->",
].join("\n");

test("the generated text names the VS Code command and the output channel, never the extension path or a settings key", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);

  await extension.__test.writeInstructions(context, vscode.__state.workspaceFolders[0]);

  for (const rel of STEERING) {
    const text = read(dir, rel);
    assert.ok(!text.includes(context.extensionPath), `${rel} must not embed the extension directory`);
    assert.ok(!/[\\/]bin[\\/]cli\.js/.test(text), `${rel} must not embed any engine path`);
    assert.match(text, /si-a11y: Check current file/, `${rel} names the VS Code command as the first fallback`);
    assert.match(text, /si-a11y\*\* output channel/, `${rel} sends a terminal user to the output channel for the engine's location`);
    assert.doesNotMatch(text, /si-a11y\.enginePath/, `${rel} must not name a settings key: the path is in no workspace file (I2)`);
  }
  assert.ok(!extension.__test.compactCore().includes(context.extensionPath));

  // .vscode/settings.json gains ONLY chat.useAgentsMdFile (I2).
  const settingsText = read(dir, ".vscode/settings.json");
  assert.deepEqual(JSON.parse(settingsText), { "chat.useAgentsMdFile": true });
  assert.ok(!/bin[\\/]cli\.js/.test(settingsText), "no engine path in settings.json");

  // The path lives in workspaceState and in the output channel, nowhere else.
  const cli = extension.__test.enginePaths(context).cli;
  assert.equal(context.workspaceState.get(extension.__test.ENGINE_PATH_STATE_KEY), cli);
  assert.ok(vscode.__state.outputLines.includes(`Engine CLI on this machine: ${cli}`), vscode.__state.outputLines.join("\n"));
  await removeWorkspace(dir);
});

// J13, found in QA of 1.8.15 on 17 October 2026. The version rule (ask the running
// engine; never read package.json under an extensions folder) was in the scoped
// instructions file only, which Copilot attaches through `applyTo` matching, so a
// chat question with no file open never saw it: the log showed zero tools/call and
// Copilot answered "1.8.1 / 1.1.1" from a superseded extension folder, the same
// answer as before J10, J11 and J12, each of which had worked as designed. The
// compact block is what an agent reads on every turn, so the rule is in it too.
test("the compact block, rendered into copilot-instructions.md and AGENTS.md, tells an agent how to report the engine version and never to read package.json under an extensions folder (J13)", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.writeInstructions(context, vscode.__state.workspaceFolders[0]);

  const block = extension.__test.compactCore();
  const folded = (text) => text.replace(/\s+/g, " ");
  for (const [name, text] of [["compactCore()", block], [".github/copilot-instructions.md", read(dir, ".github/copilot-instructions.md")], ["AGENTS.md", read(dir, "AGENTS.md")]]) {
    assert.match(text, /^8\. \*\*To report which engine or extension version is in use, ask the running engine\.\*\*/m, `${name} carries the rule as the eighth numbered one`);
    assert.match(folded(text), /Call the `coverage` tool and quote its `engine\.version`, or run `si-a11y version`\./, `${name} names the two ways to ask the running engine`);
    assert.match(folded(text), /Never read `package\.json` files under an editor's extensions folder: a superseded extension stays on disk until the editor is fully quit, so the file names an engine that is not running\./, `${name} says why the extensions folder is the wrong place to look`);
    // J19, found in QA of 1.8.17: with this rule in its context Copilot still answered
    // "1.8.1, engine 1.1.1, from the installed package.json files", nine folders deep.
    assert.match(folded(text), /Several versions sit on disk at once, and the folder name does not say which one runs\./, `${name} says why a folder under the extensions directory cannot be told from the running one (J19)`);
  }
  assert.match(read(dir, ".github/instructions/si-a11y-accessibility.instructions.md").replace(/\s+/g, " "), /only registered extension\. Several versions sit on disk at once, and the folder name does not say which one runs\./, "the scoped instructions file carries the J19 clause at the end of the version paragraph");
  // The rule is a rule, not a path or a version: the fifth invariant still holds for the block.
  assert.ok(!block.includes(context.extensionPath));
  assert.ok(!/[\\/]bin[\\/]cli\.js/.test(block));
  assert.doesNotMatch(block, /\d+\.\d+\.\d+/, "the block names no version, so a version question is answered by the engine and never by the template");
  await removeWorkspace(dir);
});

// Until 1.8.12 this case asserted the opposite: that the live path was "not
// counted". That was the J10 defect. The template has been path-free since 1.8.4
// and no workspace file is supposed to carry an engine path (I2), so an embedded
// path is from an old template whether or not it still resolves, and the
// superseded extension folder it points at stays on disk until VS Code fully
// restarts. The live path is counted; the placeholder is still not a path.
test("stalePathsIn finds every embedded engine path, in prose and in JSON, live or not — only the placeholder is ignored", async () => {
  const { extension, context } = loadExtension({});
  const live = extension.__test.enginePaths(context).cli;
  const text = [
    `node "${OLD_CLI}" check <path-to-file>`,
    `"si-a11y.enginePath": ${JSON.stringify(live)}`,
    `"si-a11y.enginePath": "C:\\\\Users\\\\x\\\\.vscode\\\\extensions\\\\siteimprove.si-a11y-1.8.0\\\\engine\\\\node_modules\\\\@siteimprove\\\\si-a11y\\\\bin\\\\cli.js"`,
    `node "<si-a11y.enginePath>" check <path-to-file>`,
    `node "${BUNDLE_SHAPE_CLI}" check <path-to-file>`,
    `"si-a11y.enginePath": "C:\\\\Users\\\\x\\\\.vscode\\\\extensions\\\\siteimprove.si-a11y-1.8.26\\\\engine\\\\bin\\\\cli.js"`,
  ].join("\n");
  const stale = await extension.__test.stalePathsIn(text);
  assert.equal(stale.length, 5, `five embedded paths in both shapes, the live one included, the placeholder not counted:\n${stale.join("\n")}`);
  assert.equal(stale[0], OLD_CLI, "the installed tree's shape, which every file written up to 1.8.25 carries");
  assert.equal(stale[1], live, "a path that exists on disk is still an embedded engine path from an old template (J10)");
  assert.match(stale[2], /^C:\\Users\\x\\/, "JSON-escaped backslashes are unescaped before the path is returned");
  assert.equal(stale[3], BUNDLE_SHAPE_CLI, "the bundle's shape (engine/bin/cli.js), which a file written by 1.8.26 or later would carry");
  assert.equal(stale[4], "C:\\Users\\x\\.vscode\\extensions\\siteimprove.si-a11y-1.8.26\\engine\\bin\\cli.js", "the bundle's shape as a JSON string on Windows");
});

test("activation rewrites steering files whose fenced block names a vanished extension directory, and logs it", async () => {
  const dir = tempWorkspace();
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write(".github/instructions/si-a11y-accessibility.instructions.md", `---\napplyTo: "**"\n---\n\nold corpus\n\n\`\`\`\nnode "${OLD_CLI}" check <path-to-file>\n\`\`\`\n`);
  write(".github/copilot-instructions.md", "# Team rules\n\nKeep this paragraph.\n\n" + OLD_BLOCK + "\n");
  write("AGENTS.md", "# Agents\n\nAbove the block.\n\n" + OLD_BLOCK + "\n\nBelow the block.\n");
  write(".vscode/settings.json", `{\n  "editor.tabSize": 2,\n  "chat.useAgentsMdFile": true,\n  "si-a11y.enginePath": ${JSON.stringify(OLD_CLI)}\n}\n`);

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt"; // steering is complete, so nothing is asked
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.messages.length, 0, "repair is silent: no prompt, the files were already installed");
  for (const rel of STEERING) {
    const text = read(dir, rel);
    assert.ok(!text.includes(OLD_EXT), `${rel} still names the vanished directory:\n${text}`);
    assert.ok(!/[\\/]bin[\\/]cli\.js/.test(text), `${rel} must not gain a new engine path`);
    assert.doesNotMatch(text, /si-a11y\.enginePath/);
  }
  const agents = read(dir, "AGENTS.md");
  assert.match(agents, /^# Agents\n\nAbove the block\.\n\n<!-- si-a11y:begin/, "text above our block is untouched");
  assert.match(agents, /<!-- si-a11y:end -->\n\nBelow the block\.\n$/, "text below our block is untouched");
  assert.match(read(dir, ".github/copilot-instructions.md"), /^# Team rules\n\nKeep this paragraph\./);

  // The legacy key is removed, not rewritten: no workspace file carries the path (I2).
  const settings = read(dir, ".vscode/settings.json");
  assert.equal(settings, '{\n  "editor.tabSize": 2,\n  "chat.useAgentsMdFile": true\n}\n', "the key and its line are gone, the dangling comma with them; the other keys and the formatting survive");

  assert.ok(
    vscode.__state.outputLines.some((l) => l.includes("named an engine path from an earlier version") && l.includes(OLD_CLI) && l.includes("si-a11y.enginePath removed")),
    `the output channel says what was repaired:\n${vscode.__state.outputLines.join("\n")}`,
  );
  await extension.__test.pendingActivation();
  const log = fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8");
  assert.match(log, /\[steering\] .* → steering files rewritten from the current template \(.*si-a11y-1\.8\.0.*\); si-a11y\.enginePath removed/);

  // Idempotent: a second activation finds nothing stale and writes nothing.
  const before = STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs);
  const healed = await extension.__test.healStalePaths(context, vscode.__state.workspaceFolders);
  assert.deepEqual(healed, []);
  assert.deepEqual(STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs), before);
  await removeWorkspace(dir);
});

// J10, found in QA of 1.8.12 on 17 October 2026. The playground's three steering
// files, written by 1.8.1, named `~/.vscode/extensions/siteimprove.si-a11y-1.8.1/…/bin/cli.js`;
// 1.8.0, 1.8.1, 1.8.9 and 1.8.10 were all still on disk and all in .obsolete, so
// fs.access succeeded, three activations logged no repair, and an agent following
// the instructions ran the 1.8.1 engine (engine 1.1.1) while 1.8.12 (engine 1.1.9)
// was the running extension. Here the "obsolete" folder is a fictional extension
// directory under the temp root with a cli.js inside, so the path is live.
test("activation rewrites steering files that name a LIVE engine path under another extension directory (VS Code keeps the superseded folder until a full restart), and says it was from an earlier version", async () => {
  const dir = tempWorkspace();
  const extRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-obsolete-ext-")));
  const obsoleteExt = path.join(extRoot, "siteimprove.si-a11y-1.8.1");
  const obsoleteCli = path.join(obsoleteExt, "engine", "node_modules", "@siteimprove", "si-a11y", "bin", "cli.js");
  fs.mkdirSync(path.dirname(obsoleteCli), { recursive: true });
  fs.writeFileSync(obsoleteCli, "#!/usr/bin/env node\n// the 1.8.1 engine, still on disk\n");
  fs.accessSync(obsoleteCli); // the precondition of the defect: the old path resolves

  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const liveBlock = OLD_BLOCK.replace(OLD_CLI, obsoleteCli);
  write(".github/instructions/si-a11y-accessibility.instructions.md", `---\napplyTo: "**"\n---\n\nold corpus\n\n\`\`\`\nnode "${obsoleteCli}" check <path-to-file>\n\`\`\`\n`);
  write(".github/copilot-instructions.md", "# Team rules\n\nKeep this paragraph.\n\n" + liveBlock + "\n");
  write("AGENTS.md", "# Agents\n\nAbove the block.\n\n" + liveBlock + "\n\nBelow the block.\n");

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  assert.notEqual(extension.__test.enginePaths(context).cli, obsoleteCli, "the fixture is another version's engine, not the running extension's");
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.messages.length, 0, "repair is silent");
  for (const rel of STEERING) {
    const text = read(dir, rel);
    assert.ok(!text.includes(obsoleteExt), `${rel} still names the superseded extension directory, which is live on disk:\n${text}`);
    assert.ok(!/[\\/]bin[\\/]cli\.js/.test(text), `${rel} must not gain a new engine path`);
  }
  assert.match(read(dir, "AGENTS.md"), /^# Agents\n\nAbove the block\.\n\n<!-- si-a11y:begin/, "text above our block is untouched");
  assert.match(read(dir, "AGENTS.md"), /<!-- si-a11y:end -->\n\nBelow the block\.\n$/, "text below our block is untouched");

  assert.ok(
    vscode.__state.outputLines.some((l) => l.includes("named an engine path from an earlier version") && l.includes(obsoleteCli)),
    `the output channel says the path was from an earlier version and names it:\n${vscode.__state.outputLines.join("\n")}`,
  );
  await extension.__test.pendingActivation();
  const log = fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8");
  assert.match(log, /\[steering\] .* → steering files rewritten from the current template \(they named an engine path from an earlier version: .*si-a11y-1\.8\.1.*\)/);

  // Idempotent: the rewritten template carries no path, so a second activation finds nothing.
  const before = STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs);
  assert.deepEqual(await extension.__test.healStalePaths(context, vscode.__state.workspaceFolders), []);
  assert.deepEqual(STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs), before);
  await removeWorkspace(extRoot, dir);
});

// Distribution stage 2 (S6): since 1.8.26 the engine inside an extension folder is the
// bundle at engine/bin/cli.js, not engine/node_modules/@siteimprove/si-a11y/bin/cli.js.
// Files written by every version up to 1.8.25 carry the old shape and the fifth
// invariant says they are repaired; a file an agent or a person copies from a 1.8.26
// workspace carries the new one. Both are live here: two fictional superseded
// extension folders, one of each shape, each with a cli.js on disk.
test("activation repairs steering that names a LIVE engine path in the bundle's shape (engine/bin/cli.js) under another extension directory, and a file carrying both shapes names both", async () => {
  const dir = tempWorkspace();
  const extRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-obsolete-ext-")));
  const treeShapeCli = path.join(extRoot, "siteimprove.si-a11y-1.8.25", "engine", "node_modules", "@siteimprove", "si-a11y", "bin", "cli.js");
  const bundleShapeCli = path.join(extRoot, "siteimprove.si-a11y-1.8.26", "engine", "bin", "cli.js");
  for (const cli of [treeShapeCli, bundleShapeCli]) {
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, "#!/usr/bin/env node\n// a superseded engine, still on disk\n");
    fs.accessSync(cli);
  }

  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  // The scoped file names the new shape alone; AGENTS.md's managed block carries both,
  // as a block edited by hand across an upgrade would. Text outside the block is the
  // team's and is never rewritten, so both paths sit inside it.
  write(".github/instructions/si-a11y-accessibility.instructions.md", `---\napplyTo: "**"\n---\n\nold corpus\n\n\`\`\`\nnode "${bundleShapeCli}" check <path-to-file>\n\`\`\`\n`);
  write(".github/copilot-instructions.md", "# Team rules\n\nKeep this paragraph.\n\n" + OLD_BLOCK.replace(OLD_CLI, bundleShapeCli) + "\n");
  const bothShapes = OLD_BLOCK.replace(`   node "${OLD_CLI}" check <path-to-file>`, `   node "${treeShapeCli}" check <path-to-file>\n   node "${bundleShapeCli}" check <path-to-file>`);
  assert.ok(bothShapes.includes(treeShapeCli) && bothShapes.includes(bundleShapeCli));
  write("AGENTS.md", "# Agents\n\nAbove the block.\n\n" + bothShapes + "\n\nBelow the block.\n");

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  const running = extension.__test.enginePaths(context).cli;
  assert.ok(running.endsWith(path.join("engine", "bin", "cli.js")), `the running extension's engine is the bundle: ${running}`);
  assert.notEqual(running, bundleShapeCli, "the fixture is another version's bundle, not the running extension's");
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.messages.length, 0, "repair is silent");
  for (const rel of STEERING) {
    const text = read(dir, rel);
    assert.ok(!text.includes("siteimprove.si-a11y-1.8.26"), `${rel} still names the superseded bundle-shape engine, which is live on disk:\n${text}`);
    assert.ok(!text.includes("siteimprove.si-a11y-1.8.25"), `${rel} still names the superseded tree-shape engine:\n${text}`);
    assert.ok(!/[\\/]bin[\\/]cli\.js/.test(text), `${rel} must not gain a new engine path`);
  }
  assert.match(read(dir, "AGENTS.md"), /^# Agents\n\nAbove the block\.\n\n<!-- si-a11y:begin/, "text above our block is untouched");
  assert.match(read(dir, "AGENTS.md"), /<!-- si-a11y:end -->\n\nBelow the block\.\n$/, "text below our block is untouched");
  assert.ok(
    vscode.__state.outputLines.some((l) => l.includes("named an engine path from an earlier version") && l.includes(bundleShapeCli) && l.includes(treeShapeCli)),
    `the output channel names both paths:\n${vscode.__state.outputLines.join("\n")}`,
  );
  assert.deepEqual(await extension.__test.healStalePaths(context, vscode.__state.workspaceFolders), [], "idempotent");
  await removeWorkspace(extRoot, dir);
});

test("repair never installs: a workspace without the instructions file is left alone, and so is an untrusted or 'never' one", async () => {
  const dir = tempWorkspace();
  fs.writeFileSync(path.join(dir, "AGENTS.md"), OLD_BLOCK + "\n"); // a stray block, no install
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "always";
  const folders = vscode.__state.workspaceFolders;
  extension.activate(context);
  await extension.__test.pendingActivation(); // "always" installs now; the test below targets the repair path on its own

  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "AGENTS.md"), OLD_BLOCK + "\n");
  const sub = [{ uri: vscode.Uri.file(path.join(dir, "sub")), name: "sub", index: 1 }];
  assert.deepEqual(await extension.__test.healStalePaths(context, sub), [], "no instructions file → not ours to rewrite");
  assert.equal(read(dir, "sub/AGENTS.md"), OLD_BLOCK + "\n");

  // Installed and stale, but the folder is in Restricted Mode / the setting is "never".
  fs.writeFileSync(path.join(dir, "AGENTS.md"), OLD_BLOCK + "\n");
  vscode.__state.isTrusted = false;
  assert.deepEqual(await extension.__test.healStalePaths(context, folders), []);
  vscode.__state.isTrusted = true;
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  assert.deepEqual(await extension.__test.healStalePaths(context, folders), []);
  assert.equal(read(dir, "AGENTS.md"), OLD_BLOCK + "\n", "nothing written");
  await removeWorkspace(dir);
});

test("upsertJsonKey edits settings.json text minimally: value in place, one line appended, comments and trailing commas kept", () => {
  const { extension } = loadExtension({});
  const { upsertJsonKey } = extension.__test;

  assert.equal(upsertJsonKey("", "a.b", true), '{\n  "a.b": true\n}\n');
  assert.equal(upsertJsonKey("{}", "a.b", "x"), '{\n  "a.b": "x"\n}');
  assert.equal(upsertJsonKey("{\n}\n", "a.b", "x"), '{\n  "a.b": "x"\n}\n');

  // Tabs, a comment and a trailing comma: none of it is re-serialised.
  const jsonc = '{\n\t// team settings\n\t"editor.tabSize": 4, // four\n\t"files.eol": "\\n",\n}\n';
  assert.equal(
    upsertJsonKey(jsonc, "chat.useAgentsMdFile", true),
    '{\n\t// team settings\n\t"editor.tabSize": 4, // four\n\t"files.eol": "\\n",\n\t"chat.useAgentsMdFile": true\n}\n',
  );
  // A line comment after the last value: the comma goes on the value, not the comment.
  assert.equal(
    upsertJsonKey('{\n  "a": 1 // one\n}', "b", 2),
    '{\n  "a": 1, // one\n  "b": 2\n}',
  );

  // Replace in place, string and boolean, nothing else moves.
  const before = '{\n  "si-a11y.enginePath": "/old/bin/cli.js",\n  "chat.useAgentsMdFile": false\n}\n';
  assert.equal(
    upsertJsonKey(before, "si-a11y.enginePath", "/new/bin/cli.js"),
    '{\n  "si-a11y.enginePath": "/new/bin/cli.js",\n  "chat.useAgentsMdFile": false\n}\n',
  );
  assert.equal(upsertJsonKey(before, "chat.useAgentsMdFile", true), before.replace("false", "true"));
  assert.equal(upsertJsonKey(before, "chat.useAgentsMdFile", false), before, "same value: the text is returned as is");

  // Not an object we can edit: left alone (null), never corrupted.
  assert.equal(upsertJsonKey('{\n  "a": { "nested": 1 }\n}', "a", 2), null, "an object value is not rewritten");
  assert.equal(upsertJsonKey("[1, 2]", "a", 1), null);
  assert.equal(upsertJsonKey("not json at all", "a", 1), null);
});

test("upsertJsonKey edits only the TOP-LEVEL key: a nested or language-scoped block, a commented-out line and a string value spelling the key are not it (I6)", () => {
  const { upsertJsonKey, findTopLevelKey } = loadExtension({}).extension.__test;

  // Nested only: the first version replaced `false` inside the "[json]" block
  // and left the top level without the key, so AGENTS.md stayed unread.
  const nested = '{\n  "[json]": {\n    "chat.useAgentsMdFile": false\n  }\n}\n';
  assert.equal(findTopLevelKey(nested, "chat.useAgentsMdFile"), null);
  assert.equal(
    upsertJsonKey(nested, "chat.useAgentsMdFile", true),
    '{\n  "[json]": {\n    "chat.useAgentsMdFile": false\n  },\n  "chat.useAgentsMdFile": true\n}\n',
  );
  // Nested AND top-level: the top-level one is replaced, the nested one is kept.
  const both = '{\n  "[json]": { "chat.useAgentsMdFile": false },\n  "chat.useAgentsMdFile": false\n}\n';
  assert.equal(
    upsertJsonKey(both, "chat.useAgentsMdFile", true),
    '{\n  "[json]": { "chat.useAgentsMdFile": false },\n  "chat.useAgentsMdFile": true\n}\n',
  );
  // Commented out, either way: not present, so one line is added and the comment stays.
  const lineComment = '{\n  // "chat.useAgentsMdFile": false,\n  "editor.tabSize": 2\n}\n';
  assert.equal(
    upsertJsonKey(lineComment, "chat.useAgentsMdFile", true),
    '{\n  // "chat.useAgentsMdFile": false,\n  "editor.tabSize": 2,\n  "chat.useAgentsMdFile": true\n}\n',
  );
  const blockComment = '{\n  /* "chat.useAgentsMdFile": false, */\n  "editor.tabSize": 2\n}\n';
  assert.equal(
    upsertJsonKey(blockComment, "chat.useAgentsMdFile", true),
    '{\n  /* "chat.useAgentsMdFile": false, */\n  "editor.tabSize": 2,\n  "chat.useAgentsMdFile": true\n}\n',
  );
  // A string VALUE that spells the key is not the key.
  const asValue = '{\n  "files.exclude": "chat.useAgentsMdFile"\n}\n';
  assert.equal(
    upsertJsonKey(asValue, "chat.useAgentsMdFile", true),
    '{\n  "files.exclude": "chat.useAgentsMdFile",\n  "chat.useAgentsMdFile": true\n}\n',
  );
  // An array at the top level containing the key text, before the real key.
  const inArray = '{\n  "a": ["chat.useAgentsMdFile", "x"],\n  "chat.useAgentsMdFile": false\n}\n';
  assert.equal(upsertJsonKey(inArray, "chat.useAgentsMdFile", true), inArray.replace("false", "true"));
});

test("a settings.json carrying a LIVE si-a11y.enginePath (written by 1.8.4 on this machine) loses the key, and current steering files are left untouched (I2)", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  const folders = vscode.__state.workspaceFolders;
  await extension.__test.writeInstructions(context, folders[0]);
  const live = extension.__test.enginePaths(context).cli;
  fs.writeFileSync(
    path.join(dir, ".vscode", "settings.json"),
    `{\n\t// team settings\n\t"chat.useAgentsMdFile": true,\n\t"si-a11y.enginePath": ${JSON.stringify(live)}, // written by 1.8.4\n\t"editor.tabSize": 4\n}\n`,
  );
  const before = STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs);
  await new Promise((r) => setTimeout(r, 20));

  // "never" switches repair off too, so the heal runs under the default mode.
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  const healed = await extension.__test.healStalePaths(context, folders);
  assert.equal(healed.length, 1);
  assert.equal(
    fs.readFileSync(path.join(dir, ".vscode", "settings.json"), "utf8"),
    '{\n\t// team settings\n\t"chat.useAgentsMdFile": true,\n\t"editor.tabSize": 4\n}\n',
    "the key's line goes, comment and all; nothing else moves",
  );
  assert.deepEqual(STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs), before, "nothing was stale in the steering files, so they were not rewritten");
  assert.deepEqual(await extension.__test.healStalePaths(context, folders), [], "idempotent");
  await removeWorkspace(dir);
});

test("an install into a workspace whose settings.json has the key only in a language-scoped block adds the top-level key once, and never the engine path", async () => {
  const dir = tempWorkspace();
  fs.mkdirSync(path.join(dir, ".vscode"));
  const before = '{\n  "[json]": { "chat.useAgentsMdFile": false },\n  "editor.tabSize": 2\n}\n';
  fs.writeFileSync(path.join(dir, ".vscode", "settings.json"), before);
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.writeInstructions(context, vscode.__state.workspaceFolders[0]);
  await extension.__test.writeInstructions(context, vscode.__state.workspaceFolders[0]);
  assert.equal(
    fs.readFileSync(path.join(dir, ".vscode", "settings.json"), "utf8"),
    '{\n  "[json]": { "chat.useAgentsMdFile": false },\n  "editor.tabSize": 2,\n  "chat.useAgentsMdFile": true\n}\n',
  );
  await removeWorkspace(dir);
});

test("removeJsonKey takes out one top-level member with the smallest edit, in the middle, at the end, alone, and never a nested or object-valued one", () => {
  const { removeJsonKey } = loadExtension({}).extension.__test;
  const K = "si-a11y.enginePath";
  // Middle member: its line goes.
  assert.equal(removeJsonKey(`{\n  "a": 1,\n  "${K}": "/x/bin/cli.js",\n  "b": 2\n}\n`, K), '{\n  "a": 1,\n  "b": 2\n}\n');
  // Last member: the previous member's comma goes with it, past a trailing line comment.
  assert.equal(removeJsonKey(`{\n  "a": 1, // one\n  "${K}": "/x/bin/cli.js"\n}\n`, K), '{\n  "a": 1 // one\n}\n');
  // Only member: an empty object remains.
  assert.equal(removeJsonKey(`{\n  "${K}": "/x/bin/cli.js"\n}\n`, K), "{\n}\n");
  // Members sharing a line: just the member and its comma.
  assert.equal(removeJsonKey(`{ "${K}": "/x/bin/cli.js", "a": 1 }`, K), '{ "a": 1 }');
  // Absent: unchanged. Nested: unchanged. Object value: left alone (null).
  const nested = `{\n  "[json]": { "${K}": "/x" },\n  "a": 1\n}\n`;
  assert.equal(removeJsonKey(nested, K), nested);
  assert.equal(removeJsonKey('{\n  "a": 1\n}\n', K), '{\n  "a": 1\n}\n');
  assert.equal(removeJsonKey(`{\n  "${K}": { "x": 1 }\n}\n`, K), null);
  // The JSONC trailing comma the team wrote is kept when the removed member was not last.
  assert.equal(removeJsonKey(`{\n  "${K}": "/x/bin/cli.js",\n  "a": 1,\n}\n`, K), '{\n  "a": 1,\n}\n');
});
