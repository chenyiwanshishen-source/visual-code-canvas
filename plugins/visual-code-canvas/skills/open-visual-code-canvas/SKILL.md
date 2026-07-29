---
name: open-visual-code-canvas
description: Start and open Visual Code Canvas in the Codex in-app Browser. Use when the user asks to open, test, inspect, or edit the visual code canvas, or to attach and responsively preview a local Next.js or Vite project.
---

# Open Visual Code Canvas

Use `start_visual_code_canvas` with the active project directory. Read the returned `url`, then use the Browser plugin to open that URL in the Codex in-app Browser.

The Browser page is the primary validation surface. Verify:

- the canvas fills the Browser viewport and renders Mobile 375, Tablet 768, Desktop 1024, Desktop 1440, and Wide 1920 Frames from the same responsive source;
- a supported Next.js App Router or Vite React project starts on an isolated localhost port and restores after a source-service restart;
- edit mode selects the deepest mapped visible element and preserves the exact `RepeatInstanceIdentity/v1` runtime instance through Frames, Layers, breadcrumbs, parent/child navigation, and refresh;
- the ordinary Inspector shows direct content and visual-property controls plus one user-facing responsive scope selector, without technical capability levels, source-route cards, source-location actions, or a Codex handoff choice;
- property inputs preview while typing or dragging, then commit automatically on blur; Enter can commit early and Esc cancels uncommitted input;
- the active Frame supplies responsive context automatically; the default `当前视窗档位` writes a closed interval by restoring the prior value at the next project breakpoint, while the user can still choose the Base layer or a real project breakpoint and above; ordinary commits continue to default to `InstanceOverrideTarget/v1` for the selected runtime instance;
- simple local static `.map()` lists write text to the exact data item and write supported style changes through a source-backed instance override so sibling instances remain unchanged;
- shared project-owned components write ordinary style changes to the uniquely matched current JSX callsite; any required `className` forwarding and the callsite edit commit as one atomic transaction while sibling callsites remain unchanged;
- supported static JSX and Tailwind edits retain stable locator, `mappingRevision`, source Hash, local Diff, HMR, Undo, Redo, and conflict protection;
- running style previews affect only the selected runtime instance in Frames predicted to be affected by the chosen responsive scope; text, href, and target remain Base-only;
- typography controls read the selected DOM instance and deterministically write supported Tailwind font family, weight, line height, letter spacing, foreground color, and text alignment utilities; custom font tokens and ambiguous arbitrary values remain read-only;
- source ownership and component coupling stay internal; unsupported deterministic edits show a short result and never auto-route to Codex;
- interaction mode preserves native links, buttons, forms, scrolling, History API navigation, route locking, and external-navigation protection;
- source-service offline state disables writes, retries in the background, and reconnects to the project remembered in the canvas URL.

Use `render_visual_code_canvas_m0` only when the user explicitly asks to inspect the legacy inline-widget transport evidence.

Do not describe component edit mode, global Token editing, arbitrary dynamic `className` rewriting, other frameworks, or complex state editing as complete until their real-project regressions pass.
