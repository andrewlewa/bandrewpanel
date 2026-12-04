# BPanel design system

The UI is a **monitor/operate surface**, not a marketing page. Density and
scanability beat decoration. The visual language is a quiet neutral canvas with
one orange accent, inspired by Apple's typography and spacing discipline.

## Tokens

| Token | Dark value | Role |
| --- | --- | --- |
| `--background` | `#111111` | app canvas |
| `--surface` | `#1a1a1a` | cards, panels |
| `--surface-2` | `#202020` | inputs, secondary buttons |
| `--surface-3` | `#262626` | hover, inset |
| `--border` | `#303030` | hairlines |
| `--foreground` | `#f5f5f5` | primary text |
| `--muted` | `#a1a1aa` | secondary text |
| `--muted-soft` | `#8e8e97` | tertiary/footer |
| `--primary` | `#f97316` | primary action, brand, selected state |
| `--primary-foreground` | `#111111` | text on orange |
| `--success` | `#4ade80` | healthy/online only |
| `--warning` | `#fbbf24` | degraded/pending |
| `--danger` | `#f87171` | destructive/error |
| `--code-surface` | `#0b0b0d` | logs, queue and terminal output |
| `--code-foreground` | `#d4d4d8` | code text |
| `--code-muted` | `#8e8e97` | code metadata and empty output |
| `--code-danger` | `#fca5a5` | code errors |

**Never** use blue, cyan, indigo, violet or purple as an accent. Green, amber
and red are semantic status colors only. Use orange for primary actions and
important highlights; secondary links are neutral.

A light theme exists for daylight use and keeps the same orange semantic. The
default is dark. Tokens live in `apps/web/src/styles.css`; Tailwind maps them in
`@theme inline`.

## Typography

- System SF Pro stack on Apple devices, Segoe UI on Windows, Inter/system on Linux.
- Tight tracking on headings (`-0.03em` to `-0.045em`), normal tracking on body.
- Headline sizes: 28–54px; body 13–15px; metadata 10–12px.
- No weight 800/900. Headlines are 600; body 400; labels 500.
- Numbers use tabular figures in tables and metrics.

## Layout

- Sidebar 248px on desktop; content max-width 1560px with 32px gutters.
- Cards use a 12px radius, 1px border, opaque surface, no decorative shadows.
- Spacing follows an 8px rhythm; card padding 20px; page section gap 20–24px.
- One primary action per surface; secondary actions are bordered or ghost.
- Empty states explain the next action in one sentence.
- Avoid gradients, glassmorphism, glow effects and ornamental illustration.

## Components

- **Button:** 40px tall, 10px radius, orange fill with dark text for primary;
  neutral filled/bordered for secondary.
- **Input:** 40px, surface-2, 1px border; placeholder `--muted`; focus ring
  orange at 10% opacity.
- **Badge:** pill, semantic soft background; no rainbow palette.
- **Table:** 12–13px, sticky header, hairline rows, right-aligned numbers.
- **Charts:** orange line/area, muted axes, 10px labels, no gradients in the
  data area, always label both axes when space allows.
- **Dialogs:** centered, 12px radius, `surface` background, one primary action.

## Accessibility

- Target WCAG AA: body text `#f5f5f5` on `#111111`; muted text on surface-2.
- Focus is always visible (2px orange ring).
- Touch targets are at least 40px; icon buttons have `aria-label`s.
- Status is not conveyed by color alone; badges include text.
- Respect `prefers-reduced-motion` for non-essential animation.

## Where to change what

| Need | File |
| --- | --- |
| tokens / global CSS | `apps/web/src/styles.css` |
| theme application | `apps/web/src/lib/theme.ts` |
| primitives | `apps/web/src/components/ui.tsx` |
| shell/navigation | `apps/web/src/components/shell.tsx`, `nav.tsx` |
| brand/favicon | `components/brand.tsx`, `public/favicon.svg` |
