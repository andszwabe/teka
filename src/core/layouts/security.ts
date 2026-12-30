import { Liquid, type FS } from 'liquidjs';
import type { LayoutValidationIssue } from './types';

export const MAX_TEMPLATE_BYTES = 128 * 1024;
export const MAX_STYLESHEET_BYTES = 128 * 1024;

export const SAFE_LIQUID_TAGS = new Set<string>([
  'if',
  'elsif',
  'else',
  'endif',
  'unless',
  'endunless',
  'case',
  'when',
  'endcase',
  'for',
  'endfor',
  'break',
  'continue',
  'assign',
  'capture',
  'endcapture',
  'increment',
  'decrement',
  'comment',
  'endcomment',
  'cycle',
]);

const FORBIDDEN_HTML_TAG_RE =
  /<\s*\/?\s*(?:script|iframe|object|embed|applet|style|link|meta|base|form|input|textarea|button|select|option|svg|math|template|noscript|frameset|frame|portal)\b/i;

const EVENT_HANDLER_ATTR_RE = /(?:^|[\s"'/])on[a-z]+\s*=/i;
const SRCDOC_ATTR_RE = /(?:^|[\s"'/])srcdoc\s*=/i;
const STYLE_ATTR_RE = /(?:^|[\s"'/])style\s*=/i;
const REMOTE_OR_UNSAFE_URL_RE =
  /\b(?:https?|ftp|ws|wss|javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|image\/svg\+xml|application\/xhtml\+xml)|(?:href|src|action|formaction|poster|xlink:href)\s*=\s*["']?\s*\/\//i;

const UNSAFE_FILTER_RE = /\|\s*(?:raw|safe|unescape)\b/i;
const LIQUID_TAG_RE = /\{%-?\s*([a-zA-Z_][a-zA-Z0-9_-]*)/g;
const LIQUID_OUTPUT_RE = /\{\{([\s\S]*?)\}\}/g;
const LIQUID_COMMENT_RE = /\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/gi;
const LIQUID_INLINE_COMMENT_RE = /\{%-?\s*#[\s\S]*?-?%\}/g;

const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:jpeg|jpg|png|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_APP_SCHEME_RE = /^(?:file:\/\/\/|thumb:\/\/|teka-portfolio:\/\/)/i;
const HAS_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtmlText(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates an image `src` attribute.
 * Permits raster `data:` URIs, `file:///`, `thumb://`, `teka-portfolio://`, and plain relative paths.
 * Blocks remote URLs, protocol-relative URLs, `javascript:`, `vbscript:`, HTML/SVG data URIs, and control chars.
 */
export function validateImageSrc(src: string): { ok: true } | { ok: false; reason: string } {
  if (typeof src !== 'string') {
    return { ok: false, reason: 'Image source must be a string.' };
  }
  const trimmed = src.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: 'Image source cannot be empty.' };
  }
  if (hasControlChars(trimmed)) {
    return { ok: false, reason: 'Image source contains invalid control characters.' };
  }
  if (trimmed.startsWith('//')) {
    return { ok: false, reason: 'Protocol-relative remote image URLs are not allowed.' };
  }
  if (SAFE_RASTER_DATA_URI_RE.test(trimmed)) {
    return { ok: true };
  }
  if (/^data:/i.test(trimmed)) {
    return { ok: false, reason: 'Only base64 raster data URIs (JPEG, PNG, WebP, GIF, AVIF) are allowed.' };
  }
  if (SAFE_APP_SCHEME_RE.test(trimmed)) {
    if (trimmed.includes('..')) {
      return { ok: false, reason: 'Image source cannot contain parent directory traversal.' };
    }
    return { ok: true };
  }
  if (HAS_SCHEME_RE.test(trimmed)) {
    return { ok: false, reason: `Image URL scheme is not allowed: ${trimmed.split(':')[0]}:` };
  }
  return { ok: true };
}

function stripLiquidComments(template: string): string {
  return template
    .replace(LIQUID_COMMENT_RE, '')
    .replace(LIQUID_INLINE_COMMENT_RE, '');
}

/** Static security audit of a Liquid template source before parsing/rendering. */
export function auditTemplateSource(template: string): LayoutValidationIssue[] {
  const issues: LayoutValidationIssue[] = [];
  if (typeof template !== 'string') {
    return [{ area: 'template', message: 'Template file must contain text.' }];
  }
  if (Buffer.byteLength(template, 'utf8') > MAX_TEMPLATE_BYTES) {
    issues.push({ area: 'template', message: 'Template file is larger than the 128 KB limit.' });
  }
  if (template.trim().length === 0) {
    issues.push({ area: 'template', message: 'Template file is empty.' });
    return issues;
  }

  const stripped = stripLiquidComments(template);

  // Check Liquid tags against allowlist (blocks include, render, layout, block, raw, liquid, etc.).
  LIQUID_TAG_RE.lastIndex = 0;
  let tagMatch: RegExpExecArray | null;
  const seenDisallowed = new Set<string>();
  while ((tagMatch = LIQUID_TAG_RE.exec(stripped)) !== null) {
    const tagName = tagMatch[1].toLowerCase();
    if (!SAFE_LIQUID_TAGS.has(tagName) && !seenDisallowed.has(tagName)) {
      seenDisallowed.add(tagName);
      issues.push({
        area: 'template',
        message: `Template uses disallowed tag "${tagName}".`,
      });
    }
  }

  // Check for raw/safe/unescape filters in both outputs and tag assignments.
  LIQUID_OUTPUT_RE.lastIndex = 0;
  let outputMatch: RegExpExecArray | null;
  while ((outputMatch = LIQUID_OUTPUT_RE.exec(stripped)) !== null) {
    if (UNSAFE_FILTER_RE.test(outputMatch[1])) {
      issues.push({
        area: 'template',
        message: 'Raw or unescaped output filters (raw, safe, unescape) are not allowed.',
      });
      break;
    }
  }
  if (UNSAFE_FILTER_RE.test(stripped) && !issues.some((i) => i.message.includes('Raw or unescaped'))) {
    issues.push({
      area: 'template',
      message: 'Raw or unescaped output filters (raw, safe, unescape) are not allowed.',
    });
  }

  // Check HTML markup embedded directly in the template.
  if (FORBIDDEN_HTML_TAG_RE.test(stripped)) {
    issues.push({
      area: 'template',
      message: 'Template contains a disallowed HTML element (such as script, iframe, style, form, or svg).',
    });
  }
  if (EVENT_HANDLER_ATTR_RE.test(stripped)) {
    issues.push({
      area: 'template',
      message: 'Template contains an inline event handler attribute (on*=).',
    });
  }
  if (SRCDOC_ATTR_RE.test(stripped)) {
    issues.push({ area: 'template', message: 'Template contains a disallowed srcdoc attribute.' });
  }
  if (STYLE_ATTR_RE.test(stripped)) {
    issues.push({
      area: 'template',
      message: 'Inline style attributes are not allowed in Layout templates. Use style.css instead.',
    });
  }
  if (REMOTE_OR_UNSAFE_URL_RE.test(stripped)) {
    issues.push({
      area: 'template',
      message: 'Template contains a remote or unsafe URL.',
    });
  }

  return issues;
}

/** Decodes CSS backslash hex escapes (e.g. `\69 ` -> `i`) so obfuscated `@import` cannot slip past checks. */
function decodeCssEscapes(css: string): string {
  return css
    .replace(/\\([0-9a-fA-F]{1,6})[\t\r\n\f ]?/g, (_, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
        return '\ufffd';
      }
      return String.fromCodePoint(codePoint);
    })
    .replace(/\\([^\r\n\f])/g, '$1');
}

function extractOpenTags(html: string): string[] {
  const tags: string[] = [];
  const re = /<[a-zA-Z][^>]*>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    tags.push(match[0]);
  }
  return tags;
}

function stripCssComments(css: string, replacement: string): { ok: true; text: string } | { ok: false } {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) return { ok: false };
      out += replacement;
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return { ok: true, text: out };
}

/** Static security audit of a Layout's `style.css` content. */
export function auditStylesheetSource(css: string): LayoutValidationIssue[] {
  const issues: LayoutValidationIssue[] = [];
  if (typeof css !== 'string') {
    return [{ area: 'style', message: 'Stylesheet must contain text.' }];
  }
  if (Buffer.byteLength(css, 'utf8') > MAX_STYLESHEET_BYTES) {
    issues.push({ area: 'style', message: 'Stylesheet is larger than the 128 KB limit.' });
  }

  const strippedSpaced = stripCssComments(css, ' ');
  const strippedCompact = stripCssComments(css, '');
  if (!strippedSpaced.ok || !strippedCompact.ok) {
    issues.push({ area: 'style', message: 'Stylesheet contains an unclosed comment.' });
    return issues;
  }

  const normalizedVariants = [
    decodeCssEscapes(strippedSpaced.text).toLowerCase(),
    decodeCssEscapes(strippedCompact.text).toLowerCase(),
  ];

  const rules: ReadonlyArray<{ pattern: RegExp; message: string }> = [
    { pattern: /<\/\s*style\b/, message: 'Stylesheet cannot close the style element.' },
    { pattern: /@import\b/, message: 'CSS @import is not allowed in Layouts.' },
    { pattern: /@font-face\b/, message: 'CSS @font-face is not allowed in Layouts; use the bundled font.' },
    { pattern: /@charset\b/, message: 'CSS @charset is not allowed in Layouts.' },
    { pattern: /@namespace\b/, message: 'CSS @namespace is not allowed in Layouts.' },
    { pattern: /\burl\s*\(/, message: 'CSS url() is not allowed in Layouts.' },
    { pattern: /\bimage-set\s*\(/, message: 'CSS image-set() is not allowed in Layouts.' },
    { pattern: /\bexpression\s*\(/, message: 'CSS expression() is not allowed in Layouts.' },
    { pattern: /-moz-binding\b/, message: 'CSS -moz-binding is not allowed in Layouts.' },
    { pattern: /\bbehavior\s*:/, message: 'CSS behavior is not allowed in Layouts.' },
    { pattern: /\b(?:javascript|vbscript)\s*:/, message: 'Unsafe script URL in CSS is not allowed.' },
    { pattern: /\b(?:https?|ftp|ws|wss)\s*:\/\//, message: 'Remote URLs are not allowed in CSS.' },
    { pattern: /["'(]\s*\/\//, message: 'Protocol-relative URLs are not allowed in CSS.' },
  ];

  for (const rule of rules) {
    if (normalizedVariants.some((variant) => rule.pattern.test(variant))) {
      issues.push({ area: 'style', message: rule.message });
    }
  }

  return issues;
}

const URL_ATTR_NAMES = new Set(['href', 'src', 'action', 'formaction', 'poster', 'xlink:href', 'data']);
const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function inspectOpenTagAttributes(tag: string): LayoutValidationIssue[] {
  const issues: LayoutValidationIssue[] = [];
  // Drop the opening "<tagName" and trailing ">".
  const inner = tag.replace(/^<\s*[a-zA-Z][a-zA-Z0-9:-]*/, '').replace(/\/?\s*>$/, '');
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(inner)) !== null) {
    const attrName = match[1].toLowerCase();
    const attrVal = match[2] ?? match[3] ?? match[4] ?? '';
    if (/^on[a-z]+$/.test(attrName)) {
      issues.push({
        area: 'render',
        message: 'Rendered output contains an inline event handler attribute.',
      });
    } else if (attrName === 'srcdoc') {
      issues.push({
        area: 'render',
        message: 'Rendered output contains a disallowed srcdoc attribute.',
      });
    } else if (attrName === 'style') {
      issues.push({
        area: 'render',
        message: 'Rendered output contains an inline style attribute.',
      });
    } else if (URL_ATTR_NAMES.has(attrName) && attrVal.length > 0) {
      const unescapedVal = attrVal
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;|&#34;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .trim();
      if (
        unescapedVal.startsWith('//') ||
        /^(?:https?|ftp|ws|wss|javascript|vbscript)\s*:/i.test(unescapedVal) ||
        /^data\s*:\s*(?:text\/html|image\/svg\+xml|application\/xhtml\+xml)/i.test(unescapedVal)
      ) {
        issues.push({
          area: 'render',
          message: 'Rendered output contains a remote or unsafe URL.',
        });
      }
    }
  }
  return issues;
}

/** Post-render security audit of the HTML fragment produced by a Liquid template. */
export function auditRenderedHtml(html: string): LayoutValidationIssue[] {
  const issues: LayoutValidationIssue[] = [];
  if (FORBIDDEN_HTML_TAG_RE.test(html)) {
    issues.push({
      area: 'render',
      message: 'Rendered output contains a disallowed HTML element.',
    });
  }

  // Inspect actual HTML opening tags and parsed attribute names/values so escaped user text
  // (including alt="... onerror=...") is not misflagged while real attributes are strictly audited.
  const seen = new Set(issues.map((i) => i.message));
  for (const tag of extractOpenTags(html)) {
    for (const issue of inspectOpenTagAttributes(tag)) {
      if (!seen.has(issue.message)) {
        seen.add(issue.message);
        issues.push(issue);
      }
    }
  }
  return issues;
}

const DENY_FS: FS = {
  exists: async () => false,
  existsSync: () => false,
  readFile: async () => {
    throw new Error('Filesystem access from Layout templates is disabled.');
  },
  readFileSync: () => {
    throw new Error('Filesystem access from Layout templates is disabled.');
  },
  resolve: () => {
    throw new Error('Filesystem access from Layout templates is disabled.');
  },
};

/**
 * Creates a locked-down LiquidJS instance:
 * - auto-escaping always enabled (`outputEscape: 'escape'`)
 * - `ownPropertyOnly: true` to block prototype access
 * - `strictFilters: true`
 * - filesystem stub that always throws
 * - all non-allowlisted tags (including `include`, `render`, `layout`, `block`, `raw`, `liquid`) removed
 */
export function createSafeLiquidEngine(): Liquid {
  const engine = new Liquid({
    outputEscape: 'escape',
    ownPropertyOnly: true,
    strictFilters: true,
    strictVariables: false,
    cache: false,
    fs: DENY_FS,
    relativeReference: false,
    parseLimit: MAX_TEMPLATE_BYTES,
    renderLimit: 250,
    memoryLimit: 16 * 1024 * 1024,
  });

  const tags = engine.tags as Record<string, unknown>;
  for (const tagName of Object.keys(tags)) {
    if (!SAFE_LIQUID_TAGS.has(tagName.toLowerCase())) {
      delete tags[tagName];
    }
  }

  return engine;
}

/** Parses and renders a Liquid template synchronously using a locked-down engine. */
export function renderTemplateSafe(template: string, context: Record<string, unknown>): string {
  const engine = createSafeLiquidEngine();
  return String(engine.parseAndRenderSync(template, context));
}
