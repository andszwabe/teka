import React from 'react';
import type { PairMethod } from '../../../shared/pdf-layout';
import {
  isLowResolution,
  type PdfReview,
  type PdfReviewField,
  type PdfReviewItem,
  type PdfScanProgress,
} from '../../../shared/pdf-review';
import { pictureLabel } from '../../../shared/pdf-pictures';
import {
  allItems,
  confirmLabel,
  FIELD_LABELS,
  reviewInput,
  WORK_FIELDS,
  type ItemDraft,
  type ReviewDraft,
} from './review-state';

const BUTTON =
  'h-7 px-2.5 text-[12px] rounded-[5px] border border-[var(--border-hairline)] bg-transparent text-[var(--text-primary)] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default aria-pressed:bg-[var(--state-hover)] aria-pressed:font-semibold';

const INPUT =
  'h-7 w-full min-w-0 px-2 rounded-[5px] border border-[var(--border-hairline)] bg-transparent text-[var(--text-primary)] disabled:opacity-40';

const HINT = 'text-[11px] text-[var(--text-secondary)]';

const MATCHES: Record<PairMethod, string> = {
  'figure-number': 'Picture matched by its number',
  direction: 'Picture matched by the words of the caption',
  position: 'Picture matched by where the caption stands',
  'facing-page': 'Picture on the facing page: please check',
  'only-on-page': 'The only picture on the page, though far from the caption: please check',
};

interface ReviewPanelProps {
  review: PdfReview;
  draft: ReviewDraft;
  /** The work whose source is highlighted on the page. */
  focused: string | null;
  /** The work that clicks on the page now give pictures to. */
  picking: string | null;
  saving: boolean;
  notice: string | null;
  onChange: (id: string, change: Partial<ItemDraft>) => void;
  onDraft: (change: Partial<ReviewDraft>) => void;
  onFocus: (item: PdfReviewItem, field?: PdfReviewField) => void;
  onShowSource: (field: PdfReviewField) => void;
  onPick: (item: PdfReviewItem | null) => void;
  onAddByHand: () => void;
  onConfirm: () => void;
  /** Set while scanned pages are being read. */
  scanning: PdfScanProgress | null;
  onReadScans: () => void;
  onStopReading: () => void;
  /** The page being shown, whose pictures can be read one at a time. */
  page: number;
  /** Set while the words in one picture are being read. */
  readingPicture: boolean;
  onReadPicture: (index: number) => void;
  /** Marks a picture on the page while its button is pointed at; null to stop. */
  onLookAtPicture: (index: number | null) => void;
}

const source = (field: PdfReviewField): string =>
  `${
    field.method === 'ocr'
      ? 'Read from how the page looks, please check'
      : field.confidence === 'check'
        ? 'Please check'
        : 'Read from the PDF'
  } · page ${field.page}: “${field.sourceText}”`;

/** What TEKA can do with pages that are pictures of text, and how far it has got. */
function ScannedPages({
  review,
  scanning,
  onReadScans,
  onStopReading,
  readingPicture,
}: ReviewPanelProps): React.ReactElement | null {
  const pages = review.scannedPages.join(', ');
  const waiting = review.scan?.available ? review.scan.waiting : [];
  if (scanning) {
    const at = Math.min(scanning.done + 1, scanning.total);
    return (
      <div className="flex flex-col gap-1" data-testid="pdf-review-scanning">
        <span role="status">
          Reading scanned page {at} of {scanning.total}…
        </span>
        <progress
          className="w-full"
          aria-label="Scanned pages read"
          value={scanning.done}
          max={Math.max(1, scanning.total)}
        />
        <button type="button" className={BUTTON} onClick={onStopReading}>
          Stop reading
        </button>
      </div>
    );
  }
  if (waiting.length > 0) {
    return (
      <div className="flex flex-col gap-1">
        <p className={`m-0 ${HINT}`}>
          Some pages are pictures, or their text is garbled, so their words are not read yet (
          {waiting.join(', ')}). TEKA can read them on this computer. This can take a while.
        </p>
        <button type="button" className={BUTTON} disabled={readingPicture} onClick={onReadScans}>
          Read scanned pages
        </button>
      </div>
    );
  }
  return review.scannedPages.length > 0 ? (
    <p className={`m-0 ${HINT}`}>
      TEKA cannot read the words on some pages ({pages}). Add those works by hand.
    </p>
  ) : null;
}

/** Reading the words in one picture of the page being shown, only when asked. */
function PictureWords({
  review,
  page,
  scanning,
  readingPicture,
  onReadPicture,
  onStopReading,
  onLookAtPicture,
}: ReviewPanelProps): React.ReactElement | null {
  const here = (review.scan?.pictures ?? []).filter((p) => p.page === page);
  if (readingPicture) {
    return (
      <div className="flex flex-col gap-1" data-testid="pdf-review-reading-picture">
        <span role="status">Reading the words in the picture…</span>
        <progress className="w-full" aria-label="Reading the picture" />
        <button type="button" className={BUTTON} onClick={onStopReading}>
          Stop reading
        </button>
      </div>
    );
  }
  if (here.length === 0 || (!review.scan?.available && !review.scan?.words?.length)) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="pdf-review-picture-words">
      {review.scan?.available && (
        <p className={`m-0 ${HINT}`}>
          TEKA does not read inside pictures by itself. If a picture on page {page} holds a caption,
          TEKA can read it.
        </p>
      )}
      {here.map(({ index }) => {
        const label = pictureLabel(index).toLowerCase();
        const read = review.scan?.words?.find((w) => w.page === page && w.index === index);
        if (read) {
          return (
            <p key={index} className="m-0 whitespace-pre-line">
              {read.text
                ? `Words read in ${label}, please check:\n${read.text}`
                : `TEKA found no further words in ${label}.`}
            </p>
          );
        }
        return review.scan?.available ? (
          <button
            key={index}
            type="button"
            className={BUTTON}
            disabled={scanning !== null}
            onClick={() => onReadPicture(index)}
            onFocus={() => onLookAtPicture(index)}
            onBlur={() => onLookAtPicture(null)}
            onMouseEnter={() => onLookAtPicture(index)}
            onMouseLeave={() => onLookAtPicture(null)}
          >
            Read words in {label}
          </button>
        ) : null;
      })}
    </div>
  );
}

export default function ReviewPanel(props: ReviewPanelProps): React.ReactElement {
  const { review, draft, saving, notice, onDraft } = props;
  const items = allItems(review, draft);
  const input = reviewInput(review, draft);
  const { exhibition } = draft;

  return (
    <aside
      aria-label="Suggestions from this PDF"
      data-testid="pdf-review"
      className="w-[380px] shrink-0 flex flex-col min-h-0 border-l text-[12px] text-[var(--text-primary)]"
      style={{ borderColor: 'var(--border-hairline)' }}
    >
      <div className="flex-1 overflow-auto p-3 flex flex-col gap-3">
        <p className="m-0">
          These are TEKA’s readings, not facts. Accept, change or ignore each one. Nothing is saved
          until you confirm.
        </p>
        {review.pagesRead < review.pageCount && (
          <p className={`m-0 ${HINT}`}>
            TEKA read the first {review.pagesRead} of {review.pageCount} pages.
          </p>
        )}
        <ScannedPages {...props} />
        <PictureWords {...props} />
        {items.length === 0 && (
          <p className="m-0">TEKA found no captions in this PDF. Add works by hand.</p>
        )}
        <datalist id="pdf-review-artists">
          {review.knownArtists.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {items.map((item) => (
          <Work key={item.id} item={item} {...props} />
        ))}
        <button type="button" className={BUTTON} onClick={props.onAddByHand}>
          Add a work by hand
        </button>

        {(review.exhibition.fields.length > 0 || exhibition.title) && (
          <fieldset
            data-testid="pdf-review-exhibition"
            className="m-0 p-2 flex flex-col gap-2 rounded-[6px] border border-[var(--border-hairline)]"
          >
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.record}
                onChange={(e) => onDraft({ record: e.target.checked })}
              />
              {review.exhibition.saved
                ? 'Add accepted works to the exhibition already recorded'
                : 'Record this exhibition'}
            </label>
            {(
              [
                ['title', 'Exhibition title', 'exhibition'],
                ['startDate', 'Opened (year-month-day)', 'dates'],
                ['endDate', 'Closed (year-month-day)', 'dates'],
                ['venue', 'Venue', 'venue'],
                ['city', 'City', null],
              ] as const
            ).map(([key, label, from]) => {
              const field = review.exhibition.fields.find((f) => f.field === from);
              return (
                <label key={key} className="flex flex-col gap-1">
                  {label}
                  <input
                    type="text"
                    className={INPUT}
                    disabled={!draft.record || review.exhibition.saved}
                    value={exhibition[key]}
                    onFocus={() => field && props.onShowSource(field)}
                    onChange={(e) =>
                      onDraft({ exhibition: { ...exhibition, [key]: e.target.value } })
                    }
                  />
                  {field && key !== 'endDate' && <span className={HINT}>{source(field)}</span>}
                </label>
              );
            })}
          </fieldset>
        )}
      </div>
      <div
        className="flex flex-col gap-2 p-3 border-t"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {notice && (
          <p role="status" className="m-0">
            {notice}
          </p>
        )}
        {review.exhibition.uncertain && !draft.record && exhibition.title && (
          <p className={`m-0 ${HINT}`} data-testid="pdf-review-exhibition-unsure">
            TEKA is not sure of the exhibition “{exhibition.title}”, so it is not ticked and will not
            be recorded. Tick “Record this exhibition” to record it.
          </p>
        )}
        <button
          type="button"
          // A named exhibition can be long: the button grows instead of cutting it off.
          className={`${BUTTON.replace('h-7', 'min-h-7')} py-1`}
          data-testid="pdf-review-confirm"
          disabled={saving || (input.decisions.length === 0 && !input.exhibition)}
          onClick={props.onConfirm}
        >
          {saving
            ? 'Saving…'
            : confirmLabel(input, review.exhibition.saved, review.exhibition.uncertain)}
        </button>
      </div>
    </aside>
  );
}

function Work({
  item,
  draft,
  focused,
  picking,
  onChange,
  onFocus,
  onPick,
}: ReviewPanelProps & { item: PdfReviewItem }): React.ReactElement {
  const chosen = draft.items[item.id];
  const fieldOf = (name: string): PdfReviewField | undefined =>
    item.fields.find((f) => f.field === name);

  const row = (name: 'artist' | (typeof WORK_FIELDS)[number]): React.ReactElement => {
    const key = name === 'artist' ? 'artists' : name;
    const field = fieldOf(name);
    const label = FIELD_LABELS[name];
    return (
      <div key={name} className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            aria-label={`Use ${label.toLowerCase()}`}
            checked={chosen.use[name]}
            onChange={(e) =>
              onChange(item.id, { use: { ...chosen.use, [name]: e.target.checked } })
            }
          />
          <span className="w-[76px] shrink-0">{label}</span>
          <input
            type="text"
            aria-label={label}
            list={name === 'artist' ? 'pdf-review-artists' : undefined}
            className={INPUT}
            disabled={!chosen.use[name]}
            value={chosen[key]}
            onFocus={() => onFocus(item, field)}
            onChange={(e) => onChange(item.id, { [key]: e.target.value })}
          />
        </div>
        {name === 'artist' && item.artistFrom === 'default' ? (
          <span className={HINT}>Not named in the PDF: the artist it was added for.</span>
        ) : (
          field && <span className={HINT}>{source(field)}</span>
        )}
        {name === 'artist' && (
          <span className={HINT}>Separate several artists with a semicolon (;).</span>
        )}
      </div>
    );
  };

  const act = (action: ItemDraft['action']): void =>
    onChange(item.id, { action: chosen.action === action ? 'undecided' : action });

  return (
    <section
      data-testid="pdf-review-item"
      aria-label={`Work on page ${item.page}`}
      className="p-2 flex flex-col gap-2 rounded-[6px] border"
      style={{
        borderColor: focused === item.id ? 'var(--text-primary)' : 'var(--border-hairline)',
      }}
    >
      <div className="flex items-center gap-2">
        <button type="button" className={`${BUTTON} flex-1`} onClick={() => onFocus(item)}>
          Show page {item.page}
        </button>
        <span data-testid="pdf-review-status">
          {item.status === 'saved' ? 'Saved' : chosen.action === 'ignore' ? 'Ignored' : ''}
        </span>
        <button
          type="button"
          className={BUTTON}
          aria-pressed={chosen.action === 'save'}
          onClick={() => act('save')}
        >
          Accept
        </button>
        <button
          type="button"
          className={BUTTON}
          aria-pressed={chosen.action === 'ignore'}
          onClick={() => act('ignore')}
        >
          Ignore
        </button>
      </div>
      {item.caption && <p className={`m-0 whitespace-pre-line ${HINT}`}>{item.caption}</p>}
      {chosen.action !== 'ignore' && (
        <>
          <ul className="m-0 p-0 list-none flex flex-col gap-1">
            {chosen.pictures.map((p) => (
              <li key={`${p.page}:${p.index}`} data-testid="pdf-review-picture">
                Page {p.page}, {pictureLabel(p.index).toLowerCase()} ({p.width} × {p.height} pixels)
                {p.region && <span className={HINT}> · Cut out of the scanned page.</span>}
                {p.width > 0 && isLowResolution(p.width, p.height) && (
                  <strong data-testid="pdf-review-low-resolution"> · Low resolution</strong>
                )}
                {item.pictures.some((s) => s.page === p.page && s.index === p.index && s.cropped) && (
                  <span className={HINT}>
                    {' '}
                    · The page shows only part of it; the whole picture is saved.
                  </span>
                )}
              </li>
            ))}
          </ul>
          {chosen.pictures.length === 0 && <span>No picture chosen.</span>}
          {chosen.pictures.length > 1 && (
            <span className={HINT}>These are saved as one work.</span>
          )}
          {item.match && <span className={HINT}>{MATCHES[item.match]}</span>}
          <button
            type="button"
            className={BUTTON}
            aria-pressed={picking === item.id}
            onClick={() => onPick(picking === item.id ? null : item)}
          >
            {picking === item.id ? 'Done choosing' : 'Choose pictures on the page'}
          </button>
          {row('artist')}
          {WORK_FIELDS.map(row)}
        </>
      )}
    </section>
  );
}
