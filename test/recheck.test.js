// After a stylesheet save, which markup gets re-checked.
//
// The miss this pins: styles.css saved, the log said "re-checking 1 known
// markup file(s)", that file was test.html — and index.html, the page that
// links styles.css and had zero findings, was never re-checked. The known set
// is what the session happened to touch; the linked set is what the change
// actually affects. Both are re-checked now, and the log says which was which.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadExtension, removeWorkspace, Uri } = require("./vscode-stub.js");

const { fileReferences, referencesFile } = loadExtension({}).extension.__test;

const WS = path.resolve("/ws");
const P = (...p) => path.normalize(path.join(WS, ...p));

test("HTML: <link rel=stylesheet href> and <script src> resolve relative to the page; other rels, remote and data hrefs do not count", () => {
  const html = [
    `<link rel="stylesheet" href="styles.css">`,
    `<link rel='stylesheet' href='../shared/base.css?v=3#x'>`,
    `<link href="/css/app.css" rel="preload stylesheet">`, // rel lists several tokens
    `<link rel="preload" as="style" href="not-this.css">`,
    `<link rel="stylesheet" href="https://cdn.example.com/x.css">`,
    `<link rel="stylesheet" href="//cdn.example.com/y.css">`,
    `<link rel="stylesheet" href="data:text/css,.a{}">`,
    `<link rel="icon" href="favicon.css">`,
    `<LINK REL="STYLESHEET" HREF="upper.css">`,
    `<script src="../js/app.js" defer></script>`,
    `<script src="https://cdn.example.com/lib.js"></script>`,
  ].join("\n");
  const refs = fileReferences(html, P("pages", "index.html"), WS);
  assert.deepEqual(refs.sort(), [
    P("css", "app.css"), // root-relative: against the workspace folder
    P("js", "app.js"),
    P("pages", "styles.css"),
    P("pages", "upper.css"),
    P("shared", "base.css"),
  ].sort());
});

test("components: import/require of any file, <style src>, @import — not packages", () => {
  const tsx = [
    `import React from "react";`,
    `import "./Button.css";`,
    `import styles from "../theme/tokens.scss?inline";`,
    `import "bootstrap/dist/css/bootstrap.css";`, // node_modules — never a workspace save
    `import { helper } from "./helper.ts";`, // a script: re-checked only when it is the saved file
    `import tokens from "../theme/tokens";`, // no extension written: matched against the saved file's
    `const legacy = require("./legacy.less");`,
    `import x from '@/styles/alias.css';`,
  ].join("\n");
  const refs = fileReferences(tsx, P("src", "ui", "Button.tsx"), WS);
  assert.deepEqual(refs.sort(), [
    P("src", "styles", "alias.css"), // @/ alias: root/src as well as root
    P("styles", "alias.css"),
    P("src", "theme", "tokens"),
    P("src", "theme", "tokens.scss"),
    P("src", "ui", "Button.css"),
    P("src", "ui", "helper.ts"),
    P("src", "ui", "legacy.less"),
  ].sort());

  const vue = `<template><div/></template>\n<style src="./Card.css"></style>\n<style lang="scss">@import url("./local.css"); @import '../g.scss';</style>`;
  assert.deepEqual(fileReferences(vue, P("src", "components", "Card.vue"), WS).sort(), [
    P("src", "components", "Card.css"),
    P("src", "components", "local.css"),
    P("src", "g.scss"),
  ].sort());

  const svelte = `<script>import "./App.css";</script><main/>`;
  assert.deepEqual(fileReferences(svelte, P("src", "App.svelte"), WS), [P("src", "App.css")]);
});

test("referencesFile answers for one changed path, and a page that does not link it is not matched", () => {
  const index = `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body></body></html>`;
  const other = `<!doctype html><html><head><title>t</title></head><body><p>No stylesheet.</p></body></html>`;
  assert.equal(referencesFile(index, P("index.html"), P("styles.css"), WS), true);
  assert.equal(referencesFile(other, P("test.html"), P("styles.css"), WS), false);
  assert.equal(referencesFile(index, P("index.html"), P("other.css"), WS), false);
  // Without a root, a root-relative href cannot be resolved — and is not guessed.
  assert.equal(referencesFile(`<link rel="stylesheet" href="/styles.css">`, P("index.html"), P("styles.css"), undefined), false);
  // An import written without an extension matches the saved file whatever its extension, or its index file.
  const tsx = `import tokens from "../theme/tokens";\nimport ui from "./components";`;
  assert.equal(referencesFile(tsx, P("src", "ui", "Card.tsx"), P("src", "theme", "tokens.ts"), WS), true);
  assert.equal(referencesFile(tsx, P("src", "ui", "Card.tsx"), P("src", "ui", "components", "index.ts"), WS), true);
  assert.equal(referencesFile(tsx, P("src", "ui", "Card.tsx"), P("src", "theme", "other.ts"), WS), false);
});

test("a stylesheet save re-checks the markup that links it, plus the known set, and logs why", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "si-a11y-recheck-")));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const page = (head) => `<!doctype html><html lang="en"><head><title>t</title>${head}</head><body><main><h1>x</h1></main></body></html>`;
  write("styles.css", ".x{color:#9ca3af;background:#fff}");
  write("index.html", page(`<link rel="stylesheet" href="styles.css">`)); // links it, zero findings before
  write("test.html", page("")); // open in the editor, links nothing
  write("about.html", page(`<link rel="stylesheet" href="other.css">`)); // links a different sheet
  write("src/Card.tsx", `import "../styles.css";\nexport const Card = () => <div className="x">hi</div>;`);

  const { vscode, extension, context } = loadExtension({ workspaceRoot: dir, storageRoot: path.join(dir, ".storage") });
  vscode.__state.settings["si-a11y.autoInstallInstructions"] = "never";
  vscode.__state.findFilesResult = ["index.html", "test.html", "about.html", "src/Card.tsx"].map((r) => Uri.file(path.join(dir, r)));
  vscode.__state.textDocuments = [{ uri: Uri.file(path.join(dir, "test.html")), fileName: path.join(dir, "test.html") }];
  extension.activate(context);

  const chosen = await extension.__test.recheckMarkupFor(context, path.join(dir, "styles.css"));
  const why = Object.fromEntries(chosen.map((c) => [path.relative(dir, c.uri.fsPath), c.why]));
  assert.deepEqual(why, {
    "index.html": "linked",
    "src/Card.tsx": "linked",
    "test.html": "known",
  }, "index.html and Card.tsx because they reference styles.css, test.html because it is open; about.html not at all");
  assert.equal(vscode.__state.findFilesCalls.length, 1, "no workspace fallback scan when references were found");

  await new Promise((r) => setTimeout(r, 100));
  const log = fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8");
  assert.match(log, /styles\.css changed → re-checking 3 markup file\(s\): 2 linked \(reference styles\.css\), 1 known/, log);

  // Nothing links it and nothing is known: the bounded workspace scan is the fallback, and says so.
  vscode.__state.textDocuments = [];
  vscode.__state.findFilesCalls.length = 0;
  const fallback = await extension.__test.recheckMarkupFor(context, path.join(dir, "tokens.css"));
  assert.ok(fallback.length > 0 && fallback.every((c) => c.why === "workspace"));
  assert.equal(vscode.__state.findFilesCalls.length, 2, "reference scan, then the fallback scan");
  assert.equal(vscode.__state.findFilesCalls[1].max, 50, "the fallback scan stays bounded");
  await new Promise((r) => setTimeout(r, 100));
  assert.match(fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8"), /tokens\.css changed → re-checking \d+ markup file\(s\): \d+ workspace \(nothing references tokens\.css/);

  // A script or data file re-checks ONLY the markup that imports it: tokens.ts
  // is imported by Card.tsx and by nothing else, so neither the open test.html
  // nor the workspace fallback comes into it.
  write("theme/tokens.ts", "export const ink = '#000';");
  fs.writeFileSync(path.join(dir, "src", "Card.tsx"), `import "../styles.css";\nimport { ink } from "../theme/tokens";\nexport const Card = () => <div className="x">hi</div>;`);
  vscode.__state.textDocuments = [{ uri: Uri.file(path.join(dir, "test.html")), fileName: path.join(dir, "test.html") }];
  vscode.__state.findFilesCalls.length = 0;
  const script = await extension.__test.recheckMarkupFor(context, path.join(dir, "theme", "tokens.ts"));
  assert.deepEqual(Object.fromEntries(script.map((c) => [path.relative(dir, c.uri.fsPath), c.why])), { "src/Card.tsx": "imports" });
  assert.equal(vscode.__state.findFilesCalls.length, 1, "no known set, no workspace fallback for a script");
  await new Promise((r) => setTimeout(r, 100));
  assert.match(fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8"), /tokens\.ts changed → re-checking 1 markup file\(s\): 1 import tokens\.ts \(a script or data file re-checks only the markup that imports it\)/);

  // A data file nobody imports re-checks nothing, and the log says so.
  write("theme/copy.json", "{}");
  vscode.__state.findFilesCalls.length = 0;
  const none = await extension.__test.recheckMarkupFor(context, path.join(dir, "theme", "copy.json"));
  assert.deepEqual(none, []);
  await new Promise((r) => setTimeout(r, 100));
  assert.match(fs.readFileSync(path.join(dir, ".storage", "si-a11y.log"), "utf8"), /copy\.json changed → re-checking 0 markup file\(s\): 0 import copy\.json/);

  // Let the spawned engine runs finish before the directory goes away.
  await new Promise((r) => setTimeout(r, 2500));
  await removeWorkspace(dir);
});
