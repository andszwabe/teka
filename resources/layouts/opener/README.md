# Text + photo (`opener`)

Built-in TEKA portfolio Layout for intro slides, project openers, vertical-or-square lead works, and text-only continuations.

## Variants

- `photo-right` — 45% left text column, 24px gutter, artwork photo on the right with optional caption below. When there is no text, the photo centres on the page.
- `text-only` — single reading column for short and medium text (`S`, `M`), two balanced columns for long and continuation text (`L`, `XL`).

## Template variables

- `slide.id`, `slide.role`, `slide.variant`, `slide.tier`, `slide.kind`, `slide.pageIndex`
- `text.title`, `text.description`, `text.contact`
- `images[].src`, `images[].alt`, `images[].ratio`, `images[].fit`, `images[].title`, `images[].description`, `images[].caption`
- `theme.background`, `theme.foreground`, `theme.format`

## CSS custom properties

Provided by TEKA on every slide:

- `--slide-bg`, `--slide-fg`, `--slide-fg-muted`
- `--slide-margin` (`48px`), `--slide-gutter` (`24px`)
- `--slide-title-size`, `--slide-body-size` (`18px` / `16px` / `14px` by text tier), `--slide-caption-size`

## Customising

Use **Customise Layout** in Portfolio mode to copy this folder into `.teka/layouts/<new-id>/`, edit `layout.json`, `template.liquid`, and `style.css`, and assign the new Layout to the `opener` role in a version.

## Safety rules

- Output escaping is always enabled; never use `| raw`, `| safe`, or `| unescape`.
- Do not use `include`, `render`, `layout`, `block`, or `raw` tags.
- Do not add `<script>`, `<iframe>`, `<svg>`, inline event handlers, CSS `@import`, `@font-face`, or remote URLs.
- Keep all CSS selectors scoped to your Layout class.
- Artworks are never cropped by default (`object-fit: contain`).
