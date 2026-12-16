# Changelog

## 1.8.61 — 2026-12-16

Engine 1.1.52 bundled.

- The extension's publisher id is now `si-a11y`, so its full id is `si-a11y.si-a11y` (M15). It was `siteimprove.si-a11y` until 1.8.60. VS Code treats the two ids as different extensions: if you installed an earlier build, uninstall `siteimprove.si-a11y` in the Extensions view (or `code --uninstall-extension siteimprove.si-a11y`), or both will run and every save is checked twice.
- When the earlier id is still installed, the extension says so: a `[former-publisher]` line in the activity log at every activation and one warning per extension version. It deletes nothing.
- No change to the engine's checks.

## 1.8.60 — 2026-12-10

Engine 1.1.51 bundled.

- The extension's own repository now runs automated tests on every push: the unit tests, the type check, the bundled engine on a fixture and a check that the VSIX holds the repository's files, on Node 22, 24 and 26 (M14). No change to the extension's behaviour or to the engine's checks.

## 1.8.59 — 2026-12-10

Engine 1.1.50 bundled.

- The README's install section says where to download the VSIX: the top level of the
  repository. No change to how anything is checked.

## 1.8.58 — 2026-12-10

Engine 1.1.49 bundled.

- The extension has an icon and keywords for its listing. No change to how anything is checked.

## 1.8.57 — 2026-12-10

Engine 1.1.48 bundled.

- Engine: text coloured with a hex value that has an alpha channel, such as Tailwind's built
  `text-white/45`, is now assessed at the opacity a browser reports. Text at 4.49:1 was
  passing as 4.5:1 (M13).

## 1.8.56 — 2026-12-09

Engine 1.1.47 bundled.

- The README's privacy section says what the extension runs on your machine, that it starts
  `git` only to list files, and that the usage-statistics feature in the bundle is switched
  off. No change to how anything is checked.

## 1.8.55 — 2026-12-09

Engine 1.1.46 bundled.

- Engine: hardening from a security assessment (M12). Text taken from the checked project
  (a link target, an import, a file name, a long id) is shown on one line, capped and quoted.
- Engine: the tools open a file from disk only when it is markup or a component; any other
  path is refused by name and not read.
- Engine: a very long run of spaces, a nested-quantifier `re:` entry in `.a11yignore` and a
  very deep document no longer stall or crash a check; each is refused or assessed with a
  named reason.
- Engine: `--` ends the command line's options and an unknown option is refused by name; a
  file whose name starts with a dash is checked as a file.
- Engine: usage statistics cannot be switched on or pointed anywhere from the environment
  or a configuration file. They stay off in this build.
- Engine: `.a11y-local.json` and `.a11yignore` are looked up from the checked file to its
  repository's root and no further, and never in the home directory.

## 1.8.54 — 2026-12-09

Engine 1.1.45 bundled.

- Engine: fixes from two reviews of 1.8.52 and 1.8.53. An animation opacity can no longer
  hide a lower one set in CSS or on a parent; opacity is applied down the tree and never
  above what the stylesheet gives.
- Engine: checking a large React file is fast again. A 4,000-line component took over a
  minute in 1.8.52 and 1.8.53.
- Engine: only an `img`, an `svg` or a component from an icon package counts as a graphic.
  Text rendered by any other component in a data array is assessed for contrast again.
- Engine: a `register()` field inside a wrapper component, a helper function or an inner
  component is listed for review again; the wrapper may supply its label.
- Engine: a control that is clipped away is named in a warning,
  `target_clipped_not_measured`, and 2.5.8 is reported as needing a rendered page.
- Engine: a dynamic `class` review item carries its criterion (1.4.1) again.

## 1.8.53 — 2026-12-09

Engine 1.1.44 bundled.

- Engine: a Tailwind colour class with an opacity modifier that produced no CSS, such as
  `bg-surface/95` on a colour defined as a CSS variable, raises a warning naming the class.
  The element had been assessed against the wrong background without a word.
- Engine: a resting opacity behind a conditional, as in
  `initial={reduced ? false : { opacity: 0.5 }}`, is assessed at the lowest value a visitor
  can get.
- Engine: `<select>{children}</select>` and similar elements whose children come from an
  expression are listed for review, not failed for owning no children.
- The README states that a component is checked without the page around it, so a colour
  that reaches it from a parent component is not seen.

## 1.8.52 — 2026-12-08

Engine 1.1.43 bundled.

- Engine: a form field with no label behind react-hook-form's `{...register()}` is reported
  as a failure. It had been reported as needing review, because a spread may carry any
  attribute; `register` carries no label.
- Engine: text on a framer-motion element is assessed at the literal opacity it rests at.
  `initial={{ opacity: 0.5 }}` that only `whileInView` lifts now fails contrast where the
  faded text does.
- Engine: a visually hidden skip link is no longer reported as a 1x1 pointer target under
  2.5.8. A tiny control that is not clipped away still is.
- Engine: an icon rendered from a local array is no longer reported as low-contrast text.
  It is listed for review against the 3:1 that applies to a meaningful graphic.

## 1.8.51 — 2026-12-08

Engine 1.1.42 bundled.

- Engine: in a Tailwind project with no built stylesheet, the warning now tells the agent
  what to do before it reports: build the stylesheet, check again every markup file that
  was checked before the build, and say that contrast was not checked when nothing can be
  built. Files checked on save before the first build had been reported without any
  colour check and never checked again.
- The Copilot instructions carry the same order.

## 1.8.50 — 2026-12-08

Engine 1.1.41 bundled.

- No extension or engine change: the number moves with the Claude Code plugin, which gained
  an icon and a declaration that it reaches no network host.

## 1.8.49 — 2026-12-08

Engine 1.1.40 bundled.

- The description, the README and the Copilot instructions state what the extension does
  not do: it does not find or fix every accessibility issue, a result with no failures is
  not a conformance statement, and no warranty for compliance is provided expressly or
  implied. The agent is told never to report "no accessibility issues".
- The README has a Privacy Policy section linking Siteimprove's privacy notice and a
  Support section with a contact address. Text that said usage counts are sent is gone:
  this release sends none, and the code being checked never leaves the machine.
- Engine: no behaviour change. The lockfile moves cross-spawn, a dependency of the MCP SDK
  that is not built into the bundle, to 7.1.2 after three advisories against 7.0.6.

## 1.8.48 — 2026-11-25

Engine 1.1.39 bundled.

- Checks HTML, JSX/TSX, Vue and Svelte files against WCAG 2.2 Level A and AA on save and on
  demand, registers the bundled MCP server with Copilot agent mode and installs Copilot
  instructions that steer the agent toward more accessible markup.
