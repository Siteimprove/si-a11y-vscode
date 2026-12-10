// Where a finding's squiggle lands, and how our fenced block is merged.
//
// What this pins: locateRange for `p.price` used text.indexOf("price"), so a
// `<style>.price{…}</style>` rule or a heading that said "price" won and the
// failing <p> sat unmarked; mergeBlock appended a second block whenever only
// one of the two markers survived a manual edit, and did it again on every
// write.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { loadExtension, Uri } = require("./vscode-stub.js");

const { toDiagnostics, mergeBlock, compactCore } = loadExtension({}).extension.__test;

function doc(html) {
  return { uri: Uri.file("/ws/page.html"), fileName: "/ws/page.html", getText: () => html, positionAt: (i) => ({ line: 0, character: i }) };
}
function reportFor(selector) {
  return {
    schemaVersion: "1.0",
    summary: { assessedFiles: 1, skippedFiles: 0, failed: 1, needsReview: 0, errors: 0, blocking: 0, mode: "advisory", enforced: [] },
    warnings: [],
    files: [{ file: "/ws/page.html", summary: { failed: 1, needsReview: 0, criteriaAssessed: 1, criteriaInScope: 55, blocking: 0 }, warnings: [], findings: [
      { status: "failed", criterion: "1.4.3", level: "AA", selector, problem: "low contrast", fix: { hint: null } },
    ] }],
  };
}
const rangeOf = (html, selector) => {
  const [d] = toDiagnostics(doc(html), reportFor(selector));
  return [d.range.start.character, d.range.end.character];
};

test("tag.class lands on the element's class token, not on a <style> rule or a heading that mentions the class", () => {
  const html = `<!doctype html><html><head><style>.price { color: #999 } p.price { margin: 0 }</style></head><body><h1>price list</h1><div class="price">not a p</div><p class="card price">$9</p></body></html>`;
  const [start, end] = rangeOf(html, "html > body > p.price");
  assert.equal(html.slice(start, end), "price");
  assert.equal(html.lastIndexOf('<p class="card price">') + '<p class="card '.length, start, "inside the <p>'s class attribute, after the other token");
});

test("tag.class: JSX className in braces, a case-insensitive tag name, and a multi-class step", () => {
  const tsx = `const price = "price";\nexport const C = () => <section><P className={"price"}>a</P><p className="x">b</p></section>;`;
  const [s1, e1] = rangeOf(tsx, "section > p.price");
  assert.equal(tsx.slice(s1, e1), "price");
  assert.ok(s1 > tsx.indexOf("<P className"), "the JSX element, not the const on line 1");

  const html = `<ul><li class="item">one</li><li class="item sale">two</li></ul>`;
  const [s2] = rangeOf(html, "ul > li.item.sale");
  assert.equal(s2, html.indexOf('<li class="item sale">') + '<li class="'.length, "the first element carrying BOTH classes");
});

test("tag.class falls back to the first start tag of that name, and to the file start when there is none", () => {
  const html = `<style>.hero{}</style><p>plain</p><p class="other">x</p>`;
  const [start, end] = rangeOf(html, "body > p.hero");
  assert.equal(html.slice(start, end), "<p", "no <p> has class hero: the first <p> start tag, not the stylesheet");
  assert.deepEqual(rangeOf(html, "body > img.hero"), [0, 0]);
});

const BEGIN = "<!-- si-a11y:begin — managed by the Siteimprove Accessibility extension -->";
const END = "<!-- si-a11y:end -->";
const count = (text, marker) => text.split(marker).length - 1;
const block = compactCore();

test("mergeBlock replaces between two markers and leaves the text around them alone", () => {
  const existing = `# Project\n\nabove\n\n${BEGIN}\nold content\n${END}\n\nbelow\n`;
  const merged = mergeBlock(existing, block);
  assert.equal(merged, `# Project\n\nabove\n\n${block}\n\nbelow\n`);
  assert.equal(mergeBlock(merged, block), merged, "idempotent");
});

test("mergeBlock with only the BEGIN marker: one block, running from the marker, no second copy", () => {
  const existing = `# Project\n\nabove\n\n${BEGIN}\n\n## Accessibility (si-a11y) — non-negotiable\n\nhalf-deleted old content, END marker gone\n`;
  const merged = mergeBlock(existing, block);
  assert.equal(count(merged, BEGIN), 1);
  assert.equal(count(merged, END), 1);
  assert.equal(merged, `# Project\n\nabove\n\n${block}\n`);
  assert.equal(mergeBlock(merged, block), merged, "idempotent");
  assert.ok(!merged.includes("half-deleted"), "what followed our BEGIN was ours");
});

test("mergeBlock with only the END marker: replaces from our heading (or the marker) and keeps the text after it", () => {
  const withHeading = `# Project\n\nabove\n\n## Accessibility (si-a11y) — non-negotiable\n\nold rules without a begin marker\n${END}\n\nbelow\n`;
  let merged = mergeBlock(withHeading, block);
  assert.equal(merged, `# Project\n\nabove\n\n${block}\n\nbelow\n`);
  assert.equal(mergeBlock(merged, block), merged, "idempotent");

  const markerOnly = `# Project\n\ntheir text\n${END}\nafter\n`;
  merged = mergeBlock(markerOnly, block);
  assert.equal(merged, `# Project\n\ntheir text\n\n${block}\nafter\n`);
  assert.equal(count(merged, END), 1);
  assert.equal(mergeBlock(merged, block), merged, "idempotent");
});

test("mergeBlock: a stray END above the BEGIN is removed, and an empty or marker-less file gets exactly one block", () => {
  const stray = `${END}\nintro\n\n${BEGIN}\nold\n`;
  const merged = mergeBlock(stray, block);
  assert.equal(merged, `intro\n\n${block}\n`);
  assert.equal(mergeBlock(merged, block), merged);

  assert.equal(mergeBlock("# Notes\n", block), `# Notes\n\n${block}\n`);
  assert.equal(mergeBlock("", block), `${block}\n`);
});
