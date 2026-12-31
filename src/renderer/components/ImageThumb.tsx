import React, { useEffect, useState } from 'react';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';

interface ImageThumbProps {
  src: string | null;
  alt: string;
  isCloudOnly?: boolean;
  compact?: boolean;
  size?: 'default' | 'sm';
  aspectClassName?: string;
  borderRadius?: string | null;
  fallback?: React.ReactNode;
  emptyLabel?: string;
  overlay?: React.ReactNode;
  draggable?: boolean;
  className?: string;
}

export const ImageThumb: React.FC<ImageThumbProps> = ({
  src,
  alt,
  isCloudOnly = false,
  compact = false,
  size = 'default',
  aspectClassName = 'aspect-square',
  borderRadius = null,
  fallback,
  emptyLabel = 'No picture',
  overlay,
  draggable = false,
  className,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  let content: React.ReactNode;
  if (isCloudOnly) {
    content =
      size === 'sm' ? (
        <div
          data-testid="image-thumb-cloud"
          title={ONLY_IN_DRIVE_HELP}
          aria-label={ONLY_IN_DRIVE_LABEL}
          className="flex items-center justify-center"
          style={{ color: 'var(--text-muted)' }}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.2 4 4 0 0 0 6.5 19Z" />
          </svg>
        </div>
      ) : (
        <div
          data-testid="image-thumb-cloud"
          title={ONLY_IN_DRIVE_HELP}
          className="flex flex-col items-center gap-1.5 px-2 text-center"
          style={{ color: 'var(--text-muted)' }}
        >
          <svg
            width={compact ? 22 : 28}
            height={compact ? 22 : 28}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.2 4 4 0 0 0 6.5 19Z" />
          </svg>
          <span className={compact ? 'text-[10px]' : 'text-[11px]'}>{ONLY_IN_DRIVE_LABEL}</span>
        </div>
      );
  } else if (src && !imgFailed) {
    content = (
      <img
        src={src}
        alt={alt}
        decoding="async"
        draggable={draggable}
        onError={() => setImgFailed(true)}
        className="max-w-full max-h-full object-contain block"
        style={{
          ...(borderRadius ? { borderRadius } : {}),
          boxShadow: 'var(--thumb-shadow)',
        }}
      />
    );
  } else if (fallback !== undefined && fallback !== null) {
    content = fallback;
  } else {
    content =
      size === 'sm' ? (
        <div
          data-testid="image-thumb-missing"
          title={emptyLabel}
          aria-label={emptyLabel}
          className="flex items-center justify-center"
          style={{ color: 'var(--text-muted)' }}
        >
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className="opacity-45"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.5" />
            <path d="m21 16-5-5-4 4-2-2-7 7" />
          </svg>
        </div>
      ) : (
        <div
          data-testid="image-thumb-missing"
          className="flex flex-col items-center gap-1.5 px-2 text-center"
          style={{ color: 'var(--text-muted)' }}
        >
          <svg
            width={compact ? 18 : 24}
            height={compact ? 18 : 24}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className="opacity-45"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.5" />
            <path d="m21 16-5-5-4 4-2-2-7 7" />
          </svg>
          <span className={compact ? 'text-[10px]' : 'text-[11px]'}>{emptyLabel}</span>
        </div>
      );
  }

  return (
    <div
      className={`relative w-full ${aspectClassName} flex items-center justify-center overflow-visible ${className ?? ''}`}
    >
      {content}
      {overlay}
    </div>
  );
};

interface ImageCardCaptionProps {
  title: string;
  serifTitle?: boolean;
  compact?: boolean;
  active?: boolean;
  focusFill?: boolean;
  metaLine?: string | null;
  metaTitle?: string;
  subLine?: React.ReactNode;
  subLineTestId?: string;
  subLineTitle?: string;
  notice?: React.ReactNode;
}

export const ImageCardCaption: React.FC<ImageCardCaptionProps> = ({
  title,
  serifTitle = false,
  compact = false,
  active = false,
  focusFill = false,
  metaLine,
  metaTitle,
  subLine,
  subLineTestId,
  subLineTitle,
  notice,
}) => {
  return (
    <div
      className={`${compact ? 'pt-1.5 px-0.5' : 'pt-2 px-1'} flex flex-col items-center text-center gap-0.5 min-w-0 w-full`}
    >
      <div className="flex justify-center min-w-0 w-full">
        <span
          data-testid="card-title-pill"
          data-active={active ? 'true' : 'false'}
          title={title}
          className={`inline-block max-w-full px-[7px] py-[1px] rounded-[5px] transition-colors leading-snug font-normal ${
            serifTitle ? 'font-editorial' : ''
          } ${compact ? 'text-[11px]' : serifTitle ? 'text-[13.5px]' : 'text-[13px]'} ${
            active
              ? 'bg-[var(--state-selected)]'
              : focusFill
                ? 'group-hover:bg-[var(--state-hover)] group-focus:bg-[var(--state-selected)]'
                : 'group-hover:bg-[var(--state-hover)]'
          }`}
          style={{
            color: 'var(--text-primary)',
            ...(active ? { backgroundColor: 'var(--state-selected)' } : {}),
          }}
        >
          <span className="line-clamp-2 break-words">{title}</span>
        </span>
      </div>
      {metaLine && (
        <div
          className={`${compact ? 'text-[10px]' : 'text-[11px]'} truncate max-w-full tabular-nums`}
          style={{ color: 'var(--text-secondary)' }}
          title={metaTitle}
        >
          {metaLine}
        </div>
      )}
      {subLine && (
        <div
          data-testid={subLineTestId}
          className="text-[10.5px] truncate max-w-full tabular-nums"
          style={{ color: 'var(--text-muted)' }}
          title={subLineTitle}
        >
          {subLine}
        </div>
      )}
      {notice && (
        <div className="text-[10.5px] max-w-full flex items-center justify-center gap-1.5 leading-snug mt-0.5">
          {notice}
        </div>
      )}
    </div>
  );
};
