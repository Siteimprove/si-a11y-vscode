// mcp-log-proxy.js is what VS Code actually spawns for the MCP server. Two
// things it got wrong: a server killed by a signal made the proxy exit 0
// (`code ?? 0`), so VS Code saw a clean stop where there had been a kill; and
// a SIGTERM/SIGINT sent to the proxy — how VS Code stops a server — was not
// forwarded, leaving the real server running with its stdin open.
//
// A third (J18): the start line said `server started (pid N)` and nothing else,
// so when the log held a proxy from the 1.8.16 extension host and another from
// 1.8.17, nothing in it said which engine served the tool call between them.
// The start line names the engine version, read from the engine package's own
// package.json two directories up from bin/mcp.js, and the path; unreadable is
// said as unreadable, never guessed.
//
// A fourth, in the tests themselves (K10): every test awaited the proxy's `close`
// with no bound. `close` fires only after every stdio pipe has closed, and the
// stand-in server inherits the proxy's stderr, so a server that outlives the proxy
// (a proxy killed before it forwarded anything, a forwarded signal that did not
// stop it) keeps the pipe open and the wait never ends. On 28 October 2026 the
// Node 24 job of PR #9's CI run printed the seven test files before this one and
// then nothing for 2 h 11 min until it was cancelled by hand, with three orphan
// processes reaped at cleanup; the same tests had passed three times that evening.
// The wait is bounded now: a few seconds past the proxy's own 5 s SIGKILL grace,
// then the stand-in server and the proxy are killed and the test fails naming the
// proxy log, and cleanup() kills a stand-in server still alive before the folder goes.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PROXY = path.resolve(__dirname, "..", "mcp-log-proxy.js");
const FAKE_ENGINE = path.join(__dirname, "fake-engine.js");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * How long a test waits for the proxy to close before it gives up: the proxy's
 * GRACE_MS (5 s, after which it SIGKILLs a server that ignored the forwarded
 * signal) plus three seconds for the kill to land, the proxy to exit and the pipes
 * to close. The slowest legitimate wait in this file is that fallback, about 5.1 s.
 */
const BOUND_MS = 8000;

const serverPid = (log) => Number((log.match(/server started \(pid (\d+),/) || [])[1]);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** SIGKILL a process if it is still there; the list names what was killed, for the error message. */
function killIfAlive(pid, what) {
  if (!pid || !alive(pid)) return [];
  try {
    process.kill(pid, "SIGKILL");
    return [`${what} (pid ${pid})`];
  } catch {
    return [];
  }
}

/**
 * Start the proxy over the stand-in server. `engine` defaults to the fixture in
 * this directory; a test may instead lay the stand-in out as a package
 * (<root>/bin/mcp.js beside <root>/package.json) under the temp directory.
 *
 * `exit` resolves with the proxy's close status, or rejects after `bound` ms (the
 * file's BOUND_MS unless a test lowers it) with the proxy log and stderr in the
 * message, after SIGKILLing the stand-in server named in the log and the proxy, so
 * a stand-in that outlives the proxy fails the test by name instead of parking the
 * runner. `exited` is the proxy's own `exit` event, which fires whether or not the
 * pipes have closed; `closed` is the unbounded close, for a test that has already
 * seen the bound fire and wants the pipes' close after the kill.
 */
function start(mode, engine = (dir) => FAKE_ENGINE, { bound = BOUND_MS } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-proxy-")));
  const log = path.join(dir, "logs", "si-a11y.log");
  const child = spawn(process.execPath, [PROXY], {
    env: { ...process.env, SI_A11Y_ENGINE: engine(dir), SI_A11Y_LOG: log, FAKE_ENGINE_MODE: mode },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", (d) => (stdout += d));
  const readLog = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const closed = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const text = readLog();
      const killed = [...killIfAlive(serverPid(text), "stand-in server"), ...killIfAlive(child.pid, "proxy")];
      reject(new Error(
        `the proxy did not close within ${bound} ms; killed ${killed.length ? killed.join(" and ") : "nothing (both already gone)"}\n` +
        `proxy log:\n${text}\nproxy stderr:\n${stderr}`,
      ));
    }, bound);
  });
  closed.then(() => clearTimeout(timer));
  const exit = Promise.race([closed, expired]);
  // Every test awaits `exit`; this handler only keeps a bound that fires after a
  // test has already failed for another reason from surfacing as an unhandled rejection.
  exit.catch(() => {});
  const untilLogged = async (re) => {
    for (let i = 0; i < 100; i++) {
      if (re.test(readLog())) return;
      await wait(50);
    }
    throw new Error(`log never matched ${re}:\n${readLog()}\nstderr:\n${stderr}`);
  };
  /** The stand-in's stdout, forwarded by the proxy: its "ready" line in ignore-term mode. */
  const untilOutput = async (re) => {
    for (let i = 0; i < 100; i++) {
      if (re.test(stdout)) return;
      await wait(50);
    }
    throw new Error(`proxy stdout never matched ${re}:\n${stdout}\nlog:\n${readLog()}`);
  };
  // Never leave a stand-in server behind: a test that failed before the proxy
  // stopped it would otherwise leave a process holding the proxy's stderr pipe,
  // and the runner's close for this file would wait on it.
  const cleanup = () => {
    clearTimeout(timer);
    killIfAlive(serverPid(readLog()), "stand-in server");
    killIfAlive(child.pid, "proxy");
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { child, exit, exited, closed, readLog, untilLogged, untilOutput, alive, cleanup, stderr: () => stderr };
}

/** The stand-in server laid out as an engine package: <dir>/engine/bin/mcp.js, with package.json or not. */
function asPackage(dir, packageJson) {
  const root = path.join(dir, "engine");
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  fs.copyFileSync(FAKE_ENGINE, path.join(root, "bin", "mcp.js"));
  if (packageJson !== undefined) fs.writeFileSync(path.join(root, "package.json"), packageJson);
  return path.join(root, "bin", "mcp.js");
}

test("the start line names the engine version from the package's own package.json and the path of the server it started (J18)", async () => {
  let engine = "";
  const p = start("sleep", (dir) => (engine = asPackage(dir, '{ "name": "@siteimprove/si-a11y", "version": "9.9.9-test" }\n')));
  try {
    await p.untilLogged(/server started/);
    const log = p.readLog();
    assert.match(log, new RegExp(`\\[mcp\\] server started \\(pid \\d+, engine 9\\.9\\.9-test at ${engine.replace(/[.\\/]/g, "\\$&")}\\)`), log);
  } finally {
    p.child.kill("SIGTERM");
    await p.exit;
    p.cleanup();
  }
});

test("a server package without a readable package.json is logged as unreadable, with the reason, never as a guessed version", async () => {
  const p = start("sleep", (dir) => asPackage(dir, undefined));
  try {
    await p.untilLogged(/server started/);
    const log = p.readLog();
    assert.match(log, /\[mcp\] server started \(pid \d+, engine version unreadable \(ENOENT[^)]*\) at .*[\\/]engine[\\/]bin[\\/]mcp\.js\)/, log);
    assert.doesNotMatch(log, /engine \d+\.\d+\.\d+ at/, "no version is invented");
  } finally {
    p.child.kill("SIGTERM");
    await p.exit;
    p.cleanup();
  }
});

test("a package.json without a version is unreadable too, and says so", async () => {
  const p = start("sleep", (dir) => asPackage(dir, '{ "name": "stand-in" }\n'));
  try {
    await p.untilLogged(/server started/);
    assert.match(p.readLog(), /server started \(pid \d+, engine version unreadable \(package\.json carries no version\) at /);
  } finally {
    p.child.kill("SIGTERM");
    await p.exit;
    p.cleanup();
  }
});

test("SIGTERM to the proxy is forwarded to the server, logged, and the proxy exits 143", async () => {
  const p = start("sleep");
  try {
    await p.untilLogged(/server started \(pid \d+, /);
    const pid = serverPid(p.readLog());
    assert.ok(p.alive(pid), "the stand-in server is running");

    p.child.kill("SIGTERM");
    const { code, signal } = await p.exit;
    assert.equal(signal, null, "the proxy exits by itself rather than dying of the signal");
    assert.equal(code, 143, `128 + SIGTERM(15)\nlog:\n${p.readLog()}\nstderr:\n${p.stderr()}`);

    await wait(100);
    assert.equal(p.alive(pid), false, "the server was stopped too, not left running");
    const log = p.readLog();
    assert.match(log, /\[mcp\] SIGTERM received — forwarding to server \(pid \d+\)/, log);
    assert.match(log, /\[mcp\] server exited \(signal SIGTERM\) → exit 143/, log);
  } finally {
    p.cleanup();
  }
});

test("SIGINT is forwarded the same way and the exit status says SIGINT (130)", async () => {
  const p = start("sleep");
  try {
    await p.untilLogged(/server started/);
    p.child.kill("SIGINT");
    const { code } = await p.exit;
    assert.equal(code, 130, p.readLog());
    assert.match(p.readLog(), /SIGINT received — forwarding/);
    assert.match(p.readLog(), /server exited \(signal SIGINT\) → exit 130/);
  } finally {
    p.cleanup();
  }
});

test("a server that dies of a signal on its own is not reported as exit 0", async () => {
  const p = start("self-signal");
  try {
    const { code } = await p.exit;
    assert.equal(code, 143, p.readLog());
    assert.match(p.readLog(), /server exited \(signal SIGTERM\) → exit 143/);
    assert.doesNotMatch(p.readLog(), /server exited \(0\)/);
  } finally {
    p.cleanup();
  }
});

test("a server that exits with a code still passes that code through, in the log line the e2e suite reads", async () => {
  const p = start("exit-3");
  try {
    const { code } = await p.exit;
    assert.equal(code, 3);
    assert.match(p.readLog(), /\[mcp\] server exited \(3\)/);
  } finally {
    p.cleanup();
  }
});

test("a server that ignores the forwarded SIGTERM is killed by the proxy's 5 s fallback, logged, and reported as exit 137, within the test's bound (K10)", async () => {
  // The stand-in installs a SIGTERM handler that does nothing, so the forwarded
  // signal stops nothing; the proxy's GRACE_MS timer then sends SIGKILL and the exit
  // handler reports 128 + 9. The whole wait (about 5.1 s) sits inside BOUND_MS, which
  // is what makes BOUND_MS the right number: the slowest legitimate close, plus margin.
  // The test waits for the stand-in's ready line first: a SIGTERM forwarded in the
  // 40 ms before its runtime has installed the handler kills it by default, and the
  // first run of this test saw exactly that (exit 143, two milliseconds after forwarding).
  const p = start("ignore-term");
  try {
    await p.untilLogged(/server started \(pid \d+, /);
    await p.untilOutput(/^ready$/m);
    const pid = serverPid(p.readLog());
    assert.ok(p.alive(pid), "the stand-in server is running");

    const started = Date.now();
    p.child.kill("SIGTERM");
    const { code, signal } = await p.exit;
    const took = Date.now() - started;
    assert.equal(signal, null, "the proxy exits by itself");
    assert.equal(code, 137, `128 + SIGKILL(9)\nlog:\n${p.readLog()}\nstderr:\n${p.stderr()}`);
    assert.ok(took >= 4500 && took < BOUND_MS, `the proxy waited its grace period and no longer: ${took} ms`);

    const log = p.readLog();
    assert.match(log, /\[mcp\] SIGTERM received \u2014 forwarding to server \(pid \d+\)/, log);
    assert.match(log, /\[mcp\] server still running 5000 ms after SIGTERM \u2014 sending SIGKILL/, log);
    assert.match(log, /\[mcp\] server exited \(signal SIGKILL\) \u2192 exit 137/, log);
    for (let i = 0; i < 20 && p.alive(pid); i++) await wait(50);
    assert.equal(p.alive(pid), false, "the server is gone");
  } finally {
    p.cleanup();
  }
});

test("a stand-in server that outlives the proxy holds its stderr pipe open and close never fires: the wait rejects at the bound naming the proxy log, and both processes are killed (K10)", async () => {
  // The leak the 28 October 2026 hang is attributed to: the proxy dies before it
  // forwards anything (here, SIGKILL), the server keeps running with the proxy's
  // inherited stderr, and the proxy's `close` waits on that pipe forever. The bound
  // is lowered to 1.5 s so the test proves the mechanism without waiting BOUND_MS.
  const p = start("sleep", undefined, { bound: 1500 });
  try {
    await p.untilLogged(/server started \(pid \d+, /);
    const pid = serverPid(p.readLog());

    p.child.kill("SIGKILL");
    const { signal } = await p.exited;
    assert.equal(signal, "SIGKILL", "the proxy itself is dead");
    assert.ok(p.alive(pid), "the stand-in server survived the proxy");

    await assert.rejects(p.exit, (e) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /^the proxy did not close within 1500 ms; killed stand-in server \(pid \d+\)$/m, e.message);
      assert.match(e.message, /proxy log:\n[\s\S]*\[mcp\] server started \(pid \d+, /, "the message carries the proxy log");
      assert.match(e.message, /proxy stderr:\n/, "the message carries the proxy's stderr");
      return true;
    });

    // With the server killed the inherited pipe closes and the proxy's close fires.
    const { signal: closeSignal } = await p.closed;
    assert.equal(closeSignal, "SIGKILL");
    for (let i = 0; i < 20 && p.alive(pid); i++) await wait(50);
    assert.equal(p.alive(pid), false, "the bound killed the stand-in server");
  } finally {
    p.cleanup();
  }
});
