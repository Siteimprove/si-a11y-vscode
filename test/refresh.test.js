// A workspace's steering is refreshed from the current template at activation (J12).
//
// What this pins: stage G5 (1.8.14) added a paragraph to the Copilot template, and
// nothing carried it into a workspace that already had the files. Activation
// rewrote steering in exactly one case, a file naming an engine path (J10), so a
// workspace whose three files were path-free, which is every workspace written
// since 1.8.4 and the playground since J10's repair, kept the template text it was
// first given, forever. Reproduced with this stub on 17 October 2026: steering
// installed from the pre-G5 template, the 1.8.14 extension activated in the same
// folder, all three files byte-identical afterwards, no prompt, no [steering] line.
//
// The managed block of each file (between the si-a11y markers; the whole
// instructions file, since all of it is ours) is compared with what the current
// template renders and rewritten in place where it differs. Detection is by
// content, never by a version marker in the file: the files are committed and
// carry no version (the fifth invariant), and an exact comparison also catches a
// template edit that forgot to bump one. The fixtures here carry no path, so J10's
// repair has nothing to say about them.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace } = require("./vscode-stub.js");

const VERSION = require("../package.json").version;

const INSTRUCTIONS = ".github/instructions/si-a11y-accessibility.instructions.md";
const COPILOT = ".github/copilot-instructions.md";
const AGENTS = "AGENTS.md";
const STEERING = [INSTRUCTIONS, COPILOT, AGENTS];

// Text around our block that a team wrote: no blank line before the block,
// trailing spaces, a tab, an unrelated HTML comment, no newline at the end.
const AGENTS_HEAD = "# Agents\n\nAbove the block.  \n\t<!-- a comment that is not ours -->\n";
const AGENTS_TAIL = "\n\nBelow the block, no final newline";
const COPILOT_HEAD = "# Team rules\n\nKeep this paragraph.\n\n";

// The G5 paragraph, as the template carries it. Removing it from a rendered
// instructions file gives the file an existing workspace has today.
// Up to the paragraph's end (the next blank line), whatever its last sentence is:
// J19 added one after the "only registered extension" anecdote.
const J11_PARAGRAPH = /\*\*To report which engine or extension version is in use, ask the running engine\.\*\*[\s\S]*?\n\n/;

function tempWorkspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-refresh-")));
  fs.writeFileSync(path.join(dir, "package.json"), '{ "name": "t", "private": true }\n');
  return dir;
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const mtimes = (dir) => STEERING.map((rel) => fs.statSync(path.join(dir, rel)).mtimeMs);
const log = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8");
  } catch {
    return "";
  }
};

/**
 * What the current extension writes, rendered once through a throwaway load, and
 * an "aged" copy of it: the instructions file without the G5 paragraph, and the
 * compact block with one sentence as an earlier template put it. Both path-free.
 */
async function currentAndOutdated(dir) {
  const l = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  l.vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  l.extension.activate(l.context);
  await l.extension.__test.writeInstructions(l.context, l.vscode.__state.workspaceFolders[0]);
  const instructions = read(dir, INSTRUCTIONS);
  assert.match(instructions, J11_PARAGRAPH, "the current template carries the G5 paragraph");
  const block = l.extension.__test.compactCore();
  const oldBlock = block.replace("4. **Verification never carries over.**", "4. **Verification does not carry over.**");
  assert.notEqual(oldBlock, block);
  assert.ok(!/[\\/]bin[\\/]cli\.js/.test(oldBlock), "the outdated block is path-free: J10 has nothing to repair");
  for (const rel of STEERING) fs.rmSync(path.join(dir, rel));
  fs.rmSync(path.join(dir, ".vscode"), { recursive: true, force: true });
  return { instructions, block, oldInstructions: instructions.replace(J11_PARAGRAPH, ""), oldBlock };
}

/** Steering as an older template wrote it, with the team's text around the blocks. */
function installOutdated(dir, { oldInstructions, oldBlock }) {
  write(dir, INSTRUCTIONS, oldInstructions);
  write(dir, COPILOT, COPILOT_HEAD + oldBlock + "\n");
  write(dir, AGENTS, AGENTS_HEAD + oldBlock + AGENTS_TAIL);
}

test("activation refreshes an outdated managed block, and the instructions file, from the current template in place, without a prompt, and says which files and which version", async () => {
  const dir = tempWorkspace();
  const t = await currentAndOutdated(dir);
  installOutdated(dir, t);
  assert.ok(!read(dir, INSTRUCTIONS).includes("ask the running engine"), "precondition: the G5 paragraph is absent");

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.messages.length, 0, "the files are the extension's managed files, installed with consent: no prompt");
  assert.equal(read(dir, INSTRUCTIONS), t.instructions, "the instructions file is the current template, G5 paragraph included");
  assert.equal(read(dir, COPILOT), COPILOT_HEAD + t.block + "\n", "the block is replaced in place; the team's paragraph above it is untouched");
  assert.equal(read(dir, AGENTS), AGENTS_HEAD + t.block + AGENTS_TAIL, "text above and below the block is byte for byte what the team wrote");

  // The fifth invariant: what was written carries no machine path and no version.
  for (const rel of STEERING) {
    assert.ok(!/[\\/]bin[\\/]cli\.js/.test(read(dir, rel)), `${rel} must not gain an engine path`);
    assert.ok(!read(dir, rel).includes(context.extensionPath), `${rel} must not name the extension directory`);
  }
  assert.doesNotMatch(t.block, /\d+\.\d+\.\d+/, "the managed block names no version: a version marker is not how a change is detected");
  assert.ok(!read(dir, INSTRUCTIONS).includes(VERSION), "the instructions file does not name the version that wrote it");

  const line = vscode.__state.outputLines.find((l) => l.includes("refreshed from the"));
  assert.ok(line, `the output channel says the steering was refreshed:\n${vscode.__state.outputLines.join("\n")}`);
  assert.ok(line.includes(`the ${VERSION} template`), `names the extension version whose template the files now carry: ${line}`);
  for (const rel of STEERING) assert.ok(line.includes(rel), `names ${rel}: ${line}`);
  assert.match(line, /text outside the si-a11y markers/, "says what it did not touch");
  await extension.__test.pendingActivation();
  assert.match(log(dir), new RegExp(`\\[steering\\] .* → steering refreshed from the ${VERSION.replace(/\./g, "\\.")} template in .*AGENTS\\.md`));

  // Idempotent: the files now equal the template, so a second pass writes nothing.
  const before = mtimes(dir);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await extension.__test.refreshSteering(context, vscode.__state.workspaceFolders), []);
  assert.deepEqual(mtimes(dir), before);
  await removeWorkspace(dir);
});

test("an up-to-date workspace is left alone: no write, no output line, no log line; a line-ending conversion is not a template change", async () => {
  const dir = tempWorkspace();
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  const folders = vscode.__state.workspaceFolders;
  await extension.__test.writeInstructions(context, folders[0]);
  const before = mtimes(dir);
  const outputBefore = vscode.__state.outputLines.length;
  await new Promise((r) => setTimeout(r, 20));

  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  assert.deepEqual(await extension.__test.refreshSteering(context, folders), []);
  assert.deepEqual(mtimes(dir), before, "nothing written");
  assert.equal(vscode.__state.outputLines.length, outputBefore, "nothing said");
  await extension.__test.pendingActivation();
  assert.ok(!log(dir).includes("refreshed"), "nothing logged");

  // An editor that converted the file to CRLF changed no word of the template.
  const crlf = read(dir, AGENTS).replace(/\n/g, "\r\n");
  write(dir, AGENTS, crlf);
  assert.deepEqual(await extension.__test.refreshSteering(context, folders), []);
  assert.equal(read(dir, AGENTS), crlf, "left exactly as the editor saved it");
  await removeWorkspace(dir);
});

test("'never', Restricted Mode, an opted-out folder and a folder without the instructions file are left alone, outdated or not", async () => {
  const dir = tempWorkspace();
  const t = await currentAndOutdated(dir);
  installOutdated(dir, t);
  const snapshot = () => STEERING.map((rel) => read(dir, rel));
  const before = snapshot();

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  const folders = vscode.__state.workspaceFolders;
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);
  await extension.__test.pendingActivation();
  assert.deepEqual(snapshot(), before, "'never' switches the refresh off, as it does the install and the repair");
  assert.deepEqual(await extension.__test.refreshSteering(context, folders), []);

  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  vscode.__state.isTrusted = false;
  assert.deepEqual(await extension.__test.refreshSteering(context, folders), [], "no write into an untrusted folder");
  assert.deepEqual(snapshot(), before);

  vscode.__state.isTrusted = true;
  await context.workspaceState.update(extension.__test.keys.neverKey(folders[0]), true);
  assert.deepEqual(await extension.__test.refreshSteering(context, folders), [], "'Never for this workspace' covers the refresh too");
  assert.deepEqual(snapshot(), before);
  await context.workspaceState.update(extension.__test.keys.neverKey(folders[0]), undefined);

  // A stray outdated block in a folder where the steering was never installed is not ours to rewrite.
  fs.mkdirSync(path.join(dir, "sub"));
  write(dir, "sub/AGENTS.md", AGENTS_HEAD + t.oldBlock + AGENTS_TAIL);
  const sub = [{ uri: vscode.Uri.file(path.join(dir, "sub")), name: "sub", index: 1 }];
  assert.deepEqual(await extension.__test.refreshSteering(context, sub), []);
  assert.equal(read(dir, "sub/AGENTS.md"), AGENTS_HEAD + t.oldBlock + AGENTS_TAIL);

  // Trusted, default mode, not opted out: now it is refreshed, so the guards above were the reason.
  assert.equal((await extension.__test.refreshSteering(context, folders)).length, 1);
  assert.equal(read(dir, AGENTS), AGENTS_HEAD + t.block + AGENTS_TAIL);
  await removeWorkspace(dir);
});

// J13, found in QA of 1.8.15 on 17 October 2026: the version rule was in the scoped
// instructions file only, and 1.8.15's activation in the playground refreshed exactly
// that one file, leaving `.github/copilot-instructions.md` and `AGENTS.md` current with
// a template that said nothing about versions. The fix is an eighth rule in the compact
// block, and J12's refresh is how it reaches every existing workspace: this is that
// delivery, from the two files as 1.8.15 wrote them. The live QA relies on this line
// appearing for exactly these two files, so the instructions file is current here and
// must not be named.
test("a workspace whose compact blocks are the seven-rule template of 1.8.15 is refreshed at activation in copilot-instructions.md and AGENTS.md, and the line names both and only both (J13)", async () => {
  const dir = tempWorkspace();
  const t = await currentAndOutdated(dir);
  assert.match(t.block, /^8\. \*\*To report which engine or extension version is in use/m, "the current template carries the eighth rule (J13)");
  // Rule 8 runs to the blank line before "Full guidance", whatever its last sentence is.
  const sevenRules = t.block.replace(/^8\. \*\*To report which engine[\s\S]*?\n(?=\n)/m, "");
  assert.notEqual(sevenRules, t.block);
  assert.match(sevenRules, /^7\. \*\*Excluded paths\*\*/m);
  assert.doesNotMatch(sevenRules, /^8\. /m, "the 1.8.15 block ends at rule 7");
  assert.doesNotMatch(sevenRules, /engine\.version|si-a11y version|package\.json/, "the 1.8.15 block says nothing about asking the engine for its version");
  // The instructions file is current (G5 put the paragraph there; 1.8.15 refreshed it in QA).
  write(dir, INSTRUCTIONS, t.instructions);
  write(dir, COPILOT, COPILOT_HEAD + sevenRules + "\n");
  write(dir, AGENTS, AGENTS_HEAD + sevenRules + AGENTS_TAIL);
  const instructionsMtime = fs.statSync(path.join(dir, INSTRUCTIONS)).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.messages.length, 0, "no prompt");
  assert.equal(read(dir, COPILOT), COPILOT_HEAD + t.block + "\n", "copilot-instructions.md carries the eight-rule block, the team's paragraph above it untouched");
  assert.equal(read(dir, AGENTS), AGENTS_HEAD + t.block + AGENTS_TAIL, "AGENTS.md carries the eight-rule block, the team's text around it untouched");
  assert.equal(fs.statSync(path.join(dir, INSTRUCTIONS)).mtimeMs, instructionsMtime, "the instructions file was current and is not rewritten");
  for (const rel of [COPILOT, AGENTS]) {
    assert.match(read(dir, rel), /^8\. \*\*To report which engine or extension version is in use, ask the running engine\.\*\*/m, `${rel} now tells an agent to ask the running engine`);
    assert.ok(!/[\\/]bin[\\/]cli\.js/.test(read(dir, rel)) && !read(dir, rel).includes(VERSION), `${rel} gains no path and no version`);
  }

  const line = vscode.__state.outputLines.find((l) => l.includes("refreshed from the"));
  assert.ok(line, `the output channel says the steering was refreshed:\n${vscode.__state.outputLines.join("\n")}`);
  assert.ok(line.includes(`refreshed from the ${VERSION} template in ${COPILOT}, ${AGENTS} (`), `names both files and only both, in steering order: ${line}`);
  assert.ok(!line.includes(INSTRUCTIONS), `the current instructions file is not named: ${line}`);
  await extension.__test.pendingActivation();
  assert.match(log(dir), new RegExp(`\\[steering\\] .* → steering refreshed from the ${VERSION.replace(/\./g, "\\.")} template in ${COPILOT.replace(/\./g, "\\.")}, ${AGENTS.replace(/\./g, "\\.")} \\(managed blocks only`), "the activity log carries the same line, which the QA step reads");

  assert.deepEqual(await extension.__test.refreshSteering(context, vscode.__state.workspaceFolders), [], "idempotent");
  await removeWorkspace(dir);
});

// J10 and J12 are one pass. A file that names an engine path is from an older
// template twice over, and the J10 rewrite brings every file to the current
// template, so the folder gets the J10 wording and no second line about it.
test("a steering file that still names an engine path gets the J10 wording from the same pass, and nothing is said twice", async () => {
  const dir = tempWorkspace();
  const t = await currentAndOutdated(dir);
  // A fictional superseded extension folder, not this machine's and not the running one.
  const oldCli = "/opt/editors/extensions/siteimprove.si-a11y-1.8.1/engine/node_modules/@siteimprove/si-a11y/bin/cli.js";
  const pathBlock = t.oldBlock.replace("node \"<engine CLI path from the si-a11y output channel>\" check <path-to-file>", `node "${oldCli}" check <path-to-file>`);
  assert.ok(pathBlock.includes(oldCli), "the fixture names the path where the template has a placeholder");
  installOutdated(dir, { oldInstructions: t.oldInstructions, oldBlock: pathBlock });

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.equal(vscode.__state.messages.length, 0);
  assert.equal(read(dir, AGENTS), AGENTS_HEAD + t.block + AGENTS_TAIL);
  assert.equal(read(dir, COPILOT), COPILOT_HEAD + t.block + "\n");
  assert.equal(read(dir, INSTRUCTIONS), t.instructions);
  const lines = vscode.__state.outputLines.filter((l) => l.includes(`in "${path.basename(dir)}"`));
  assert.equal(lines.length, 1, `one line for the folder:\n${lines.join("\n")}`);
  assert.ok(lines[0].includes("named an engine path from an earlier version") && lines[0].includes(oldCli), lines[0]);
  assert.ok(!lines[0].includes("refreshed from the"), "the J10 rewrite already carried the current template: one cause, one wording");
  await extension.__test.pendingActivation();
  assert.match(log(dir), /\[steering\] .* → steering files rewritten from the current template \(they named an engine path from an earlier version: .*si-a11y-1\.8\.1.*\)/);
  assert.ok(!log(dir).includes("refreshed from the"));

  assert.deepEqual(await extension.__test.refreshSteering(context, vscode.__state.workspaceFolders), [], "idempotent");
  await removeWorkspace(dir);
});

test("the running engine's own cli.js path, written by the team outside the managed block, is not a stale path: nothing is rewritten and nothing is said", async () => {
  // J10's repair treats any engine path as stale, existence or not, because a
  // superseded extension folder stays on disk. The one exception is the engine
  // this activation runs: a team that wrote that path into AGENTS.md as a manual
  // command would otherwise be "repaired" on every activation and never settle.
  const dir = tempWorkspace();
  const t = await currentAndOutdated(dir);
  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  const live = extension.__test.enginePaths(context).cli;
  write(dir, INSTRUCTIONS, t.instructions);
  write(dir, COPILOT, COPILOT_HEAD + t.block + "\n");
  write(dir, AGENTS, AGENTS_HEAD + t.block + "\n\nManual check: node " + live + " check <file>\n");
  const before = mtimes(dir);
  await new Promise((r) => setTimeout(r, 20));

  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "prompt";
  extension.activate(context);
  await extension.__test.pendingActivation();

  assert.deepEqual(mtimes(dir), before, "nothing written");
  assert.ok(read(dir, AGENTS).includes(live), "the team's line survives");
  assert.ok(!vscode.__state.outputLines.some((l) => l.includes("rewritten")), vscode.__state.outputLines.join("\n"));
  assert.ok(!log(dir).includes("rewritten"), "nothing logged as a repair");

  // A path from another extension version in the same place is still stale.
  const old = live.replace(/siteimprove\.si-a11y-[^/\\]+/, "siteimprove.si-a11y-1.8.1").replace(/[\\/]si-a11y-vscode[\\/]/, "/siteimprove.si-a11y-1.8.1/");
  assert.notEqual(old, live);
  write(dir, AGENTS, AGENTS_HEAD + t.block + "\n\nManual check: node " + old + " check <file>\n");
  const repaired = await extension.__test.refreshSteering(context, vscode.__state.workspaceFolders);
  assert.ok(repaired.length > 0 || vscode.__state.outputLines.some((l) => l.includes("rewritten")), "an older version's path is still repaired");
  await removeWorkspace(dir);
});
