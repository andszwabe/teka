import fs from 'node:fs';
import { protocol } from 'electron';
import type { ArchiveService } from '../core/archive-service';
import type { ThumbnailVariant } from '../shared/types';
import { PORTFOLIO_SCHEME, type PortfolioImageRegistry } from './portfolio/images';

export function registerThumbSchemePrivilege(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'thumb',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
      },
    },
    {
      scheme: PORTFOLIO_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function registerPortfolioProtocolHandler(imageRegistry: PortfolioImageRegistry): void {
  protocol.handle(PORTFOLIO_SCHEME, (request) => imageRegistry.handleProtocolRequest(request));
}

export function resolveIncomingPreviewMaxEdge(sizeParam: string | null): number {
  if (sizeParam === 'view') return 2400;
  if (sizeParam === 'large') return 1200;
  return 420;
}

export function registerThumbProtocolHandler(archiveService: ArchiveService): void {
  protocol.handle('thumb', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === 'incoming') {
        const rawPath = url.searchParams.get('path');
        if (!rawPath) {
          return new Response('Missing incoming file path', { status: 400 });
        }
        const sizeParam = url.searchParams.get('size');
        const maxEdge = resolveIncomingPreviewMaxEdge(sizeParam);
        const preview = await archiveService.getIncomingPreview(rawPath, maxEdge);
        if (preview.status === 'forbidden') {
          return new Response('Forbidden incoming path', { status: 403 });
        }
        if (preview.status === 'cloud_only') {
          return new Response('Cloud only', { status: 404, headers: { 'X-Teka-Status': 'cloud_only' } });
        }
        if (preview.status !== 'ready') {
          return new Response('Missing or unsupported incoming file', { status: 404 });
        }
        return new Response(new Uint8Array(preview.buffer), {
          status: 200,
          headers: {
            'Content-Type': preview.mimeType,
            'Content-Length': String(preview.buffer.byteLength),
          },
        });
      }

      if (url.hostname === 'image') {
        const segments = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
        if (segments.length !== 2) {
          return new Response('Invalid image path', { status: 400 });
        }
        const category = decodeURIComponent(segments[0]);
        const fileName = decodeURIComponent(segments[1]);
        const result = archiveService.getFunctionalImageFile(category, fileName);
        if (result.status === 'forbidden') {
          return new Response('Forbidden image path', { status: 403 });
        }
        if (result.status !== 'ready') {
          return new Response('Image not found', { status: 404 });
        }
        const buf = await fs.promises.readFile(result.path);
        return new Response(new Uint8Array(buf), {
          status: 200,
          headers: {
            'Content-Type': result.mimeType,
            'Content-Length': String(buf.byteLength),
            'Cache-Control': 'no-cache',
          },
        });
      }

      if (url.hostname === 'gamut') {
        const fileId = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
        if (!fileId) return new Response('Missing fileId', { status: 400 });
        const gamut = await archiveService.getGamutWarningOverlay(fileId);
        if (!gamut) return new Response('No gamut overlay', { status: 404 });
        return new Response(new Uint8Array(gamut.overlayPng), {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'X-Teka-Oog-Percent': gamut.outOfGamutPercent.toFixed(2),
          },
        });
      }

      // thumb://asset/<fileId>?size=grid|loupe
      const fileId = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const sizeParam = url.searchParams.get('size');
      const variant: ThumbnailVariant = sizeParam === 'loupe' ? 'loupe' : 'grid';

      if (!fileId) {
        return new Response('Missing fileId', { status: 400 });
      }

      const result = await archiveService.getThumbnail(fileId, variant);
      if (result.status === 'ready') {
        const buf = await fs.promises.readFile(result.path);
        return new Response(new Uint8Array(buf), {
          status: 200,
          headers: {
            'Content-Type': result.mimeType,
            'Content-Length': String(buf.byteLength),
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }

      if (result.status === 'cloud_only') {
        return new Response('Cloud only', { status: 404, headers: { 'X-Teka-Status': 'cloud_only' } });
      }

      return new Response(result.reason, { status: 404 });
    } catch {
      return new Response('Thumbnail error', { status: 500 });
    }
  });
}
