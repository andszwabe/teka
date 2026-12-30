# One wide photo (`wide`)

Built-in TEKA portfolio Layout for horizontal artworks and installation views.

## Variants

- `text-below` — large photo from the left (at most 1182×641 on a 1280×720 page) with its caption directly underneath, at most three lines.
- `text-left` — chosen by hand or for medium-length text: text column on the left, photo on the right, on the same grid as Text + photo.
- `full-bleed` — the photo fills the page and may be cropped. No text and no caption are shown.

## Template variables

- `slide.id`, `slide.role`, `slide.variant`, `slide.tier`, `slide.kind`, `slide.pageIndex`
- `text.title`, `text.year`, `text.meta`, `text.paragraphs`, `text.description`, `text.contact`
- `images[].src`, `images[].alt`, `images[].ratio`, `images[].fit`, `images[].title`, `images[].description`, `images[].paragraphs`, `images[].caption`
- `theme.background`, `theme.foreground`, `theme.format`

## CSS custom properties

- `--slide-bg`, `--slide-fg`, `--slide-fg-muted`
- `--slide-ux`, `--slide-uy` (one unit of the 1280×720 page, per direction)
- `--slide-margin`, `--slide-gutter`
- `--slide-title-size` (`34px`), `--slide-body-size` (`14px`, `13px` on A4), `--slide-caption-size` (`12px`, `11px` on A4)

## Customising

Use **Customise Layout** in Portfolio mode to copy this folder into `.teka/layouts/<new-id>/`, edit its files, and assign it to the `wide` role in a version.

## Safety rules

- Output escaping is always enabled; never use `| raw`, `| safe`, or `| unescape`.
- Do not use `include`, `render`, `layout`, `block`, or `raw` tags.
- Do not add `<script>`, `<iframe>`, `<svg>`, inline event handlers, CSS `@import`, `@font-face`, or remote URLs.
- Keep all CSS selectors scoped to your Layout class.
- Artworks are never cropped by default (`object-fit: contain`); `full-bleed` is the exception.
