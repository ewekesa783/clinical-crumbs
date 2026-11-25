# Clinical Crumbs — Approved Mobile Home Design

**Status: APPROVED — DO NOT REDESIGN**
**Approval date: 25 November 2026**

## Visual authority

The Clinical Crumbs Android home screen shown in the user's
25 November 2026 screenshot is the official approved mobile design.

The screenshot is the visual reference for future development.
The currently implemented appearance, not an older design proposal,
is authoritative.

## Non-negotiable design decisions

1. Preserve the current mobile home-screen layout and section order.
2. Preserve the current typography, spacing, proportions, borders,
   shadows, illustrations, cards and navigation.
3. Preserve the current Resume Reading, Bookmarks, Browse Library,
   Continue Studying and Question Bank presentation.
4. Preserve the existing mobile header and navigation appearance.
5. Preserve every existing theme's individual visual expression.
6. Do not replace the mobile home screen with an older design.
7. Do not simplify it into a generic responsive desktop/PWA dashboard.
8. Do not standardise the themes into one shared colour treatment.
9. Do not make visual changes without the user's explicit approval.

## Approved themes

All eight existing themes are approved:

- cream-light
- cream-dark
- teal-light
- teal-dark
- lavender-light
- lavender-dark
- textbook-light
- textbook-dark

Each theme must retain its current colours, typography, surfaces,
borders, card treatments and other visual characteristics.

The approval applies to all eight themes, not only Textbook Light.

## Protected implementation

### Home-screen structure
`frontend/src/main.ts`

The home-screen markup includes the welcome section, Resume Reading,
Bookmarks, Browse Library, Continue Studying and mobile navigation.
The Question Bank dashboard is also part of the approved experience.

### Layout and visual styling
`frontend/src/style.css`

The mobile dashboard shell and layout, card styling, responsive rules,
theme variables, theme-specific overrides and Android-specific
presentation rules contribute to the approved appearance.

### Theme registry
`themeOptions` in `frontend/src/main.ts`

The eight theme definitions listed above are part of the approved
design system.

## Rules for future development

- Functional fixes may proceed when they do not alter the approved
  visual design.
- Responsive fixes must preserve the approved mobile appearance.
- Theme changes must preserve each theme's existing identity.
- Android and PWA changes must not accidentally overwrite or regress
  the approved Android mobile experience.
- Changes to protected visual elements require explicit user approval.
- Before and after any approved visual modification, compare the
  result against the 25 November 2026 reference screenshot.
- Do not restore old mobile layouts merely because they exist in
  historical code or design files.

## Preservation rule

This document records the user's explicit design decision.
Future contributors and assistants must treat this design as the
official Clinical Crumbs mobile home screen unless the user
explicitly authorises a replacement or modification.
