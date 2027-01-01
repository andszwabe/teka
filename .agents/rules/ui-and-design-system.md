---
trigger: glob
description: "Strict monochromatic editorial UI aesthetic, serif + sans typography, 3-pane Google Drive layout, clean stacked cards, and Lightroom-familiar keyboard ergonomics"
globs: "src/renderer/**/*.tsx, src/renderer/**/*.ts, src/renderer/**/*.css"
---


# UI & Visual Design System

## 1. Monochromatic Editorial Aesthetic (Strict)
- Zero Gradients. Zero Decorative Colors. The UI exists strictly to frame fine-art photography without biasing the viewer's perception of painting colors.
- Palette: Pure neutral monochrome scale only — calibrated neutral light mode (off-white #F7F7F7 / white #FFFFFF surfaces, subtle 1px hairline borders #E2E2E2, near-black #141414 primary text, neutral gray #5E5E5E secondary text) and optional neutral dark gray mode (#1E1E1E / #262626 surfaces, zero blue tint).
- Color Exceptions (Functional Only): Only use restrained semantic color for destructive errors, crash-recovery alerts, or the toggleable Gamut Warning overlay in Loupe view. Everything else—selected states, badges, active tabs, buttons—uses monochrome contrast (inverted black/white pills, crisp borders, weight changes).
- The one personal exception (D-172): the vault's chosen accent colour, on the TEKA name, large titles, main buttons and progress bars only. Default is black and white.

## 2. Typography
- Large Headings (Years, Exhibition Titles, Artwork Titles, Modal Headers): Clean, refined Serif font (e.g., Newsreader, Instrument Serif, or Georgia fallback—bundled locally so the app works 100% offline).
- All UI Labels, Navigation, Metadata Inputs, Tables, Filenames: Clean, highly legible neutral Sans-Serif (Inter or system UI sans, tabular numerals tabular-nums for dimensions, years, and counts).
- Generous breathing room, crisp 1px hairlines, zero drop-shadow clutter, zero visual noise.

## 3. Core 3-Pane Layout (Google Drive–Inspired File Browser)
- Top Bar:
- Global Search Bar with inline filter controls (Year, Type: Artwork / View / Unclassified, Medium, Missing Web JPEG, Cloud Only).
- Primary action buttons: Open Archive, Ingest Folder, and Export (on-demand CSV / Share Pack).
- Left Pane (Navigation & View Switcher):
- Clean segmented View Switcher at the top:
- Folders (default): Exact on-disk hierarchy (2026 -> artwork & exhibition folders).
- Artworks: All single artworks across folders (grouped by artwork ID, filterable by year).
- Exhibitions: Lists exhibitions (Iptc4xmpExt:Event + exhibition folders); opening an exhibition displays BOTH its installation views AND every individual artwork linked to that exhibition (even when those artwork files live in separate artwork folders).
- Projects: Virtual collections driven by project:* XMP tags.
- Collapsible tree beneath (YYYY full year nodes -> child folders/projects).
- Center Pane (Gallery & Loupe):
- Virtualized, fast thumbnail grid served via custom thumb:// protocol (no Base64 IPC).
- Clean Stacked Cards by Default: Stacked files (RAW + Master + Web JPEG) render as one single card using the Web JPEG preview. Do NOT clutter cards with "stack" badges (since most items are stacked). Reveal individual constituent files only in the Right Details Pane (or if toggled in Advanced Settings).
- Unclassified Files Visibility: Non-documentation files, accompanying texts (.txt/.md/.docx), uncategorized images, and Drive conflict copies ((1)) must NEVER be hidden—display them cleanly with a subtle monochrome label (Unclassified, Text, Conflict copy). Events guessed from folder names carry the same kind of label (Unconfirmed).
- Disagreement Notice: Whenever trusted photos of an artwork or event disagree on a field, show a modest monochrome "Photos disagree" notice (`DisagreementsNotice`) in `DetailsPanel` and the artwork/event detail views listing each contested field, competing value, and file names. Show nothing when files agree; conflict copies are not voices; saved edits that agree clear it.
- Cloud-Only Files: Display a subtle outline cloud icon for SF_DATALESS items without triggering downloads.
- Right Pane (Details & Metadata Editor):
- Adapts cleanly to selection:
- Single Artwork: Title, Creation Year (4-digit), Dimensions (H × W × D cm), Medium, Shot Variant (crop, wall, detail, angle, verso), Caption, Linked Exhibitions/Projects, Photographer/Credit, constituent files list, and one-click "Copy Caption" (formatted Polish/English tombstone).
- Exhibition View: Exhibition Title, Year, Venue, Curator, Photographer, View Kind/Number, and interactive Works Visible checklist (selecting from indexed artworks + free text for other artists in group shows).
- Multi-Select: Batch edit shared fields or gather multiple shots under the same artwork in one action.
- Advanced Settings Drawer: Token naming template editor, folder structure presets, Web JPEG target resolution, TPDF dithering toggle, optional stack badges.

## 4. Guided Ingest & Keyboard Ergonomics
- Design keyboard shortcuts to feel familiar to Lightroom/Bridge users: Arrow keys to navigate, Space for instant Loupe preview, G for Grid, 1 = Artwork, 2 = Exhibition View, X = Exclude, Cmd/Ctrl+K = Search.
- Classify First, Describe Second: In Guided Ingest, let users rapidly classify incoming photos (Single Artwork / Exhibition View / Exclude) BEFORE filling metadata, so each image opens with the exact right form. Provide a session-scoped list of artworks already entered so multiple shots of one painting (wall/crop/detail) link with one click.
