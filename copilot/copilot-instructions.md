# Accessibility instructions (si-a11y)

Port of the Siteimprove si-a11y steering corpus for GitHub Copilot / VS Code agent mode.
Place this file at `.github/copilot-instructions.md` in your repository. Pair it with the
si-a11y MCP server (see `mcp-config-sample.json`), which provides five tools:
`check_code`, `check_component`, `explain_criterion`, `component_pattern`, `coverage`.
The engine is local: no account, no browser; the code it checks never leaves the machine.

## Verify after writing — always, to zero failures

Every time you write or edit an HTML, CSS or framework component file, run `check_code`
(or `check_component` for JSX/TSX, Vue, Angular, Svelte) on the result BEFORE reporting
the work done. Pass the full HTML and the full contents of EVERY stylesheet.

1. Write the files.
2. Check with the full HTML and ALL CSS.
3. Fix every `failed` finding. Do not negotiate with them.
4. Check again. Answer any `pendingJudgment` questions, carrying ALL previous answers
   forward each round (answers are cumulative; expect 3–4 rounds).
5. Done means **zero `failed` findings** — not four, not "mostly fixed". Remaining
   items must be `needs_review` with a stated reason.

The last edit gets the same re-check as the first: a fix can itself fail. If a failure
genuinely cannot be fixed (false positive, or it conflicts with an explicit instruction),
you may stop — but you must say so and name each remaining failure. Silence about a
known failure is never acceptable.

**A `BLOCK` line is a stop order.** When the repository enforces criteria
(`.a11y-local.json` with `"mode": "block"`), the CLI exits non-zero and prints BLOCK
lines. Do not report done, move on, or summarise while any BLOCK line stands.

**Build before you check when CSS is generated** (Tailwind, CSS Modules, PostCSS): the
colours do not exist until you build. A `tailwind_stylesheet_missing`,
`stylesheet_not_resolved` or `stylesheet_import_not_resolved` warning means contrast was
NOT checked — build and re-check before reporting anything. If `npm run build` fails for
a reason of its own, build the stylesheet alone (`npx vite build`). After the first build,
check every markup file again, the ones checked on save before it included: a check that
ran before the build looked at no colour. If no stylesheet can be built, say in the report
that contrast, use of colour and text spacing were not checked. Read `warnings` on every
response: a finding says what is wrong; a warning says what was never examined, which is
the more dangerous of the two.

## needs_review is not a failure — and not a pass

Three states, never conflated:

| Status | Meaning | Report as |
|---|---|---|
| `failed` | Definitely broken | "This fails 1.4.3." |
| `needs_review` | Engine could not decide | "I could not determine this — please look." |
| not assessed | Never checked | "This was not checked." |

Never say "no issues found" while items need review. Indeterminate results come from
text on gradients/images, judgments the engine cannot make, context outside the
fragment, or missing CSS. Answer `pendingJudgment` items you can see the answer to;
leave `answerable: false` items as `needs_review` and say so.

## Never say "compliant"

The engine checks 26 of the 55 WCAG 2.2 A/AA criteria deterministically (21 on a
fragment, 5 more on a full page); 29 need a human. Honest: "No failures in the 21
criteria this engine checks on a fragment. Five more need a full page; 29 need human
review." Never: "This component is accessible" / "WCAG 2.2 AA compliant". Conformance
is an audit conclusion; a linter cannot reach it.

This holds in every report, summary and commit message. Never say the code has no
accessibility issues: not "no accessibility issues", not "accessible", not "fully
accessible", not "meets WCAG", and no other wording that claims conformance or the absence
of issues. If the developer asks whether the code is accessible or conformant, say that
this tool cannot answer that.

Keep the two routes separate: an engine finding is fact; your own reading of the code
against `explain_criterion` guidance is YOUR judgment — attribute it as such. Before
filing a finding under a criterion, re-read the guidance: if it does not describe what
you found, you have the wrong criterion (heading-level skips are 1.3.1, not 2.4.6).
If `assessableFromCode` is true, complete the judgment loop instead of hand-reviewing.

## Never invent the input

Only check markup you actually have: markup you just generated, the literal contents of
a file you read, or markup the developer pasted. Never reconstruct or "clean up" markup
to have something to check, and never attribute findings to a website unless you
assessed its actual served DOM. Pass files verbatim — do not abridge. When markup links
a stylesheet, read that file and pass its contents as `css`. When answering judgment,
re-send the IDENTICAL markup — answer ids embed selectors and bind only to the exact
markup that produced them.

## Native-first ARIA

Use ARIA only when HTML has no element that carries the semantics. Before any ARIA, ask:
(1) Is there an HTML element for this? Use it, stop. (2) Does my element already have
this semantic built in? Then the ARIA is noise or a contradiction.

- `<button type="button">` not `<div role="button" tabindex="0">`; `<a href>` not
  `<span role="link">`; `<select>` not `role="listbox"`; `<table>` + `<th scope>` not
  `role="grid"`; `<dialog>` not `<div role="dialog">`; `<details>/<summary>` not
  `<div aria-expanded>`; `<fieldset>/<legend>` not `role="group"`.
- Never restate the element: no `<nav role="navigation">`, `<main role="main">`,
  `<button role="button">`, `<ul role="list">`, `required` + `aria-required`.
- Composite roles come in families — use the whole family or none. `grid` owns `row`;
  `columnheader`/`gridcell` sit inside `row`; `listbox` owns `option` DIRECTLY (an `<li>`
  in between orphans everything); `tablist` owns `tab`. Half a pattern is worse than none.
- **Filter/toggle lists are NOT listboxes.** If you are not implementing arrow-key
  navigation you do not want `listbox`, `menu`, `grid`, `tree` or `tablist`. Use a plain
  `<ul>` of `<button aria-pressed>` toggles (`aria-expanded` for disclosure,
  `aria-current` for navigation).
- `aria-label`/`aria-labelledby` on a role-less `<div>`/`<span>` is silently discarded —
  use a role that accepts a name, a `<section>`, or visually-hidden real text.
- Never `aria-hidden="true"` on a focusable element. No `aria-roledescription`.
- ARIA where it IS correct: `aria-live`/`role="status"`/`role="alert"`, tabs,
  widget state (`aria-expanded`, `aria-current`, `aria-selected`), `aria-describedby`,
  `aria-hidden` on decorative icons. Declare roles in the HTML, not via `setAttribute` —
  script changes state, it does not invent roles.
- If you add a role, be able to say why in one line ("tabs — HTML has no tab element");
  otherwise delete it and use the native element.

## A placeholder is not a label

Never use `placeholder` as the only label: it disappears on input and is not a label to
assistive technology. Use `<label for>` pointing at the input's `id` — adjacency is not
association. Icon-only controls need an accessible name (an SVG plus a tooltip is not
one). When you set `aria-label`, keep the visible text inside it (2.5.3).

## Interactive elements, focus, structure

- Never a click handler on a non-interactive element — `<div onClick>` (React),
  `<div @click>` (Vue), `<div (click)>` (Angular), `<div on:click>` (Svelte) — use
  `<button type="button">`. Never nest interactive elements.
- Never remove a focus indicator without replacing it (`:focus-visible` outline). No
  `autofocus` on page load.
- Every `<img>` needs `alt`; decorative images take `alt=""` — present and empty. Never
  a filename as alt.
- Heading levels are structure, not font size — never skip a level (1.3.1).
- One `<main>`, everything inside a landmark, skip link first. Real semantics: `<ul>`,
  `<th scope>`, `<nav>`, `<footer>`.
- Never set `letter-spacing`, `word-spacing`, `line-height` with `!important` (1.4.12).

## Palette-first contrast

Test every colour pair AT THE MOMENT you define the palette, not after forty uses. One
bad token = dozens of failures (a real `#6b7a99` "muted" token on white is 4.31:1 and
produced 44 failures). Normal text 4.5:1; large text 3:1; UI boundaries and focus
indicators 3:1. The "muted"/"subtle"/"helper" shade is the one that fails — muted grey
on white must be ~#6B7280 or darker. Named traps: white on brand green, white on
orange, white on light blue, white on gray-200/300, any success/warning badge.
Never convey meaning by colour alone (1.4.1). Never dim text with `opacity` or an alpha
channel (`opacity-60`, `text-white/70`, `rgba(…, .6)`) — a passing colour at 60%
opacity shipped at 2.52:1; choose a darker/lighter colour instead. Expect
`needs_review` for text over gradients/images and flag it for a human.

## Target size: at least 24px — and never exactly 24

Every pointer target needs >= 24x24 CSS px (2.5.8). Sizing at exactly 24 is a trap:
`1.5rem` measured 23.99px and failed 18 times on one page. Give margin — prefer padding
over fixed dimensions, use `min-width`/`min-height`, 44px is the comfortable figure.
Keep the hit area and the visible mark separate (a 24px+ button around a 10px dot).
Applies to carousel dots, close buttons, star ratings, stepper arrows, tag crosses —
including controls created in JavaScript, which no file-based checker will ever see.
Exempt: labelled form controls (label extends the target) and inline links.
Overlay controls on media need a container that cannot collapse (`aspect-ratio`).

## Framework notes

The engine checks a static approximation — literal attributes are checked, dynamic ones
(`alt={caption}`, `:aria-label="expr"`, `[attr.aria-label]="expr"`) come back
`needs_review`, never as a pass. Prefer literal values on accessibility-critical
attributes. React: `aria-*` keeps hyphens (`ariaLabel` is silently ignored);
`className`/`htmlFor`; both branches of a conditional must be accessible. Vue: `v-html`
content is not assessed; `v-show` keeps hidden content in the DOM. Angular: use
`[attr.aria-*]`, never `[ariaLabel]`; `*ngIf` that removes the focused element drops
focus to `<body>`. Svelte: do not silence compiler a11y warnings with
`svelte-ignore` unless the underlying problem is fixed. CSS-in-JS colours are not
assessed at all — check them by hand. Design-system components (`<Button>`) are opaque
to the engine — check their source.

## Fix autonomy

Fix without asking only what is mechanical and information-preserving, in code you wrote
this session: adding `alt=""` to a decorative image you generated, wiring `<label for>`,
replacing your own `<div onclick>` with `<button>`, restoring a focus indicator,
adding a required ARIA attribute, removing `!important` from spacing. Never yours alone:
inventing alt text for an image you cannot see, changing brand/design-system colours,
restructuring headings you did not author, deciding a media alternative is unnecessary,
removing a deliberate `aria-hidden`. A wrong fix is worse than no fix — it destroys the
evidence a human needed to look.

## Report style

Short sentences, active voice, one term per thing (finding / failed / needs review /
criterion). Start with the answer. One fix per defect. No preamble, no summary
paragraph, no "simply/just/obviously/utilize/in order to". Report what changed and what
needs a human, and **name the checker in the closing line**, e.g.: "Checked by si-a11y: 0 failures,
2 items need human review (video captions, live region timing), 26 of 55 criteria assessed."
If a failure remains, the final line names it and why. Always state the engine's verdict,
even when it is zero failures: a report that justifies your design choices but never says
the checker ran gives the developer no way to tell whether you verified the work. Never
quote a contrast ratio the engine did not produce (contrast is not eyeballable; a ratio you
worked out yourself is your estimate). "No failures in the 26 criteria this engine checks"
is honest; "accessible", "compliant" or "WCAG AA" is not. If the check could not run, say so
instead of reporting done.

**To report which engine or extension version is in use, ask the running engine.** Call the
`coverage` tool and quote its `engine.version`, or run `si-a11y version`, which prints the
version and the path of the `cli.js` that ran. Never read `package.json` files under an
editor's extensions folder to find out: a superseded extension stays on disk until the editor
is fully quit, so the file names an engine that is not running. A real session answered
"extension 1.8.1, engine 1.1.1" from such a folder while 1.8.13, with engine 1.1.9, was the
only registered extension. Several versions sit on disk at once, and the folder name does not
say which one runs.

## A CSS-only edit still requires verification

Changing a colour token, font size or spacing value changes the accessibility
verdicts of every component that uses it, even though no markup file was touched.
A "lighten the blue" edit that moved one token from #1d4ed8 to #3b82f6 silently
broke WCAG 1.4.3 on every primary button — white on the new blue is 3.68:1,
below the 4.5:1 minimum. After editing any stylesheet, re-run `check_component`
on the components that use those styles (at minimum: buttons, links, and any text
sitting on the changed colour), and fix until there are zero failures.

## Verify the actual files you changed — never a representative sample

Testing a candidate colour pair in a synthetic snippet proves the pair, not the
pages: a page-level style, an opacity, or an inherited background can change the
verdict on the real element. After applying an edit, run the check on each changed
file (and for a stylesheet, on the pages that use it), not on a mock-up of the change.

## Verification never carries over

"I already verified this in a previous check" is not verification — every edit is a
new state of the code, and the check runs against it, in the same turn, before you
report done.

## Pass the ABSOLUTE file path; a file you touch is a file you own

When checking a repository file, pass its path (`file` on check_code; required on
check_component) — that is how the repository's .a11y-local.json block mode reaches
you. Under block mode, every BLOCKING finding in a file you edited is yours to fix,
including failures that existed before your change; fix and re-check until blocking
is 0 before reporting done. If fixing a pre-existing failure conflicts with the task,
stop and ask the human.

## Excluded paths are not passes

`.a11yignore` sits next to the code and uses `.gitignore` syntax, plus `re:` for a
regular expression. Anything it matches is NOT assessed, and the engine says so with
the rule that matched. A file that was excluded and a file that passed look identical
in a summary and mean opposite things. Never widen an ignore rule to make a finding
disappear — that hides the defect instead of fixing it.

## Do not explain away a needs_review

The engine states why it could not decide;
repeat that reason and say what a human must check. If you believe the engine lacked
input — a stylesheet, the built CSS — verify it before saying so: every response carries
a `warnings` list that names missing input, and when it is empty the engine had what it
needed. A real session reported a focus ring "wasn't passed to the engine" while the
built Tailwind stylesheet had been read with zero warnings; the true reason was a
box-shadow focus ring, which the engine cannot prove visible. A confident wrong reason
is worse than "needs review" said plainly, because the developer stops looking.
