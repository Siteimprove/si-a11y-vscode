// The manifest facts VS Code decides activation by. Found the hard way: without
// `capabilities.untrustedWorkspaces` the extension was installed, listed by
// `code --list-extensions`, survived two reloads and never activated in a
// Restricted Mode folder — not one line in the extension host log until the
// folder was trusted, after which it came up within a second. VS Code treats a
// missing declaration as "unsupported" and disables the extension silently.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

test("the extension declares limited support for untrusted workspaces", () => {
  const cap = pkg.capabilities && pkg.capabilities.untrustedWorkspaces;
  assert.ok(cap, "capabilities.untrustedWorkspaces is missing — VS Code will disable the extension in Restricted Mode");
  assert.equal(cap.supported, "limited", "checks must run in Restricted Mode; only workspace writes wait for trust");
  assert.ok(typeof cap.description === "string" && cap.description.length > 40, "the description tells the user what is limited");
  assert.match(cap.description, /trust/i);
  // nodePath names an executable. A workspace must not be able to point it at
  // its own script before the user has trusted that workspace.
  assert.ok(Array.isArray(cap.restrictedConfigurations), "restrictedConfigurations must list the executable-path setting");
  assert.ok(cap.restrictedConfigurations.includes("si-a11y.nodePath"));
  assert.ok(pkg.contributes.configuration.properties["si-a11y.nodePath"], "the restricted setting exists");
});

test("activation does not depend on a trusted workspace", () => {
  // onStartupFinished is what let the trusted-folder activation happen at all;
  // keep it, alongside the language events.
  assert.ok(pkg.activationEvents.includes("onStartupFinished"));
});

test("the test harness is not packaged into the VSIX", () => {
  const ignore = fs.readFileSync(path.join(root, ".vscodeignore"), "utf8");
  assert.match(ignore, /^test\/\*\*$/m, ".vscodeignore must exclude test/**");
});

test("the type gate is strict and checks the bundled engine's declarations too (strict true, skipLibCheck false)", () => {
  // J3: `skipLibCheck: true` silenced errors inside the engine's own six .d.ts files,
  // so a broken type there degraded to `any` with `npm run typecheck` still printing
  // 0. The engine's tsconfig turned the option off in stage G1 (its declarations
  // import no JavaScript since then); this one follows, and the CI gate test
  // (test/e2e/ci-gates.test.mjs) reads both files for the same two facts.
  const tsconfig = JSON.parse(fs.readFileSync(path.join(root, "tsconfig.json"), "utf8"));
  assert.equal(tsconfig.compilerOptions.strict, true, "the extension is checked under strict");
  assert.equal(tsconfig.compilerOptions.skipLibCheck, false, "the declaration files the extension reads are checked, not skipped");
  assert.equal(pkg.scripts.typecheck, "tsc -p tsconfig.json", "the typecheck script runs tsc over this tsconfig");
});
