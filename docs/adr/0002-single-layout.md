# ADR 0002 — Single layout: layout variants retired

- Status: accepted (2026-12-03)
- Supersedes: [ADR 0001](0001-theme-layout-contract.md) section 2, "Layout modes are first-class, never CSS force-reflows"

## Decision

Carbide has one layout. The `spotlight` and `theater` layout presets no longer exist: no `layout_preset` setting, no `layout_variant` theme field, no `data-layout-variant` root attribute, no `panels: "docked" | "overlay"` render branch. `spotlight` and `theater` remain as colour themes.

A stored `layout_preset` value (`auto`, `default`, `spotlight`, `theater`) is dropped when settings load.

## Rationale

- One layout is simpler to build, test and document. The presets cost branching in about ten files (workspace layout, activity bar, tab bar, status bar, theme reactor, affordance flags, settings catalog) and a second set of component states to verify per change.
- The distraction-free case is covered by focus mode; the floating-chrome presets added no capability that focus mode lacks.
- The look that presets approximated (gaps and radius between panes) arrives as a separate `panel_style` setting, independent of themes.
- The region-based shell reorganisation (primary and secondary side bars, bottom panel) needs a single host model; overlay panels would be a fork of it.

## What stays

- The theme contract of ADR 0001 section 1: themes only recolour, through `--*` tokens in `[data-theme][data-color-scheme]` blocks.
- Token-only theme CSS and the lint in `scripts/lint_layering_rules.mjs` that enforces it.
- The affordance flags a colour theme may still set: `--statusbar-shape`, `--tab-active-indicator`, `--sidebar-active-shape`.
- `--density` as the theme size scale (compact, regular, airy).

## Consequences

- The affordance flags `--chrome-mode`, `--activitybar-mode` and `--tabbar-mode`, and the `floating-pill` and `hover-pill` status bar shapes, are gone.
- A future layout change is a change to the one layout, or a setting that applies to every theme.
