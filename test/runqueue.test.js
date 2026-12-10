// Engine runs are queued per document, time-limited, and capped in number.
//
// What this pins: execFile had no timeout, no cancellation and no ordering.
// Two saves of one file started two engine processes and whichever finished
// LAST wrote the Problems panel, so an older result could overwrite the newer
// diagnostics; a hung engine was never reaped; and one stylesheet save could
// launch up to 50 engine processes at once. The engine here is
// test/fake-extension's stand-in CLI, which takes its delay, a tag and "hang"
// from the file it is asked to check, and records its pid.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace, Uri } = require("./vscode-stub.js");

const FAKE_EXTENSION = path.join(__dirname, "fake-extension");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-queue-")));
  const pidDir = path.join(dir, "pids");
  process.env.SI_A11Y_FAKE_PIDDIR = pidDir; // engineEnv() passes process.env through
  const { vscode, extension, context } = loadExtension({
    workspaceRoot: dir,
    storageRoot: path.join(dir, ".storage"),
    extensionPath: FAKE_EXTENSION,
  });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  extension.activate(context);

  const doc = (rel, text) => {
    const file = path.join(dir, rel);
    fs.writeFileSync(file, text);
    return { uri: Uri.file(file), fileName: file, getText: () => text, positionAt: (i) => ({ line: 0, character: i }) };
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const pidsTagged = (tag) =>
    fs.existsSync(pidDir)
      ? fs.readdirSync(pidDir).filter((f) => fs.readFileSync(path.join(pidDir, f), "utf8") === tag).map(Number)
      : [];
  const log = () => {
    try {
      return fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8");
    } catch {
      return "";
    }
  };
  // Wait for a condition, not for a guessed interval: a fixed 400 ms for "the
  // first engine has started" failed with three suites running at once (J21).
  const until = async (pred, what, ms = 8000) => {
    const started = Date.now();
    while (!pred()) {
      if (Date.now() - started > ms) throw new Error(`waited ${ms} ms for ${what}`);
      await wait(25);
    }
  };
  const cleanup = async () => {
    delete process.env.SI_A11Y_FAKE_PIDDIR;
    for (const pid of fs.existsSync(pidDir) ? fs.readdirSync(pidDir).map(Number) : []) {
      if (alive(pid)) process.kill(pid, "SIGKILL"); // never leave a stand-in engine behind
    }
    await wait(100);
    await removeWorkspace(dir);
  };
  return { dir, vscode, extension, context, doc, alive, pidsTagged, log, until, cleanup };
}

test("two overlapping runs on one document: the later save wins, the earlier engine process is cancelled", async () => {
  const s = setup();
  try {
    const first = s.doc("page.html", "<!-- delay:2500 tag:first -->");
    const run1 = s.extension.__test.checkDocument(s.context, first);
    await s.until(() => s.pidsTagged("first").length === 1, "the first run's engine to start and record its pid");
    assert.equal(s.pidsTagged("first").length, 1, "the first run's engine is running");

    const second = s.doc("page.html", "<!-- delay:100 tag:second -->");
    const run2 = s.extension.__test.checkDocument(s.context, second);
    await Promise.all([run1, run2]);

    const diag = s.vscode.__state.diagnostics.get(first.uri.toString());
    assert.ok(diag, "the document has diagnostics");
    assert.equal(diag.items.length, 1);
    assert.match(diag.items[0].message, /fake finding second/, "the Problems panel shows the later run's result");

    const [pid] = s.pidsTagged("first");
    await s.until(() => !s.alive(pid), "the superseded engine process to be gone", 2000);
    assert.equal(s.alive(pid), false, "the superseded engine process was killed, not left to finish");
    await s.extension.__test.pendingActivation(); // the log appends are chained; read after they land
    const log = s.log();
    assert.match(log, /page\.html → run 1 superseded by run 2, engine process cancelled/, log);
    assert.match(log, /page\.html → result of run 1 discarded \(cancelled\)/, log);
    assert.match(log, /\[check\] .*page\.html → 1 file\(s\): 1 failure\(s\)/, "the second run's result is logged as the check");
  } finally {
    await s.cleanup();
  }
});

test("a hung engine is killed at the timeout, the file is reported as NOT checked, and the log says so", async () => {
  const s = setup();
  try {
    const hung = s.doc("hang.html", "<!-- hang tag:hung -->");
    const started = Date.now();
    await s.extension.__test.checkDocument(s.context, hung, { timeoutMs: 600 });
    assert.ok(Date.now() - started < 5000, "the run ends at the timeout, not never");

    const diag = s.vscode.__state.diagnostics.get(hung.uri.toString());
    assert.equal(diag.items.length, 1);
    assert.equal(diag.items[0].code, "engine_timeout");
    assert.equal(diag.items[0].severity, s.vscode.DiagnosticSeverity.Warning);
    assert.match(diag.items[0].message, /did not finish within 1 s and was killed, so this file was NOT checked/);

    const [pid] = s.pidsTagged("hung");
    assert.ok(pid, "the hung engine recorded its pid");
    await s.until(() => !s.alive(pid), "the hung engine process to be gone", 2000);
    assert.equal(s.alive(pid), false, "the hung engine process is gone");
    await s.extension.__test.pendingActivation(); // the log appends are chained; read after they land
    assert.match(s.log(), /hang\.html → engine timed out after 1 s, process killed, file NOT checked/);
    assert.ok(s.vscode.__state.outputLines.some((l) => /did not finish within 1 s and was killed/.test(l)), "the output channel says so too");
  } finally {
    await s.cleanup();
  }
});

test("limiter: at most N tasks run at once, in order, and a failing task frees its slot", async () => {
  const { extension } = loadExtension({});
  const { limiter, FANOUT_CONCURRENCY, FANOUT_TIMEOUT_MS, CHECK_TIMEOUT_MS } = extension.__test;
  assert.equal(FANOUT_CONCURRENCY, 4);
  assert.equal(FANOUT_TIMEOUT_MS, 90_000);
  assert.equal(CHECK_TIMEOUT_MS, 30_000);

  const run = limiter(4);
  let active = 0;
  let peak = 0;
  const started = [];
  const tasks = Array.from({ length: 10 }, (_, i) =>
    run(async () => {
      active++;
      started.push(i);
      peak = Math.max(peak, active);
      await wait(20);
      active--;
      if (i === 2) throw new Error("task 2 fails");
      return i;
    }),
  );
  const settled = await Promise.allSettled(tasks);
  assert.equal(peak, 4, "never more than four at once");
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], "tasks start in the order they were queued");
  assert.equal(settled[2].status, "rejected");
  assert.deepEqual(settled.filter((r) => r.status === "fulfilled").map((r) => r.value), [0, 1, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(active, 0);
});

test("a stylesheet save fans out through the cap: six files, never more than four engine processes at once, all six checked", async () => {
  const s = setup();
  try {
    const files = [];
    for (let i = 0; i < 6; i++) files.push(s.doc(`p${i}.html`, `<!-- delay:500 tag:fan -->`));
    fs.writeFileSync(path.join(s.dir, "theme.css"), ":root{--x:#fff}");
    s.vscode.__state.findFilesResult = files.map((d) => d.uri); // nothing links theme.css: the bounded workspace scan
    const chosen = await s.extension.__test.recheckMarkupFor(s.context, path.join(s.dir, "theme.css"));
    assert.equal(chosen.length, 6);

    await wait(250); // four have had time to spawn; the other two are waiting for a slot
    assert.ok(s.pidsTagged("fan").length <= 4, `at most four engines at once, saw ${s.pidsTagged("fan").length}`);

    const checked = () => files.every((d) => {
      const diag = s.vscode.__state.diagnostics.get(d.uri.toString());
      return diag && diag.items.length === 1;
    });
    await s.until(() => s.pidsTagged("fan").length === 6 && checked(), "every file to get its turn");
    assert.equal(s.pidsTagged("fan").length, 6, "every file got its turn");
    for (const d of files) {
      const diag = s.vscode.__state.diagnostics.get(d.uri.toString());
      assert.ok(diag && diag.items.length === 1 && /fake finding fan/.test(diag.items[0].message), `${d.fileName} was checked`);
    }
  } finally {
    await s.cleanup();
  }
});
