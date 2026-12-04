---
name: BPanel
description: A quiet, multi-node hosting control room for Debian and Ubuntu fleets.
colors:
  control-ink: "#111111"
  sidebar-charcoal: "#141414"
  panel-charcoal: "#1a1a1a"
  graphite-input: "#202020"
  raised-graphite: "#262626"
  hairline-graphite: "#303030"
  structural-graphite: "#3f3f46"
  paper-white: "#f5f5f5"
  ash-gray: "#a1a1aa"
  dim-ash: "#8e8e97"
  ember-orange: "#f97316"
  ember-glow: "#fb923c"
  ink-on-ember: "#111111"
  ember-wash: "rgba(249, 115, 22, 0.12)"
  ember-active-wash: "rgba(249, 115, 22, 0.1)"
  focus-ring: "rgba(249, 115, 22, 0.35)"
  healthy-green: "#4ade80"
  healthy-wash: "rgba(74, 222, 128, 0.1)"
  amber-alert: "#fbbf24"
  amber-wash: "rgba(251, 191, 36, 0.1)"
  signal-red: "#f87171"
  red-wash: "rgba(248, 113, 113, 0.1)"
  code-surface: "#0b0b0d"
  code-foreground: "#d4d4d8"
  code-muted: "#8e8e97"
  code-danger: "#fca5a5"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Inter, Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "2.75rem"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-0.045em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Inter, Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.03em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Inter, Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Inter, Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Inter, Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.08em"
rounded:
  lg: "0.625rem"
  xl: "0.75rem"
  "2xl": "0.875rem"
  full: "9999px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  card: "20px"
components:
  button-primary:
    backgroundColor: "{colors.ember-orange}"
    textColor: "{colors.ink-on-ember}"
    rounded: "{rounded.lg}"
    padding: "0 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.ember-glow}"
    textColor: "{colors.ink-on-ember}"
    rounded: "{rounded.lg}"
    padding: "0 16px"
    height: "40px"
  button-secondary:
    backgroundColor: "{colors.graphite-input}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.lg}"
    padding: "0 16px"
    height: "40px"
  input:
    backgroundColor: "{colors.graphite-input}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "40px"
  card:
    backgroundColor: "{colors.panel-charcoal}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.xl}"
    padding: "20px"
  navigation-active:
    backgroundColor: "{colors.ember-active-wash}"
    textColor: "{colors.ember-orange}"
    rounded: "{rounded.lg}"
    padding: "7px 10px"
  badge:
    backgroundColor: "{colors.healthy-wash}"
    textColor: "{colors.healthy-green}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  modal:
    backgroundColor: "{colors.panel-charcoal}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.2xl}"
    padding: "20px"
---

# Design System: BPanel

## Overview

**Creative North Star: "The Quiet Control Room"**

BPanel is a working surface, not a marketing stage. Its visual world is a near-black control room with tonal charcoal panels, hairline boundaries and one warm signal: ember orange. The interface should feel calm enough to hold a fleet, but exact enough that the next action and the current health of the system are never in doubt.

Density is deliberate. Operational information is packed into a compact, consistent grid; the calm comes from rhythm and restraint, not from removing the work. Cards are flat at rest, typography does the hierarchy work, and color is reserved for action, attention and state. The light theme mirrors the same role system on a paper-white canvas; the dark theme is the canonical expression documented here.

**Key Characteristics:**

- Near-black canvas with opaque charcoal cards, never a generic glass dashboard.
- One ember-orange signal for primary action, active navigation and attention.
- System-native typography with tight tracking and tabular numbers for fleet data.
- Hairline borders and tonal layering instead of decorative shadows.
- Compact but readable density: 13px body, 10–12px metadata, 26px page titles.
- Quiet confidence: no ornamental illustration, no gradient decoration and no second accent.

## Colors

A quiet graphite palette interrupted by a single warm orange signal. Status colors are semantic, not decorative. The dark theme is canonical here; the light theme keeps the same roles and is tuned so secondary and primary text stays above 4.5:1 on raised surfaces.

### Primary

- **Ember Orange** (#f97316): the primary action, selected navigation, focus ring and the one piece of attention color on a surface. It should be rare enough to keep its meaning.
- **Ember Glow** (#fb923c): the hover expression of the primary action; never a resting surface color.
- **Ink on Ember** (#111111): the text and icon color on the dark theme's orange fill. The contrast is intentionally dark-on-warm; the light theme uses white on its darker orange for the same AA target.
- **Ember Wash** (`rgba(249, 115, 22, 0.12)`): the soft orange tint used for selected rows, active navigation, icon tiles and quiet emphasis.
- **Ember Active Wash** (`rgba(249, 115, 22, 0.1)`): the slightly quieter selected-state tint used by the sidebar.

### Neutral

- **Control Ink** (#111111): the application canvas and the darkest surface; almost black rather than pure black.
- **Deep Charcoal** (#141414): the fixed sidebar, one step above the canvas.
- **Charcoal Panel** (#1a1a1a): cards, dialogs and primary containers.
- **Graphite Input** (#202020): inputs and secondary buttons; the first raised layer.
- **Raised Graphite** (#262626): hover and inset surfaces above the input layer.
- **Hairline Graphite** (#303030): the 1px divider and card boundary.
- **Structural Graphite** (#3f3f46): stronger borders, scrollbar thumbs and structural emphasis.
- **Paper White** (#f5f5f5): primary text; never pure white.
- **Ash Gray** (#a1a1aa): secondary text, descriptions and inactive icons.
- **Dim Ash** (#8e8e97): tertiary metadata, section labels and quiet footer text; kept above 4.5:1 on the canvas, panels and raised surfaces.
- **Code Surface** (#0b0b0d): logs, queue dumps and command output; a separate tonal layer so code reads as a working artifact, not a card.
- **Code Foreground**, **Code Muted** and **Code Danger**: the neutral foreground, quiet metadata and error text for code surfaces; use them through the shared `CodeSurface` component, never hardcoded per page.

### Semantic

- **Healthy Green** (#4ade80): online, healthy and successful states only.
- **Amber Alert** (#fbbf24): degraded, pending and warning states only.
- **Signal Red** (#f87171): destructive actions and errors only.
- **Healthy Wash**, **Amber Wash** and **Red Wash**: 10% semantic fills for badges, banners and icon tiles; they never become page backgrounds.

### Named Rules

**The One Signal Rule.** Orange marks a decision, a selection or a live signal. It never becomes decoration, and it never substitutes for a semantic status color.

**The Status Is Not Brand Rule.** Green, amber and red belong to health and outcomes. Do not use them to make ordinary navigation or generic cards more lively.

## Typography

**Display Font:** System SF Pro / Segoe UI / Inter stack (native sans-serif fallbacks)
**Body Font:** The same system-native sans stack
**Label / Mono Font:** SF Mono / ui-monospace for commands, IPs, keys and identifiers

**Character:** Neutral, exact and quietly confident. The system uses one humanist sans for nearly everything, then creates authority through size, spacing and restrained weight rather than a decorative display face. Headings tighten; data uses tabular figures.

### Hierarchy

- **Display** (600, 44px / 1.05, −0.045em): the login hero and rare large statements; it is allowed to breathe, but it is not the default page title.
- **Headline** (600, 26px / 1.25, −0.03em): page titles such as “Accounts” and “DNS”; use balance wrapping rather than shrinking the type.
- **Title** (600, 15px / 1.4, −0.01em): card titles, dialog titles and section anchors.
- **Body** (400, 13px / 1.5): the working size for descriptions, table cells and form copy. The login form may step up to 15px for a quieter reading moment.
- **Label** (600, 11px / 1.2, 0.08em, uppercase): card labels, table headers, section labels and metadata groups. Keep letter-spacing generous; never use it for long copy.

### Named Rules

**The No Heavy Rule.** Weights stop at 600. Hierarchy comes from size, spacing and tone; 800 and 900 weights make the control room shout.

**The Tabular Data Rule.** Metrics, percentages, counts and table numbers use tabular figures. Alignment is part of the interface, not a finishing detail.

## Layout

The shell is a fixed 248px sidebar on desktop with a 64px sticky top bar. Content is centered inside a 1560px maximum width with 32px gutters on desktop and 16px on mobile. The page header is a single decisive block: a 26px object title, one-line description, then actions aligned to the baseline. No kicker or eyebrow sits above it.

The spacing rhythm is 8px. Cards use 20px internal padding, card headers use 16px vertical padding, and page sections sit 20–24px apart. The dashboard uses a 12-column-feeling card grid that collapses to one column on small screens; tables keep their own horizontal scroll rather than forcing the page to overflow.

At `lg` (1024px) and below, the sidebar becomes a 270px drawer; the page header stacks its actions below the title. At mobile width, controls remain at least 40px tall and the primary action stays first in reading order.

### Page archetypes

Every route belongs to one of six archetypes, recorded on the shell's `data-archetype` attribute:

- **Overview** — status, exception, and the next unit of work; the dashboard owns this pattern.
- **Index** — a page header, toolbar/filter row, collection surface, row actions and pagination. The collection may be a table, card grid or compact list, but the order stays the same.
- **Detail** — back link, object identity header, status, tabs and a summary rail. Account detail owns this pattern.
- **Workbench** — persistent context plus a split working canvas: files, DNS, webmail, and developer tools.
- **Monitor** — time range, metrics, service health and logs; monitoring, services, security and audit.
- **Settings** — section navigation, unsaved state and one primary save action; settings and profile.

**The No Page-Local Shell Rule.** A page may choose its content structure, but it does not invent a new header, tab strip, empty state or code surface. Those come from the shared primitives.

**The Quiet Gutter Rule.** Empty space is allowed to stay empty. Do not fill it with decorative panels, gradients or extra cards just to balance a grid.

## Elevation & Depth

BPanel is flat by default and tonal in depth. Cards do not cast drop shadows; they sit on the canvas as opaque charcoal panels with a 1px hairline border and a barely visible inset highlight. The hierarchy is carried by surface value: canvas → sidebar → card → input → raised hover.

Translucency is reserved for the sticky top bar and modal scrim, where it clarifies layering rather than decorating the page. Popovers and dialogs are the only elements allowed a large shadow.

### Shadow Vocabulary

- **Card inset** (`box-shadow: 0 1px 0 rgba(255, 255, 255, 0.03) inset`): a quiet top-edge highlight on cards; it keeps dark surfaces from looking cut out.
- **Popover depth** (`box-shadow: 0 24px 64px -24px rgba(0, 0, 0, 0.85)`): menus, dialogs and floating surfaces that genuinely sit above the page.
- **Skeleton shimmer** (`linear-gradient` inside the skeleton pseudo-element): functional loading feedback only; never a decorative page gradient.

### Named Rules

**The Flat-at-Rest Rule.** Surfaces are flat until state demands otherwise. A card at rest has a border and a tonal step, not a shadow.

**The Popover Exception Rule.** A large shadow belongs only to something that can be dismissed or floats above the page. Never use it to make an ordinary card feel important.

## Shapes

Controls use a gently squared 10px radius; cards use 12px; dialogs use 14px; status pills are fully rounded. Borders are 1px hairline strokes in graphite. The recurring silhouette is the rounded rectangle with a quiet inner highlight, not a clipped panel or an ornamental frame.

The logo is a 10px-radius orange square with a dark “B”; it sets the scale for icon tiles and avatar marks. Icon tiles use 12px radii. No shape should feel sharper than the control it contains.

## Components

### Buttons

- **Shape:** 10px radius; sm 32px, md 40px, lg 44px tall.
- **Primary:** Ember Orange fill, Ink on Ember text, 0 16px horizontal padding, 500 weight. Hover shifts to Ember Glow; active state compresses to 98.5% scale. Disabled state is 50% opacity.
- **Secondary:** Graphite Input fill, Paper White text, 1px Hairline Graphite border. Hover raises to Raised Graphite and strengthens the border.
- **Ghost:** transparent at rest, Ash Gray text; hover adds a Graphite Input surface. Destructive actions use the danger wash and Signal Red, never orange.
- **Focus:** a 2px Ember Orange outline with 2px offset is always visible for keyboard use.

### Badges

- **Style:** fully rounded pill, 11px/500 text, 2px 10px padding, soft semantic wash with a matching 20–25% border.
- **State:** the label carries the meaning; the dot is supplementary. Healthy is green, degraded is amber, error is red, and neutral remains graphite.

### Cards / Containers

- **Corner Style:** 12px radius.
- **Background:** Charcoal Panel; nested quiet areas may use Graphite Input at reduced opacity.
- **Shadow Strategy:** flat at rest with the card inset; see Elevation & Depth.
- **Border:** 1px Hairline Graphite.
- **Internal Padding:** 20px; card headers use 16px vertical and 20px horizontal padding.

### Inputs / Fields

- **Style:** 40px tall, 10px radius, Graphite Input at 70% opacity, 1px Hairline Graphite, 13–14px text.
- **Focus:** border shifts to Ember Orange at 60%, surface becomes opaque, and a 4px Ember Wash ring appears.
- **Error / Disabled:** error uses Signal Red border and Red Wash ring; disabled controls drop to 50% opacity and stop accepting pointer events.
- **Labels:** 13px/500 Paper White; hints and errors sit at 12px in Ash Gray or Signal Red.

### Tabs

- **Style:** a segmented control inside a 10px-radius Graphite Input track, 1px Hairline border and 4px padding; the active tab uses the Ember Wash tint and Ember Orange text so selection is unmistakable.
- **Usage:** switch views of the same object or page, never for global navigation. The tab strip scrolls horizontally rather than wrapping on narrow screens.
- **Keyboard:** arrow keys, Home and End move between tabs; the active tab is the only one in the tab order.

### Code Surfaces

- **Style:** 12px-radius Code Surface, 1px Hairline border, 11px monospace, 16px padding.
- **Usage:** logs, queue dumps and command output. Code surfaces consume the shared `code-*` tokens; never hardcode a blue-gray terminal palette.
- **States:** empty output uses Code Muted; errors use Code Danger; long output scrolls inside the surface.

### Navigation

- **Style:** 248px Deep Charcoal sidebar, grouped by 10px uppercase section labels with 0.12em tracking. Items are 13px/500 with 17px Lucide icons.
- **States:** inactive items are Ash Gray with Dim Ash icons; hover adds Graphite Input; active items use Ember Active Wash plus Ember Orange text and icon treatment. No side rail: the tinted surface carries the selection.
- **Mobile:** the sidebar becomes a 270px drawer behind a dimmed scrim; the top bar keeps the menu trigger, search, theme toggle and account actions.

### Signature Component: Fleet Stat Card

The KPI card is the signature operational unit: a 12px-radius Charcoal Panel, 20px padding, a small uppercase label, a 26px tabular number, one line of context, and a 36px icon tile. The icon tile is the only place a KPI may carry its orange, green or red tint; the number stays Paper White. A sparkline or progress ring may sit below, using orange for normal capacity and semantic colors only at warning or danger thresholds.

## Do's and Don'ts

### Do:

- **Do** reserve Ember Orange for the single primary action, active navigation, focus and live attention signals.
- **Do** use 8px rhythm, 20px card padding and 32px page gutters to keep dense screens calm.
- **Do** build hierarchy with surface value and 1px hairlines before reaching for shadow.
- **Do** use tabular figures for every metric, percentage, count and table number.
- **Do** keep status readable through text plus color; a green dot without “online” is not enough.
- **Do** preserve the same role mapping in the light theme; the canvas may brighten, the signal system may not drift.

### Don't:

- **Don't** introduce blue, cyan, indigo, violet or purple as an accent.
- **Don't** use gradients, glassmorphism, glow effects or ornamental illustration; the skeleton shimmer and sticky-header blur are functional exceptions.
- **Don't** put decorative drop shadows on cards or use the popover shadow to create false hierarchy.
- **Don't** use weights 800 or 900, or make every label uppercase just to add visual noise.
- **Don't** use green, amber or red as brand decoration; they are state colors.
- **Don't** place more than one primary orange action in a single surface; choose the decision that matters.
- **Don't** use a one-sided accent rail to mark a selected row or navigation item; use the full surface tint and text/icon color instead.
- **Don't** let muted metadata become illegible against the charcoal canvas; quiet is not the same as faint.
