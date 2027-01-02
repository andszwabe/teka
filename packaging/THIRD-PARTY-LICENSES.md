# Third-Party Licenses

TEKA itself is Copyright (C) 2026 Andrzej Szwabe and licensed under AGPL-3.0-only (see `LICENSE`). It uses and
distributes the third-party components below, each under its own license. Versions are those pinned by
`package-lock.json` and the release workflows.

## Summary

| Component | Version | License | Source |
| :--- | :--- | :--- | :--- |
| Electron (includes Chromium, Node.js, FFmpeg) | 45.8.2 | MIT; bundled components under their own licenses (FFmpeg: LGPL-2.1-or-later) | https://github.com/electron/electron/tree/v45.8.2 |
| ExifTool, by Phil Harvey (via `exiftool-vendored.pl`) | 13.64 | Artistic License or GPL (same terms as Perl) | https://github.com/exiftool/exiftool/tree/13.64 and https://exiftool.org/ |
| `exiftool-vendored` | 39.6.0 | MIT | https://github.com/photostructure/exiftool-vendored.js/tree/39.6.0 |
| `batch-cluster` | 19.6.0 | MIT | https://registry.npmjs.org/batch-cluster/-/batch-cluster-19.6.0.tgz |
| `@photostructure/tz-lookup` | 11.8.0 | CC0-1.0 | https://registry.npmjs.org/@photostructure/tz-lookup/-/tz-lookup-11.8.0.tgz |
| `luxon` | 3.7.2 | MIT | https://github.com/moment/luxon/tree/3.7.2 |
| `he` | 1.2.0 | MIT | https://github.com/mathiasbynens/he/tree/v1.2.0 |
| Relocatable Perl (macOS and Linux release builds) | Perl 5.44.0 (build 5.44.0.1) | Artistic License or GPL-1.0-or-later | https://github.com/skaji/relocatable-perl/releases/tag/5.44.0.1 and https://www.cpan.org/src/5.0/perl-5.44.0.tar.gz |
| `sharp` and `@img/sharp-*` | 0.35.6 | Apache-2.0 | https://github.com/lovell/sharp/tree/v0.35.6 |
| libvips and its dependencies (`@img/sharp-libvips-*`) | 1.3.4 | LGPL-3.0-or-later (package); libvips is LGPL-2.1-or-later | https://github.com/lovell/sharp-libvips/tree/v1.3.4 and https://github.com/libvips/libvips |
| `@img/colour` | 1.1.0 | MIT | https://registry.npmjs.org/@img/colour/-/colour-1.1.0.tgz |
| `detect-libc` | 2.1.2 | Apache-2.0 | https://github.com/lovell/detect-libc/tree/v2.1.2 |
| `semver` | 7.8.6 | ISC | https://github.com/npm/node-semver/tree/v7.8.6 |
| `electron-updater` | 6.8.11 | MIT | https://registry.npmjs.org/electron-updater/-/electron-updater-6.8.11.tgz |
| `builder-util-runtime` | 9.7.0 | MIT | https://registry.npmjs.org/builder-util-runtime/-/builder-util-runtime-9.7.0.tgz |
| OpenCV, WebAssembly build (`opencv-wasm`) | 4.3.0-10 | BSD-3-Clause | https://github.com/echamudi/opencv-wasm and https://github.com/opencv/opencv/tree/4.3.0 |
| `better-sqlite3` (includes SQLite, public domain) | 13.2.0 | MIT | https://github.com/WiseLibs/better-sqlite3/tree/v13.2.0 |
| React, React DOM, Scheduler | 19.3.1 / 0.28.0 | MIT | https://github.com/facebook/react/tree/v19.3.1 |
| `@tanstack/react-virtual`, `@tanstack/virtual-core` | 3.15.4 / 3.22.2 | MIT | https://github.com/TanStack/virtual |
| Tailwind CSS (generated styles) | 4.3.5 | MIT | https://github.com/tailwindlabs/tailwindcss/tree/v4.3.5 |
| Inter font (via `@fontsource/inter`) | 5.3.0 | SIL OFL 1.1 | https://github.com/rsms/inter |
| Newsreader font (via `@fontsource/newsreader`) | 5.3.0 | SIL OFL 1.1 | https://github.com/productiontype/Newsreader |
| Source Serif 4 font (via `@fontsource/source-serif-4`) | 5.x | SIL OFL 1.1 | https://github.com/adobe-fonts/source-serif |
| Work Sans font (via `@fontsource/work-sans`) | 5.x | SIL OFL 1.1 | https://github.com/weiweihuanghuang/Work-Sans |
| PDQ perceptual hash (algorithm, reimplemented in TypeScript) | — | BSD-3-Clause | https://github.com/facebook/ThreatExchange/tree/main/pdq |
| GeoNames city and country data | — | CC BY 4.0 | https://www.geonames.org/ |
| `heic-decode` | 2.1.0 | ISC | https://github.com/catdad-experiments/heic-decode |
| `libheif-js` (`libheif`, `libde265`) | 1.23.5 | LGPL-3.0 | https://github.com/catdad-experiments/libheif-js |
| `liquidjs` | 10.31.2 | MIT | https://github.com/harttle/liquidjs/tree/v10.31.2 |
| PDF.js (`pdfjs-dist`) | 6.5.438 | Apache-2.0 | https://github.com/mozilla/pdf.js/tree/v6.5.438 |
| `commander` | 5.1.0 | MIT | https://github.com/tj/commander.js/tree/v5.1.0 |
| Tesseract OCR and its language data (Linux only) | 5.3.4 | Apache-2.0 | https://github.com/tesseract-ocr/ |
| Leptonica (Linux only) | liblept 5.0.4 | BSD 2-Clause | https://github.com/DanBloomberg/leptonica |

The Linux packages carry Tesseract, Leptonica and the English, Polish, German, Danish and Norwegian language data
under `resources/ocr/linux-x64/`, with their copyright and licence notices in its `licenses/` folder.

PDF.js's character maps, substitute fonts and picture decoders ship under `resources/pdfjs/`, each folder with the
licence files that cover it.

License files shipped by the npm packages remain next to their code inside the application package. Electron's own
`LICENSE` and `LICENSES.chromium.html` are part of the Electron distribution at the source link above.

## Data and color profiles

### GeoNames

> This product includes data from GeoNames (https://www.geonames.org/), licensed under the Creative Commons Attribution
> 4.0 International License (https://creativecommons.org/licenses/by/4.0/). The data has been filtered and converted to
> JSON.

### ICC profiles

The bundled `profiles/sRGB-v2-compact.icc` and the other ICC profiles TEKA writes are generated by TEKA's own code
(`src/core/imaging/icc-profiles.ts`) and are marked in the profile as public domain (CC0).

---

## `heic-decode` (version 2.1.0)

- **License:** ISC License
- **Author:** Kiril Vatev
- **Source repository:** https://github.com/catdad-experiments/heic-decode
- **Unpacked location in packaged builds:** `resources/app.asar.unpacked/node_modules/heic-decode/`

```text
ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

---

## `libheif-js` (version 1.23.5) — WebAssembly build of `libheif` and `libde265`

- **License:** GNU Lesser General Public License, version 3.0 (`LGPL-3.0`), incorporating the GNU General Public License, version 3.0 (`GPL-3.0`); sample/wrapper portions MIT where noted upstream.
- **Author / packaging:** Kiril Vatev (`libheif-js`), Struktur AG (`libheif`, `libde265`)

### Notice under LGPL-3.0 §4(a)

TEKA uses `libheif-js` (a WebAssembly compilation of `libheif` and `libde265`) as a fallback decoder for HEIC/HEIF raster images. The library and its use within TEKA are covered by the GNU Lesser General Public License, version 3.0 (`LGPL-3.0`).

### License Texts (LGPL-3.0 §4(b))

Verbatim copies of the governing license texts ship alongside this notice in the packaged application's `resources` directory:

- `resources/licenses/libheif-LGPL-3.0-GPL-3.0.txt` (full GNU LGPL-3.0, GNU GPL-3.0, and MIT texts from `libheif-js/libheif-wasm/LICENSE`)
- `resources/app.asar.unpacked/node_modules/libheif-js/LICENSE`
- `resources/app.asar.unpacked/node_modules/libheif-js/libheif-wasm/LICENSE`

Canonical Free Software Foundation license texts (these also apply to libvips above):

- GNU LGPL v3.0: https://www.gnu.org/licenses/lgpl-3.0.txt
- GNU GPL v3.0: https://www.gnu.org/licenses/gpl-3.0.txt

### Source Availability Statement (LGPL-3.0 §4(d))

TEKA ships an unmodified upstream build of `libheif-js@1.23.5`. Source is available from upstream:

- the distributed package: https://registry.npmjs.org/libheif-js/-/libheif-js-1.23.5.tgz
- `libheif-js` and its build scripts, which pin the library versions: https://github.com/catdad-experiments/libheif-js
- `libheif`: https://github.com/strukturag/libheif
- `libde265`: https://github.com/strukturag/libde265

### Unpacked, Replaceable Decoder Files Outside `app.asar`

To preserve user ability to inspect, debug, or replace the LGPL-3.0 decoder with a compatible modified version without repacking `app.asar`, the decoder module and WebAssembly binary are unpacked outside `app.asar`:

- `resources/app.asar.unpacked/node_modules/libheif-js/libheif-wasm/libheif.wasm`
- `resources/app.asar.unpacked/node_modules/libheif-js/libheif-wasm/libheif-bundle.js`
- `resources/app.asar.unpacked/node_modules/heic-decode/`

The `sharp` / libvips native libraries are likewise unpacked under `resources/app.asar.unpacked/node_modules/@img/`
and can be replaced.

---

## MIT License

Applies to the components marked MIT above, including:

- Electron — Copyright (c) Electron contributors; Copyright (c) 2013-2020 GitHub Inc.
- React, React DOM, Scheduler — Copyright (c) Meta Platforms, Inc. and affiliates.
- TanStack Virtual — Copyright (c) Tanner Linsley
- Tailwind CSS — Copyright (c) Tailwind Labs, Inc.
- better-sqlite3 — Copyright (c) Joshua Wise
- exiftool-vendored, batch-cluster — Copyright (c) Matthew McEachen
- liquidjs — Copyright (c) 2016 Jun Yang
- commander — Copyright (c) 2011 TJ Holowaychuk

```text
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## BSD 3-Clause License

Applies to OpenCV (Copyright (C) OpenCV Foundation and contributors) and PDQ (Copyright (c) Meta Platforms, Inc. and
affiliates).

```text
Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
   disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote
   products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## SIL Open Font License 1.1

- Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)
- Copyright 2020 The Newsreader Project Authors (http://github.com/productiontype/Newsreader)
- Copyright 2014 The Source Serif 4 Project Authors (https://github.com/adobe-fonts/source-serif)
- Copyright 2019 The Work Sans Project Authors (https://github.com/weiweihuanghuang/Work-Sans)

```text
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
