---
name: Carbide
description: A local-first Markdown workbench whose chrome stays dim so the note is the lit area.
colors:
  acetylene-violet: "oklch(0.5337 0.2808 293.24)"
  acetylene-violet-deep: "oklch(0.48 0.2663 293.24)"
  acetylene-violet-lifted: "oklch(0.7 0.17 293.24)"
  violet-wash: "oklch(0.96 0.025 293.24)"
  violet-wash-dark: "oklch(0.24 0.035 293.24)"
  focus-violet: "oklch(0.62 0.12 293.24)"
  paper: "oklch(0.986 0.006 78)"
  paper-sidebar: "oklch(0.97 0.008 76)"
  paper-muted: "oklch(0.965 0.0075 74)"
  paper-seam: "oklch(0.918 0.006 70)"
  ink: "oklch(0.246 0.012 58)"
  ink-muted: "oklch(0.53 0.014 60)"
  ink-faint: "oklch(0.6 0.012 62)"
  charcoal: "oklch(0.205 0.011 58)"
  charcoal-raised: "oklch(0.243 0.012 60)"
  charcoal-muted: "oklch(0.285 0.012 62)"
  charcoal-seam: "oklch(0.325 0.012 62)"
  charcoal-sidebar: "oklch(0.185 0.008 60)"
  bone: "oklch(0.923 0.009 76)"
  bone-muted: "oklch(0.655 0.014 68)"
  sage-selection: "oklch(0.91 0.025 160)"
  sage-marker: "oklch(0.49 0.06 160)"
  sage-selection-dark: "oklch(0.29 0.025 160)"
  sage-marker-dark: "oklch(0.72 0.05 160)"
  agent-terracotta: "oklch(0.68 0.13 40)"
  dirty-ember: "oklch(0.62 0.12 44)"
  signal-red: "oklch(0.548 0.2 27)"
  signal-red-dark: "oklch(0.655 0.19 29)"
  success-green: "oklch(0.62 0.14 152)"
  warning-amber: "oklch(0.8 0.14 85)"
  highlight-orchid: "oklch(0.882 0.078 323)"
  window-tone: "oklch(0.945 0.008 83)"
  window-tone-dark: "oklch(0.16 0.007 62)"
typography:
  overline:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.625rem"
    fontWeight: 400
    letterSpacing: "0.02em"
  label:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 500
  chrome:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
  secondary:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
  body-ui:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  note-body:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.75
  note-h1:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "1.75em"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  note-h2:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "1.1875em"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.005em"
  note-h3:
    fontFamily: "Inter, ui-sans-serif, -apple-system, Segoe UI, sans-serif"
    fontSize: "1.125em"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.005em"
  mono:
    fontFamily: "IBM Plex Mono, JetBrains Mono, ui-monospace, Menlo, monospace"
    fontSize: "0.875em"
    fontWeight: 400
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  full: "9999px"
spacing:
  "0-5": "2px"
  "1": "4px"
  "1-5": "6px"
  "2": "8px"
  "2-5": "10px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
  "12": "48px"
components:
  button-primary:
    backgroundColor: "{colors.acetylene-violet}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "36px"
  button-primary-sm:
    backgroundColor: "{colors.acetylene-violet}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-ghost:
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-ghost-hover:
    backgroundColor: "{colors.violet-wash}"
  button-outline:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "36px"
  activity-bar-button:
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.sm}"
    size: "24px"
  editor-tab:
    textColor: "{colors.ink-faint}"
    typography: "{typography.chrome}"
    padding: "0 8px 0 12px"
    height: "36px"
  editor-tab-active:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
  tree-row:
    textColor: "{colors.ink}"
    typography: "{typography.secondary}"
    padding: "0 8px"
    height: "30px"
  tree-row-selected:
    backgroundColor: "{colors.sage-selection}"
    textColor: "{colors.ink}"
  status-bar:
    backgroundColor: "{colors.window-tone}"
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
    height: "30px"
  omnibar-scope-chip:
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "4px 8px"
  omnibar-scope-chip-active:
    backgroundColor: "{colors.violet-wash}"
    textColor: "{colors.acetylene-violet}"
---

# Design System: Carbide

## Overview

**Creative North Star: "The Lamp-Lit Workbench"**

Carbide takes its name from the calcium-carbide lamps miners carried underground, and the interface works the way that lamp did: the surroundings stay dim and warm, and one bright flame shows where you are. The chrome (activity bar, side bars, tab strips, status bar) is warm paper in the light scheme and warm charcoal in the dark one, set in small Inter at low contrast. The note is the lit area: larger type, generous leading, a 700px column. Acetylene Violet, the single saturated accent, marks only what is active, selected, focused, or yours to act on.

The shell is a workbench with fixed regions: title bar, activity bar, primary side bar, editor groups with tab strips, secondary side bar, bottom panel, status bar. In the default floating panel style, each region is a flat panel (1px border, 8px radius) set on the window tone with 6px gutters, and nothing in the work area sits inside a second card. The flush style joins the same regions edge to edge with hairline seams. Shadows appear only on layers that float above the workbench: popovers, menus, dialogs, the omnibar.

The agent surfaces (Assistant, Vault Chat, tool-call approval, edit proposals) live inside this same world. They read as a transcript and a ledger, never as a chat app, and they never use glow or gradients to signal "AI". Agent activity has its own reserved signal, Agent Terracotta, which appears only as a brief flash or a slow breathing pulse while an agent is working.

This system rejects: SaaS dashboard gloss (gradient cards, KPI tiles, glassy hero panels in the work area); chat-app bubbles (colored rounded message bubbles and avatars); neon AI accents (glow, sparkle icons, gradient purple marking AI features); and cold blue-gray IDE chrome with no warmth.

**Key Characteristics:**

- Warm neutrals in both schemes: paper (hue 70–80) and charcoal (hue 56–66), never pure gray.
- One saturated accent, Acetylene Violet, spent only on state: active, selected, focused, primary action.
- Regions are flat bordered panels on the window tone (or hairline seams in the flush style); shadows belong to floating layers only.
- Dense chrome (11–13px) around a reading-sized note (16px, line-height 1.75).
- Agent work gets a reserved terracotta signal and no other decoration.

## Colors

Warm paper and charcoal neutrals carry the whole interface, and one high-chroma violet does all the pointing.

### Primary

- **Acetylene Violet** (oklch(0.5337 0.2808 293.24), #7e1dfb): Primary buttons, links in notes, the active tab underline, focused and selected items' text, omnibar scope chips when active. The light scheme renders it exactly; the dark scheme uses Acetylene Violet Lifted.
- **Acetylene Violet Deep** (oklch(0.48 0.2663 293.24)): Hover on violet text and controls in the light scheme.
- **Acetylene Violet Lifted** (oklch(0.7 0.17 293.24)): The dark-scheme accent, an in-gamut lavender rather than a clamped copy of the light anchor.
- **Violet Wash** (oklch(0.96 0.025 293.24); dark oklch(0.24 0.035 293.24)): Background behind selected or active items (`--interactive-bg`). Hover over a selected item steps one notch darker (`--interactive-bg-hover`).
- **Focus Violet** (oklch(0.62 0.12 293.24)): Focus rings (`--ring`), a desaturated violet so focus is visible without competing with selection.

### Secondary

- **Sage Selection** (oklch(0.91 0.025 160); dark oklch(0.29 0.025 160)): Hover and selection fill inside the side bars and activity bar (`--sidebar-accent`).
- **Sage Marker** (oklch(0.49 0.06 160); dark oklch(0.72 0.05 160)): The 2px active indicator on the activity bar (`--sidebar-active-bar`).

### Tertiary

- **Agent Terracotta** (oklch(0.68 0.13 40); dark oklch(0.72 0.13 40)): Reserved for agent-activity signals (`--accent-agent`, the agent flash and breathing animations). Never used for product chrome.
- **Dirty Ember** (oklch(0.62 0.12 44)): Unsaved-changes dot on tabs.
- **Highlight Orchid** (oklch(0.882 0.078 323); dark oklch(0.31 0.075 323)): `==highlight==` marks in notes.

### Neutral

- **Paper** (oklch(0.986 0.006 78)): Light-scheme editor and card background.
- **Paper Sidebar** (oklch(0.97 0.008 76)): Light side bars and activity bar.
- **Paper Muted** (oklch(0.965 0.0075 74)): Hover fill, secondary buttons, `--muted`.
- **Paper Seam** (oklch(0.918 0.006 70)): Borders and hairline seams.
- **Ink** (oklch(0.246 0.012 58)): Primary text, light scheme. **Ink Muted** (oklch(0.53 0.014 60)) for secondary text; **Ink Faint** (oklch(0.6 0.012 62)) for inactive tabs and overlines.
- **Charcoal** (oklch(0.205 0.011 58)): Dark-scheme editor background. **Charcoal Raised** (oklch(0.243 0.012 60)) for cards; **Charcoal Muted** (oklch(0.285 0.012 62)) for hover; **Charcoal Seam** (oklch(0.325 0.012 62)) for borders.
- **Charcoal Sidebar** (oklch(0.185 0.008 60)): Dark side bars and activity bar, a darker band than the editor.
- **Window Tone** (oklch(0.945 0.008 83); dark oklch(0.16 0.007 62)): Status bar, window background, and the gutters between floating panels (`--window-bg`).
- **Bone** (oklch(0.923 0.009 76)): Primary text, dark scheme. **Bone Muted** (oklch(0.655 0.014 68)) for secondary text.
- **Signal Red** (oklch(0.548 0.2 27); dark oklch(0.655 0.19 29)): Destructive actions and errors only. **Success Green** (oklch(0.62 0.14 152)) and **Warning Amber** (oklch(0.8 0.14 85)) cover status.

### Named Rules

**The One Flame Rule.** Acetylene Violet marks state, never decoration. If a violet element is not active, selected, focused, a link, or the one primary action in its region, it should be neutral.

**The Reserved Ember Rule.** Agent Terracotta signals agent activity and nothing else. A button, badge, or border that is not reporting live agent work never uses it.

**The Warm Gray Rule.** Every neutral carries a warm hue (chroma 0.004–0.014). Raw `#888`-style grays and blue-gray chrome break the world.

## Typography

**UI and Note Font:** Inter (bundled), falling back to ui-sans-serif, -apple-system, Segoe UI. One family serves chrome and notes; size and leading separate them.
**Mono Font:** IBM Plex Mono (theme default), falling back to JetBrains Mono, ui-monospace, Menlo. It is used for code blocks, inline code, the source editor, and key hints.
**Serif (available):** Iowan Old Style, Charter, Source Serif Pro, Georgia. Themes can opt in; the default themes do not use it.

### Hierarchy

- **Overline** (400, 10px, +0.02em, uppercase, Ink Faint): Section overlines in side bars and dialogs.
- **Label** (500, 11px): Status bar items, badges, omnibar section headers and scope chips.
- **Chrome** (400, 12px): Tab titles, panel rows, chrome body text. Active tabs step to 500.
- **Secondary** (400, 13px, 1.5): File tree rows, descriptions, settings help text.
- **Body UI** (400, 14px, 1.5): Dialog body, list items, Assistant transcript.
- **Note Body** (400, 16px, 1.75; 700px column): Note text in the visual editor. Theme settings change size and leading at runtime (`--editor-font-size`, `--editor-line-height`).
- **Note Headings** (H1 700 at 1.75em/1.2, −0.01em; H2 600 at 1.1875em/1.3; H3 600 at 1.125em/1.4; H4 600 at 1.0625em; H5–H6 500 with +0.05–0.08em tracking): A compact heading ladder, so headings in a dense research note do not shout.

### Named Rules

**The Two Registers Rule.** Chrome speaks at 11–13px; the note speaks at 16px and up. Never set chrome text at note size, and never set note text at chrome size.

## Layout

The shell follows a fixed region model: title bar (34px), activity bar (44px wide, 24px buttons, 16px icons), primary side bar, editor groups with 36px tab strips, a secondary side bar that hosts the Assistant, a bottom panel, and a 30px status bar. Chrome sizes scale with a density multiplier (`--density`: compact, regular, airy).

Spacing runs on a 4px base (`--space-*`, 2px to 48px). Chrome uses 4–12px; dialogs and settings use 12–24px; the editor pads 48px top and bottom with a 48px inline gutter that hosts block handles and fold toggles. The note column is 700px wide and centers in its pane; source mode uses the same column.

Tree rows are 30px tall with 16px indent per level. Lists and rows are full-width and left-aligned; nothing in the work area sits in a centered card.

## Elevation & Depth

The workbench is flat. In the default floating panel style, regions are panels with a 1px border on the window tone; in the flush style, hairline seams (inset 1px shadows in the border color, `--hairline-top|bottom|left|right|ring`) separate them without adding layout. Depth comes from tone: the side bars sit a step off the editor background, and cards sit one step up in the dark scheme. Shadows are a three-step scale, warm-tinted in light and heavier in dark, and they belong only to layers that float.

**Shadow Vocabulary**

- **Elevation 1** (`0 1px 2px` at 6% shadow color; dark 30%): Rows, inputs, and the shadcn `shadow-xs` on buttons.
- **Elevation 2** (`0 3px 8px` 10% + `0 1px 2px` 6%; dark 40%/30%): Floating bars and popovers.
- **Elevation 3** (`0 9px 24px` 14% + `0 3px 8px` 8%; dark 50%/35%): Dialogs, menus, and the omnibar.

### Named Rules

**The Flat Panels Rule.** Workbench regions are divided by borders, gutters, and tone, never by shadow, and a region holds no second card inside it. A surface gets a shadow only when it floats above another.

## Shapes

Corners are slight: 4px for small controls (activity-bar buttons, scope chips, tree toggles), 6px for buttons and inputs (the base `--radius`), 8px for panels and popovers, 12px for dialogs. Full rounding is reserved for status dots and spinners. Borders are 1px. The active tab and activity-bar item carry a 2px indicator bar instead of a filled shape, and tabs are square-cornered cells divided by 1px seams.

## Components

### Buttons

Quiet by default: chrome uses ghost buttons, and a filled violet button appears at most once per region.

- **Shape:** 6px radius, 13px type at weight 500; heights 36px (default), 32px (sm), 24px (xs); icon buttons 32–40px square.
- **Primary:** Acetylene Violet fill, Paper text, elevation 1; hover at 90% fill.
- **Outline:** Paper fill with a 1px border; dark scheme uses a 30% input-tone fill. Hover takes the accent wash.
- **Ghost:** No fill; hover takes the accent wash (50% in dark). Used for refusals, toolbar actions, and menu items.
- **Destructive:** Signal Red fill, white text.
- **Focus:** 3px ring in Focus Violet at reduced opacity. **Disabled:** 50% opacity, no pointer events.

### Inputs

- **Style:** 36px tall, 1px border in the input tone, 6px radius, Paper fill (light) or a 30% input-tone fill (dark), elevation 1.
- **Focus:** The border takes the ring color with a soft 3px ring.

### Navigation: activity bar, tabs, side bars

- **Activity bar:** 24px icon buttons with 4px radius on the side-bar tone; icons sit at about 70% foreground until hover. The active item shows full foreground and a 2px Sage Marker bar on its leading edge.
- **Editor tabs:** 100–260px cells, 12px Chrome type in Ink Faint, divided by 1px seams. The active tab takes full foreground at weight 500 and a 2px Acetylene Violet underline (themes can switch the indicator to border, fill, or none). Pinned tabs carry a faint muted fill.
- **Tree rows:** 30px rows, 13px type, Sage Selection on hover and drag-over. Git state tints the label: Warning Amber for modified, Success Green for untracked.

### Status bar

A neutral 30px strip in Window Tone with a hairline on top, 11px Label type in Ink Muted, and segments split by 20%-alpha dividers. It never carries accent color: the vault switcher is plain medium-weight text, the Assistant status is a label with a dot (neutral when idle, Agent Terracotta while a run is live), and trust and indexing states use small icons and text.

### Omnibar

A command palette dialog at elevation 3. It has a search row with a 16px icon and spinner, a scope row of 11px chips (active chip in Violet Wash with violet text), 11px section headers, and a result list capped at 28rem.

### Agent consent and review

- **Tool-call card:** A one-line 12px row: tool icon, tool name in foreground weight 500, the call's target (usually the note path) in muted text, and a trailing status (spinner, check, red X, or a 10px "denied" label). It expands into a bordered 6px-radius block that lists the arguments as muted keys beside foreground values; the vault id is never shown.
- **Permission prompt:** One row. A ghost refusal sits on the left; on the right sit the primary grant (small violet button) and an outline chevron that opens escalation options, including "Allow everything for this session". Focus moves to the primary grant only when the panel already holds focus.
- **Assistant transcript:** Your turns are full-width blocks in the muted fill (6px radius, 13px, foreground text); answers run as plain prose below them, with numbered source rows that shorten long paths with an ellipsis.

## Do's and Don'ts

### Do:

- **Do** use shadcn semantic utilities (`bg-card`, `text-foreground`, `border-border`) first, and `tokens.css` tokens (`--interactive-bg`, `--focus-ring`, `--size-tree-row`) only where shadcn has no token.
- **Do** mark selection and active state with Violet Wash and Acetylene Violet (`--interactive-bg`, `--interactive`), and plain hover with `--muted`.
- **Do** divide workbench regions with borders, gutters, or the hairline tokens (`--hairline-*`), and keep shadows `--shadow-1` to `--shadow-3` for floating layers.
- **Do** keep chrome type on the 10/11/12/13/14px steps (`--text-2xs` to `--text-base`) and note type at 16px or larger.
- **Do** keep every motion inside the 120–200ms budget (`--duration-fast|normal|slow`) with `--ease-default`, and honor `prefers-reduced-motion`.
- **Do** verify every change in both Carbide Light and Carbide Dark, and in WebKit.

### Don't:

- **Don't** use gradient cards, KPI tiles, or glassy hero panels in the work area (SaaS dashboard gloss).
- **Don't** render Assistant or Vault Chat turns as colored rounded bubbles with avatars; the transcript reads like a document.
- **Don't** mark AI features with glow, sparkle icons, or gradient purple. Agent work uses Agent Terracotta signals only.
- **Don't** introduce blue-gray chrome or untinted grays; every neutral stays warm.
- **Don't** put Acetylene Violet on anything that isn't state, a link, or the one primary action in its region.
- **Don't** use raw colors, arbitrary pixel spacing, or opacity hacks for selection (`var(--accent) / 20`).
