# Two photos (`pair`)

Built-in TEKA portfolio Layout for placing two photos side by side at equal visual height, with each photo's caption below it.

## Variants

- `equal-height` — both photos share one height and the same top edge, without cropping. On a 1280×720 page the first starts at x=49, the second ends at x=1231, and the space left over (at least 16) separates them. The height is at most 641.

There is no page header. Each photo has its own caption (title, then details) under it, left aligned, at most three lines. When both photos show one artwork, its title and short description go into the first photo's caption.

## Template variables

- `slide.id`, `slide.role`, `slide.variant`, `slide.tier`, `slide.kind`, `slide.pageIndex`
- `text.title`, `text.year`, `text.meta`, `text.paragraphs`, `text.description`, `text.contact`
- `images[].src`, `images[].alt`, `images[].ratio`, `images[].fit`, `images[].title`, `images[].description`, `images[].paragraphs`, `images[].caption`
- `theme.background`, `theme.foreground`, `theme.format`

## CSS custom properties

- `--slide-bg`, `--slide-fg`, `--slide-fg-muted`
- `--slide-ux`, `--slide-uy` (one unit of the 1280×720 page, per direction)
- `--slide-margin`, `--slide-gutter`
- `--slide-title-size`, `--slide-body-size`, `--slide-caption-size`
- `--teka-img-0-ratio`, `--teka-img-1-ratio` (numeric aspect ratios set by the renderer)

## Customising

Use **Customise Layout** in Portfolio mode to copy this folder into `.teka/layouts/<new-id>/`, edit its files, and assign it to the `pair` role in a version.

## Safety rules

- Output escaping is always enabled; never use `| raw`, `| safe`, or `| unescape`.
- Do not use `include`, `render`, `layout`, `block`, or `raw` tags.
- Do not add `<script>`, `<iframe>`, `<svg>`, inline event handlers, CSS `@import`, `@font-face`, or remote URLs.
- Keep all CSS selectors scoped to your Layout class.
