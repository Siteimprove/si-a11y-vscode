# Siteimprove Accessibility (si-a11y) for VS Code

Local WCAG 2.2 A/AA accessibility checks for `.html`, `.htm`, `.jsx`, `.tsx`, `.vue` and
`.svelte` files. The `@siteimprove/si-a11y` engine is bundled inside the extension and
runs entirely on your machine: **no account, no browser; the code being checked never leaves
the machine.** See the [Privacy Policy](#privacy-policy).

Authors: Shahab Mohsen and Joshua Miller, Siteimprove. License: MIT ([LICENSE](LICENSE)); the licences of the packages built into the engine are in [engine/THIRD-PARTY-NOTICES.md](engine/THIRD-PARTY-NOTICES.md). Repository:
<https://github.com/Siteimprove/si-a11y-vscode>.

The extension helps you create more accessible code. It is an aid, not an audit: it does not
find or fix every accessibility issue, it checks <!-- si-a11y:coverage:figure:begin -->26 of 55<!-- si-a11y:coverage:figure:end --> WCAG 2.2 A/AA criteria, and a
result with no failures is not a statement of WCAG conformance.

## What it does not do

This extension is an aid, not an audit. It does not find or fix every accessibility issue, it
does not make a site or application accessible on its own, and a result with no failures is not
a statement that the code conforms to WCAG or to any law or standard. No warranty for compliance
is provided expressly or implied. The engine checks statically, without a browser; the criteria
it cannot check, and anything that depends on how the page renders or behaves, need a person and
testing with assistive technology. Every report says so.

It checks one file at a time. A component is assessed without the page around it, so a colour
that reaches it from a parent component is not seen: a light card placed inside a dark section
can render light text on a white background and still be reported clean, and text meant for a
dark section can be reported as low contrast when its component is checked alone. Check the
file that composes the page as well, and look at the rendered page.

This is the VS Code equivalent of the si-a11y Kiro power (MCP server + steering + on-save
hook):

| Kiro power part | VS Code equivalent |
|---|---|
| On-save hook → CLI | On-save diagnostics in the Problems panel + `si-a11y` output channel |
| MCP server (5 tools) | **Auto-registered with Copilot agent mode on install** (VS Code >= 1.101); manual fallback: `copilot/mcp-config-sample.json` → `.vscode/mcp.json` |
| Steering corpus (8 files) | **Auto-installed** into every workspace as `.github/instructions/si-a11y-accessibility.instructions.md` (see `si-a11y.autoInstallInstructions`); manual command remains |

Everything ships in the one VSIX — engine, diagnostics, MCP registration and steering.
With `"si-a11y.autoInstallInstructions": "always"` (and optionally
`"si-a11y.autoInstallEnforcement": true`) pushed via managed settings, a developer
installs the extension and never has to ask for accessibility: generation is steered,
findings surface on save, and enforced criteria block in pre-commit/CI.

## Features

- Checks on save (configurable) and via **si-a11y: Check current file**. Saving a stylesheet
  re-checks every workspace markup file that links or imports it (plus open files and files with
  findings; a bounded scan when nothing names it); saving a script or data file re-checks
  **only** the markup that imports it; lockfiles, `tsconfig*.json`, `*.config.*`, dotfiles and
  files under `.vscode`/`.github` never trigger.
- **si-a11y: Show WCAG coverage** prints exactly which criteria the engine can and
  cannot check. <!-- si-a11y:coverage:figure:begin -->26 of 55<!-- si-a11y:coverage:figure:end --> WCAG 2.2 A/AA criteria are assessed automatically; the rest
  need a human — the extension never claims conformance. The [Coverage](#coverage)
  section below is generated from the same manifest.
- Diagnostics: failed findings are Errors (BLOCK when the repository enforces),
  engine WARN lines (something was silently not checked) are Warnings.
- Respects `.a11y-local.json` resolved from the checked file's directory tree:
  `{"mode": "block", "enforce": ["1.1.1", "1.4.3"]}` makes enforced failures blocking
  (`levels` gives one criterion or rule `block`, `warn` or `off`), a blocking failure is a
  Problems entry marked `failed (BLOCKING)`, and the same CLI exits 1 for pre-commit hooks and
  CI. The Output channel prints the `BLOCK` marks and the summary's blocking count; it does not
  yet print the `ignored` lines, the ` — level: warn` marker or the mode line, which the CLI
  and the save hooks do. A developer overrides the committed mode on one machine with
  `SI_A11Y_MODE=advisory` or `SI_A11Y_MODE=block` only, and every result says so. The complete
  guide to turning block mode on, with every field, the migration path and the `.a11yignore`
  format, is in the sections below; every field of the file is described by
  `engine/config.schema.json` in the extension folder.
- Copilot agent mode gets the five engine tools (`check_code`, `check_component`,
  `explain_criterion`, `component_pattern`, `coverage`) automatically — the extension
  registers its bundled MCP server with VS Code on activation.
- **si-a11y: Install Copilot accessibility instructions in this workspace** writes the
  steering corpus port as a scoped instructions file Copilot loads for every file;
  commit it so the whole team's agents are steered toward more accessible markup.
- What an install writes, automatic or by command, and the prompt names all of it:
  `.github/instructions/si-a11y-accessibility.instructions.md`, a fenced block in
  `AGENTS.md` and `.github/copilot-instructions.md`, one key in
  `.vscode/settings.json` (`chat.useAgentsMdFile`), plus `.a11y-local.json` when
  `si-a11y.autoInstallEnforcement` is on. Existing keys and formatting in
  `settings.json` are kept. None of these files carries a machine-specific path: the
  terminal fallback in the instructions sends the agent to the **si-a11y** output
  channel, which prints the bundled engine's location on this machine at activation. The automatic install only
  considers a folder with a `package.json` a project; the prompt offers **Never for
  this workspace**, which also stops the self-healing watcher. The watcher restores a
  deleted steering file once; a file deleted again after being restored stays deleted
  until the install command is run on purpose.

## Coverage

<!-- si-a11y:coverage:begin -->
<!-- Generated from the engine's runtime rule metadata by `npm run coverage:readme` in packages/si-a11y (scripts/coverage-readme.mjs). Do not edit between the markers: `npm run coverage` and test/coverage.test.js fail when this text differs from the manifest. -->
The engine checks **26 of 55** WCAG 2.2 Level A and AA success criteria automatically: 21 on a code fragment and 5 more on a complete document. The other 29 need a person, and every report names them.

| Checked by | On | Criteria |
|---|---|---|
| alfa rules | a fragment | 1.1.1, 1.2.1, 1.2.2, 1.2.3, 1.2.5, 1.3.1, 1.3.4, 1.3.5, 1.4.1, 1.4.2, 1.4.3, 1.4.12, 2.1.1, 2.4.4, 2.4.7, 2.5.3, 3.1.2, 4.1.2 |
| the engine's own `si-*` checks | a fragment | 1.3.1, 2.1.1, 2.2.2, 2.5.8, 3.3.2 |
| alfa rules | a complete document only | 1.4.4, 2.2.1, 2.4.2, 3.1.1 |
| the engine's own `si-*` checks | a complete document only | 2.4.1 |

Needing a person (29): 1.2.4 Captions (Live), 1.3.2 Meaningful Sequence, 1.3.3 Sensory Characteristics, 1.4.5 Images of Text, 1.4.10 Reflow, 1.4.11 Non-text Contrast, 1.4.13 Content on Hover or Focus, 2.1.2 No Keyboard Trap, 2.1.4 Character Key Shortcuts, 2.3.1 Three Flashes or Below Threshold, 2.4.3 Focus Order, 2.4.5 Multiple Ways, 2.4.6 Headings and Labels, 2.4.11 Focus Not Obscured (Minimum), 2.5.1 Pointer Gestures, 2.5.2 Pointer Cancellation, 2.5.4 Motion Actuation, 2.5.7 Dragging Movements, 3.2.1 On Focus, 3.2.2 On Input, 3.2.3 Consistent Navigation, 3.2.4 Consistent Identification, 3.2.6 Consistent Help, 3.3.1 Error Identification, 3.3.3 Error Suggestion, 3.3.4 Error Prevention (Legal, Financial, Data), 3.3.7 Redundant Entry, 3.3.8 Accessible Authentication (Minimum), 4.1.3 Status Messages.

`si-a11y coverage` (or the `coverage` MCP tool) prints the same manifest with the rule ids behind each criterion and the 39 alfa rules that name no criterion and run for findings alone.
<!-- si-a11y:coverage:end -->

## Activity log (local proof)

Every activation, steering install, on-save check and — via a stdio pass-through in
front of the MCP server — every tool call Copilot makes is appended to a local log
file. Open it with **si-a11y: Show activity log**; the path is printed at the top of
the si-a11y output channel. The log never leaves the machine.

## Requirements

- VS Code >= 1.90
- Node.js >= 22 on your PATH (or set `si-a11y.nodePath`)

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `si-a11y.enable` | `true` | Enable checks |
| `si-a11y.runOnSave` | `true` | Check automatically on save |
| `si-a11y.nodePath` | `"node"` | Node executable used to run the bundled engine |
| `si-a11y.autoInstallInstructions` | `"prompt"` | Auto-install the steering files: `prompt` / `always` / `never` (project folders with a `package.json`; a workspace can opt out) |
| `si-a11y.autoInstallEnforcement` | `false` | Also drop `.a11y-local.json` (block mode, all 55 criteria) when auto-installing |

## Install

From the Extensions view, search for **Siteimprove Accessibility (si-a11y)** and install it.
Or download `si-a11y-<version>.vsix` from
<https://github.com/Siteimprove/si-a11y-vscode/releases>, then either
Extensions view → `…` → **Install from VSIX…**, or:

```
code --install-extension si-a11y-<version>.vsix
```

Verify: **Developer: Reload Window**, then save an HTML file containing `<img src="x.png">`
without `alt` — a 1.1.1 Error appears in Problems; **si-a11y: Show WCAG coverage** prints
<!-- si-a11y:coverage:onFragment:begin -->21<!-- si-a11y:coverage:onFragment:end --> of 55 criteria assessable on a fragment and <!-- si-a11y:coverage:onCompletePage:begin -->5<!-- si-a11y:coverage:onCompletePage:end --> more on a page.

**Installed from the command line into a running VS Code?** Run **Developer: Reload Window**
(or close and reopen the window) before testing. A `code --install-extension` into an
already-open window registers the extension (it appears in `code --list-extensions`) but
does not activate it until the extension host restarts; nothing is wrong, and nothing is
logged, until you reload.

### Restricted Mode (Workspace Trust)

The extension declares `capabilities.untrustedWorkspaces: limited`, so it activates in a
folder you have not trusted. In Restricted Mode:

- checks on save and on demand, Problems diagnostics and the MCP server all run as usual —
  they only read the file and run the bundled engine;
- nothing is written into the workspace. The Copilot instructions file, `AGENTS.md`,
  `.github/copilot-instructions.md`, `.vscode/settings.json` and `.a11y-local.json` wait until
  you trust the folder, at which point the install prompt (or the silent `always` install)
  runs without a reload. The activity log records the deferral;
- `si-a11y.nodePath` is read from your user settings only, never from the untrusted
  workspace's `.vscode/settings.json`.

Without this declaration VS Code disables an extension silently in Restricted Mode: it is
installed and listed, but never activates and writes no log line until the folder is trusted.

## Privacy Policy

Every check runs on your machine. Your code, file names and findings are never sent anywhere.
Siteimprove's privacy notice for its services is
[Privacy Notice: Siteimprove Services](https://www.siteimprove.com/privacy/privacy-policy/).

This release sends no usage statistics. The engine includes a usage-statistics feature that is
switched off in this build: it has no destination, so nothing is collected, queued or sent, and
it cannot be switched on from a setting, the environment or a configuration file. The engine's
own notice, [engine/PRIVACY.md](engine/PRIVACY.md), describes it in full.

What the extension runs on your machine: Node.js, to start the bundled engine and its MCP
server. The engine reads the markup and component files it is asked to check and the
stylesheets they link. It starts `git`, when installed, only to list changed and tracked files
when a check is asked for without a file name, with the repository's own helper programs
switched off. It downloads nothing, installs nothing and makes no network request.

## Support

Questions, problems and requests: e-mail [a11ysupport@siteimprove.com](mailto:a11ysupport@siteimprove.com),
or open an issue at
<https://github.com/Siteimprove/si-a11y-vscode/issues>. Privacy questions: [privacy@siteimprove.com](mailto:privacy@siteimprove.com).

## Excluding paths and suppressing criteria: `.a11yignore`

Put a `.a11yignore` beside your code to keep fixtures, snapshots, vendored markup or
scratch files out of the assessment, or to suppress one criterion's findings in every file
under a folder. Every entry needs a `# reason:` comment line directly above it; an entry
without one is reported as invalid, with its line number, and not applied. A path entry
uses `.gitignore` syntax (`!` puts a path back, `re:` takes a regular expression, and
nothing may follow the pattern on its line); a criterion entry is a WCAG 2.2 A/AA id or an
engine rule id, and it never blocks:

```
# reason: fixture pages reproduce the defects under test
*.fixture.html

# reason: the legacy palette fails contrast; the redesign is tracked in TICKET-123
1.4.3
```

`si-a11y init` writes a commented starter file. Every exclusion is reported with its rule,
its source and its reason, every suppression with its entry, reason and count, and a result
whose gate an entry narrows says so. An exclusion is never mistakable for a clean result.

## License

MIT. See [LICENSE](LICENSE) and [engine/THIRD-PARTY-NOTICES.md](engine/THIRD-PARTY-NOTICES.md).
