# Changelog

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
