# Text + photo (`opener`)

Built-in TEKA portfolio Layout for intro slides, project openers, vertical-or-square lead works, and text continuations.
Sizes below are on a 1280×720 page; A4 landscape scales them to the page.

## Variants

- `photo-right` (default) — text on the left, photo aligned to the top right. A landscape photo (wider than 1.15:1) starts level with the body text. The artwork details (`text.meta`) are the first body line; a photo's own caption sits under the photo.
- `text-only` — one reading column; continuation pages use two columns. No photo.
- `intro` — name in upright type, introduction below it, contact near the bottom, photo on the right. Text starts at 13px and can step down to 11px.
- `photo-only` — no text, one large photo from the left (a vertical photo is centred), caption below when there is one.

## Template variables

- `slide.id`, `slide.role`, `slide.variant`, `slide.tier`, `slide.kind`, `slide.pageIndex`
- `text.title`, `text.year`, `text.meta`, `text.paragraphs`, `text.description`, `text.contact`
- `images[].src`, `images[].alt`, `images[].ratio`, `images[].fit`, `images[].title`, `images[].description`, `images[].paragraphs`, `images[].caption`
- `theme.background`, `theme.foreground`, `theme.format`

Paragraphs are split on blank lines; single line breaks are kept with `white-space: pre-line`.

## CSS custom properties

Provided by TEKA on every slide:

- `--slide-bg`, `--slide-fg`, `--slide-fg-muted`
- `--slide-ux`, `--slide-uy` (one unit of the 1280×720 page, per direction)
- `--slide-margin`, `--slide-gutter`
- `--slide-title-size` (`34px`), `--slide-intro-title-size` (`39px`), `--slide-body-size` (`14px`, `13px` on A4), `--slide-caption-size` (`12px`, `11px` on A4)
- `--teka-img-0-ratio` (the photo's width divided by its height)

## Customising

Use **Customise Layout** in Portfolio mode to copy this folder into `.teka/layouts/<new-id>/`, edit `layout.json`, `template.liquid`, and `style.css`, and assign the new Layout to the `opener` role in a version.

## Safety rules

- Output escaping is always enabled; never use `| raw`, `| safe`, or `| unescape`.
- Do not use `include`, `render`, `layout`, `block`, or `raw` tags.
- Do not add `<script>`, `<iframe>`, `<svg>`, inline event handlers, CSS `@import`, `@font-face`, or remote URLs.
- Keep all CSS selectors scoped to your Layout class.
- Artworks are never cropped by default (`object-fit: contain`).
