// The engine's location is one fact in this extension: enginePaths(context).
//
// What this pins (DISTRIBUTION-WORKLIST.md, stage 1): before it, extension.js spelled
// the installed tree's path in two functions and one inline read, and the four JSDoc
// `@import` lines named the same tree as literals. Stage 2 moved the engine to the
// bundle at engine/; with one resolver that was one line, and this file is what
// makes the literals that cannot go through a function (a type import is a literal by
// nature, and `npm run typecheck` is the proof that it resolves) fail the moment they
// disagree with the resolver's answer.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace } = require("./vscode-stub.js");

const ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "extension.js"), "utf8");

/** A path relative to the extension root, with forward slashes, as a literal spells it. */
function relativeToRoot(absolute) {
  return path.relative(ROOT, absolute).split(path.sep).join("/");
}

test("enginePaths answers the CLI, the MCP server, the declarations directory and the engine's package.json, all under extensionPath, and every one exists in the shipped extension", () => {
  const { extension, context } = loadExtension({});
  const paths = extension.__test.enginePaths(context);
  assert.deepEqual(Object.keys(paths).sort(), ["cli", "mcp", "packageJson", "types"]);
  for (const [name, p] of Object.entries(paths)) {
    assert.ok(path.isAbsolute(p), `${name} is absolute: ${p}`);
    assert.ok(!path.relative(context.extensionPath, p).startsWith(".."), `${name} is under the extension folder: ${p}`);
    assert.ok(fs.existsSync(p), `${name} exists in the committed engine tree: ${p}`);
  }
  assert.equal(path.basename(paths.cli), "cli.js");
  assert.equal(path.basename(paths.mcp), "mcp.js");
  assert.equal(path.basename(paths.packageJson), "package.json");
  assert.ok(fs.statSync(paths.types).isDirectory(), "types is the directory that holds the engine's .d.ts files");
  assert.ok(fs.readdirSync(paths.types).some((f) => f.endsWith(".d.ts")), "and it holds at least one");
});

test("the engine path is spelled once in extension.js: in enginePaths, and as the literal the @import lines must use", () => {
  // The join spelling belongs to the resolver and appears exactly once; the slash
  // spelling appears only in a JSDoc @import line. CI runs the same two greps over
  // the three wrapper code files ("Wrappers: the engine's location is spelled once
  // per wrapper"); this test fails first, in the suite the extension's own tests run.
  const joinSpelling = SOURCE.split("\n").filter((line) => line.includes('"engine")'));
  assert.equal(joinSpelling.length, 1, `expected the join spelling once (in enginePaths), found:\n${joinSpelling.join("\n")}`);
  const slashSpelling = SOURCE.split("\n").filter((line) => /engine\/(bin|src)/.test(line));
  assert.ok(slashSpelling.length > 0, "the @import lines name the engine's declarations");
  for (const line of slashSpelling) assert.match(line, /^\/\*\* @import \{/, `an engine path outside the resolver and the @import lines: ${line.trim()}`);
});

test("the @import literals name the directory enginePaths answers as `types`, so the two cannot drift apart", () => {
  const { extension, context } = loadExtension({});
  const typesDir = relativeToRoot(extension.__test.enginePaths(context).types);
  const imports = [...SOURCE.matchAll(/^\/\*\* @import \{[^}]*\} from "(\.\/engine\/[^"]+)" \*\/$/gm)].map((m) => m[1]);
  assert.ok(imports.length >= 4, `the extension imports its result, finding, scope and config types from the engine; found ${imports.length}`);
  for (const literal of imports) {
    assert.ok(literal.endsWith(".d.ts"), `a type import names a declaration file: ${literal}`);
    assert.equal(path.posix.dirname(literal), `./${typesDir}`, `${literal} must sit in the directory enginePaths answers (${typesDir})`);
    assert.ok(fs.existsSync(path.join(ROOT, literal)), `${literal} exists`);
  }
});

test("the MCP configuration sample shipped for hand installs names the server enginePaths answers, relative to the extension root", () => {
  // copilot/mcp-config-sample.json is text a person copies; no code of ours expands
  // it, so it carries a literal, pinned here to the resolver like the hosts' manifests
  // in the other two wrappers (stage 1, S3).
  const { extension, context } = loadExtension({});
  const sample = JSON.parse(fs.readFileSync(path.join(ROOT, "copilot", "mcp-config-sample.json"), "utf8"));
  const servers = sample.servers ?? sample.mcpServers;
  const def = servers["si-a11y"];
  assert.ok(def, "the sample defines an si-a11y server");
  const scriptArg = def.args.find((a) => a.includes("engine/"));
  assert.equal(scriptArg, `<EXTENSION-OR-REPO-PATH>/${relativeToRoot(extension.__test.enginePaths(context).mcp)}`);
});

test("every CLI run the extension starts carries SI_A11Y_HOST=vscode, an on-save check SI_A11Y_TRIGGER=on-save, and the telemetry switch follows the setting and VS Code's own", async () => {
  // The Kiro power passes --host=kiro and the Claude Code plugin --host=claude-code,
  // each pinned by its hook tests; the extension's host travelled in engineEnv()
  // with nothing holding it, and on 19 November 2026 the first trial events reached
  // Pendo with `host` empty from a terminal run, which made every unlabelled source
  // a question. The stand-in engine records the SI_A11Y_* environment it was given.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-env-")));
  const envDir = path.join(dir, "env");
  const page = path.join(dir, "page.html");
  fs.writeFileSync(page, "<p>tag:env</p>");
  const saved = process.env.SI_A11Y_FAKE_ENVDIR;
  process.env.SI_A11Y_FAKE_ENVDIR = envDir; // engineEnv() passes process.env through
  try {
    const { vscode, extension, context } = loadExtension({ extensionPath: path.resolve(__dirname, "fake-extension") });
    const recorded = async (args) => {
      const before = new Set(fs.existsSync(envDir) ? fs.readdirSync(envDir) : []);
      const run = await extension.__test.runCli(context, args, dir);
      assert.equal(run.error, null, `the stand-in engine ran: ${run.stderr}`);
      const [file] = fs.readdirSync(envDir).filter((f) => !before.has(f));
      return JSON.parse(fs.readFileSync(path.join(envDir, file), "utf8"));
    };

    const onSave = await recorded(["check", "--json", page]);
    assert.deepEqual(onSave.args, ["check", "--json", page]);
    assert.equal(onSave.env.SI_A11Y_HOST, "vscode");
    assert.equal(onSave.env.SI_A11Y_TRIGGER, "on-save");
    assert.equal("SI_A11Y_TELEMETRY" in onSave.env, false, "statistics on by default: the engine's own switches decide");

    const other = await recorded(["explain", page]);
    assert.equal(other.env.SI_A11Y_HOST, "vscode", "the host does not depend on the command");
    assert.equal(other.env.SI_A11Y_TRIGGER, "cli", "a run that is not a check is a cli trigger");

    vscode.__state.settings["si-a11y.usageStatistics"] = false;
    const settingOff = await recorded(["check", "--json", page]);
    assert.equal(settingOff.env.SI_A11Y_TELEMETRY, "0", "the extension setting opts the engine out");
    assert.equal(settingOff.env.SI_A11Y_HOST, "vscode");

    delete vscode.__state.settings["si-a11y.usageStatistics"];
    vscode.env.isTelemetryEnabled = false;
    const vscodeOff = await recorded(["check", "--json", page]);
    assert.equal(vscodeOff.env.SI_A11Y_TELEMETRY, "0", "VS Code's own telemetry.telemetryLevel off is honoured (PRIVACY.md)");
  } finally {
    if (saved === undefined) delete process.env.SI_A11Y_FAKE_ENVDIR;
    else process.env.SI_A11Y_FAKE_ENVDIR = saved;
    await removeWorkspace(dir);
  }
});
