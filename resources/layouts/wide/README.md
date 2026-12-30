# One wide photo (`wide`)

Built-in TEKA portfolio Layout for horizontal artworks and installation views.

## Variants

- `text-below` — large centred photo with a compact title, description, and caption band underneath.
- `text-left` — 32% left text column, 24px gutter, wide photo on the right with optional caption below.
- `full-bleed` — edge-to-edge canvas with zero margins; if a title or caption is enabled, a minimal strip sits below the image frame so artwork pixels are never covered.

## Template variables

- `slide.id`, `slide.role`, `slide.variant`, `slide.tier`, `slide.kind`, `slide.pageIndex`
- `text.title`, `text.description`, `text.contact`
- `images[].src`, `images[].alt`, `images[].ratio`, `images[].fit`, `images[].title`, `images[].description`, `images[].caption`
- `theme.background`, `theme.foreground`, `theme.format`

## CSS custom properties

- `--slide-bg`, `--slide-fg`, `--slide-fg-muted`
- `--slide-margin` (`48px`), `--slide-gutter` (`24px`)
- `--slide-title-size`, `--slide-body-size` (`18px` / `16px` / `14px` by text tier), `--slide-caption-size`

## Customising

Use **Customise Layout** in Portfolio mode to copy this folder into `.teka/layouts/<new-id>/`, edit its files, and assign it to the `wide` role in a version.

## Safety rules

- Output escaping is always enabled; never use `| raw`, `| safe`, or `| unescape`.
- Do not use `include`, `render`, `layout`, `block`, or `raw` tags.
- Do not add `<script>`, `<iframe>`, `<svg>`, inline event handlers, CSS `@import`, `@font-face`, or remote URLs.
- Keep all CSS selectors scoped to your Layout class.
- Artworks are never cropped by default (`object-fit: contain`).
