// Siteimprove Accessibility (si-a11y) — VS Code extension.
//
// Runs the bundled @siteimprove/si-a11y CLI on save and on demand with `--json` (the code
// being checked never leaves the machine), maps the structured findings to VS Code diagnostics, and renders the
// same report as text for the Output channel — one engine run, two views of one object.
// The engine lives in engine/ inside the extension (the bundle), so nothing is downloaded
// at runtime.
"use strict";

const vscode = require("vscode");
const { execFile } = require("child_process");
const fs = require("fs/promises");
const { readFileSync } = require("fs");
const path = require("path");

// Type-checked as typed JavaScript with `npm run typecheck` (tsconfig.json beside this
// file: checkJs, strict, @types/vscode pinned to engines.vscode). The engine's --json
// report is typed from the declarations the BUNDLED engine ships under src/types/, so
// the extension and the engine it runs cannot disagree about the report's shape: the
// two live in one tree and a field renamed on either side fails the type check.
// Nothing here is `any`; a value from outside (JSON from the engine process, a thrown
// value) is `unknown` until narrowed. VS Code loads this file as CommonJS, unbuilt.
/** @import { AssessResult, ComponentResult, EngineError } from "./engine/src/types/results.d.ts" */
/** @import { Finding, Warning } from "./engine/src/types/findings.d.ts" */
/** @import { ComponentScope } from "./engine/src/types/scope.d.ts" */
/** @import { Mode } from "./engine/src/types/config.d.ts" */
/** @import { ExecFileException } from "child_process" */

/**
 * A file the CLI did not assess (bin/cli.js SkippedEntry): the reason is in the
 * JSON because an exclusion or an error must never read as a clean result. Since
 * engine 1.1.6 an errored assessment is a skip with reason "error" that keeps the
 * engine's error object.
 * @typedef {object} SkippedEntry
 * @property {string} file
 * @property {true} skipped
 * @property {"invalid_path" | "not_found" | "not_a_file" | "excluded" | "stylesheet" | "not_markup" | "unsupported_framework" | "error"} reason
 * @property {string} message
 * @property {boolean} [ignored]
 * @property {{ rule: string, source: string }} [excludedBy]
 * @property {{ failed: number, needsReview: number, criteriaAssessed: number, assessed: false }} [summary]
 * @property {EngineError["error"]} [error]
 */

/**
 * An engine before 1.1.6 wrote a bare error entry, no `skipped`. The bundled engine
 * never does, but the renderer still reads one (test/report.test.js pins it), so the
 * shape is kept here rather than quietly dropped. Warnings on it reach the Problems
 * panel like any other entry's: a warning says something was NOT checked, and the
 * one place that must never go quiet is the panel.
 * @typedef {{ file: string, skipped?: undefined, error: EngineError["error"], warnings?: Warning[] }} ErroredEntry
 */

/**
 * An assessed file (bin/cli.js AssessedEntry): the engine's result after
 * annotateEnforcement() — `blocking: true` on failed findings of enforced criteria,
 * a `blocking` count on the summary in block mode — plus the path and the CLI's
 * notes. `skipped` and `error` are declared absent so a reader of the union may
 * test them.
 * @typedef {(AssessResult | ComponentResult) & { summary: { blocking?: number }, enforcement?: unknown, file: string, notes: string[], skipped?: undefined, error?: undefined }} AssessedEntry
 */

/** @typedef {SkippedEntry | ErroredEntry | AssessedEntry} ReportEntry */

/**
 * The run-wide summary (bin/cli.js RunSummary).
 * @typedef {object} RunSummary
 * @property {number} assessedFiles
 * @property {number} skippedFiles
 * @property {number} failed
 * @property {number} needsReview
 * @property {number} errors  findings with status engine_error, across files
 * @property {number} blocking
 * @property {Mode} mode
 * @property {string[]} enforced
 */

/**
 * The CLI's whole `--json` document (bin/cli.js Report).
 * @typedef {object} Report
 * @property {string} schemaVersion
 * @property {RunSummary} summary
 * @property {ReportEntry[]} files
 * @property {Warning[]} warnings
 */

const CHECKABLE = /\.(html?|jsx|tsx|vue|svelte)$/i;
// Files that are not assessable themselves but change the verdicts of markup
// that uses them. A stylesheet re-checks the markup that links or imports it,
// with the known set and a bounded workspace scan as fallbacks (a token sheet
// is often reached through a build step no page names). A script or data file
// re-checks ONLY the markup that imports it. Saving package-lock.json used to
// re-check every known markup file, and so did tsconfig.json and a test file.
const SUPPORT = /\.(css|scss|sass|less|styl|pcss|ts|js|mjs|cjs|mts|cts|json)$/i;
const STYLESHEET = /\.(css|scss|sass|less|styl|pcss)$/i;
/**
 * The never-trigger rule — lockfiles, tsconfig/jsconfig, *.config.*, dotfiles,
 * and files under a dot-directory of the workspace (.vscode, .github) — is the
 * ENGINE's, read from the bundled engine's src/related-rules.json at activation
 * (loadRelatedRules). The extension carried its own copy until it was found to
 * have drifted from the engine's and from the Claude Code hook's; now there is
 * one rule and three readers. The file is `{ neverTrigger: [{ on, pattern,
 * flags?, reason }] }`: rules are tried in order, `on` names what the pattern is
 * tested against — "basename", or "pathBelowRoot" (the path relative to the
 * workspace folder, only when the file is under it, so a workspace that itself
 * lives under ~/.local is not silenced). neverTriggerReason() is this
 * extension's reading of it; test/never-trigger.test.js checks that it agrees
 * with the engine's own.
 *
 * The rule's shape is the engine's NeverTriggerRule (src/related.js), with the
 * pattern compiled; the engine ships no declaration for it and tsc does not load
 * a .js file under node_modules, so it is restated here, and the test above is
 * what keeps the two readings together.
 * @typedef {{ on: "basename" | "pathBelowRoot", pattern: string, flags?: string, reason: string }} RelatedRule
 * @typedef {RelatedRule & { re: RegExp }} NeverTriggerRule
 */
/** @type {NeverTriggerRule[] | null} */
let neverTriggerRules = null;

/** @param {vscode.ExtensionContext} context */
function relatedRulesPath(context) {
  return path.join(path.dirname(enginePaths(context).cli), "..", "src", "related-rules.json");
}

/** @param {vscode.ExtensionContext} context */
function loadRelatedRules(context) {
  const file = relatedRulesPath(context);
  try {
    /** @type {{ neverTrigger: RelatedRule[] }} */
    const rules = JSON.parse(readFileSync(file, "utf8"));
    neverTriggerRules = rules.neverTrigger.map((rule) => ({ ...rule, re: new RegExp(rule.pattern, rule.flags || "") }));
  } catch (e) {
    // An engine bundle older than the rules file: every support-file save is
    // then a trigger, as it was before the rule existed. Said once, in the log.
    neverTriggerRules = [];
    logToFile(`[check] no never-trigger rule: ${file} could not be read (${messageOf(e)}) — every stylesheet, script or data save re-checks`);
  }
  return neverTriggerRules;
}

/**
 * Why a saved support file never triggers a re-check, or null when it may.
 * @param {string} fileName
 * @param {string | undefined} rootDir
 * @returns {string | null}
 */
function neverTriggerReason(fileName, rootDir) {
  const name = path.basename(fileName);
  /** @type {string | null} */
  let below = null;
  if (rootDir) {
    const rel = path.relative(rootDir, fileName);
    if (!rel.startsWith("..")) below = rel;
  }
  for (const rule of neverTriggerRules || []) {
    const subject = rule.on === "pathBelowRoot" ? below : name;
    if (subject !== null && rule.re.test(subject)) return rule.reason;
  }
  return null;
}
const MARKUP_GLOB = "**/*.{html,htm,jsx,tsx,vue,svelte}";
const EXCLUDE_GLOB = "**/{node_modules,dist,build,coverage,vendor,.next,out}/**";
// How many workspace markup files are read to find references to a changed
// stylesheet. Reading is cheap; assessing is not, and that is bounded elsewhere.
const MAX_REFERENCE_CANDIDATES = 200;
const RECHECK_DEBOUNCE_MS = 400;
const IGNORED_PATH = /[\\/](node_modules|dist|build|coverage|vendor|\.git|\.next|out)[\\/]/;
const MAX_BUFFER = 10 * 1024 * 1024;
// One engine run on one markup file. A run that is still going after this is
// a hung process, not a slow one: it is killed and the file is reported as
// NOT checked. Before this there was no timeout at all, so a hung child was
// never reaped and its Problems panel entry never settled.
const CHECK_TIMEOUT_MS = 30_000;
// A stylesheet save re-checks every markup file that uses it. At most this
// many engine processes run at once (one CSS save used to launch up to 50),
// and a file whose turn has not come when the budget is spent is dropped with
// a log line rather than queued forever.
const FANOUT_CONCURRENCY = 4;
const FANOUT_TIMEOUT_MS = 90_000;

/** @type {vscode.DiagnosticCollection} */
let diagnostics; // created in activate()
/** @type {vscode.OutputChannel} */
let output; // created in activate()
// Absolute path of the local activity log (proof of what ran); "" until activate()
// sets it, and logToFile() writes nothing while it is empty.
let logFile = "";

// Append one timestamped line to the local activity log. Local file only —
// nothing leaves the machine. Failures are swallowed: logging must never
// break a check.
// Appends are chained so a caller can wait for the log to be flushed: the
// healing test read the file before an unawaited appendFile had landed.
let logTail = Promise.resolve();
/** @param {string} line */
function logToFile(line) {
  if (!logFile) return;
  const file = logFile;
  logTail = logTail
    .then(() => fs.mkdir(path.dirname(file), { recursive: true }))
    .then(() => fs.appendFile(file, `${new Date().toISOString()} ${line}\n`))
    .catch(() => {});
}

/**
 * The message of a thrown value: an Error's own, else the value as text (a
 * `catch (e)` binding is `unknown`; nothing here assumes it is an Error).
 * @param {unknown} e
 */
function messageOf(e) {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Where the bundled engine is, under this extension's folder: the one place this
 * file spells it. Every spawn, the MCP server
 * definition, the engine identity recorded for J18 and the version read go through
 * this answer, which is how stage 2 moved the engine from an installed
 * node_modules tree to the bundle at engine/ by changing the one line below.
 * The JSDoc type-import lines at the top of this file name the same directory as
 * `types` as a literal, because a type import is a literal by nature;
 * test/engine-paths.test.js holds the two equal.
 * @param {vscode.ExtensionContext} context
 * @returns {{ cli: string, mcp: string, types: string, packageJson: string }}
 *   absolute paths: the CLI, the MCP server, the directory of the engine's `.d.ts`
 *   files, and the engine's own package.json (the version the identity names)
 */
function enginePaths(context) {
  const pkg = path.join(context.extensionPath, "engine");
  return {
    cli: path.join(pkg, "bin", "cli.js"),
    mcp: path.join(pkg, "bin", "mcp.js"),
    types: path.join(pkg, "src", "types"),
    packageJson: path.join(pkg, "package.json"),
  };
}

function config() {
  return vscode.workspace.getConfiguration("si-a11y");
}

/**
 * si-a11y.autoInstallInstructions: the three values package.json's enum offers.
 * @typedef {"prompt" | "always" | "never"} AutoInstallMode
 */

/**
 * The auto-install mode as the setting reads. WorkspaceConfiguration.get<T>(key,
 * fallback) takes T from the fallback alone, so `get("autoInstallInstructions",
 * "prompt")` was typed as the literal "prompt" and every comparison with "always"
 * or "never" read to tsc as one that could never be true (six TS2367 errors, none
 * a defect: the tests set all three values and each branch runs). The value is
 * one of the three the manifest declares; anything else a hand-edited
 * settings.json may hold behaves as "prompt", which is what every reader of the
 * raw value already did with it (nothing compared equal to "always" or "never").
 * @returns {AutoInstallMode}
 */
function autoInstallMode() {
  const mode = config().get("autoInstallInstructions", /** @type {AutoInstallMode} */ ("prompt"));
  return mode === "always" || mode === "never" ? mode : "prompt";
}

/**
 * Workspace Trust. In Restricted Mode VS Code loads this extension only because
 * package.json declares `capabilities.untrustedWorkspaces: limited`; without
 * that declaration it was never activated at all — installed, listed, two
 * reloads, and not one line in the extension host log until the folder was
 * trusted. Checks and diagnostics run either way (they only read the file and
 * run the bundled engine). Anything that WRITES into the workspace waits for
 * trust. On a VS Code too old to know about trust, `isTrusted` is undefined and
 * everything is treated as trusted, which is what that VS Code does itself.
 */
function workspaceTrusted() {
  return vscode.workspace.isTrusted !== false;
}

// workspaceState is a Memento; reads must never decide anything by throwing,
// and in Restricted Mode a missing key means "not yet", never "declined".
/**
 * @param {vscode.ExtensionContext} context
 * @param {string} key
 * @returns {unknown}
 */
function stateGet(context, key) {
  try {
    return context && context.workspaceState ? context.workspaceState.get(key) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {string} key
 * @param {unknown} value
 */
async function stateSet(context, key, value) {
  try {
    if (context && context.workspaceState) await context.workspaceState.update(key, value);
  } catch {
    // Persisting the answer failed; the worst case is asking again next session.
  }
}

// globalState is the Memento shared by every window on this machine (and synced
// when Settings Sync is on). Same rules as workspaceState: a read never throws,
// a failed write costs at most a repeated notice.
/**
 * @param {vscode.ExtensionContext} context
 * @param {string} key
 * @returns {unknown}
 */
function globalGet(context, key) {
  try {
    return context && context.globalState ? context.globalState.get(key) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {string} key
 * @param {unknown} value
 */
async function globalSet(context, key, value) {
  try {
    if (context && context.globalState) await context.globalState.update(key, value);
  } catch {
    // The notice may be shown once more next time; nothing else depends on it.
  }
}

/**
 * Environment handed to every engine process. Usage statistics (engine/PRIVACY.md) are
 * off when the extension setting says so OR when VS Code's own telemetry is off —
 * the engine honours SI_A11Y_TELEMETRY=0 above any other configuration.
 * @param {Record<string, string>} [extra]
 */
function engineEnv(extra = {}) {
  const on = config().get("usageStatistics", true) && vscode.env.isTelemetryEnabled !== false;
  return {
    ...process.env,
    SI_A11Y_HOST: "vscode",
    ...(on ? {} : { SI_A11Y_TELEMETRY: "0" }),
    ...extra,
  };
}

/**
 * The CLI's `--json` document, or null when stdout is not one.
 *
 * Shape (bin/cli.js, src/cli-report.js): { schemaVersion, summary: { assessedFiles,
 * skippedFiles, failed, needsReview, blocking, mode, enforced }, warnings, files }.
 * Each file entry is the object the MCP tools return — findings with status /
 * criterion / level / selector / problem / fix.hint / blocking, warnings, scope,
 * enforcement — plus `notes` (what CSS was read), or `skipped` with a reason.
 * This replaced a parser of the CLI's prose that keyed on indentation and the
 * `(A{1,3})` level token and would have gone quiet on any wording change.
 * @param {string} text
 * @returns {Report | null}
 */
function parseReport(text) {
  if (!/^\s*\{/.test(text || "")) return null;
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(text);
    return isReport(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The structural check parseReport always made (`files` an array, `summary`
 * present), as a type guard: what passes is read as the bundled engine's Report.
 * @param {unknown} value
 * @returns {value is Report}
 */
function isReport(value) {
  return typeof value === "object" && value !== null && "files" in value && Array.isArray(value.files) && "summary" in value && Boolean(value.summary);
}

/**
 * The entry for one document in a report (the CLI is run per file, but never assume).
 * @param {Report} report
 * @param {string} fileName
 * @returns {ReportEntry | null}
 */
function entryFor(report, fileName) {
  return report.files.find((e) => samePath(e.file, fileName)) || report.files[0] || null;
}

/** @param {unknown} t */
const oneLine = (t) => String(t == null ? "" : t).replace(/\s+/g, " ");

/**
 * Findings in the order the text shows them: failures, review items, then engine errors.
 * @param {AssessedEntry} entry
 */
function visibleFindings(entry) {
  const findings = entry.findings || [];
  return findings
    .filter((f) => f.status === "failed")
    .concat(findings.filter((f) => f.status === "needs_review"))
    .concat(findings.filter((f) => f.status === "engine_error"));
}

/**
 * The report as the CLI would print it without --json. Same line shapes
 * (`BLOCK 1.1.1 A  selector`, `fail `, `review`, `WARN`, `note:`), so what the
 * Output channel shows is what the agent's steering and the hooks describe.
 * @param {Report} report
 */
function formatReport(report) {
  let out = "";
  for (const entry of report.files) {
    if (entry.error) {
      // An assessment that returned an error (a skip with reason "error" since
      // engine 1.1.6; a bare `error` entry before): the same ERROR line as the CLI.
      out += `  ERROR ${entry.file}  NOT assessed — ${entry.error.code}\n        ${oneLine(entry.error.message)}\n`;
      continue;
    }
    if (entry.skipped) {
      out += `skip ${entry.file} — ${entry.message}\n`;
      continue;
    }
    const findings = visibleFindings(entry);
    if (findings.length === 0) {
      // `summary` is part of every result the bundled engine returns; the type says
      // so. The renderer still survives an entry without one (a stand-in engine, a
      // report written by hand), because the Output channel must never throw and go
      // quiet over a shape difference. Partial, so every read below is checked.
      /** @type {Partial<AssessedEntry["summary"]>} */
      const s = entry.summary ?? {};
      const assessed = typeof s.criteriaAssessed === "number" ? s.criteriaAssessed : "an unknown number of";
      out += `${entry.file}: no failures in ${assessed} assessed criteria`;
      if (typeof s.criteriaInScope === "number" && typeof s.criteriaAssessed === "number") out += ` (${s.criteriaInScope - s.criteriaAssessed} not assessed — see the coverage command)`;
      out += "\n";
    } else {
      out += `\n${entry.file}\n`;
      for (const f of findings) {
        if (f.status === "engine_error") {
          out += `  ERROR ${f.criterion == null ? "(criterion unknown)" : f.criterion}  rule did not run — NOT evaluated\n        ${oneLine(f.problem)}\n`;
          continue;
        }
        const mark = f.status === "failed" ? (f.blocking === true ? "BLOCK" : "fail ") : "review";
        out += `  ${mark} ${f.criterion} ${f.level}  ${f.selector}\n        ${oneLine(f.problem)}\n`;
        if (f.fix && f.fix.hint) out += `        fix: ${f.fix.hint}\n`;
      }
    }
    for (const n of entry.notes || []) out += `        note: ${n}\n`;
    // Only a component result carries the static-approximation block
    // (ComponentScope), and the type says a component result always carries it whole.
    // The read is optional at every step on purpose: the stand-in engine in
    // test/fake-extension prints entries without a scope, and a report shaped
    // differently from the bundled engine's (`scope: null`, a block without
    // `criteriaInDoubt`) must render, not throw. Partial<ComponentScope> is what
    // every scope the engine has ever written is assignable to.
    const scope = /** @type {Partial<ComponentScope> | null | undefined} */ (entry.scope);
    const doubted = scope?.staticApproximation?.criteriaInDoubt ?? [];
    if (doubted.length > 0) out += `        note: NOT assessed here (dynamic values put them in doubt): ${doubted.join(", ")} — a clean result says nothing about these\n`;
    for (const w of entry.warnings || []) out += `  WARN  ${w.code}\n        ${oneLine(w.message)}\n`;
  }
  for (const w of report.warnings || []) out += `  WARN  ${w.code}\n        ${oneLine(w.message)}\n`;
  const s = report.summary;
  if (s.assessedFiles > 0) {
    out += `\n${s.assessedFiles} file(s): ${s.failed} failure(s), ${s.needsReview} needing review`;
    if (s.errors > 0) out += `, ${s.errors} engine error(s) — some criteria were NOT evaluated`;
    out += s.mode === "block"
      ? `, ${s.blocking} blocking (enforced: ${(s.enforced || []).join(", ") || "none"})\n`
      : " — advisory mode, nothing blocked\n";
  }
  return out;
}

// A start tag: name, then attributes whose values may be "…", '…', {…} (JSX)
// or bare. Enough to walk the elements of a document in order; not a parser.
const START_TAG = /<([a-zA-Z][\w-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\}|[^\s"'<>]+))?)*)\s*\/?>/g;
const CLASS_ATTR = /(?:^|\s)(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)\s*\})/;

/**
 * Where the first `<tag …>` whose class attribute lists every class in
 * `classes` is: { index, length } of the first class token inside the
 * attribute, so the squiggle sits on the class name. When no such element
 * exists the first `<tag` start tag is returned (its name), or null.
 * @param {string} text
 * @param {string} tag
 * @param {string[]} classes
 * @returns {{ index: number, length: number } | null}
 */
function elementWithClass(text, tag, classes) {
  const want = tag.toLowerCase();
  /** @type {{ index: number, length: number } | null} */
  let firstTag = null;
  START_TAG.lastIndex = 0;
  /** @type {RegExpExecArray | null} */
  let t;
  while ((t = START_TAG.exec(text)) !== null) {
    if (t[1].toLowerCase() !== want) continue;
    if (firstTag === null) firstTag = { index: t.index, length: t[1].length + 1 };
    const c = t[2].match(CLASS_ATTR);
    if (!c) continue;
    const value = c[1] ?? c[2] ?? c[3] ?? c[4] ?? c[5] ?? "";
    const tokens = value.split(/\s+/).filter(Boolean);
    if (classes.length === 0 || !classes.every((k) => tokens.includes(k))) continue;
    const token = classes[0];
    const inValue = value.match(new RegExp(`(?:^|\\s)(${escapeRe(token)})(?=\\s|$)`));
    // A match of a non-global regex always has an index; the type says it may not.
    const attrsStart = t.index + 1 + t[1].length;
    const valueStart = attrsStart + (c.index ?? 0) + c[0].indexOf(value);
    const tokenStart = valueStart + (inValue ? (inValue.index ?? 0) + inValue[0].length - token.length : 0);
    return { index: tokenStart, length: token.length };
  }
  return firstTag;
}

/**
 * Best-effort range for a finding, from its CSS selector. The selector's last
 * step is one of: #id | tag.class | tag:nth-of-type(n) | tag (see the engine's
 * src/selector.js). Falls back to line 0.
 * @param {vscode.TextDocument} document
 * @param {Finding["selector"]} selector
 */
function locateRange(document, selector) {
  const zero = new vscode.Range(0, 0, 0, 0);
  if (!selector) return zero;
  const steps = selector.split(" > "); // never empty: split() returns at least one element
  const last = steps[steps.length - 1].replace(/\\(.)/g, "$1");
  const text = document.getText();

  /**
   * @param {number} index
   * @param {number} length
   * @returns {vscode.Range | null}
   */
  const rangeAt = (index, length) => {
    if (index < 0) return null;
    return new vscode.Range(document.positionAt(index), document.positionAt(index + length));
  };

  /** @type {RegExpMatchArray | null} */
  let m;
  if ((m = last.match(/^#(.+)$/))) {
    for (const q of [`id="${m[1]}"`, `id='${m[1]}'`]) {
      const r = rangeAt(text.indexOf(q), q.length);
      if (r) return r;
    }
  } else if ((m = last.match(/^([a-zA-Z][\w-]*)\.(.+)$/))) {
    // Find the START TAG with that tag name whose class attribute holds the
    // class. `text.indexOf(className)` used to win on a `<style>` rule, a
    // heading's text or another element's class, so the squiggle landed in
    // the stylesheet while the failing element sat unmarked.
    const hit = elementWithClass(text, m[1], m[2].split(".").filter(Boolean));
    if (hit) {
      const r = rangeAt(hit.index, hit.length);
      if (r) return r;
    }
  } else if ((m = last.match(/^([a-zA-Z][\w-]*):nth-of-type\((\d+)\)$/))) {
    const needle = "<" + m[1];
    let idx = -1;
    for (let n = 0; n < Number(m[2]); n++) {
      idx = text.indexOf(needle, idx + 1);
      if (idx < 0) break;
    }
    const r = rangeAt(idx, needle.length);
    if (r) return r;
  } else if (/^[a-zA-Z][\w-]*$/.test(last)) {
    const needle = "<" + last;
    const r = rangeAt(text.indexOf(needle), needle.length);
    if (r) return r;
  }
  return zero;
}

/**
 * Diagnostics for one document from the report's structured fields. A warning
 * (something NOT checked) is a diagnostic too, never a clean Problems panel.
 * @param {vscode.TextDocument} document
 * @param {Report} report
 */
function toDiagnostics(document, report) {
  /** @type {vscode.Diagnostic[]} */
  const result = [];
  const entry = entryFor(report, document.fileName);
  if (entry && !entry.skipped && !entry.error) {
    for (const f of visibleFindings(entry)) {
      if (f.status === "engine_error") {
        // The rule for this criterion threw, so the criterion was NOT evaluated.
        // A Warning, like every other "something was not checked" signal.
        const d = new vscode.Diagnostic(
          new vscode.Range(0, 0, 0, 0),
          `si-a11y engine error${f.criterion == null ? "" : ` (WCAG ${f.criterion})`}: ${oneLine(f.problem)} (this criterion was NOT evaluated — this is not a clean result)`,
          vscode.DiagnosticSeverity.Warning,
        );
        d.source = "si-a11y";
        d.code = f.criterion == null ? "engine_error" : f.criterion;
        result.push(d);
        continue;
      }
      const blocking = f.blocking === true;
      const status = f.status === "needs_review" ? "needs review" : blocking ? "failed (BLOCKING)" : "failed";
      let message = `WCAG ${f.criterion} (${f.level}) ${status}: ${oneLine(f.problem)}`;
      if (f.fix && f.fix.hint) message += ` Fix: ${f.fix.hint}`;
      if (f.selector) message += ` [${f.selector}]`;
      const severity = f.status === "needs_review" ? vscode.DiagnosticSeverity.Information : vscode.DiagnosticSeverity.Error;
      const d = new vscode.Diagnostic(locateRange(document, f.selector), message, severity);
      d.source = "si-a11y";
      // A finding's criterion is `string | null` in the engine's declaration; a
      // Diagnostic has a code or none. Only an engine_error finding (handled above)
      // ever lacks one.
      d.code = f.criterion ?? undefined;
      result.push(d);
    }
  }
  if (entry && entry.error) {
    const d = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 0),
      `si-a11y could not assess this file (${entry.error.code}): ${oneLine(entry.error.message)}`,
      vscode.DiagnosticSeverity.Warning,
    );
    d.source = "si-a11y";
    d.code = entry.error.code;
    result.push(d);
  }
  // Every entry that is not a skip contributes its warnings, a bare-error entry
  // included: since engine 1.1.6 an errored assessment is `skipped: true, reason:
  // "error"` and never a bare `error`, so with the bundled engine this reads an
  // assessed entry's warnings only; against an older report it keeps the ones an
  // `!entry.error` test dropped. A skip carries none in any version.
  const warnings = (entry && !entry.skipped ? entry.warnings ?? [] : []).concat(report.warnings || []);
  for (const w of warnings) {
    const d = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 0),
      `si-a11y warning ${w.code}: ${oneLine(w.message)} (something was NOT checked — this is not a clean result)`,
      vscode.DiagnosticSeverity.Warning,
    );
    d.source = "si-a11y";
    d.code = w.code;
    result.push(d);
  }
  return result;
}

/**
 * Run the bundled CLI once.
 *   timeoutMs  the child is killed (SIGKILL) when it is still running after this
 *   signal     an AbortSignal; aborting kills the child (a superseded run)
 * Resolves, never rejects: { error, stdout, stderr, timedOut, aborted }.
 *
 * @typedef {object} CliRun
 * @property {ExecFileException | null} error  execFile's; set on exit 1 (blocking findings) too
 * @property {string} stdout
 * @property {string} stderr
 * @property {boolean} timedOut
 * @property {boolean} aborted
 *
 * @param {vscode.ExtensionContext} context
 * @param {string[]} args
 * @param {string} [cwd]
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<CliRun>}
 */
function runCli(context, args, cwd, { timeoutMs = CHECK_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve) => {
    const node = config().get("nodePath", "node");
    execFile(
      node,
      [enginePaths(context).cli, ...args],
      {
        cwd,
        maxBuffer: MAX_BUFFER,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        signal,
        env: engineEnv({ SI_A11Y_TRIGGER: args[0] === "check" ? "on-save" : "cli" }),
      },
      (error, stdout, stderr) => {
        // Exit code 1 means blocking findings, not a spawn failure — stdout
        // still carries the report. Only treat it as an error when empty.
        // execFile kills the child itself on timeout, on abort and when
        // maxBuffer overflows, and marks all three with `killed`.
        const aborted = Boolean(signal && signal.aborted);
        const timedOut = !aborted && Boolean(error && error.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
        resolve({ error, stdout: stdout || "", stderr: stderr || "", timedOut, aborted });
      },
    );
  });
}

/**
 * At most `max` tasks run at once; the rest wait their turn in order.
 * @param {number} max
 * @returns {<T>(task: () => T | PromiseLike<T>) => Promise<T>}
 */
function limiter(max) {
  let active = 0;
  /** @type {Array<() => void>} */
  const waiting = [];
  const release = () => {
    active--;
    const next = waiting.shift();
    if (next) next();
  };
  return (task) =>
    new Promise((resolve, reject) => {
      const start = () => {
        active++;
        Promise.resolve()
          .then(task)
          .then(
            (v) => {
              release();
              resolve(v);
            },
            (e) => {
              release();
              reject(e);
            },
          );
      };
      if (active < max) start();
      else waiting.push(start);
    });
}

const fanout = limiter(FANOUT_CONCURRENCY);

/** @type {Map<string, number>} */
const lastChecked = new Map(); // fsPath → ms timestamp, so the disk watcher skips editor saves

// Per-document run queue. Two saves of one file in quick succession used to
// start two engine processes and let whichever finished LAST write the
// Problems panel — the older result could overwrite the newer diagnostics. Now
// each document has a sequence number: a new run aborts the one in flight
// (killing its child), and a result whose sequence is no longer the latest is
// discarded even if the kill did not land in time.
/** @type {Map<string, number>} */
const runSeq = new Map(); // uri string → latest sequence number
/** @type {Map<string, { seq: number, controller: AbortController }>} */
const inflight = new Map(); // uri string → { seq, controller }

/** @param {vscode.TextDocument} document */
function beginRun(document) {
  const key = document.uri.toString();
  const seq = (runSeq.get(key) || 0) + 1;
  runSeq.set(key, seq);
  const previous = inflight.get(key);
  if (previous) {
    previous.controller.abort();
    logToFile(`[check] ${document.fileName} → run ${previous.seq} superseded by run ${seq}, engine process cancelled`);
  }
  const controller = new AbortController();
  inflight.set(key, { seq, controller });
  return { key, seq, controller };
}

/**
 * True when `seq` is still the latest run for the document (and clears the in-flight slot).
 * @param {string} key
 * @param {number} seq
 */
function endRun(key, seq) {
  const current = inflight.get(key);
  if (current && current.seq === seq) inflight.delete(key);
  return runSeq.get(key) === seq;
}

/**
 * @param {string} message
 * @param {string} code
 */
function notCheckedDiagnostic(message, code) {
  const d = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), message, vscode.DiagnosticSeverity.Warning);
  d.source = "si-a11y";
  d.code = code;
  return d;
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {vscode.TextDocument} document
 * @param {{ timeoutMs?: number }} [options]
 */
async function checkDocument(context, document, { timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  if (!config().get("enable", true)) return;
  if (document.uri.scheme !== "file" || !CHECKABLE.test(document.fileName)) return;

  const file = document.fileName;
  lastChecked.set(file, Date.now());
  const { key, seq, controller } = beginRun(document);
  // `--` ends the CLI's options: `file` is a file, whatever its name starts with
  // (security assessment before publication, S4). It is VS Code's own fsPath and
  // so absolute; an engine older than the marker drops it and reads the path as before.
  const { error, stdout, stderr, timedOut, aborted } = await runCli(context, ["check", "--json", "--", file], path.dirname(file), {
    timeoutMs,
    signal: controller.signal,
  });
  if (!endRun(key, seq)) {
    // A newer run owns this document's diagnostics now, whatever this one found.
    logToFile(`[check] ${file} → result of run ${seq} discarded (${aborted ? "cancelled" : "a newer run finished first"})`);
    return;
  }

  if (timedOut) {
    const seconds = Math.round(timeoutMs / 1000);
    output.appendLine(`[${new Date().toISOString()}] ${file}`);
    output.appendLine(`si-a11y: the engine did not finish within ${seconds} s and was killed. This file was NOT checked.`);
    if (stderr.trim()) output.appendLine(stderr.trim());
    output.appendLine("");
    diagnostics.set(document.uri, [
      notCheckedDiagnostic(
        `si-a11y: the engine did not finish within ${seconds} s and was killed, so this file was NOT checked. Save again to retry; see the si-a11y output channel.`,
        "engine_timeout",
      ),
    ]);
    logToFile(`[check] ${file} → engine timed out after ${seconds} s, process killed, file NOT checked`);
    return;
  }

  if (!stdout && error) {
    output.appendLine(`si-a11y failed to run on ${file}: ${error.message}`);
    if (stderr) output.appendLine(stderr);
    vscode.window.showErrorMessage(
      `si-a11y could not run the bundled engine (needs Node >= 22 on "si-a11y.nodePath"). See the si-a11y output channel.`,
    );
    return;
  }

  const report = parseReport(stdout);
  output.appendLine(`[${new Date().toISOString()}] ${file}`);
  if (report === null) {
    // Output that is not the JSON document is not a result. It is not a clean
    // result either, so it must not clear or quietly keep the diagnostics: one
    // warning says the check could not be read, and the raw text is in the log.
    output.appendLine("si-a11y: the engine did not return its JSON report (an engine older than the --json flag?). Raw output:");
    output.appendLine(stdout.trim() || "(no output)");
    if (stderr.trim()) output.appendLine(stderr.trim());
    output.appendLine("");
    const d = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 0),
      "si-a11y could not read the engine's report, so this file was NOT checked. See the si-a11y output channel.",
      vscode.DiagnosticSeverity.Warning,
    );
    d.source = "si-a11y";
    d.code = "engine_output_unreadable";
    diagnostics.set(document.uri, [d]);
    logToFile(`[check] ${file} → engine output was not the JSON report`);
    return;
  }

  const text = formatReport(report);
  output.appendLine(text.trim() || "(no output)");
  if (stderr.trim()) output.appendLine(stderr.trim());
  output.appendLine("");

  const entry = entryFor(report, file);
  // An excluded file must not keep stale findings, and must not look "clean"
  // either: the reason goes to the log and the output channel.
  // An errored assessment is a skip too (reason "error"), but one that keeps
  // its Warning diagnostic: the Problems panel must not go quiet over it.
  if (entry && entry.skipped && !entry.error) {
    diagnostics.delete(document.uri);
    logToFile(`[skip] ${file} → ${entry.message} (not assessed)`);
    return;
  }

  diagnostics.set(document.uri, toDiagnostics(document, report));
  const s = report.summary;
  logToFile(`[check] ${file} → ${s.assessedFiles} file(s): ${s.failed} failure(s), ${s.needsReview} needing review, ${s.blocking} blocking (${s.mode})`);

  if (s.blocking > 0) {
    vscode.window.showErrorMessage(
      "si-a11y: this repository enforces accessibility criteria (.a11y-local.json) and this file has blocking failures.",
    );
  }
}

// Register the bundled MCP server with VS Code's language-model API so Copilot
// agent mode gets the five si-a11y tools with zero configuration. The API
// (vscode.lm.registerMcpServerDefinitionProvider + McpStdioServerDefinition)
// exists from VS Code 1.101; on older versions the manual sample in
// copilot/mcp-config-sample.json remains the path, so this only logs.
//
// @types/vscode is pinned to engines.vscode (1.90), the oldest VS Code this runs
// on, so it does not declare this API; the part the extension calls is declared
// below in the 1.101 shape and reached through the feature detection, never
// assumed. Typing the API as 1.101 would have let a call land on a 1.90 host.
/**
 * @typedef {object} McpServerDefinitionLike  what the constructor returns; opaque here
 * @typedef {new (label: string, command: string, args?: string[], env?: Record<string, string | number | null>, version?: string) => McpServerDefinitionLike} McpStdioServerDefinitionCtor
 * @typedef {{ onDidChangeMcpServerDefinitions: vscode.Event<void>, provideMcpServerDefinitions: () => McpServerDefinitionLike[] }} McpServerDefinitionProviderLike
 * @typedef {object} McpApi
 * @property {{ registerMcpServerDefinitionProvider?: (id: string, provider: McpServerDefinitionProviderLike) => vscode.Disposable }} [lm]
 * @property {McpStdioServerDefinitionCtor} [McpStdioServerDefinition]
 */

// The engine behind the MCP server definition, as every activation records it in
// workspaceState under this key and compares it with the previous activation's
//. workspaceState and not globalState because VS Code runs one set of MCP
// servers per window: the restart has to be asked for in every window, and one
// global flag would ask only in the first window to activate after an upgrade.
const MCP_ENGINE_STATE_KEY = "si-a11y.mcpEngine";

/**
 * @typedef {object} McpEngineIdentity
 * @property {string} extension  the extension version (context.extension.packageJSON)
 * @property {string} engine     the bundled engine's version, or "unknown" when its package.json could not be read
 * @property {string} server     the absolute path of the bundled bin/mcp.js the definition starts
 */

/**
 * The bundled engine's version, from its own package.json under THIS extension's
 * folder: the engine the definition starts, so the running one. (Rule 8 forbids an
 * agent reading other folders under the extensions directory, which is a different
 * thing: those name engines that are not running.) Unreadable is "unknown", never
 * a guess from the extension version.
 * @param {vscode.ExtensionContext} context
 */
function bundledEngineVersion(context) {
  try {
    const pkg = /** @type {unknown} */ (JSON.parse(readFileSync(enginePaths(context).packageJson, "utf8")));
    if (pkg && typeof pkg === "object" && "version" in pkg && typeof pkg.version === "string") return pkg.version;
  } catch {
    // said as "unknown" below
  }
  return "unknown";
}

/**
 * @param {unknown} value
 * @returns {value is McpEngineIdentity}
 */
function isMcpEngineIdentity(value) {
  return (
    !!value && typeof value === "object" &&
    "extension" in value && typeof value.extension === "string" &&
    "engine" in value && typeof value.engine === "string" &&
    "server" in value && typeof value.server === "string"
  );
}

/**
 * Tell VS Code the server definition changed when the engine behind it did.
 *
 * VS Code owns the MCP server process: it spawns mcp-log-proxy.js from the
 * definition and keeps that process for as long as it likes, across an extension
 * host restart and, as QA showed, a window reload after an upgrade. Only the
 * extension knows the engine behind the definition changed, and the API's way to
 * say so is `onDidChangeMcpServerDefinitions`, whose emitter was created and never
 * fired: on 19 October 2026, 1.8.17 activated in the playground at 15:03:10Z, the
 * first `tools/call coverage` at 15:03:24Z was served by the proxy the 1.8.16 host
 * had started at 14:11:04Z (engine 1.1.10), and the 1.8.17 server started only at
 * 15:03:52Z, when VS Code got round to it. For those 42 seconds, and for as long as
 * VS Code chose otherwise, "ask the running engine" (J11, J13) answered with the
 * superseded one.
 *
 * Fired when the recorded identity differs from this activation's, and when none
 * is recorded: no record means an upgrade from a version that kept none (1.8.17
 * and older), which is exactly the case above, or a window that has never had the
 * server, where the event costs VS Code one more definition request and nothing
 * else. Not fired when the record matches, so a plain reload does not restart a
 * server that is already the right one. Every outcome is one `[mcp]` line.
 * @param {vscode.ExtensionContext} context
 * @param {McpEngineIdentity} identity
 * @param {vscode.EventEmitter<void>} changed
 * @returns {Promise<boolean>} whether the event was fired
 */
async function announceEngineChange(context, identity, changed) {
  const previous = stateGet(context, MCP_ENGINE_STATE_KEY);
  await stateSet(context, MCP_ENGINE_STATE_KEY, identity);
  const now = `engine ${identity.engine} (extension ${identity.extension})`;
  if (isMcpEngineIdentity(previous)) {
    if (previous.extension === identity.extension && previous.engine === identity.engine && previous.server === identity.server) {
      logToFile(`[mcp] ${now} unchanged since the previous activation in this window: the server definition stands`);
      return false;
    }
    logToFile(`[mcp] engine changed ${previous.engine} -> ${identity.engine} (extension ${previous.extension} -> ${identity.extension}): asked VS Code to restart the server`);
  } else {
    logToFile(`[mcp] ${now}: no engine recorded by a previous activation in this window (an upgrade from 1.8.17 or older, or a new window): asked VS Code to restart the server`);
  }
  changed.fire();
  return true;
}

/** @param {vscode.ExtensionContext} context */
function registerMcpProvider(context) {
  const api = /** @type {McpApi} */ (/** @type {unknown} */ (vscode));
  const Definition = api.McpStdioServerDefinition;
  if (!api.lm || typeof api.lm.registerMcpServerDefinitionProvider !== "function" || typeof Definition !== "function") {
    output.appendLine(
      "MCP auto-registration needs VS Code >= 1.101. Use copilot/mcp-config-sample.json to register the server manually.",
    );
    return;
  }
  /** @type {McpEngineIdentity} */
  const identity = { extension: extensionVersion(context), engine: bundledEngineVersion(context), server: enginePaths(context).mcp };
  /** @type {vscode.EventEmitter<void>} */
  const changed = new vscode.EventEmitter();
  context.subscriptions.push(
    changed,
    api.lm.registerMcpServerDefinitionProvider("si-a11y.engine", {
      onDidChangeMcpServerDefinitions: changed.event,
      provideMcpServerDefinitions() {
        // VS Code asking for the definition is itself evidence agent mode
        // wants the server — log it. The proxy then logs every tool call.
        logToFile("[mcp] server definition requested by VS Code");
        const proxy = path.join(context.extensionPath, "mcp-log-proxy.js");
        // The definition's env takes no undefined value; process.env is typed as
        // holding them (it never does at run time: a key is a string or absent).
        /** @type {Record<string, string>} */
        const env = {};
        for (const [key, value] of Object.entries(engineEnv({ SI_A11Y_LOG: logFile || "", SI_A11Y_ENGINE: identity.server }))) {
          if (value !== undefined) env[key] = value;
        }
        // The fifth argument is the definition's `version` (VS Code 1.101: "if this
        // changes, the editor will indicate that tools have changed"), so VS Code's
        // own comparison of definitions sees an engine change too, not only the
        // event below. Older constructors ignore an extra argument.
        return [new Definition("si-a11y", config().get("nodePath", "node"), [proxy], env, identity.engine)];
      },
    }),
  );
  // After the registration, so VS Code is listening when it fires.
  trackActivation(announceEngineChange(context, identity, changed).catch((e) => logToFile(`[mcp] could not record the engine identity: ${messageOf(e)}`)));
}

// VS Code names an extension's folder `<publisher>.<name>-<version>` and keeps a
// superseded one on disk until it is fully quit (Reload Window is not enough), so
// several si-a11y folders sit under ~/.vscode/extensions at once and nothing in a
// folder's name says which one runs. Found in QA of 1.8.17 on 19 October 2026:
// nine `siteimprove.si-a11y-<version>` folders (the id then) beside the running one, none listed
// in .obsolete, and Copilot, rule 8 in its context, answered "1.8.1, engine 1.1.1,
// from the installed package.json files". A model's adherence to a steering
// rule cannot be tested; what the extension can do is make the trap visible: one
// `[superseded]` line in the activity log at every activation and one notification
// per extension version. It deletes nothing: the folders are VS Code's.
const SUPERSEDED_PREFIX = "si-a11y.si-a11y-";
// The publisher id was `siteimprove` until 1.8.60 and is `si-a11y` from 1.8.61 (M15: the
// Marketplace publisher was created under that id on 16 December 2026). VS Code keys an
// extension on `<publisher>.<name>`, so a `siteimprove.si-a11y` that is still installed
// is a second extension, not a superseded folder: it activates beside this one, checks
// every save a second time and registers a second MCP server, and quitting VS Code does
// not remove it. Only an uninstall does, so it is reported in its own words.
const FORMER_PUBLISHER_PREFIX = "siteimprove.si-a11y-";
const FORMER_EXTENSION_ID = "siteimprove.si-a11y";
// globalState: the extension version the notice was last shown for.
const SUPERSEDED_NOTICE_STATE_KEY = "si-a11y.supersededNoticeShown";
const FORMER_PUBLISHER_NOTICE_STATE_KEY = "si-a11y.formerPublisherNoticeShown";

/**
 * The versions of the other si-a11y extension folders beside this one, from their
 * names, in version order; or the reason the extensions folder could not be read.
 * `versions` are folders of this extension id, `former` those of the id the extension
 * had under its former publisher. Files and folders of other extensions are not
 * counted; the running folder is excluded by name, not by version, so a reinstall of
 * the same version is not reported as its own sibling.
 * @param {string} extensionPath
 * @returns {Promise<{ parent: string, versions: string[], former: string[] } | { parent: string, error: string }>}
 */
async function supersededFolders(extensionPath) {
  const parent = path.dirname(extensionPath);
  const own = path.basename(extensionPath);
  try {
    const entries = await fs.readdir(parent, { withFileTypes: true });
    /** @param {string} prefix */
    const under = (prefix) =>
      entries
        .filter((e) => e.isDirectory() && e.name !== own && e.name.startsWith(prefix))
        .map((e) => e.name.slice(prefix.length))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    return { parent, versions: under(SUPERSEDED_PREFIX), former: under(FORMER_PUBLISHER_PREFIX) };
  } catch (e) {
    return { parent, error: messageOf(e) };
  }
}

/**
 * Log the superseded folders and, once per extension version, say so to the
 * developer. Every outcome is one `[superseded]` line, the empty case too,
 * so a reader of the log knows the scan ran.
 * @param {vscode.ExtensionContext} context
 */
async function reportSupersededFolders(context) {
  const version = extensionVersion(context);
  const found = await supersededFolders(context.extensionPath);
  if ("error" in found) {
    logToFile(`[superseded] could not list the extensions folder ${found.parent}: ${found.error}`);
    return;
  }
  await reportFormerPublisherFolders(context, version, found.parent, found.former);
  if (found.versions.length === 0) {
    logToFile(`[superseded] no other si-a11y extension folder beside the running ${version} in ${found.parent}`);
    return;
  }
  const n = found.versions.length;
  const list = found.versions.join(", ");
  logToFile(`[superseded] ${n} other si-a11y extension folder(s) beside the running ${version} in ${found.parent}: ${list} (VS Code keeps them until it is fully quit; an agent reading the disk may report one of their versions; nothing is deleted)`);
  // Whether the notice went out is logged too. An information message with no
  // buttons hides itself after a few seconds and a reload clears the window's
  // Notification Center, so in the 1.8.18 QA nobody could say afterwards whether
  // it had been shown: the log said the scan ran and nothing more. This line is
  // the record the toast cannot be.
  if (globalGet(context, SUPERSEDED_NOTICE_STATE_KEY) === version) {
    logToFile(`[superseded] notice already shown for ${version}, not repeated`);
    return;
  }
  await globalSet(context, SUPERSEDED_NOTICE_STATE_KEY, version);
  vscode.window.showInformationMessage(
    `si-a11y: ${n} superseded si-a11y extension folder${n === 1 ? " is" : "s are"} still on disk beside the running ${version} (${list}). ` +
      "An agent that reads the disk may report one of those versions instead of the running one. " +
      "Quit VS Code fully (Reload Window is not enough) to let it clean them up; si-a11y deletes nothing.",
  );
  logToFile(`[superseded] notice shown for ${version}`);
}

/**
 * Say that the extension under its former id is still installed (M15): one
 * `[former-publisher]` line at every activation that finds it, one warning per
 * extension version. Nothing is logged when there is none, and nothing is removed.
 * @param {vscode.ExtensionContext} context
 * @param {string} version
 * @param {string} parent
 * @param {string[]} former
 */
async function reportFormerPublisherFolders(context, version, parent, former) {
  if (former.length === 0) return;
  const list = former.join(", ");
  logToFile(`[former-publisher] ${former.length} folder(s) of ${FORMER_EXTENSION_ID}, this extension's id until 1.8.60, beside the running ${version} in ${parent}: ${list} (VS Code treats it as a separate extension and runs both; uninstall ${FORMER_EXTENSION_ID}; nothing is deleted)`);
  if (globalGet(context, FORMER_PUBLISHER_NOTICE_STATE_KEY) === version) {
    logToFile(`[former-publisher] notice already shown for ${version}, not repeated`);
    return;
  }
  await globalSet(context, FORMER_PUBLISHER_NOTICE_STATE_KEY, version);
  vscode.window.showWarningMessage(
    `si-a11y: this extension is also installed under its former id ${FORMER_EXTENSION_ID} (${list}). ` +
      "VS Code treats that as a separate extension and runs both, so every save is checked twice. " +
      `Uninstall ${FORMER_EXTENSION_ID} in the Extensions view; quitting VS Code does not remove it and si-a11y deletes nothing.`,
  );
  logToFile(`[former-publisher] notice shown for ${version}`);
}

const INSTRUCTIONS_REL = ".github/instructions/si-a11y-accessibility.instructions.md";

/** @param {vscode.WorkspaceFolder} folder */
function instructionsUri(folder) {
  return vscode.Uri.joinPath(folder.uri, ".github", "instructions", "si-a11y-accessibility.instructions.md");
}

/**
 * Every steering file we install, so healing notices any one of them going missing.
 * @param {vscode.WorkspaceFolder} folder
 */
function steeringUris(folder) {
  return [
    instructionsUri(folder),
    vscode.Uri.joinPath(folder.uri, ".github", "copilot-instructions.md"),
    vscode.Uri.joinPath(folder.uri, "AGENTS.md"),
  ];
}

// Per-workspace decisions, in workspaceState (never synced, never committed):
//   accepted     the user chose Install (or the manual command) here — healing allowed
//   declined     "Not now": do not ask again
//   never        "Never for this workspace": no auto-install, no healing, no repair
//   healed:<f>   file f was recreated once after a deletion
//   deleted:<f>  file f was deleted AGAIN after being healed: the user's decision,
//                so it is never recreated (the manual install command clears this)
/** @param {vscode.WorkspaceFolder} folder */
function acceptedKey(folder) {
  return "si-a11y.accepted:" + folder.uri.toString();
}
/** @param {vscode.WorkspaceFolder} folder */
function declinedKey(folder) {
  return "si-a11y.declined:" + folder.uri.toString();
}
/** @param {vscode.WorkspaceFolder} folder */
function neverKey(folder) {
  return "si-a11y.never:" + folder.uri.toString();
}
/** @param {vscode.Uri} uri */
function healedKey(uri) {
  return "si-a11y.healed:" + uri.toString();
}
/** @param {vscode.Uri} uri */
function userDeletedKey(uri) {
  return "si-a11y.deleted:" + uri.toString();
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 */
function optedOut(context, folder) {
  return Boolean(stateGet(context, neverKey(folder)));
}

/**
 * The steering files this workspace should have: all of them, minus those the user deleted on purpose.
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 */
function expectedSteeringUris(context, folder) {
  return steeringUris(folder).filter((uri) => !stateGet(context, userDeletedKey(uri)));
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 */
async function steeringComplete(context, folder) {
  for (const uri of expectedSteeringUris(context, folder)) if (!(await uriExists(uri))) return false;
  return true;
}

/**
 * Everything an install writes into the folder, by relative path, so the
 * prompt and the confirmation can name every file. The first prompt named the
 * instructions file and the two blocks and said nothing about
 * .vscode/settings.json or .a11y-local.json, both of which it wrote.
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 * @returns {Promise<string[]>}
 */
async function filesInstallWrites(context, folder) {
  const files = [
    `${INSTRUCTIONS_REL} (new file)`,
    "AGENTS.md (a fenced si-a11y block; the rest of the file is kept)",
    ".github/copilot-instructions.md (the same block)",
    ".vscode/settings.json (chat.useAgentsMdFile; existing keys and formatting are kept)",
  ];
  if (config().get("autoInstallEnforcement", false) && !(await uriExists(vscode.Uri.joinPath(folder.uri, ".a11y-local.json")))) {
    files.push(".a11y-local.json (block mode, all 55 WCAG 2.2 A/AA criteria)");
  }
  return files;
}

// A folder with no package.json is a checkout, a download, a folder of notes:
// not a project this extension should write into on its own. The manual
// install command still works there, because then the user asked.
/** @param {vscode.WorkspaceFolder} folder */
async function looksLikeProject(folder) {
  return uriExists(vscode.Uri.joinPath(folder.uri, "package.json"));
}

/** @param {vscode.Uri} uri */
async function uriExists(uri) {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

// Write the bundled steering port into one workspace folder as a scoped Copilot
// instructions file. .github/instructions/*.instructions.md is used instead of
// .github/copilot-instructions.md so an existing project file is never
// clobbered; the applyTo frontmatter makes Copilot load it for every file.
const BEGIN = "<!-- si-a11y:begin — managed by the Siteimprove Accessibility extension -->";
const END = "<!-- si-a11y:end -->";

// No workspace file carries the engine path. 1.8.0 embedded it in the steering
// files; 1.8.4 moved it to `si-a11y.enginePath` in .vscode/settings.json —
// a file teams commit, so every checkout got a settings.json rewritten to that
// machine's path and the repository was dirty on each clone. The path now lives
// in workspaceState (ENGINE_PATH_STATE_KEY) and is printed in the output channel
// at activation; the instructions point there. The old key is only ever REMOVED
// (refreshSteering), never written.
const ENGINE_PATH_STATE_KEY = "si-a11y.enginePath";
const LEGACY_ENGINE_PATH_SETTING = "si-a11y.enginePath";

// An absolute path to an engine CLI inside text we wrote. The old template
// embedded `node "<extensionPath>/engine/.../bin/cli.js"` (the resolver enginePaths()
// is the one place this file spells that path now);
// settings.json holds the same path as a JSON string (backslashes doubled on Windows).
// The pattern is the path's tail, `bin/cli.js`, and nothing between the extension
// folder and it, so it matches both shapes the engine has had: the installed tree
// every version up to 1.8.25 wrote into workspaces
// (`.../engine/node_modules/@siteimprove/si-a11y/bin/cli.js`), which the fifth
// invariant says is repaired for as long as such files exist, and the bundle's
// since 1.8.26, `bin/cli.js` directly under `engine/`. test/instructions.test.js
// drives both.
// The template has been path-free since 1.8.4 and no workspace file is supposed
// to carry an engine path at all, so any match is from an old template —
// whether or not the path still resolves. It usually does: VS Code does not
// delete a superseded extension folder on install or on "Developer: Reload
// Window"; it lists it in ~/.vscode/extensions/.obsolete and removes it at the
// next full restart, which can be days later. Until 1.8.12 this test was
// `fs.access`, and on 17 October 2026 the playground's three steering files,
// written by 1.8.1, still named siteimprove.si-a11y-1.8.1/…/bin/cli.js with
// 1.8.0, 1.8.1, 1.8.9 and 1.8.10 all on disk and all in .obsolete: 1.8.9, 1.8.10
// and 1.8.12 each activated there without a repair, and an agent following the
// instructions ran the 1.8.1 engine.
const EMBEDDED_CLI_PATH = /(?:\/|[A-Za-z]:[\\/]|~\/)[^"'`<>\n]*?[\\/]+bin[\\/]+cli\.js/g;

/**
 * Every engine CLI path named in `text`, live or not, with JSON-escaped
 * backslashes unescaped. Existence on disk is deliberately not consulted (see
 * EMBEDDED_CLI_PATH): a path that resolves is the previous version's engine,
 * still on disk until VS Code fully restarts, and the one case the repair is for.
 * @param {string} text
 * @returns {Promise<string[]>}
 */
async function stalePathsIn(text) {
  return (text.match(EMBEDDED_CLI_PATH) || []).map((raw) => raw.replace(/\\\\/g, "\\"));
}

/** @param {string} s */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Index of the quote that closes the string starting at `start`, or -1.
 * @param {string} text
 * @param {number} start
 */
function endOfString(text, start) {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === '"') return i;
  }
  return -1;
}

/**
 * Where `key` is a member of the TOP-LEVEL object in settings.json text:
 * `{ keyStart, valueStart }` (valueStart is the first character of the value),
 * or null. The text is walked tracking brace and bracket depth, strings and
 * both comment forms, so the key inside a nested or language-scoped block
 * (`"[json]": { "chat.useAgentsMdFile": false }`), a commented-out line, or a
 * string VALUE that happens to spell the key is never mistaken for it. The
 * first version matched the first `"key":` anywhere in the text and edited the
 * nested one.
 * @param {string} text
 * @param {string} key
 * @returns {{ keyStart: number, valueStart: number } | null}
 */
function findTopLevelKey(text, key) {
  const keyLit = JSON.stringify(key);
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const eol = text.indexOf("\n", i);
      if (eol < 0) break;
      i = eol;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) break;
      i = close + 1;
      continue;
    }
    if (c === '"') {
      const end = endOfString(text, i);
      if (end < 0) return null;
      if (depth === 1 && text.slice(i, end + 1) === keyLit) {
        let j = end + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] === ":") {
          j++;
          while (j < text.length && /\s/.test(text[j])) j++;
          return { keyStart: i, valueStart: j };
        }
      }
      i = end;
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return null;
}

/**
 * A string or scalar value starting at `at`, as written, or null for an object or array.
 * @param {string} text
 * @param {number} at
 */
function scalarValueAt(text, at) {
  const valueRe = /"(?:[^"\\]|\\.)*"|[^,\s{}[\]/]+/y;
  valueRe.lastIndex = at;
  const m = valueRe.exec(text);
  return m ? m[0] : null;
}

/**
 * A file that parsed as JSON before an edit must parse after it; `out` or null.
 * @param {string} before
 * @param {string} out
 */
function verifiedEdit(before, out) {
  try {
    JSON.parse(before);
  } catch {
    return out; // comments or trailing commas: nothing to verify against
  }
  try {
    JSON.parse(out);
  } catch {
    return null;
  }
  return out;
}

/**
 * Set one top-level key in settings.json TEXT with the smallest edit: the value
 * is replaced in place when the key exists, or one line is added before the
 * closing brace when it does not. Comments, trailing commas and the team's
 * indentation survive. Returns the new text (unchanged when the value already
 * matches), or null when the text is not an object literal this can edit —
 * a value that is an object or array, say — and must be left alone.
 * @param {string} text
 * @param {string} key
 * @param {unknown} value  written with JSON.stringify
 * @returns {string | null}
 */
function upsertJsonKey(text, key, value) {
  const literal = JSON.stringify(value);
  const keyLit = JSON.stringify(key);
  if (text.trim() === "") return `{\n  ${keyLit}: ${literal}\n}\n`;

  const at = findTopLevelKey(text, key);
  if (at) {
    const current = scalarValueAt(text, at.valueStart);
    if (current === null) return null; // present with a value we do not rewrite
    if (current === literal) return text;
    return verifiedEdit(text, text.slice(0, at.valueStart) + literal + text.slice(at.valueStart + current.length));
  }

  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open < 0 || close < open) return null;
  const indent = (text.slice(open, close).match(/\n([ \t]+)\S/) || [, "  "])[1];
  const lines = text.slice(open + 1, close).trimEnd().split("\n");
  // The comma goes after the last line that holds a value, not after a comment.
  let last = lines.length - 1;
  while (last >= 0 && (/^\s*\/\//.test(lines[last]) || lines[last].trim() === "")) last--;
  if (last >= 0 && !/[,{]\s*$/.test(lines[last].replace(/\/\/.*$/, "").trimEnd())) {
    const code = lines[last].replace(/(\s*\/\/.*)?$/, "");
    lines[last] = code.trimEnd() + "," + lines[last].slice(code.length);
  }
  const body = lines.join("\n").trimEnd();
  const result = text.slice(0, open + 1) + (body === "" ? "" : body) + `\n${indent}${keyLit}: ${literal}\n` + text.slice(close);
  return verifiedEdit(text, result);
}

/**
 * Remove one top-level key from settings.json TEXT with the smallest edit: the
 * member and its comma go, the whole line when nothing else shares it, and a
 * comma left dangling on the previous member is removed. Returns the new text
 * (unchanged when the key is absent), or null when the value is an object or
 * array, which this does not touch.
 * @param {string} text
 * @param {string} key
 * @returns {string | null}
 */
function removeJsonKey(text, key) {
  const at = findTopLevelKey(text, key);
  if (!at) return text;
  const value = scalarValueAt(text, at.valueStart);
  if (value === null) return null;
  let end = at.valueStart + value.length;
  const comma = /^[ \t]*,/.exec(text.slice(end));
  if (comma) end += comma[0].length;
  let start = text.lastIndexOf("\n", at.keyStart - 1) + 1;
  const eol = text.indexOf("\n", end);
  const restOfLine = text.slice(end, eol < 0 ? text.length : eol);
  if (/^[ \t]*$/.test(text.slice(start, at.keyStart)) && /^[ \t]*(\/\/.*)?$/.test(restOfLine)) {
    end += restOfLine.length;
    if (text[end] === "\n") end++;
  } else {
    start = at.keyStart;
    const gap = /^[ \t]*/.exec(text.slice(end)); // matches at every position, possibly empty
    end += gap ? gap[0].length : 0;
  }
  let out = text.slice(0, start) + text.slice(end);
  if (!comma) {
    // It was the last member, so the previous member's comma now dangles. Find
    // it past trailing whitespace and line comments (a trailing comma is legal
    // in VS Code's JSONC, but a file that was strict JSON must stay strict).
    let head = out.slice(0, start);
    for (;;) {
      head = head.replace(/\s+$/, "");
      const trailingComment = /\/\/[^\n"]*$/.exec(head);
      if (trailingComment) {
        head = head.slice(0, trailingComment.index);
        continue;
      }
      break;
    }
    if (head.endsWith(",")) out = out.slice(0, head.length - 1) + out.slice(head.length);
  }
  return verifiedEdit(text, out);
}

/**
 * Remove one key from the folder's .vscode/settings.json; true when the file changed.
 * @param {vscode.WorkspaceFolder} folder
 * @param {string} key
 */
async function removeWorkspaceSetting(folder, key) {
  const uri = vscode.Uri.joinPath(folder.uri, ".vscode", "settings.json");
  /** @type {string} */
  let text;
  try {
    text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
  } catch {
    return false;
  }
  const next = removeJsonKey(text, key);
  if (next === null || next === text) return false;
  await vscode.workspace.fs.writeFile(uri, Buffer.from(next, "utf8"));
  return true;
}

/**
 * Write one key into the folder's .vscode/settings.json with the minimal edit.
 * `keepExisting` leaves a key the team already set alone. Returns true when the
 * file changed.
 * @param {vscode.WorkspaceFolder} folder
 * @param {string} key
 * @param {unknown} value
 * @param {{ keepExisting?: boolean }} [options]
 */
async function writeWorkspaceSetting(folder, key, value, { keepExisting = false } = {}) {
  const uri = vscode.Uri.joinPath(folder.uri, ".vscode", "settings.json");
  let text = "";
  try {
    text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
  } catch {
    text = "";
  }
  if (keepExisting && findTopLevelKey(text, key)) return false;
  const next = upsertJsonKey(text, key, value);
  if (next === null || next === text) return false;
  await vscode.workspace.fs.writeFile(uri, Buffer.from(next, "utf8"));
  return true;
}

/**
 * The short version, written into the files every agent reads.
 *
 * Why short, and why in more than one file: VS Code agents do not all read the
 * same instructions. `.github/instructions/*.instructions.md` is applied through
 * `applyTo` matching, `AGENTS.md` through `chat.useAgentsMdFile`, and
 * `.github/copilot-instructions.md` is the classic Copilot channel — which one
 * lands depends on the agent and the model you picked, which is exactly why
 * steering appeared to work on one model and not another. So the load-bearing
 * rules go in all three, and the full corpus stays in the scoped file.
 *
 * And the scoped file is read only when a matching file is in the request's
 * context: Copilot attaches `.github/instructions/*.instructions.md` through
 * `applyTo`, so a bare chat question with no file open never sees it. This block
 * is what an agent reads on every turn. Anything an agent must know without a
 * file open belongs here, which is why rule 8 repeats the version rule the
 * scoped file already carries: with it only there, an agent asked "which engine
 * version is this?" in an empty chat read package.json under the extensions
 * folder and named a superseded copy (J13, found in QA of 1.8.15 after J10, J11
 * and J12 had each worked as designed).
 *
 * The fallback matters just as much: MCP tools are not offered by every model,
 * but a VS Code command and a terminal are. An agent that cannot call
 * `check_code` can still verify its own work, so verification never depends on
 * the model picker.
 *
 * Nothing machine-specific goes in here, or in any other workspace file. The
 * first version embedded `context.extensionPath`, which carries the version
 * (`…/siteimprove.si-a11y-1.8.0/…`), into files the install message tells
 * users to commit: after the 1.8.1 upgrade every generated file in the
 * playground pointed at the vanished 1.8.0 directory, and a teammate's copy was
 * dead on arrival. The next version wrote it to `.vscode/settings.json`, which
 * teams commit too, so every checkout rewrote that file to its own machine.
 * The terminal fallback therefore names no path: the output channel prints the
 * engine's location on this machine when the extension activates.
 */
function compactCore() {
  return [
    BEGIN,
    "",
    "## Accessibility (si-a11y) — non-negotiable",
    "",
    "This project checks WCAG 2.2 Level A and AA with a local engine. No network, no account.",
    "",
    "1. **Verify what you wrote, every time.** After creating or editing any HTML, CSS or",
    "   component file (`.html`, `.jsx`, `.tsx`, `.vue`, `.svelte`), check it before you report",
    "   the work as done. Use the `check_code` / `check_component` tools from the **si-a11y** MCP",
    "   server when they are available. **If those tools are not in your tool list — which happens",
    "   with some models and chat modes — use the same engine another way:**",
    "   - run the VS Code command **si-a11y: Check current file** (Command Palette) with the file",
    "     open; the findings appear in the Problems panel and the si-a11y output channel; or",
    "   - run the extension's bundled engine in the terminal. Its location on THIS machine is",
    "     printed in the **si-a11y** output channel when the extension activates (the line",
    "     `Engine CLI on this machine: …`); it differs between machines and versions, so it is",
    "     never written into a committed file:",
    "",
    "   ```",
    "   node \"<engine CLI path from the si-a11y output channel>\" check <path-to-file>",
    "   ```",
    "",
    "2. **Pass the ABSOLUTE file path** (`file` on `check_code`, required on `check_component`) — a relative",
    "   one resolves against the engine, not your workspace. It is how the",
    "   repository's `.a11y-local.json` reaches you. Without it you will be told \"0 failures\" for",
    "   rules you were never shown.",
    "3. **A file you touch is a file you own.** Under block mode every BLOCKING finding in a file you",
    "   edited is yours to fix, including failures that existed before your change. Fix, re-check,",
    "   repeat until blocking is 0. If fixing conflicts with the task (deliberately seeded test data,",
    "   say), stop and ask rather than leaving blocks in place.",
    "4. **Verification never carries over.** A check from an earlier turn is not a check of this edit.",
    "5. **A CSS-only edit is not exempt** — a colour token changes the verdict of every component that",
    "   uses it. Re-check the files that use it, not a snippet that resembles them.",
    "6. **`needs_review` is not a failure and not a pass** — it is the engine saying it could not",
    "   decide. Never report it as clean, and never say \"compliant\": the engine automates 26 of the",
    "   55 A/AA criteria, and a clean result says nothing about the other 29. Repeat the engine's own",
    "   reason — never invent one. If you think it lacked input, check `warnings`: empty means it had",
    "   everything it needed.",
    "7. **Excluded paths**: `.a11yignore` (gitignore syntax, plus `re:` for a regular expression) lists",
    "   files this project does not assess. A skip is reported, never silent — it is not a pass.",
    "8. **To report which engine or extension version is in use, ask the running engine.** Call the",
    "   `coverage` tool and quote its `engine.version`, or run `si-a11y version`. Never read `package.json`",
    "   files under an editor's extensions folder: a superseded extension stays on disk until the editor",
    "   is fully quit, so the file names an engine that is not running. Several versions sit on disk at",
    "   once, and the folder name does not say which one runs.",
    "",
    "Full guidance: `" + INSTRUCTIONS_REL + "`.",
    "",
    END,
  ].join("\n");
}

const BLOCK_HEADING = "## Accessibility (si-a11y)";

/**
 * Replace our marked block, or append it, without touching anyone else's text.
 * Idempotent whatever state a manual edit left the markers in — the first
 * version appended a SECOND block whenever only one marker survived, and did
 * so again on every write:
 *   begin+end   replace between them (text before and after untouched)
 *   begin only  our block ran to the end of the file: replace from begin on
 *   end only    replace from our heading (if it survived) or the marker itself
 *   neither     append
 * A stray END before BEGIN is removed.
 * @param {string} existing
 * @param {string} block
 */
function mergeBlock(existing, block) {
  const b = existing.indexOf(BEGIN);
  const e = existing.indexOf(END);
  /**
   * @param {string} head
   * @param {string} body
   * @param {string} tail
   */
  const join = (head, body, tail) => (head.trim() === "" ? "" : head.trimEnd() + "\n\n") + body + tail;
  if (b >= 0 && e > b) return existing.slice(0, b) + block + existing.slice(e + END.length);
  if (b >= 0) {
    let head = existing.slice(0, b);
    if (e >= 0) head = (head.slice(0, e) + head.slice(e + END.length)).replace(/^\s*\n/, ""); // a stray END above the block, and its line
    return join(head, block, "\n");
  }
  if (e >= 0) {
    const heading = existing.lastIndexOf(BLOCK_HEADING, e);
    const start = heading >= 0 ? heading : e;
    return join(existing.slice(0, start), block, existing.slice(e + END.length));
  }
  return join(existing, block, "\n");
}

/**
 * @param {vscode.Uri} uri
 * @param {string} block
 */
async function writeMerged(uri, block) {
  let existing = "";
  try {
    existing = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
  } catch {
    existing = "";
  }
  const content = existing.trim() === "" ? block + "\n" : mergeBlock(existing, block);
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"));
}

/**
 * AGENTS.md is only consulted when `chat.useAgentsMdFile` is on. Set it at the
 * workspace level (never the user's global settings) and never overwrite a value
 * the team already chose. The key is added with a one-line text edit: the
 * earlier JSON.parse/JSON.stringify round trip re-indented the whole file and
 * dropped comments (and refused a file that had any).
 * @param {vscode.WorkspaceFolder} folder
 */
function enableAgentsMdSetting(folder) {
  return writeWorkspaceSetting(folder, "chat.useAgentsMdFile", true, { keepExisting: true });
}

/**
 * The scoped instructions file as the current template renders it. All of it is
 * ours: the install prompt calls it "(new file)" and nothing of the user's is
 * merged in, so for refreshSteering the whole file is the managed block.
 * @param {vscode.ExtensionContext} context
 * @returns {Promise<string>}
 */
async function renderInstructionsFile(context) {
  const source = path.join(context.extensionPath, "copilot", "copilot-instructions.md");
  const body = await fs.readFile(source, "utf8");
  // No machine path in any of the three files, nor in .vscode/settings.json:
  // they are all committed and shared (see compactCore).
  return '---\napplyTo: "**"\n---\n\n' + body +
    "\n\n## If the si-a11y tools are not available\n\n" +
    "Some models and chat modes do not offer MCP tools. The engine is still here, two ways:\n\n" +
    "- the VS Code command **si-a11y: Check current file** (Command Palette) with the file open —\n" +
    "  findings appear in the Problems panel and the si-a11y output channel;\n" +
    "- in the terminal, with the extension's bundled engine. Its location on THIS machine is\n" +
    "  printed in the **si-a11y** output channel when the extension activates (`Engine CLI on this\n" +
    "  machine: …`); it differs from machine to machine and from version to version, so never copy\n" +
    "  it into a committed file:\n\n```\nnode \"<engine CLI path from the si-a11y output channel>\" check <path-to-file>\n```\n\n" +
    "It exits 1 when an enforced criterion fails, so it works in a pre-commit hook and in CI too.\n";
}

/**
 * Write the steering into every channel a VS Code agent might read, so which
 * model is selected stops deciding whether accessibility guidance applies.
 *
 * A file the user deleted on purpose (see userDeletedKey) is skipped unless
 * `force` is set, which only the manual install command does.
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 * @param {{ force?: boolean }} [options]
 */
async function writeInstructions(context, folder, { force = false } = {}) {
  if (!workspaceTrusted()) {
    // Every caller checks first; this is the last line of defence, so a new
    // call site cannot write into an untrusted folder by forgetting to.
    throw new Error("si-a11y: refusing to write into an untrusted workspace");
  }
  /** @param {vscode.Uri} uri */
  const wanted = (uri) => force || !stateGet(context, userDeletedKey(uri));
  const full = await renderInstructionsFile(context);

  if (wanted(instructionsUri(folder))) await vscode.workspace.fs.writeFile(instructionsUri(folder), Buffer.from(full, "utf8"));

  const block = compactCore();
  const copilotMd = vscode.Uri.joinPath(folder.uri, ".github", "copilot-instructions.md");
  const agentsMd = vscode.Uri.joinPath(folder.uri, "AGENTS.md");
  if (wanted(copilotMd)) await writeMerged(copilotMd, block);
  if (wanted(agentsMd)) await writeMerged(agentsMd, block);
  await enableAgentsMdSetting(folder);
}

/**
 * The managed block of a steering file, markers included, or null when the
 * file has no complete block (the user removed ours; not for us to put back
 * here, healAfterDeletion covers a deleted file).
 * @param {string} text
 * @returns {string | null}
 */
function managedBlockOf(text) {
  const b = text.indexOf(BEGIN);
  if (b < 0) return null;
  const e = text.indexOf(END, b);
  if (e < 0) return null;
  return text.slice(b, e + END.length);
}

/**
 * Line endings are the editor's business: a file converted to CRLF carries
 * the same template, so it is compared with the endings folded, and left alone.
 * @param {string} text
 */
function foldEol(text) {
  return text.replace(/\r\n/g, "\n");
}

/** @param {vscode.ExtensionContext} context */
function extensionVersion(context) {
  return context.extension && context.extension.packageJSON ? String(context.extension.packageJSON.version) : "?";
}

/**
 * Steering refresh and upgrade repair, one pass at activation. Only in trusted,
 * file-scheme folders where the steering is already installed and the setting
 * is not "never"; a folder that chose "Never for this workspace" is skipped.
 * This never installs anything. Returns the folders written to.
 *
 * Two things can be wrong with a workspace's steering, and both are decided
 * against the template, never against what happens to be on disk:
 *
 * 1. A file names an engine path. Files written by 1.8.0 embed the
 *    extension directory of the version that wrote them, so every upgrade
 *    left the terminal fallback pointing at the previous version's engine.
 *    VS Code keeps a superseded extension folder on disk (listed in
 *    ~/.vscode/extensions/.obsolete) until the next full restart, so the path
 *    normally stays LIVE for days, and an agent following it runs the old
 *    engine: on 17 October 2026 (QA of 1.8.12) the playground's steering,
 *    written by 1.8.1, ran the 1.8.1 engine (engine 1.1.1) while 1.8.12
 *    (engine 1.1.9) was the running extension, and three activations had
 *    logged no repair because the path passed `fs.access`. 1.8.4 wrote the
 *    path to `si-a11y.enginePath` in .vscode/settings.json instead, which
 *    teams commit. Any embedded engine path, live or not, means the whole
 *    steering is rewritten from the current template, and the legacy settings
 *    key is removed; neither writes a path anywhere.
 *
 * 2. A managed block differs from what the current template renders.
 *    Until 1.8.14 case 1 was the ONLY rewrite at activation, so a workspace
 *    whose files were path-free, which is every workspace written since 1.8.4
 *    and the playground since J10's repair, kept the template text it was
 *    first given, forever: the paragraph 1.8.14 added to the template reached
 *    new installs only. Each managed block (between the si-a11y markers; the
 *    whole instructions file, since all of it is ours, see renderInstructionsFile)
 *    is compared with the current rendering and, where it differs, rewritten
 *    in place through mergeBlock, so everything outside the markers stays byte
 *    for byte. The comparison is by content, not by a version marker in the
 *    file: the files are committed and carry no version (CLAUDE.md, the fifth
 *    invariant), and an exact comparison also catches a template edit that
 *    forgot to bump a marker. A folder in case 1 is not reported under case 2
 *    as well, since the rewrite already brought every file to the template.
 *
 * In "prompt" mode the refresh does not prompt: these are the extension's own
 * managed files and the user consented when they were installed (or ran the
 * install command); the prompt is for writing into a workspace for the first
 * time, which this never does.
 * @param {vscode.ExtensionContext} context
 * @param {readonly vscode.WorkspaceFolder[] | undefined} folders
 * @returns {Promise<vscode.WorkspaceFolder[]>}
 */
async function refreshSteering(context, folders) {
  if (autoInstallMode() === "never") return [];
  if (!workspaceTrusted()) return [];
  /** @type {vscode.WorkspaceFolder[]} */
  const written = [];
  /** @type {string | null} */
  let currentInstructions = null;
  for (const folder of folders || []) {
    if (folder.uri.scheme !== "file") continue;
    if (optedOut(context, folder)) continue;
    if (!(await uriExists(instructionsUri(folder)))) continue;
    if (currentInstructions === null) currentInstructions = await renderInstructionsFile(context);
    const currentBlock = compactCore();
    /**
     * @param {vscode.Uri} uri
     * @returns {Promise<string | null>}
     */
    const read = async (uri) => {
      if (!(await uriExists(uri))) return null;
      try {
        return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
      } catch {
        return null;
      }
    };
    /** @type {Set<string>} */
    const stale = new Set();
    /** @type {{ uri: vscode.Uri, rel: string, whole: boolean, want: string }[]} */
    const outdated = [];
    for (const uri of expectedSteeringUris(context, folder)) {
      const text = await read(uri);
      if (text === null) continue;
      // The one path that is never stale is the engine this activation runs:
      // a team that wrote it into AGENTS.md outside the managed block would
      // otherwise be "repaired" on every activation and never settle.
      for (const p of await stalePathsIn(text)) if (!samePath(p, enginePaths(context).cli)) stale.add(p);
      const whole = uri.toString() === instructionsUri(folder).toString();
      const have = whole ? text : managedBlockOf(text);
      const want = whole ? currentInstructions : currentBlock;
      if (have !== null && foldEol(have) !== foldEol(want)) {
        outdated.push({ uri, rel: path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep).join("/"), whole, want });
      }
    }
    const settings = await read(vscode.Uri.joinPath(folder.uri, ".vscode", "settings.json"));
    const legacyKey = settings !== null && findTopLevelKey(settings, LEGACY_ENGINE_PATH_SETTING) !== null;
    if (stale.size === 0 && outdated.length === 0 && !legacyKey) continue;

    /** @type {string[]} */
    const repaired = [];
    if (stale.size > 0) {
      try {
        await writeInstructions(context, folder);
        repaired.push(`steering files rewritten from the current template (they named an engine path from an earlier version: ${[...stale].join(", ")})`);
      } catch (e) {
        logToFile(`[steering] could not repair the stale engine path in ${folder.uri.fsPath}: ${messageOf(e)}`);
      }
    } else if (outdated.length > 0) {
      try {
        for (const { uri, whole, want } of outdated) {
          if (whole) await vscode.workspace.fs.writeFile(uri, Buffer.from(want, "utf8"));
          else await writeMerged(uri, want);
        }
        repaired.push(
          `steering refreshed from the ${extensionVersion(context)} template in ${outdated.map((o) => o.rel).join(", ")} (managed blocks only; text outside the si-a11y markers is untouched)`,
        );
      } catch (e) {
        logToFile(`[steering] could not refresh the steering in ${folder.uri.fsPath}: ${messageOf(e)}`);
      }
    }
    if (legacyKey) {
      try {
        if (await removeWorkspaceSetting(folder, LEGACY_ENGINE_PATH_SETTING)) {
          repaired.push(`${LEGACY_ENGINE_PATH_SETTING} removed from .vscode/settings.json (a machine path in a committed file)`);
        }
      } catch (e) {
        logToFile(`[steering] could not remove ${LEGACY_ENGINE_PATH_SETTING} from ${folder.uri.fsPath}/.vscode/settings.json: ${messageOf(e)}`);
      }
    }
    if (repaired.length === 0) continue;
    written.push(folder);
    output.appendLine(`si-a11y: in "${folder.name}": ${repaired.join("; ")}. No workspace file carries the engine path; this machine's is above (Engine CLI on this machine).`);
    logToFile(`[steering] ${folder.uri.fsPath} → ${repaired.join("; ")}`);
  }
  return written;
}

// Drop the enforcement config so failures on enforced criteria BLOCK (the CLI
// exits 1 for pre-commit/CI, diagnostics show "failed (BLOCKING)"). Never
// overwrites: a repository that already tuned its own config keeps it.
/**
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 */
async function writeEnforcement(context, folder) {
  if (!workspaceTrusted()) return false;
  const target = vscode.Uri.joinPath(folder.uri, ".a11y-local.json");
  if (await uriExists(target)) return false;
  const source = path.join(context.extensionPath, "copilot", "a11y-local.block.json");
  await vscode.workspace.fs.writeFile(target, Buffer.from(await fs.readFile(source, "utf8"), "utf8"));
  return true;
}

// Manual command — the user asked, so it works where the automatic path does
// not: a workspace without package.json, one that chose "Never for this
// workspace", a file the user deleted earlier. It clears those decisions.
/** @param {vscode.ExtensionContext} context */
async function installCopilotInstructions(context) {
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  if (!folder) {
    vscode.window.showInformationMessage("si-a11y: open a workspace folder first.");
    return;
  }
  if (!workspaceTrusted()) {
    vscode.window.showInformationMessage(
      "si-a11y: this workspace is in Restricted Mode, so no files are written into it. Trust the folder (Manage Workspace Trust) and run this command again.",
    );
    return;
  }
  const files = await filesInstallWrites(context, folder);
  if (await uriExists(instructionsUri(folder))) {
    const pick = await vscode.window.showWarningMessage(
      `si-a11y: ${INSTRUCTIONS_REL} already exists in this workspace. Reinstalling writes: ${files.join("; ")}.`,
      { modal: true },
      "Overwrite",
    );
    if (pick !== "Overwrite") return;
  }
  await stateSet(context, neverKey(folder), undefined);
  await stateSet(context, declinedKey(folder), undefined);
  for (const uri of steeringUris(folder)) {
    await stateSet(context, userDeletedKey(uri), undefined);
    await stateSet(context, healedKey(uri), undefined);
  }
  await stateSet(context, acceptedKey(folder), true);
  await writeInstructions(context, folder, { force: true });
  let enforcement = "";
  if (config().get("autoInstallEnforcement", false) && (await writeEnforcement(context, folder))) enforcement = " and .a11y-local.json (block mode)";
  logToFile(`[steering] installed by command in ${folder.uri.fsPath}`);
  vscode.window.showInformationMessage(
    `si-a11y: accessibility instructions installed — ${INSTRUCTIONS_REL}, AGENTS.md, .github/copilot-instructions.md${enforcement}. Commit them so the whole team gets the same guidance on every model; none of them carries a machine path.`,
  );
}

// Auto-install: make steering hands-off. Modes (si-a11y.autoInstallInstructions):
//   "prompt" (default) — ask once per workspace, naming every file, with
//                        "Always (all workspaces)" and "Never for this workspace"
//   "always"           — write silently into every project workspace that lacks the files
//   "never"            — do nothing
// Enforcement (.a11y-local.json, all 55 criteria) rides along when
// si-a11y.autoInstallEnforcement is true. Nothing of the user's is ever
// overwritten; the extension's own managed blocks are kept current by
// refreshSteering, which runs after this.
// Skipped, in any mode: a folder that chose "Never for this workspace", and a
// folder without a package.json (the manual command still installs there).
/**
 * @param {vscode.ExtensionContext} context
 * @param {readonly vscode.WorkspaceFolder[] | undefined} folders
 */
async function autoInstall(context, folders) {
  const mode = autoInstallMode();
  if (mode === "never") return;

  if (!workspaceTrusted()) {
    // Restricted Mode: say so once in the log and wait. onDidGrantWorkspaceTrust
    // calls back in here, so the prompt is deferred, not lost — and the
    // "declined" answer is never recorded for a question that was never asked.
    const names = (folders || []).map((f) => f.name).join(", ") || "(none)";
    output.appendLine(
      `si-a11y: workspace in Restricted Mode — checks run, but the accessibility steering files are not written until the folder is trusted (${names}).`,
    );
    logToFile(`[steering] deferred until workspace trust: ${names}`);
    return;
  }

  for (const folder of folders || []) {
    if (folder.uri.scheme !== "file") continue;
    if (optedOut(context, folder)) {
      logToFile(`[steering] skipped ${folder.uri.fsPath}: "Never for this workspace" was chosen`);
      continue;
    }
    if (await steeringComplete(context, folder)) continue;
    if (!(await looksLikeProject(folder))) {
      output.appendLine(
        `si-a11y: "${folder.name}" has no package.json, so the accessibility steering files were not installed automatically. Run "si-a11y: Install Copilot accessibility instructions in this workspace" to install them anyway.`,
      );
      logToFile(`[steering] skipped ${folder.uri.fsPath}: no package.json (the install command still works there)`);
      continue;
    }

    const files = await filesInstallWrites(context, folder);
    let install = mode === "always";
    if (!install) {
      if (stateGet(context, declinedKey(folder))) continue;
      const pick = await vscode.window.showInformationMessage(
        `si-a11y: steer AI coding agents to generate accessible code in "${folder.name}"? This writes: ${files.join("; ")}.`,
        "Install",
        "Always (all workspaces)",
        "Not now",
        "Never for this workspace",
      );
      if (pick === "Always (all workspaces)") {
        await config().update("autoInstallInstructions", "always", vscode.ConfigurationTarget.Global);
        install = true;
      } else if (pick === "Install") {
        install = true;
      } else if (pick === "Never for this workspace") {
        await stateSet(context, neverKey(folder), true);
        logToFile(`[steering] "Never for this workspace" chosen for ${folder.uri.fsPath}`);
        continue;
      } else {
        await stateSet(context, declinedKey(folder), true);
        continue;
      }
    }

    await stateSet(context, acceptedKey(folder), true);
    await writeInstructions(context, folder);
    let msg = `si-a11y: accessibility steering active in "${folder.name}". Written: ${files.join("; ")}.`;
    if (config().get("autoInstallEnforcement", false)) {
      if (!(await writeEnforcement(context, folder))) msg += " (.a11y-local.json already existed and was kept.)";
    }
    output.appendLine(msg);
    logToFile(`[steering] installed in ${folder.uri.fsPath}`);
    if (mode !== "always") vscode.window.showInformationMessage(msg + " Commit the file(s) so the whole team gets them.");
  }
}

/**
 * The workspace folder whose tree contains `uri`, or undefined.
 * @param {vscode.Uri} uri
 */
function folderContaining(uri) {
  const p = path.normalize(uri.fsPath);
  for (const folder of vscode.workspace.workspaceFolders || []) {
    if (folder.uri.scheme !== "file") continue;
    const root = path.normalize(folder.uri.fsPath);
    if (samePath(p, root) || p.toLowerCase().startsWith((root + path.sep).toLowerCase())) return folder;
  }
  return undefined;
}

// Self-healing steering. Scaffolders routinely empty the target directory
// (Vite's create tool offers "remove existing files and continue", and a
// coding agent accepts it), which deletes the instructions file mid-session —
// after which the whole generation runs unsteered. Watch for the deletion and
// reinstall immediately, with two limits found in real use. The watcher
// recreated files a user had deliberately moved out of the playground, within
// minutes, with no prompt. So: healing happens only in a workspace where the
// user chose Install (or the manual command) or runs "always" mode, never in
// one that chose "Never for this workspace"; a file is healed ONCE — a file
// deleted again after being restored is the user's decision, recorded, and
// never recreated until the install command is run on purpose; and the
// restore notice offers "Don't restore again", which opts the workspace out.
// The tail of the heal chain, so a caller (the tests) can wait for every
// queued heal to finish instead of sleeping for a guessed interval: the healing
// test slept 80 ms and failed once on a slow CI runner where the chain of
// awaited file operations took longer.
let healChainTail = Promise.resolve();

// Everything activate() starts and does not await (the steering install and
// refresh, the superseded-folder scan, the engine-identity record) is tracked
// here, so a test can wait for activation to have finished instead of sleeping
// a guessed 80 ms: with three copies of the suite running at once that guess
// failed in four test files, on this branch and on the base alike, and a
// single run failed while VS Code was being reloaded beside it. The healing
// chain above was given the same treatment earlier, for the same reason.
/** @type {Promise<void>} */
let activationTail = Promise.resolve();
/**
 * @template T
 * @param {Promise<T>} work
 * @returns {Promise<T>} the same promise, so a caller can still chain on it
 */
function trackActivation(work) {
  const settled = work.then(() => undefined, () => undefined);
  activationTail = Promise.all([activationTail, settled]).then(() => undefined);
  return work;
}

/** @param {vscode.ExtensionContext} context */
function watchInstructions(context) {
  const watcher = vscode.workspace.createFileSystemWatcher("**/{.github/**,AGENTS.md}");
  /** @type {Promise<void>} */
  let chain = Promise.resolve();
  /** @param {vscode.Uri} deletedUri */
  const heal = (deletedUri) => {
    chain = chain
      .then(() => healAfterDeletion(context, deletedUri))
      .catch((/** @type {unknown} */ e) => {
        // A heal that throws must say so: an empty catch here hid an ENOENT for
        // a whole test run while the Problems panel and the log stayed clean.
        const stack = e instanceof Error && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e);
        logToFile(`[steering] heal after deletion of ${deletedUri.fsPath} failed: ${stack}`);
      });
    healChainTail = chain;
    return chain;
  };
  watcher.onDidDelete(heal);
  context.subscriptions.push(watcher);
  return heal;
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {vscode.Uri} deletedUri
 */
async function healAfterDeletion(context, deletedUri) {
  const mode = autoInstallMode();
  if (mode === "never") return;
  if (!workspaceTrusted()) return; // nothing is written into a Restricted Mode folder
  const folder = folderContaining(deletedUri);
  if (!folder) return;
  if (optedOut(context, folder)) return;
  const authorised = mode === "always" || stateGet(context, acceptedKey(folder));
  if (!authorised) return;

  // Any deletion under the folder is the trigger; what matters is which
  // steering files are missing now (a deleted .github takes two of them along,
  // and the rewrite below restores every missing one, so every missing one is
  // the one being healed).
  /** @type {vscode.Uri[]} */
  const gone = [];
  for (const uri of steeringUris(folder)) if (!(await uriExists(uri))) gone.push(uri);
  if (gone.length === 0) return;

  /** @type {vscode.Uri[]} */
  const restore = [];
  for (const uri of gone) {
    if (stateGet(context, userDeletedKey(uri))) continue; // already the user's decision
    if (stateGet(context, healedKey(uri))) {
      // Restored once already and deleted again: that is a person, not a scaffolder.
      await stateSet(context, userDeletedKey(uri), true);
      const rel = path.relative(folder.uri.fsPath, uri.fsPath);
      output.appendLine(
        `si-a11y: ${rel} in "${folder.name}" was deleted again after being restored — taking that as your decision; it will not be recreated. Run "si-a11y: Install Copilot accessibility instructions in this workspace" to bring it back.`,
      );
      logToFile(`[steering] ${uri.fsPath} deleted again after a restore → not recreated (user decision recorded)`);
      continue;
    }
    restore.push(uri);
  }
  if (restore.length === 0) return;

  await writeInstructions(context, folder);
  for (const uri of restore) await stateSet(context, healedKey(uri), true);
  if (config().get("autoInstallEnforcement", false)) await writeEnforcement(context, folder);
  const names = restore.map((u) => path.relative(folder.uri.fsPath, u.fsPath)).join(", ");
  output.appendLine(
    `si-a11y: steering file(s) were deleted in "${folder.name}" (a scaffolder emptying the directory, most likely) — restored ${names}. Deleting a restored file again stops it being recreated.`,
  );
  logToFile(`[steering] healed after deletion in ${folder.uri.fsPath}: ${names}`);
  const pick = await vscode.window.showWarningMessage(
    `si-a11y: the Copilot accessibility instructions (${names}) were deleted in "${folder.name}" and have been restored. If an agent is mid-generation, its current turn may be unsteered — ask it to verify with si-a11y.`,
    "Don't restore again",
  );
  if (pick === "Don't restore again") {
    await stateSet(context, neverKey(folder), true);
    logToFile(`[steering] "Don't restore again" chosen for ${folder.uri.fsPath} → workspace opted out of auto-install and healing`);
  }
}

// Every markup file this session has checked or has open — part of the set a
// support-file change re-checks. Diagnostics keys survive the file being closed.
function knownMarkupUris() {
  /** @type {Map<string, vscode.Uri>} */
  const uris = new Map();
  for (const d of vscode.workspace.textDocuments) {
    if (d.uri.scheme === "file" && CHECKABLE.test(d.fileName)) uris.set(d.uri.toString(), d.uri);
  }
  diagnostics.forEach((uri) => {
    if (uri.scheme === "file" && CHECKABLE.test(uri.fsPath)) uris.set(uri.toString(), uri);
  });
  return [...uris.values()];
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {vscode.Uri} uri
 */
async function checkUri(context, uri) {
  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    await checkDocument(context, doc);
  } catch {
    diagnostics.delete(uri); // deleted or unreadable — stale findings must not linger
  }
}

// ── Which markup references a stylesheet ──────────────────────────────────
//
// Pure functions over text, so they can be tested without VS Code. They return
// absolute paths the file names; a path that does not exist is harmless (it
// matches nothing). They err towards more candidates: a false positive costs
// one extra check, a false negative is a silent miss.

const LINK_TAG = /<link\b[^>]*>/gi;
/** @param {string} name */
const ATTR = (name) => new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i");
const SCRIPT_TAG = /<script\b[^>]*>/gi;
const IMPORT_SPEC = /\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_SPEC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const REQUIRE_SPEC = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)/g;
const STYLE_SRC = /<style\b[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]/gi;
const SCRIPT_SRC = /<script\b[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]/gi;

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string | undefined}
 */
function attr(tag, name) {
  const m = tag.match(ATTR(name));
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : undefined;
}

/** @param {string} spec */
function isRemoteRef(spec) {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(spec) || /^(data|blob|javascript):/i.test(spec);
}

/**
 * Resolve one specifier from a file to the candidate absolute paths it may name.
 * @param {string} spec
 * @param {string} fromFile
 * @param {string | undefined} rootDir
 * @returns {string[]}
 */
function resolveSpecifier(spec, fromFile, rootDir) {
  let clean = spec.trim().replace(/[?#].*$/, "");
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // leave as written
  }
  if (clean === "" || isRemoteRef(clean)) return [];
  const web = clean.replace(/\\/g, "/");
  const fromDir = path.dirname(fromFile);
  if (web.startsWith("/")) return rootDir ? [path.join(rootDir, ...web.split("/").filter(Boolean))] : [];
  // Bundler aliases (@/ and ~/) conventionally point at src/ or the root; try both.
  if (/^[@~]\//.test(web)) {
    const rest = web.slice(2).split("/");
    return rootDir ? [path.join(rootDir, "src", ...rest), path.join(rootDir, ...rest)] : [];
  }
  // A bare package specifier ("bootstrap/dist/bootstrap.css") lives in
  // node_modules, which is never a workspace save — skip it.
  if (!web.startsWith(".") && !path.isAbsolute(web) && /\.(jsx|tsx|vue|svelte)$/i.test(fromFile)) return [];
  if (path.isAbsolute(web)) return [web];
  return [path.resolve(fromDir, ...web.split("/"))];
}

/**
 * Absolute paths of the files a markup file references, stylesheets and scripts alike.
 * In HTML: the href of a stylesheet link (rel may list several tokens) and the src of
 * a script. In a component: static and dynamic import specifiers, require() calls,
 * the src of a style block, and the CSS at-import rules inside one.
 * A specifier written without an extension (`./tokens`) is returned as written;
 * referencesFile() matches it against the changed file with its extension
 * removed, or as its `index` file. Packages resolve to nothing.
 *
 * (Prose, not markup: tsc read a style tag written in angle brackets in this comment
 * as JSX and the CSS at-import keyword as the JSDoc import tag, so the examples are
 * described in words. The engine's src/related.js has the same note.)
 * @param {string} text      the markup file's contents
 * @param {string} filePath  its absolute path (hrefs resolve relative to it)
 * @param {string} [rootDir] workspace folder, for root-relative hrefs and aliases
 * @returns {string[]}
 */
function fileReferences(text, filePath, rootDir) {
  /** @type {Set<string>} */
  const out = new Set();
  /** @param {string} spec */
  const add = (spec) => {
    for (const p of resolveSpecifier(spec, filePath, rootDir)) out.add(path.normalize(p));
  };
  if (/\.html?$/i.test(filePath)) {
    for (const tag of text.match(LINK_TAG) || []) {
      const rel = (attr(tag, "rel") || "").toLowerCase().split(/\s+/);
      const href = attr(tag, "href");
      if (rel.includes("stylesheet") && href) add(href);
    }
    for (const tag of text.match(SCRIPT_TAG) || []) {
      const src = attr(tag, "src");
      if (src) add(src);
    }
    return [...out];
  }
  /** @type {RegExpExecArray | null} */
  let m;
  for (const re of [IMPORT_SPEC, DYNAMIC_IMPORT_SPEC, REQUIRE_SPEC, STYLE_SRC, SCRIPT_SRC, CSS_IMPORT]) {
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) add(m[1]);
  }
  return [...out];
}

/**
 * @param {string} a
 * @param {string} b
 */
function samePath(a, b) {
  const na = path.normalize(a);
  const nb = path.normalize(b);
  // Case-insensitive filesystems are the default on macOS and Windows.
  return process.platform === "linux" ? na === nb : na.toLowerCase() === nb.toLowerCase();
}

/**
 * True when the markup in `text` (at `filePath`) references `changedPath`.
 * @param {string} text
 * @param {string} filePath
 * @param {string} changedPath
 * @param {string} [rootDir]
 */
function referencesFile(text, filePath, changedPath, rootDir) {
  const target = path.resolve(changedPath);
  const ext = path.extname(target);
  const bare = ext === "" ? target : target.slice(0, -ext.length);
  const asIndex = /[\\/]index$/i.test(bare) ? bare.replace(/[\\/]index$/i, "") : null;
  return fileReferences(text, filePath, rootDir).some((p) => {
    if (samePath(p, target)) return true;
    if (path.extname(p) !== "") return false; // an extension was written and it is not this one
    return samePath(p, bare) || (asIndex !== null && samePath(p, asIndex));
  });
}

/**
 * @param {vscode.Uri} uri
 * @returns {string | undefined}
 */
function rootDirFor(uri) {
  const folder =
    typeof vscode.workspace.getWorkspaceFolder === "function" ? vscode.workspace.getWorkspaceFolder(uri) : undefined;
  if (folder) return folder.uri.fsPath;
  const first = (vscode.workspace.workspaceFolders || [])[0];
  return first ? first.uri.fsPath : undefined;
}

/**
 * Workspace markup files whose text references the changed support file.
 * @param {string} changedPath
 * @returns {Promise<{ uris: vscode.Uri[], candidates: number, capped: boolean }>}
 */
async function markupReferencing(changedPath) {
  if (!SUPPORT.test(changedPath)) return { uris: [], candidates: 0, capped: false };
  const candidates = await vscode.workspace.findFiles(MARKUP_GLOB, EXCLUDE_GLOB, MAX_REFERENCE_CANDIDATES);
  /** @type {vscode.Uri[]} */
  const uris = [];
  for (const uri of candidates) {
    if (uri.scheme !== "file" || IGNORED_PATH.test(uri.fsPath)) continue;
    /** @type {string} */
    let text;
    try {
      text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    } catch {
      continue;
    }
    if (referencesFile(text, uri.fsPath, changedPath, rootDirFor(uri))) uris.push(uri);
  }
  return { uris, candidates: candidates.length, capped: candidates.length >= MAX_REFERENCE_CANDIDATES };
}

/**
 * A support file changed: re-check the markup that depends on it.
 *
 * For a stylesheet:
 *   linked     every workspace markup file that references the changed stylesheet
 *   known      every markup file open or already carrying diagnostics
 *   workspace  when neither finds anything, a bounded scan (50 files)
 * For a script or data file: ONLY the markup that imports it. Nothing imports
 * it, nothing is re-checked — and the log says so.
 *
 * The linked set is the fix for a real miss: styles.css was saved, the log said
 * "re-checking 1 known markup file(s)", and that file was test.html — while
 * index.html, the page that links styles.css and had zero findings, was never
 * re-checked. "Known" is what the session happened to touch; "linked" is what
 * the change actually affects. The script rule is the fix for the opposite
 * miss: every .ts, .js and .json save re-checked the whole known set.
 *
 * @typedef {{ uri: vscode.Uri, why: "imports" | "linked" | "known" | "workspace" }} Chosen  why a file is re-checked
 * @param {vscode.ExtensionContext} context
 * @param {string} changedPath
 * @returns {Promise<Chosen[]>}
 */
async function recheckMarkupFor(context, changedPath) {
  /** @type {Map<string, Chosen>} */
  const chosen = new Map(); // uri string -> { uri, why }
  const linked = await markupReferencing(changedPath);
  if (!STYLESHEET.test(changedPath)) {
    for (const uri of linked.uris) chosen.set(uri.toString(), { uri, why: "imports" });
    let how = `${linked.uris.length} import ${path.basename(changedPath)} (a script or data file re-checks only the markup that imports it)`;
    if (linked.capped) how += `; reference scan capped at ${MAX_REFERENCE_CANDIDATES} files`;
    logToFile(`[check] ${changedPath} changed → re-checking ${chosen.size} markup file(s): ${how}`);
    runFanout(context, changedPath, chosen);
    return [...chosen.values()];
  }
  for (const uri of linked.uris) chosen.set(uri.toString(), { uri, why: "linked" });
  let known = 0;
  for (const uri of knownMarkupUris()) {
    if (chosen.has(uri.toString())) continue;
    chosen.set(uri.toString(), { uri, why: "known" });
    known++;
  }

  let how = `${linked.uris.length} linked (reference ${path.basename(changedPath)}), ${known} known (open or with findings)`;
  if (linked.capped) how += `; reference scan capped at ${MAX_REFERENCE_CANDIDATES} files`;
  if (chosen.size === 0) {
    // A fresh window has no open markup and no diagnostics yet, and nothing
    // links the file by name (a Tailwind source, a .ts token file) — the very
    // state an agent editing only theme.css leaves you in. Scan the workspace:
    // "re-checking 0 file(s)" after a colour change is a silent miss.
    const scan = await vscode.workspace.findFiles(MARKUP_GLOB, EXCLUDE_GLOB, 50);
    for (const uri of scan) chosen.set(uri.toString(), { uri, why: "workspace" });
    how = `${scan.length} workspace (nothing references ${path.basename(changedPath)} and no markup is open or has findings)`;
  }
  logToFile(`[check] ${changedPath} changed → re-checking ${chosen.size} markup file(s): ${how}`);
  runFanout(context, changedPath, chosen);
  return [...chosen.values()];
}

// At most FANOUT_CONCURRENCY engine processes at once, and the whole batch
// has FANOUT_TIMEOUT_MS: a file whose turn comes after that is dropped and
// logged, never left in a queue that outlives the save that caused it.
/**
 * @param {vscode.ExtensionContext} context
 * @param {string} changedPath
 * @param {Map<string, Chosen>} chosen
 */
function runFanout(context, changedPath, chosen) {
  const deadline = Date.now() + FANOUT_TIMEOUT_MS;
  for (const { uri } of chosen.values()) {
    fanout(() => {
      if (Date.now() > deadline) {
        logToFile(`[check] ${uri.fsPath} → not re-checked: the ${Math.round(FANOUT_TIMEOUT_MS / 1000)} s budget for ${path.basename(changedPath)} was spent before its turn`);
        return undefined;
      }
      return checkUri(context, uri);
    });
  }
}

// Debounced per changed file: an agent writing theme.css five times in a
// second (or a formatter saving right after the editor) re-checks once.
/** @type {Map<string, NodeJS.Timeout>} */
const recheckPending = new Map();
/**
 * @param {vscode.ExtensionContext} context
 * @param {string} changedPath
 */
function recheckKnownMarkup(context, changedPath) {
  clearTimeout(recheckPending.get(changedPath));
  recheckPending.set(
    changedPath,
    setTimeout(() => {
      recheckPending.delete(changedPath);
      recheckMarkupFor(context, changedPath);
    }, RECHECK_DEBOUNCE_MS),
  );
}

// Markup can change without an editor save at all — an agent's terminal command,
// a git checkout, a scaffolder. Watch the disk, debounced per file so a scaffold
// writing hundreds of files does not stampede the engine.
/** @param {vscode.ExtensionContext} context */
function watchMarkupOnDisk(context) {
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{html,htm,jsx,tsx,vue,svelte}");
  /** @type {Map<string, NodeJS.Timeout>} */
  const pending = new Map();
  /** @param {vscode.Uri} uri */
  const queue = (uri) => {
    if (uri.scheme !== "file" || IGNORED_PATH.test(uri.fsPath)) return;
    const key = uri.toString();
    clearTimeout(pending.get(key));
    pending.set(
      key,
      setTimeout(() => {
        pending.delete(key);
        // An editor save writes the disk too — the save handler already checked it.
        if (Date.now() - (lastChecked.get(uri.fsPath) ?? 0) < 2000) return;
        logToFile(`[check] ${uri.fsPath} changed on disk → checking`);
        checkUri(context, uri);
      }, 400),
    );
  };
  watcher.onDidChange(queue);
  watcher.onDidCreate(queue);
  watcher.onDidDelete((uri) => diagnostics.delete(uri));
  context.subscriptions.push(watcher, { dispose: () => pending.forEach(clearTimeout) });
  context.subscriptions.push({ dispose: () => recheckPending.forEach(clearTimeout) });
}

/** @param {vscode.ExtensionContext} context */
async function showCoverage(context) {
  const { stdout, stderr } = await runCli(context, ["coverage"]);
  output.appendLine("si-a11y coverage — what this engine can and cannot check");
  output.appendLine(stdout.trim() || stderr.trim() || "(no output)");
  output.appendLine("");
  output.show(true);
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  diagnostics = vscode.languages.createDiagnosticCollection("si-a11y");
  output = vscode.window.createOutputChannel("si-a11y");
  context.subscriptions.push(diagnostics, output);

  logFile = path.join(context.globalStorageUri.fsPath, "si-a11y.log");
  const version = extensionVersion(context);
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath).join(", ") || "(none)";
  logToFile(`[activate] si-a11y ${version} — workspace: ${folders}`);
  output.appendLine(`Activity log (local only): ${logFile}`);
  // The engine's location on THIS machine, said once here and kept in
  // workspaceState — never in a workspace file (see LEGACY_ENGINE_PATH_SETTING).
  // The generated instructions send an agent without MCP tools to this line.
  const { cli } = enginePaths(context);
  output.appendLine(`Engine CLI on this machine: ${cli}`);
  stateSet(context, ENGINE_PATH_STATE_KEY, cli);
  loadRelatedRules(context);

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!config().get("runOnSave", true)) return;
      // Any front-end support file changes the verdicts of the markup that uses
      // it — a token lightened from #1d4ed8 to #3b82f6 broke 1.4.3 on every
      // primary button while no markup file changed. Re-check what depends on it.
      if (SUPPORT.test(document.fileName)) {
        const never = neverTriggerReason(document.fileName, rootDirFor(document.uri));
        if (never !== null) {
          logToFile(`[check] ${document.fileName} saved → nothing re-checked: ${never}`);
          return;
        }
        recheckKnownMarkup(context, document.fileName);
        return;
      }
      checkDocument(context, document);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => diagnostics.delete(document.uri)),
    vscode.commands.registerCommand("si-a11y.checkFile", () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showInformationMessage("si-a11y: no active editor.");
        return;
      }
      if (!CHECKABLE.test(editor.document.fileName)) {
        vscode.window.showInformationMessage("si-a11y checks .html, .htm, .jsx, .tsx, .vue and .svelte files.");
        return;
      }
      checkDocument(context, editor.document);
    }),
    vscode.commands.registerCommand("si-a11y.coverage", () => showCoverage(context)),
    vscode.commands.registerCommand("si-a11y.installCopilotInstructions", () => installCopilotInstructions(context)),
    vscode.commands.registerCommand("si-a11y.showLog", async () => {
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(logFile));
        await vscode.window.showTextDocument(doc, { preview: false });
      } catch {
        vscode.window.showInformationMessage(`si-a11y: no activity logged yet (${logFile}).`);
      }
    }),
  );

  registerMcpProvider(context);
  trackActivation(reportSupersededFolders(context).catch((e) => logToFile(`[superseded] scan failed: ${messageOf(e)}`)));

  logToFile(`[activate] workspace trust: ${workspaceTrusted() ? "trusted" : "restricted mode — no workspace writes until trusted"}`);
  trackActivation(autoInstall(context, vscode.workspace.workspaceFolders).then(() => refreshSteering(context, vscode.workspace.workspaceFolders)));
  watchInstructions(context);
  watchMarkupOnDisk(context);
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders((e) => autoInstall(context, e.added)),
  );
  // Trust granted mid-session (the user clicks "Trust" in the banner): run the
  // deferred steering prompt now, for every folder, instead of waiting for the
  // next window reload.
  if (typeof vscode.workspace.onDidGrantWorkspaceTrust === "function") {
    context.subscriptions.push(
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        logToFile("[activate] workspace trust granted — running the deferred steering install");
        trackActivation(autoInstall(context, vscode.workspace.workspaceFolders).then(() => refreshSteering(context, vscode.workspace.workspaceFolders)));
      }),
    );
  }
}

function deactivate() {}

// A seam for the regression harness. Nothing in VS Code reads this.
module.exports = {
  activate,
  deactivate,
  __test: {
    writeInstructions,
    refreshSteering,
    // The J10 name: the path repair and the J12 refresh are one pass.
    healStalePaths: refreshSteering,
    healAfterDeletion,
    /** Resolves once every heal queued so far has finished. */
    pendingHeals: () => healChainTail.then(() => logTail),
    /** Resolves once everything activate() (or a trust grant) started has finished, heals included, and the log has been flushed. */
    pendingActivation: () => activationTail.then(() => healChainTail).then(() => logTail),
    filesInstallWrites,
    installCopilotInstructions,
    keys: { acceptedKey, declinedKey, neverKey, healedKey, userDeletedKey },
    stalePathsIn,
    upsertJsonKey,
    findTopLevelKey,
    removeJsonKey,
    ENGINE_PATH_STATE_KEY,
    MCP_ENGINE_STATE_KEY,
    SUPERSEDED_NOTICE_STATE_KEY,
    FORMER_PUBLISHER_NOTICE_STATE_KEY,
    supersededFolders,
    reportSupersededFolders,
    enginePaths,
    bundledEngineVersion,
    mergeBlock,
    compactCore,
    parseReport,
    formatReport,
    toDiagnostics,
    checkDocument,
    runCli,
    limiter,
    FANOUT_CONCURRENCY,
    FANOUT_TIMEOUT_MS,
    CHECK_TIMEOUT_MS,
    autoInstall,
    workspaceTrusted,
    stateGet,
    fileReferences,
    referencesFile,
    recheckMarkupFor,
    neverTriggerReason,
    loadRelatedRules,
  },
};
