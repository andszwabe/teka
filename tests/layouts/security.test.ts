import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LayoutSecurityError,
  auditRenderedHtml,
  auditStylesheetSource,
  auditTemplateSource,
  loadBuiltInLayouts,
  loadLayoutFromDir,
  renderDeck,
  renderSlide,
  validateImageSrc,
  validateLayout,
  type LoadedLayout,
} from '../../src/core/layouts';
import { buildAllVariantsFixtureDeck, VALIDATION_PIXEL_PNG } from './fixtures';

describe('Layouts security and fallback handling', () => {
  it('auto-escapes HTML, script, attribute, and Liquid injection in all text fields', () => {
    const deck = buildAllVariantsFixtureDeck('16:9');
    const payload = '<script>alert("xss")</script><img src=x onerror=alert(1)>{{ 7 | times: 7 }}';
    deck.versionName = `Portfolio ${payload}`;
    deck.slides[0].text = {
      title: payload,
      description: `Line one ${payload}\n\nLine two <b>bold</b>`,
      contact: payload,
    };
    deck.slides[0].images[0] = {
      ...deck.slides[0].images[0],
      alt: payload,
      title: payload,
      caption: payload,
      description: payload,
      showTitle: true,
      showCaption: true,
      showDescription: true,
    };

    const rendered = renderDeck(deck, { fontMode: 'none' });
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).not.toContain('<img src=x onerror=alert(1)>');
    expect(rendered.html).not.toContain('<b>bold</b>');
    // Escaped text must survive visibly, and Liquid expression inside user data must not execute.
    expect(rendered.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(rendered.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(rendered.html).toContain('alt="&lt;script&gt;alert(&#34;xss&#34;)&lt;/script&gt;');
    expect(rendered.html).toContain('{{ 7 | times: 7 }}');
    expect(rendered.html).not.toContain('>49<');
  });

  it('rejects remote, protocol-relative, script, and SVG/HTML data URLs in image.src', () => {
    const badUrls = [
      'https://example.invalid/photo.jpg',
      'http://example.invalid/photo.jpg',
      '//example.invalid/photo.jpg',
      'ftp://example.invalid/photo.jpg',
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'file:///vault/../etc/passwd',
      '   ',
      'file:///a\nb.jpg',
    ];

    for (const url of badUrls) {
      expect(validateImageSrc(url).ok, url).toBe(false);
    }

    const goodUrls = [
      VALIDATION_PIXEL_PNG,
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      'file:///home/user/vault/work_web.jpg',
      'thumb://abc123',
      'teka-portfolio://sh_001',
      'images/work_web.jpg',
    ];
    for (const url of goodUrls) {
      expect(validateImageSrc(url).ok, url).toBe(true);
    }

    const deck = buildAllVariantsFixtureDeck('16:9');
    deck.slides[0].images[0].src = 'https://example.invalid/remote.jpg';
    expect(() => renderSlide(deck.slides[0])).toThrow(LayoutSecurityError);
  });

  it('blocks unsafe Liquid tags, raw/safe filters, scripts, inline styles, and remote URLs in templates', () => {
    const badTemplates = [
      '{% include "secret" %}',
      '{% render "other" %}',
      '{% layout "base" %}',
      '{% raw %}{{ text.title }}{% endraw %}',
      '{% liquid assign x = 1 %}',
      '<div>{{ text.title | raw }}</div>',
      '<div>{{ text.title | safe }}</div>',
      '<div>{{ text.title | unescape }}</div>',
      '<script>alert(1)</script>',
      '<iframe src="about:blank"></iframe>',
      '<svg><circle r="10"/></svg>',
      '<div onclick="alert(1)">{{ text.title }}</div>',
      '<div style="color:red">{{ text.title }}</div>',
      '<img src="https://example.invalid/a.jpg" alt="x">',
      '<a href="//example.invalid/x">x</a>',
    ];

    for (const tpl of badTemplates) {
      const issues = auditTemplateSource(tpl);
      expect(issues.length, tpl).toBeGreaterThan(0);
    }
  });

  it('blocks CSS @import (including comment/escape obfuscation), url(), @font-face, and </style>', () => {
    const badStyles = [
      '@import url("https://example.invalid/a.css");',
      '@im/* bypass */port "a.css";',
      '@\\69 mport "a.css";',
      '@font-face { font-family: X; }',
      '.a { background: url(https://example.invalid/x.png); }',
      '.a { background: image-set("a.png" 1x); }',
      '.a { width: expression(alert(1)); }',
      '.a { -moz-binding: url("x"); }',
      '.a { behavior: url("x"); }',
      '.a { color: red; } </style><script>alert(1)</script>',
      '/* unclosed comment',
    ];

    for (const css of badStyles) {
      const issues = auditStylesheetSource(css);
      expect(issues.length, css).toBeGreaterThan(0);
    }
  });

  it('post-render audit catches real unsafe HTML attributes while allowing escaped user text', () => {
    const unsafeFragments = [
      '<div onclick="alert(1)">x</div>',
      '<div style="color:red">x</div>',
      '<iframe srcdoc="x"></iframe>',
      '<a href="javascript:alert(1)">x</a>',
      '<img src="https://example.invalid/a.jpg" alt="x">',
      '<img src="//example.invalid/a.jpg" alt="x">',
      '<script>alert(1)</script>',
    ];
    for (const frag of unsafeFragments) {
      expect(auditRenderedHtml(frag).length, frag).toBeGreaterThan(0);
    }

    const safeEscaped =
      `<img src="${VALIDATION_PIXEL_PNG}" alt="&lt;img src=x onerror=alert(1)&gt;"><p>Text with https://example.invalid literal.</p>`;
    expect(auditRenderedHtml(safeEscaped)).toEqual([]);
  });

  it('rejects broken custom Layouts and falls back to the built-in Layout with a plain-English warning', () => {
    const builtIns = loadBuiltInLayouts();
    const deck = buildAllVariantsFixtureDeck('16:9');
    const slide = { ...deck.slides[0], layoutId: 'custom-broken' };

    const badCustom: LoadedLayout = {
      id: 'custom-broken',
      dirPath: '/tmp/custom-broken',
      builtIn: false,
      manifest: { ...builtIns.opener.manifest, id: 'custom-broken', name: 'Broken Custom' },
      template: '<div>{% include "evil" %}{{ text.title }}</div>',
      style: '.teka-layout-custom-broken { color: inherit; }',
      readme: null,
    };

    expect(validateLayout(badCustom).valid).toBe(false);

    const rendered = renderSlide(slide, {
      builtInLayouts: builtIns,
      customLayouts: [badCustom],
    });
    expect(rendered.fallbackUsed).toBe(true);
    expect(rendered.layoutId).toBe('opener');
    expect(rendered.warnings).toHaveLength(1);
    expect(rendered.warnings[0].kind).toBe('layout-fallback');
    expect(rendered.warnings[0].message).toContain('used the built-in');

    // Missing custom layout also falls back cleanly.
    const missing = renderSlide(slide, { builtInLayouts: builtIns, customLayouts: [] });
    expect(missing.fallbackUsed).toBe(true);
    expect(missing.warnings[0].kind).toBe('layout-fallback');
    expect(missing.warnings[0].message).toContain('could not be found');

    // Wrong-role custom layout also falls back cleanly.
    const wrongRole: LoadedLayout = {
      ...builtIns.pair,
      id: 'custom-broken',
      builtIn: false,
      manifest: { ...builtIns.pair.manifest, id: 'custom-broken', name: 'Pair Custom' },
    };
    const roleMismatch = renderSlide(slide, {
      builtInLayouts: builtIns,
      customLayouts: [wrongRole],
    });
    expect(roleMismatch.fallbackUsed).toBe(true);
    expect(roleMismatch.warnings[0].kind).toBe('layout-fallback');
    expect(roleMismatch.warnings[0].message).toContain('is for "pair" slides');
  });

  it('rejects syntax errors in custom Layout files loaded from disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-layout-bad-'));
    try {
      const dir = path.join(tmpDir, 'bad-syntax');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'layout.json'),
        JSON.stringify({
          schema: 1,
          id: 'bad-syntax',
          name: 'Bad Syntax',
          role: 'opener',
          variants: ['photo-right'],
          images: { min: 0, max: 1 },
          textTiers: ['none', 'S'],
        }),
      );
      fs.writeFileSync(path.join(dir, 'template.liquid'), '<div>{% if text.title %}unclosed</div>');
      fs.writeFileSync(path.join(dir, 'style.css'), '.bad { color: inherit; }');

      const result = loadLayoutFromDir(dir, { expectedId: 'bad-syntax' });
      expect(result.layout).toBeNull();
      expect(result.validation.valid).toBe(false);
      expect(result.validation.summary).toContain('This Layout could not be used:');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('emits zero network URLs and a strict Content-Security-Policy even with inline fonts', () => {
    const deck = buildAllVariantsFixtureDeck('16:9');
    const rendered = renderDeck(deck, { fontMode: 'inline', mode: 'sheet' });

    expect(rendered.html).toContain('http-equiv="Content-Security-Policy"');
    expect(rendered.html).toContain("default-src 'none'");
    expect(rendered.html).toContain("script-src 'none'");
    expect(rendered.html).toContain("connect-src 'none'");
    expect(rendered.html).not.toMatch(/https?:\/\//i);
    expect(rendered.html).not.toMatch(/<script\b/i);
    expect(rendered.html).not.toMatch(/@import\b/i);
  });
});
