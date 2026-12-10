// The extension reads the CLI's --json report; it no longer scrapes the text.
//
// Before: parseOutput() keyed on two-space indentation, the `(A{1,3})` level
// token and the literal "N file(s):" summary line, and the Problems panel went
// quiet whenever cli.js changed a word. Now diagnostics come from the structured
// finding fields, the Output channel text is rendered from the same object, and
// output that is not the report is itself reported, never mistaken for clean.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { loadExtension, removeWorkspace, Uri } = require("./vscode-stub.js");

const FILE = path.resolve("/ws/page.html");
const HTML = `<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>T</h1><img src="x.png" class="hero"><p class="price">$9</p></main></body></html>`;
const document = {
  uri: Uri.file(FILE),
  fileName: FILE,
  getText: () => HTML,
  positionAt: (i) => ({ line: 0, character: i }),
};

/** A report in the shape bin/cli.js prints with --json, with one of everything. */
function report(overrides = {}) {
  return {
    schemaVersion: "1.0",
    summary: { assessedFiles: 1, skippedFiles: 0, failed: 2, needsReview: 1, errors: 1, blocking: 1, mode: "block", enforced: ["1.1.1"] },
    warnings: [{ code: "a11yignore_rule_skipped", message: "line 3: bad pattern" }],
    files: [
      {
        file: FILE,
        schemaVersion: "1.0",
        summary: { failed: 2, needsReview: 1, criteriaAssessed: 20, criteriaInScope: 55, blocking: 1 },
        warnings: [{ code: "stylesheet_not_resolved", message: "This markup links 1 stylesheet(s) that were\n  NOT read: styles.css." }],
        findings: [
          { status: "failed", criterion: "1.1.1", level: "A", selector: "html > body > main > img.hero", problem: "The image does not have an accessible name", fix: { hint: "Add alt text." }, blocking: true },
          { status: "failed", criterion: "1.4.3", level: "AA", selector: "html > body > main > p.price", problem: "2.5:1 is below 4.5:1", fix: { hint: null } },
          { status: "needs_review", criterion: "2.4.4", level: "A", selector: "html > body > main > a", problem: "Link purpose could not be decided", fix: { hint: "Make the link text say where it goes." } },
          { status: "engine_error", criterion: null, problem: "Siteimprove checks failed to evaluate: boom" },
        ],
        scope: { staticApproximation: { criteriaInDoubt: ["1.4.12"] } },
        enforcement: { mode: "block", blockingFindings: 1 },
        notes: ["read 1 linked stylesheet(s): styles.css (40 bytes)"],
        ...overrides,
      },
    ],
  };
}

test("diagnostics come from the structured fields: severity, code, BLOCKING, fix and selector", () => {
  const { vscode, extension } = loadExtension({});
  const items = extension.__test.toDiagnostics(document, report());
  assert.equal(items.length, 6, "three findings, the engine error, the file warning and the run warning");

  const [block, fail, review, engineError, fileWarn, runWarn] = items;
  assert.equal(engineError.severity, vscode.DiagnosticSeverity.Warning);
  assert.equal(engineError.code, "engine_error");
  assert.match(engineError.message, /^si-a11y engine error: Siteimprove checks failed to evaluate: boom \(this criterion was NOT evaluated/);
  assert.equal(block.severity, vscode.DiagnosticSeverity.Error);
  assert.equal(block.code, "1.1.1");
  assert.equal(block.message, "WCAG 1.1.1 (A) failed (BLOCKING): The image does not have an accessible name Fix: Add alt text. [html > body > main > img.hero]");
  assert.equal(block.source, "si-a11y");
  // The selector's last step (tag.class) locates the range in the document text.
  assert.equal(block.range.start.character, HTML.indexOf("hero"));

  assert.equal(fail.severity, vscode.DiagnosticSeverity.Error);
  assert.equal(fail.message, "WCAG 1.4.3 (AA) failed: 2.5:1 is below 4.5:1 [html > body > main > p.price]", "a null fix hint adds nothing");

  assert.equal(review.severity, vscode.DiagnosticSeverity.Information);
  assert.match(review.message, /^WCAG 2\.4\.4 \(A\) needs review: /);

  assert.equal(fileWarn.severity, vscode.DiagnosticSeverity.Warning);
  assert.equal(fileWarn.code, "stylesheet_not_resolved");
  assert.match(fileWarn.message, /NOT read: styles\.css\. \(something was NOT checked — this is not a clean result\)$/);
  assert.doesNotMatch(fileWarn.message, /\n/, "a multi-line engine message is one line in the panel");
  assert.equal(runWarn.code, "a11yignore_rule_skipped");
});

test("the Output channel text is rendered from the same report, in the CLI's line shapes", () => {
  const { extension } = loadExtension({});
  const text = extension.__test.formatReport(report());
  const lines = text.split("\n");
  assert.equal(lines[1], FILE);
  assert.equal(lines[2], "  BLOCK 1.1.1 A  html > body > main > img.hero");
  assert.equal(lines[3], "        The image does not have an accessible name");
  assert.equal(lines[4], "        fix: Add alt text.");
  assert.equal(lines[5], "  fail  1.4.3 AA  html > body > main > p.price");
  assert.ok(lines.includes("  review 2.4.4 A  html > body > main > a"));
  assert.ok(lines.includes("        note: read 1 linked stylesheet(s): styles.css (40 bytes)"));
  assert.ok(lines.some((l) => /note: NOT assessed here \(dynamic values put them in doubt\): 1\.4\.12/.test(l)));
  assert.ok(lines.includes("  ERROR (criterion unknown)  rule did not run — NOT evaluated"), "an engine error is an ERROR line in the panel text");
  assert.ok(lines.includes("  WARN  stylesheet_not_resolved"));
  assert.ok(lines.includes("  WARN  a11yignore_rule_skipped"));
  assert.equal(lines[lines.length - 2], "1 file(s): 2 failure(s), 1 needing review, 1 engine error(s) — some criteria were NOT evaluated, 1 blocking (enforced: 1.1.1)");

  const clean = report({ findings: [], summary: { failed: 0, needsReview: 0, criteriaAssessed: 20, criteriaInScope: 55 }, warnings: [], scope: {}, notes: [] });
  clean.summary = { ...clean.summary, failed: 0, needsReview: 0, errors: 0, blocking: 0, mode: "advisory", enforced: [] };
  clean.warnings = [];
  assert.equal(
    extension.__test.formatReport(clean),
    `${FILE}: no failures in 20 assessed criteria (35 not assessed — see the coverage command)\n\n1 file(s): 0 failure(s), 0 needing review — advisory mode, nothing blocked\n`,
  );
});

test("a skipped entry and an errored entry are rendered, never silent, and only JSON parses as a report", () => {
  const { vscode, extension } = loadExtension({});
  const skipped = {
    schemaVersion: "1.0",
    summary: { assessedFiles: 0, skippedFiles: 1, failed: 0, needsReview: 0, blocking: 0, mode: "advisory", enforced: [] },
    warnings: [],
    files: [{ file: FILE, skipped: true, reason: "excluded", message: "NOT assessed — excluded by `generated/` in /ws/.a11yignore", excludedBy: { rule: "generated/", source: "/ws/.a11yignore" } }],
  };
  assert.equal(extension.__test.formatReport(skipped), `skip ${FILE} — NOT assessed — excluded by \`generated/\` in /ws/.a11yignore\n`);
  assert.deepEqual(extension.__test.toDiagnostics(document, skipped), [], "an excluded file has no findings — the caller clears its diagnostics");

  const errored = { ...skipped, files: [{ file: FILE, error: { code: "transform_failed", message: "Could not convert" } }] };
  const items = extension.__test.toDiagnostics(document, errored);
  assert.equal(items.length, 1);
  assert.equal(items[0].severity, vscode.DiagnosticSeverity.Warning);
  assert.equal(items[0].code, "transform_failed");
  // Since engine 1.1.6 an errored assessment is a skip with reason "error" that
  // keeps the error object (I1): still one Warning, and the ERROR line in the text.
  const erroredSkip = { ...skipped, files: [{ file: FILE, skipped: true, reason: "error", message: "NOT assessed — empty_input: No markup supplied.", error: { code: "empty_input", message: "No markup supplied." } }] };
  assert.equal(extension.__test.toDiagnostics(document, erroredSkip).length, 1);
  assert.equal(extension.__test.toDiagnostics(document, erroredSkip)[0].code, "empty_input");
  assert.equal(extension.__test.formatReport(erroredSkip), `  ERROR ${FILE}  NOT assessed — empty_input\n        No markup supplied.\n`);

  assert.equal(extension.__test.parseReport("page.html: no failures in 20 assessed criteria\n"), null, "the old text is not a report");
  assert.equal(extension.__test.parseReport(""), null);
  assert.equal(extension.__test.parseReport('{"not":"a report"}'), null);
  assert.deepEqual(extension.__test.parseReport(JSON.stringify(skipped)), skipped);
});

// J7: the renderer survives a report shaped differently from the bundled engine's.
// With the bundled 1.1.9 none of these shapes occurs (the type says so), but the
// extension's renderer once tolerated all of them and the Claude Code hook's still
// does; a stand-in engine (test/fake-extension), an older engine or a report written
// by hand must render, never throw and go quiet in the Output channel. One case per
// shape; each threw a TypeError before the fix.
function cleanReport(entryOverrides) {
  const r = report({ findings: [], summary: { failed: 0, needsReview: 0, criteriaAssessed: 20, criteriaInScope: 55 }, warnings: [], scope: {}, notes: [], ...entryOverrides });
  r.summary = { ...r.summary, failed: 0, needsReview: 0, errors: 0, blocking: 0, mode: "advisory", enforced: [] };
  r.warnings = [];
  return r;
}

test("J7: an entry without a summary renders a line that names the file and never throws", () => {
  const { extension } = loadExtension({});
  const r = cleanReport({ summary: undefined });
  delete r.files[0].summary;
  const text = extension.__test.formatReport(r);
  assert.match(text, new RegExp(`^${FILE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: no failures in an unknown number of assessed criteria\n`), "the count is said to be unknown, not printed as undefined or NaN");
  assert.doesNotMatch(text, /undefined|NaN/);
  assert.deepEqual(extension.__test.toDiagnostics(document, r), [], "no findings, no warnings: nothing in the panel");
});

test("J7: a scope without the static-approximation block, or a block without criteriaInDoubt, renders without the doubt note", () => {
  const { extension } = loadExtension({});
  for (const scope of [{}, { staticApproximation: {} }, { staticApproximation: { criteriaInDoubt: undefined } }]) {
    const text = extension.__test.formatReport(cleanReport({ scope }));
    assert.doesNotMatch(text, /dynamic values put them in doubt/, `scope ${JSON.stringify(scope)} has nothing in doubt`);
    assert.match(text, /no failures in 20 assessed criteria/);
  }
});

test("J7: a null scope renders without the doubt note", () => {
  const { extension } = loadExtension({});
  const text = extension.__test.formatReport(cleanReport({ scope: null }));
  assert.doesNotMatch(text, /dynamic values put them in doubt/);
  assert.match(text, /no failures in 20 assessed criteria/);
  assert.equal(extension.__test.toDiagnostics(document, cleanReport({ scope: null })).length, 0);
});

test("J7: a bare-error entry (an engine before 1.1.6) keeps its warnings in the Problems panel", () => {
  const { vscode, extension } = loadExtension({});
  const r = {
    schemaVersion: "1.0",
    summary: { assessedFiles: 0, skippedFiles: 1, failed: 0, needsReview: 0, errors: 0, blocking: 0, mode: "advisory", enforced: [] },
    warnings: [],
    files: [{ file: FILE, error: { code: "transform_failed", message: "Could not convert" }, warnings: [{ code: "stylesheet_not_resolved", message: "1 stylesheet NOT read" }] }],
  };
  const items = extension.__test.toDiagnostics(document, r);
  assert.deepEqual(items.map((d) => d.code), ["transform_failed", "stylesheet_not_resolved"], "the error and the warning are both in the panel");
  assert.ok(items.every((d) => d.severity === vscode.DiagnosticSeverity.Warning));
  assert.equal(extension.__test.formatReport(r), `  ERROR ${FILE}  NOT assessed — transform_failed\n        Could not convert\n`, "the text keeps the CLI's ERROR block for an errored file");
});

test("against the workspace engine: one --json run gives the Problems panel its diagnostics and the Output channel its text", async (t) => {
  // The engine the extension spawns is the bundle under engine/; this drives the
  // workspace engine instead, through a temp extension path whose engine/ is a
  // symlink to packages/si-a11y (the source has the bundle's layout), so a change
  // to the source is seen here before it is repacked. Skipped when its
  // dependencies are not installed.
  const workspaceEngine = path.resolve(__dirname, "..", "..", "packages", "si-a11y");
  if (!fs.existsSync(path.join(workspaceEngine, "node_modules"))) {
    t.skip("packages/si-a11y has no node_modules here (run npm ci there)");
    return;
  }
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-ext-json-")));
  try {
    const extRoot = path.join(dir, "ext");
    fs.mkdirSync(extRoot, { recursive: true });
    fs.symlinkSync(workspaceEngine, path.join(extRoot, "engine"), "dir");
    const page = path.join(dir, "page.html");
    fs.writeFileSync(page, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>T</h1><img src="x.png"></main></body></html>\n`);
    fs.writeFileSync(path.join(dir, ".a11y-local.json"), JSON.stringify({ mode: "block", enforce: ["1.1.1"] }));

    const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
    context.extensionPath = extRoot;
    vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
    vscode.__state.settings["si-a11y.usageStatistics"] = false;
    process.env.SI_A11Y_HOME = path.join(dir, "home");
    extension.activate(context);

    const doc = await vscode.workspace.openTextDocument(Uri.file(page));
    await extension.__test.checkDocument(context, doc); // what the save handler calls

    const diag = vscode.__state.diagnostics.get(Uri.file(page).toString());
    assert.ok(diag, "diagnostics were set for the saved page");
    const alt = diag.items.find((d) => d.code === "1.1.1");
    assert.ok(alt, `expected a 1.1.1 diagnostic, got ${JSON.stringify(diag.items.map((d) => d.code))}`);
    assert.match(alt.message, /failed \(BLOCKING\)/, "block mode from .a11y-local.json reaches the panel as BLOCKING");
    assert.equal(alt.severity, vscode.DiagnosticSeverity.Error);
    assert.ok(diag.items.every((d) => d.code !== "engine_output_unreadable"), "the report parsed");

    const out = vscode.__state.outputLines.join("\n");
    assert.match(out, /^  BLOCK 1\.1\.1 A  html > body > main > img$/m, "the Output channel shows the CLI-shaped text");
    assert.match(out, /1 file\(s\): 1 failure\(s\), 0 needing review, 1 blocking \(enforced: 1\.1\.1\)/);
    assert.ok(vscode.__state.messages.some((m) => m.kind === "error" && /blocking failures/.test(m.message)), "the user is told the file blocks");

    // And the same document from the CLI directly, to pin that the extension ran it once with --json.
    const cli = spawnSync(process.execPath, [path.join(workspaceEngine, "bin", "cli.js"), "check", "--json", page], { encoding: "utf8", env: { ...process.env, SI_A11Y_TELEMETRY: "0" } });
    assert.equal(JSON.parse(cli.stdout).summary.blocking, 1);
  } finally {
    delete process.env.SI_A11Y_HOME;
    await removeWorkspace(dir);
  }
});
