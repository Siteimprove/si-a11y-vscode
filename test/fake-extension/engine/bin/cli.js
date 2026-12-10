#!/usr/bin/env node
// A stand-in engine CLI for the run-queue tests. It takes the same arguments
// as the real one (`check --json <file>`) and reads its instructions from the
// file it is asked to check:
//   delay:<ms>   wait that long before printing the report
//   tag:<word>   put the word in the finding, so a test can tell which run's
//                result reached the Problems panel
//   hang         never exit (a hung engine)
// With SI_A11Y_FAKE_PIDDIR set it records its pid there, so a test can prove
// the extension killed it. With SI_A11Y_FAKE_ENVDIR set it records its SI_A11Y_*
// environment and its arguments there as <pid>.json, so a test can prove what
// the extension handed the engine (the usage-statistics provenance).
"use strict";
const fs = require("fs");
const path = require("path");

if (process.env.SI_A11Y_FAKE_ENVDIR) {
  fs.mkdirSync(process.env.SI_A11Y_FAKE_ENVDIR, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("SI_A11Y_")));
  fs.writeFileSync(path.join(process.env.SI_A11Y_FAKE_ENVDIR, `${process.pid}.json`), JSON.stringify({ env, args: process.argv.slice(2) }));
}

const file = process.argv[process.argv.length - 1];
const text = fs.readFileSync(file, "utf8");
const delay = Number((text.match(/delay:(\d+)/) || [])[1] || 0);
const tag = (text.match(/tag:([\w-]+)/) || [])[1] || "untagged";

if (process.env.SI_A11Y_FAKE_PIDDIR) {
  fs.mkdirSync(process.env.SI_A11Y_FAKE_PIDDIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.SI_A11Y_FAKE_PIDDIR, `${process.pid}`), tag);
}

if (/\bhang\b/.test(text)) {
  setInterval(() => {}, 1000);
} else {
  setTimeout(() => {
    const entry = {
      file,
      schemaVersion: "1.0",
      summary: { failed: 1, needsReview: 0, criteriaAssessed: 20, criteriaInScope: 55, blocking: 0 },
      warnings: [],
      findings: [
        { status: "failed", criterion: "1.1.1", level: "A", selector: "html > body > img", problem: `fake finding ${tag}`, fix: { hint: null } },
      ],
      notes: [],
    };
    process.stdout.write(JSON.stringify({
      schemaVersion: "1.0",
      summary: { assessedFiles: 1, skippedFiles: 0, failed: 1, needsReview: 0, errors: 0, blocking: 0, mode: "advisory", enforced: [] },
      warnings: [],
      files: [entry],
    }));
  }, delay);
}
