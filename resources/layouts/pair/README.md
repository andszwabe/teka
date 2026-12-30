# Two photos (`pair`)

Built-in TEKA portfolio Layout for placing two photos side by side at equal visual height, with each photo's caption below it.

## Variants

- `equal-height` — proportions the two image columns by their aspect ratios (`--teka-img-0-ratio` and `--teka-img-1-ratio`) so both photos share a clean equal height across a 24px gutter without cropping.

## Template variables

- `slide.id`, `slide.role`, `slide.variant`, `slide.tier`, `slide.kind`, `slide.pageIndex`
- `text.title`, `text.description`, `text.contact`
- `images[].src`, `images[].alt`, `images[].ratio`, `images[].fit`, `images[].title`, `images[].description`, `images[].caption`
- `theme.background`, `theme.foreground`, `theme.format`

## CSS custom properties

- `--slide-bg`, `--slide-fg`, `--slide-fg-muted`
- `--slide-margin` (`48px`), `--slide-gutter` (`24px`)
- `--slide-title-size`, `--slide-body-size`, `--slide-caption-size`
- `--teka-img-0-ratio`, `--teka-img-1-ratio` (numeric aspect ratios set by the renderer)

## Customising

Use **Customise Layout** in Portfolio mode to copy this folder into `.teka/layouts/<new-id>/`, edit its files, and assign it to the `pair` role in a version.

## Safety rules

- Output escaping is always enabled; never use `| raw`, `| safe`, or `| unescape`.
- Do not use `include`, `render`, `layout`, `block`, or `raw` tags.
- Do not add `<script>`, `<iframe>`, `<svg>`, inline event handlers, CSS `@import`, `@font-face`, or remote URLs.
- Keep all CSS selectors scoped to your Layout class.
