import type { Dispatch, SetStateAction } from 'react';
import type {
  ArchiveFieldSuggestions,
  ArtworkObjectEntry,
  BatchIngestDefaults,
  IngestCard,
  SuggestField,
} from '../../../shared/types';
import { PHOTO_CREDIT_HELP_TEXT, resolveCredit } from '../../../shared/credit';
import { cardPrimaryFileName } from '../../../shared/ingest-cards';
import { personNames } from '../../../shared/person-names';
import { REJECT_HELP, SHOT_IN_VAULT_NOTICE } from '../../../shared/plain-words';
import { resolveCreditArtistName } from '../../../shared/profile';
import { cardEmbeddedFields, embeddedFieldHint } from '../../../shared/embedded-fields';
import {
  canEditShot,
  draftCopyright,
  type BatchOverrideKey,
  type CardDraft,
  type SessionWideField,
} from '../../../shared/ingest-draft';
import {
  formatMeasuredRoleLabel,
  formatPixelDimensions,
  formatStackComposition,
} from '../../../shared/media-format';
import {
  isKnownMediumPart,
  mediumPartLabel,
  mergeMediumParts,
  parseMediumInput,
  renderMediumParts,
} from '../../../shared/medium-parts';
import {
  deduplicateMultiValues,
  depthFieldIsOptionalHint,
  formatArtworkTypeLabel,
  isKnownArtworkType,
  normalizeArtworkTypeValue,
} from '../../../shared/vocabularies';
import { ARTWORK_SHOT_VARIANTS } from '../../../shared/shot-variants';
import { DEFAULT_MAIN_LANGUAGE, languageEnglishName } from '../../../shared/title-languages';
import {
  findExactTitleMatch,
  resolveTitleSubmission,
  type TitleCandidate,
} from '../../../shared/title-matcher';
import { ArtworkTitleField } from '../ArtworkTitleField';
import { FieldLabel } from '../FieldLabel';
import {
  FieldPill,
  ShotVariantCombobox,
  SmartCombobox,
  type ComboboxOption,
} from '../SmartCombobox';
import { ZoomableImageViewer, incomingPreviewUrl } from '../ZoomableImageViewer';
import { useModalEscape } from '../../lib/modal-escape';
import { SessionWideChoice, type SessionWideOffer } from './SessionWideChoice';

const toComboboxOptions = (vals: readonly string[]): ComboboxOption[] =>
  vals.map((v) => ({ value: v }));

export function resolveDescribePhotographerCredit(input: {
  creditTemplate: string;
  artistName?: string | null;
  userDisplayName?: string | null;
  photographer?: string | null;
  venue?: string | null;
  year?: string | null;
}): string {
  return resolveCredit({
    template: input.creditTemplate,
    artistName: resolveCreditArtistName({
      artistName: input.artistName,
      displayName: input.userDisplayName,
    }),
    photographer: input.photographer,
    venue: input.venue,
    year: input.year,
  });
}

export function removeVisibleArtworkByChipIndex(
  visibleArtworkInvNos: readonly string[],
  visibleChips: ReadonlyArray<{ key?: string }>,
  chipIndex: number,
): { removedInvNo: string | null; nextInvNos: string[] } {
  const removedInvNo = visibleChips[chipIndex]?.key ?? null;
  if (!removedInvNo) {
    return { removedInvNo: null, nextInvNos: [...visibleArtworkInvNos] };
  }
  return {
    removedInvNo,
    nextInvNos: visibleArtworkInvNos.filter((id) => id !== removedInvNo),
  };
}

export interface DescribeStageProps {
  cards: readonly IngestCard[];
  activeCardIdx: number;
  activeCard: IngestCard;
  activeDraft: CardDraft;
  batchDefaults: BatchIngestDefaults;
  allCandidates: readonly TitleCandidate[];
  archiveSuggestions: ArchiveFieldSuggestions;
  sessionWorks: readonly ArtworkObjectEntry[];
  setSessionWorks: Dispatch<SetStateAction<ArtworkObjectEntry[]>>;
  creditTemplate: string;
  userDisplayName: string;
  /** D-143: the main title language; shown in the label only when a second language exists. */
  mainLanguage?: string;
  /** D-143: when set, Describe offers the second-language title field. */
  secondLanguage?: string | null;
  curatorOptions: readonly ComboboxOption[];
  inputClass: string;
  mediumOptions: readonly ComboboxOption[];
  artworkTypeOptions: readonly ComboboxOption[];
  viewKindOptions: readonly ComboboxOption[];
  loadUnifiedOptions: (
    field: SuggestField,
    query: string,
    fallback: readonly ComboboxOption[],
  ) => Promise<ComboboxOption[]>;
  isReq: (key: string) => boolean;
  patchActiveDraft: (
    patch: Partial<CardDraft>,
    dirtyKeys?: readonly BatchOverrideKey[],
    autofillOverrides?: Readonly<Record<string, boolean>>,
  ) => void;
  flushNow: () => void;
  recordSessionValue: (field: SuggestField, val: string) => void;
  handleAcceptTitleCandidate: (candidate: TitleCandidate) => void;
  handleCreateOrLinkTitle: (cleanTitle: string) => void;
  /** Set while a corrected title waits for an answer because other shots use the work. */
  renameAsk?: { oldTitle: string; newTitle: string } | null;
  onRenameForAll?: () => void;
  onMakeNewWork?: () => void;
  /** Esc: nothing is decided and the title field opens again. */
  onRenameCancel?: () => void;
  /** Opens the title field again; see `ArtworkTitleField`. */
  titleEditRequest?: { previous: string } | null;
  onPrevShot?: () => void;
  prevShotDisabled?: boolean;
  onNextShot: () => void;
  nextShotDisabled?: boolean;
  /** Fields just changed on this shot that can be repeated on the other shots of the session. */
  sessionWideOffers?: readonly SessionWideOffer[];
  onSessionWideThisShot?: (field: SessionWideField) => void;
  onSessionWideAllShots?: (field: SessionWideField) => void;
  onSessionWideUndo?: () => void;
}

const sizeText = (parts: ReadonlyArray<number | string | null>): string =>
  parts
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join(' × ');

/** Says that the photo's file already has this value, or what it says when the form differs. */
const FileHint: React.FC<{
  inFile: string | readonly string[] | null | undefined;
  shown: string | readonly string[];
  isFromExif?: boolean;
}> = ({ inFile, shown, isFromExif = false }) => {
  const hint = embeddedFieldHint(inFile, shown, isFromExif);
  return hint ? (
    <span
      data-testid="ingest-file-hint"
      className="text-[10px] break-words"
      style={{ color: 'var(--text-muted)' }}
    >
      {hint}
    </span>
  ) : null;
};

/** The describe pass: preview, editable inspector and the stack composition, visible at once. */
export const DescribeStage: React.FC<DescribeStageProps> = ({
  cards,
  activeCardIdx,
  activeCard,
  activeDraft,
  batchDefaults,
  allCandidates,
  archiveSuggestions,
  sessionWorks,
  setSessionWorks,
  creditTemplate,
  userDisplayName,
  mainLanguage = DEFAULT_MAIN_LANGUAGE,
  secondLanguage = null,
  curatorOptions,
  inputClass,
  mediumOptions,
  artworkTypeOptions,
  viewKindOptions,
  loadUnifiedOptions,
  isReq,
  patchActiveDraft,
  flushNow,
  recordSessionValue,
  handleAcceptTitleCandidate,
  handleCreateOrLinkTitle,
  renameAsk = null,
  onRenameForAll,
  onMakeNewWork,
  onRenameCancel,
  titleEditRequest = null,
  onPrevShot,
  prevShotDisabled = false,
  onNextShot,
  nextShotDisabled = false,
  sessionWideOffers = [],
  onSessionWideThisShot,
  onSessionWideAllShots,
  onSessionWideUndo,
}) => {
  useModalEscape(Boolean(renameAsk), onRenameCancel);
  const isArchived = !canEditShot(activeDraft);
  const originalFileName = cardPrimaryFileName(activeCard).trim();
  const previewFile = activeCard.previewFsPath
    ? (activeCard.files.find((file) => file.rawFsPath === activeCard.previewFsPath) ?? null)
    : null;
  const embedded = cardEmbeddedFields(activeCard);
  // Taken from the file, not the draft, so the section does not fold while its fields are edited.
  const fileHasEventFields = Boolean(
    embedded &&
      (embedded.event || embedded.place || embedded.curator || embedded.exhibitionTextAuthor),
  );
  const ownTextAuthors = activeDraft.exhibitionTextAuthor;
  const shownWork =
    activeDraft.classification === 'artwork' && activeDraft.workTitle.trim()
      ? (allCandidates.find((c) => c.invNo === activeDraft.artworkInvNo) ??
        findExactTitleMatch(activeDraft.workTitle, allCandidates))
      : null;
  const shownCopyright = draftCopyright(activeDraft, batchDefaults, activeCard, shownWork);
  // An undecided blank credit is composed at import, so the form shows the composed line.
  const shownCredit =
    activeDraft.credit || activeDraft.dirtyFields?.credit
      ? activeDraft.credit
      : resolveDescribePhotographerCredit({
          creditTemplate,
          artistName: batchDefaults.artistName,
          userDisplayName,
          photographer: activeDraft.photographer,
          venue: activeDraft.venue,
          year: batchDefaults.year,
        });
  const sessionWideChoice = (field: SessionWideField) => (
    <SessionWideChoice
      field={field}
      offers={sessionWideOffers}
      onThisShot={onSessionWideThisShot}
      onAllOtherShots={onSessionWideAllShots}
      onUndo={onSessionWideUndo}
    />
  );
  return (
    <>
      {/* Centre Pane: Large Preview + Stack Composition */}
      <main
        data-testid="ingest-preview-pane"
        className="flex-1 min-w-0 flex flex-col p-5 gap-3 overflow-hidden"
        style={{ backgroundColor: 'var(--surface-panel)' }}
      >
        <div
          className="flex-1 min-h-0 border flex items-center justify-center overflow-hidden"
          style={{
            backgroundColor: 'var(--surface-image)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          {activeCard.previewFsPath ? (
            <ZoomableImageViewer
              fitSrc={incomingPreviewUrl(activeCard.previewFsPath, 'large')}
              viewSrc={incomingPreviewUrl(activeCard.previewFsPath, 'view')}
              alt={activeCard.baseName}
              naturalWidth={previewFile?.pixelWidth}
              naturalHeight={previewFile?.pixelHeight}
              resetKey={`${activeCard.cardId}::${activeCard.previewFsPath}`}
              imageTestId="describe-photo"
              onPrevShot={onPrevShot}
              prevShotDisabled={prevShotDisabled}
              onNextShot={onNextShot}
              nextShotDisabled={nextShotDisabled}
            />
          ) : (
            <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              {activeCard.baseName}
            </span>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 text-[12px] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-medium truncate">{activeCard.baseName}</span>
            <span className="tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
              {activeCardIdx + 1} / {cards.length}
            </span>
          </div>

          <span
            data-testid="ingest-stack-composition"
            className="px-2 py-0.5 border text-[11px] tabular-nums shrink-0"
            style={{
              backgroundColor: 'var(--surface-app)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            {formatStackComposition(activeCard.files)?.replace(' files', ' images') ??
              `${activeCard.files.length} ${activeCard.files.length === 1 ? 'image' : 'images'}`}
          </span>
        </div>

        <div className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
          {activeCard.files.length} {activeCard.files.length === 1 ? 'image' : 'images'} · ↑/↓ or
          J/K navigate
        </div>
      </main>

      {/* Right Pane: Scrollable Inspector */}
      <aside
        data-testid="ingest-inspector"
        className="w-[360px] shrink-0 border-l overflow-y-auto p-5 flex flex-col gap-4"
        onBlurCapture={(e) => {
          const next = e.relatedTarget as Node | null;
          if (next && e.currentTarget.contains(next)) return;
          flushNow();
        }}
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="text-[10px] uppercase tracking-[0.08em]"
            style={{ color: 'var(--text-muted)' }}
          >
            Shot {activeCardIdx + 1} of {cards.length}
          </span>
        </div>

        {isArchived && (
          <div
            data-testid="ingest-shot-archived-notice"
            className="border px-3 py-2 text-[11px]"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--surface-app)',
              color: 'var(--text-muted)',
            }}
          >
            {SHOT_IN_VAULT_NOTICE}
          </div>
        )}

        <fieldset
          disabled={isArchived}
          data-testid="ingest-inspector-fields"
          className={`m-0 p-0 border-0 min-w-0 flex flex-col gap-4 ${
            isArchived ? 'opacity-60 pointer-events-none' : ''
          }`}
        >

        {activeDraft.classification === 'artwork' && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>
                {secondLanguage ? `Title (${languageEnglishName(mainLanguage)})` : 'Title'}
              </span>
              <ArtworkTitleField
                key={activeCard.cardId}
                value={activeDraft.workTitle}
                candidates={allCandidates}
                autofilled={Boolean(activeDraft.autofilledFields?.workTitle)}
                requiredEmpty={isReq('title') && !activeDraft.workTitle.trim()}
                editRequest={titleEditRequest}
                onChange={(nextVal, meta) => {
                  const linked = allCandidates.find(
                    (c) => c.invNo === activeDraft.artworkInvNo,
                  );
                  const keepLink =
                    linked &&
                    linked.title.trim().toLowerCase() === nextVal.trim().toLowerCase();
                  patchActiveDraft(
                    {
                      workTitle: nextVal,
                      artworkInvNo: keepLink ? activeDraft.artworkInvNo : '',
                    },
                    [],
                    { workTitle: Boolean(meta?.fromSuggestion) },
                  );
                }}
                onAcceptCandidate={handleAcceptTitleCandidate}
                onCreateWork={handleCreateOrLinkTitle}
              />
              <FileHint inFile={embedded?.workTitle} shown={activeDraft.workTitle} />
              {!activeDraft.workTitle.trim() && (
                <span
                  data-testid="untitled-name-hint"
                  className="text-[10px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Untitled — named from the untitled word, the date and a counter.
                </span>
              )}
            </div>

            {secondLanguage && (
              <label className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>
                  Title in {languageEnglishName(secondLanguage)}
                </span>
                <input
                  data-testid="ingest-title-secondary-input"
                  value={activeDraft.titleSecondary ?? ''}
                  onChange={(e) =>
                    patchActiveDraft({
                      titleSecondary: e.target.value,
                      titleSecondaryLang: secondLanguage,
                    })
                  }
                  className={inputClass}
                  style={
                    activeDraft.autofilledFields?.titleSecondary
                      ? { color: 'var(--text-autofill)' }
                      : undefined
                  }
                />
                <FileHint
                  inFile={embedded?.titleSecondary}
                  shown={activeDraft.titleSecondary ?? ''}
                />
              </label>
            )}

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Year</span>
                <input
                  data-testid="ingest-year-input"
                  data-autofilled={activeDraft.autofilledFields?.year ? 'true' : undefined}
                  data-required-empty={
                    isReq('year') && !activeDraft.year.trim() ? 'true' : undefined
                  }
                  value={activeDraft.year}
                  onChange={(e) => patchActiveDraft({ year: e.target.value }, ['year'])}
                  className={`${inputClass} tabular-nums`}
                  style={{
                    ...(activeDraft.autofilledFields?.year
                      ? { color: 'var(--text-autofill)' }
                      : {}),
                    ...(isReq('year') && !activeDraft.year.trim()
                      ? { borderColor: 'var(--alert-error)' }
                      : {}),
                  }}
                />
                <FileHint inFile={embedded?.year} shown={activeDraft.year} />
              </label>
              <div className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Shot Variant</span>
                <ShotVariantCombobox
                  testId="ingest-variant-select"
                  aria-label="Shot Variant"
                  value={activeDraft.shotVariant}
                  options={ARTWORK_SHOT_VARIANTS}
                  onChange={(next) => patchActiveDraft({ shotVariant: next })}
                  className={inputClass}
                />
              </div>
            </div>

            <label className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>Image variant</span>
              <input
                data-testid="ingest-image-variant-input"
                aria-label="Image variant"
                value={activeDraft.imageVariant}
                placeholder="e.g. no background, cutout"
                onChange={(e) => patchActiveDraft({ imageVariant: e.target.value })}
                className={inputClass}
              />
              <FileHint inFile={embedded?.imageVariant} shown={activeDraft.imageVariant} />
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Optional — added to the file name after Shot Variant.
              </span>
            </label>

            {(() => {
              const depthOptional = depthFieldIsOptionalHint(activeDraft.artworkTypes);
              const heightEmpty = isReq('dimensions') && !activeDraft.heightStr.trim();
              const widthEmpty = isReq('dimensions') && !activeDraft.widthStr.trim();
              const depthEmpty = isReq('depth') && !activeDraft.depthStr.trim();
              return (
                <div className="grid gap-1.5 grid-cols-3">
                  <label className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>H (cm)</span>
                    <input
                      data-testid="ingest-height-input"
                      data-autofilled={
                        activeDraft.autofilledFields?.heightStr ? 'true' : undefined
                      }
                      data-required-empty={heightEmpty ? 'true' : undefined}
                      value={activeDraft.heightStr}
                      onChange={(e) => patchActiveDraft({ heightStr: e.target.value })}
                      className={`${inputClass} tabular-nums`}
                      style={{
                        ...(activeDraft.autofilledFields?.heightStr
                          ? { color: 'var(--text-autofill)' }
                          : {}),
                        ...(heightEmpty ? { borderColor: 'var(--alert-error)' } : {}),
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>W (cm)</span>
                    <input
                      data-testid="ingest-width-input"
                      data-autofilled={
                        activeDraft.autofilledFields?.widthStr ? 'true' : undefined
                      }
                      data-required-empty={widthEmpty ? 'true' : undefined}
                      value={activeDraft.widthStr}
                      onChange={(e) => patchActiveDraft({ widthStr: e.target.value })}
                      className={`${inputClass} tabular-nums`}
                      style={{
                        ...(activeDraft.autofilledFields?.widthStr
                          ? { color: 'var(--text-autofill)' }
                          : {}),
                        ...(widthEmpty ? { borderColor: 'var(--alert-error)' } : {}),
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>D (cm)</span>
                    <input
                      data-testid="ingest-depth-input"
                      data-optional={depthOptional ? 'true' : undefined}
                      data-required-empty={depthEmpty ? 'true' : undefined}
                      data-autofilled={
                        activeDraft.autofilledFields?.depthStr ? 'true' : undefined
                      }
                      value={activeDraft.depthStr}
                      placeholder={depthOptional ? 'optional' : undefined}
                      onChange={(e) => patchActiveDraft({ depthStr: e.target.value })}
                      className={`${inputClass} tabular-nums placeholder:text-[var(--text-muted)]`}
                      style={{
                        ...(activeDraft.autofilledFields?.depthStr
                          ? { color: 'var(--text-autofill)' }
                          : {}),
                        ...(depthEmpty ? { borderColor: 'var(--alert-error)' } : {}),
                      }}
                    />
                  </label>
                  {embedded?.dimensions && (
                    <span className="col-span-3 flex">
                      <FileHint
                        inFile={sizeText([
                          embedded.dimensions.heightCm,
                          embedded.dimensions.widthCm,
                          embedded.dimensions.depthCm,
                        ])}
                        shown={sizeText([
                          activeDraft.heightStr,
                          activeDraft.widthStr,
                          activeDraft.depthStr,
                        ])}
                      />
                    </span>
                  )}
                </div>
              );
            })()}

            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Medium</span>
                <SmartCombobox
                  mode="chips"
                  wrapperTestId="ingest-medium-chips"
                  inputTestId="ingest-medium-input"
                  listTestId="ingest-medium-suggestions"
                  itemTestId="ingest-medium-suggestion-item"
                  chipTestId="ingest-medium-chip"
                  requiredEmpty={isReq('medium') && activeDraft.mediumParts.length === 0}
                  chips={activeDraft.mediumParts.map((part) => ({
                    label: mediumPartLabel(part),
                    value: mediumPartLabel(part),
                    isExtension: !isKnownMediumPart(part.text),
                    autofilled: (activeDraft.autofilledChips?.media ?? []).includes(
                      mediumPartLabel(part),
                    ),
                  }))}
                  options={mediumOptions}
                  loadOptions={(q) => loadUnifiedOptions('medium', q, mediumOptions)}
                  showOnEmptyQuery
                  placeholder="oil, charcoal, on canvas…"
                  onAddChip={(val, opt) => {
                    recordSessionValue('medium', val);
                    const added = parseMediumInput(val);
                    const nextParts = mergeMediumParts([
                      ...activeDraft.mediumParts,
                      ...added,
                    ]);
                    const rendered = renderMediumParts(nextParts);
                    const prevAuto = activeDraft.autofilledChips?.media ?? [];
                    const addedLabels = added.map((p) => mediumPartLabel(p));
                    const nextAuto = opt
                      ? deduplicateMultiValues([...prevAuto, ...addedLabels])
                      : prevAuto.filter((x) => !addedLabels.includes(x));
                    patchActiveDraft(
                      {
                        mediumParts: nextParts,
                        medium: rendered,
                        media: rendered ? [rendered] : [],
                        autofilledChips: {
                          ...(activeDraft.autofilledChips ?? {}),
                          media: nextAuto,
                        },
                      },
                      ['medium'],
                    );
                  }}
                  onRemoveChip={(idx) => {
                    const removed = activeDraft.mediumParts[idx];
                    const removedLabel = removed ? mediumPartLabel(removed) : '';
                    const nextParts = activeDraft.mediumParts.filter((_, i) => i !== idx);
                    const rendered = renderMediumParts(nextParts);
                    const nextAuto = (activeDraft.autofilledChips?.media ?? []).filter(
                      (x) => x !== removedLabel,
                    );
                    patchActiveDraft(
                      {
                        mediumParts: nextParts,
                        medium: rendered,
                        media: rendered ? [rendered] : [],
                        autofilledChips: {
                          ...(activeDraft.autofilledChips ?? {}),
                          media: nextAuto,
                        },
                      },
                      ['medium'],
                    );
                  }}
                />
                <FileHint
                  inFile={renderMediumParts(embedded?.mediumParts ?? [])}
                  shown={renderMediumParts(activeDraft.mediumParts)}
                />
              </div>
              <div className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Artwork Type</span>
                <SmartCombobox
                  mode="chips"
                  wrapperTestId="ingest-type-chips"
                  inputTestId="ingest-type-input"
                  listTestId="ingest-type-suggestions"
                  itemTestId="ingest-type-suggestion-item"
                  chipTestId="ingest-type-chip"
                  requiredEmpty={isReq('artwork_type') && activeDraft.artworkTypes.length === 0}
                  chips={activeDraft.artworkTypes.map((t) => ({
                    label: formatArtworkTypeLabel(t),
                    value: t,
                    isExtension: !isKnownArtworkType(t),
                    autofilled: (activeDraft.autofilledChips?.artworkTypes ?? []).includes(t),
                  }))}
                  options={artworkTypeOptions}
                  loadOptions={(q) => loadUnifiedOptions('artwork_type', q, artworkTypeOptions)}
                  showOnEmptyQuery
                  placeholder="Painting, Sculpture…"
                  onAddChip={(val, opt) => {
                    const norm = normalizeArtworkTypeValue(val);
                    if (!norm) return;
                    recordSessionValue('artwork_type', norm);
                    const next = deduplicateMultiValues([...activeDraft.artworkTypes, norm]);
                    const prevAuto = activeDraft.autofilledChips?.artworkTypes ?? [];
                    const nextAuto = opt
                      ? deduplicateMultiValues([...prevAuto, norm])
                      : prevAuto.filter((x) => x !== norm);
                    patchActiveDraft(
                      {
                        artworkTypes: next,
                        artworkType: next[0] ?? '',
                        autofilledChips: {
                          ...(activeDraft.autofilledChips ?? {}),
                          artworkTypes: nextAuto,
                        },
                      },
                      ['artworkTypes'],
                    );
                  }}
                  onRemoveChip={(idx) => {
                    const removed = activeDraft.artworkTypes[idx];
                    const next = activeDraft.artworkTypes.filter((_, i) => i !== idx);
                    const nextAuto = (activeDraft.autofilledChips?.artworkTypes ?? []).filter(
                      (x) => x !== removed,
                    );
                    patchActiveDraft(
                      {
                        artworkTypes: next,
                        artworkType: next[0] ?? '',
                        autofilledChips: {
                          ...(activeDraft.autofilledChips ?? {}),
                          artworkTypes: nextAuto,
                        },
                      },
                      ['artworkTypes'],
                    );
                  }}
                />
                <FileHint
                  inFile={(embedded?.artworkTypes ?? []).map(formatArtworkTypeLabel)}
                  shown={activeDraft.artworkTypes.map(formatArtworkTypeLabel)}
                />
              </div>
            </div>
          </div>
        )}

        {activeDraft.classification === 'view' && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>View Kind</span>
              <SmartCombobox
                mode="single"
                inputTestId="ingest-view-kind-input"
                listTestId="ingest-view-kind-suggestions"
                itemTestId="ingest-view-kind-item"
                value={activeDraft.viewKind}
                autofilled={Boolean(activeDraft.autofilledFields?.viewKind)}
                options={viewKindOptions}
                loadOptions={(q) => loadUnifiedOptions('view_kind', q, viewKindOptions)}
                showOnEmptyQuery
                onSelectOption={(opt) => recordSessionValue('view_kind', opt.value)}
                onChange={(val, meta) =>
                  patchActiveDraft({ viewKind: val }, [], {
                    viewKind: Boolean(meta?.fromSuggestion),
                  })
                }
                className={inputClass}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Works Visible
              </span>
              {(() => {
                const candidateMap = new Map(allCandidates.map((c) => [c.invNo, c]));
                // An id with no known work still gets a chip: planning refuses it, so the artist must
                // be able to see and remove it.
                const visibleChips = activeDraft.visibleArtworkInvNos.map((id) => {
                  const title = candidateMap.get(id)?.title ?? id;
                  return {
                    key: id,
                    label: title,
                    value: title,
                    isExtension: false,
                    autofilled: (activeDraft.autofilledChips?.visibleWorks ?? []).includes(id),
                  };
                });
                const visibleOptions: ComboboxOption[] = allCandidates.map((c) => {
                  const metaParts = [c.year, c.dimensionsRaw, c.medium].filter(Boolean);
                  return {
                    key: `${c.source}-${c.invNo}-${c.title}`,
                    value: c.title,
                    label: c.title,
                    detail: metaParts.length > 0 ? metaParts.join(' · ') : undefined,
                    badge: c.source === 'session' ? 'This import' : 'Vault',
                    payload: c,
                  };
                });
                const addVisibleWork = (rawTitle: string, opt?: ComboboxOption) => {
                  const clean = rawTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
                  if (!clean) return;
                  recordSessionValue('work_title', clean);
                  const prevAuto = activeDraft.autofilledChips?.visibleWorks ?? [];
                  if (opt?.payload) {
                    const cand = opt.payload as TitleCandidate;
                    const nextIds = activeDraft.visibleArtworkInvNos.includes(cand.invNo)
                      ? activeDraft.visibleArtworkInvNos
                      : [...activeDraft.visibleArtworkInvNos, cand.invNo];
                    patchActiveDraft({
                      visibleArtworkInvNos: nextIds,
                      autofilledChips: {
                        ...(activeDraft.autofilledChips ?? {}),
                        visibleWorks: deduplicateMultiValues([...prevAuto, cand.invNo]),
                      },
                    });
                    return;
                  }
                  const res = resolveTitleSubmission(clean, allCandidates, (title) => ({
                    invNo: `TK-${(batchDefaults.year || '26').slice(-2)}-${Date.now().toString(36).toUpperCase()}-${sessionWorks.length + 1}`,
                    title,
                    creator: null,
                    year: null,
                    medium: null,
                    media: [],
                    artworkType: null,
                    artworkTypes: [],
                    heightCm: null,
                    widthCm: null,
                    depthCm: null,
                    dimensionsRaw: null,
                    copyright: null,
                  }));
                  if (res.kind === 'existing') {
                    if (!activeDraft.visibleArtworkInvNos.includes(res.candidate.invNo)) {
                      patchActiveDraft({
                        visibleArtworkInvNos: [
                          ...activeDraft.visibleArtworkInvNos,
                          res.candidate.invNo,
                        ],
                        autofilledChips: {
                          ...(activeDraft.autofilledChips ?? {}),
                          visibleWorks: opt
                            ? deduplicateMultiValues([...prevAuto, res.candidate.invNo])
                            : prevAuto,
                        },
                      });
                    }
                  } else if (res.kind === 'created') {
                    setSessionWorks((prev) => [...prev, res.artwork]);
                    patchActiveDraft({
                      visibleArtworkInvNos: [
                        ...activeDraft.visibleArtworkInvNos,
                        res.artwork.invNo,
                      ],
                      createdWorks: [...(activeDraft.createdWorks ?? []), res.artwork],
                    });
                  }
                };
                return (
                  <SmartCombobox
                    mode="chips"
                    wrapperTestId="ingest-works-visible-chips"
                    inputTestId="ingest-works-visible-input"
                    listTestId="ingest-works-visible-suggestions"
                    itemTestId="ingest-works-visible-item"
                    chipTestId="ingest-works-visible-chip"
                    chips={visibleChips}
                    options={visibleOptions}
                    showOnEmptyQuery
                    placeholder="Type work title — Tab/Enter to add or create…"
                    onAddChip={addVisibleWork}
                    onRemoveChip={(idx) => {
                      const { removedInvNo, nextInvNos } = removeVisibleArtworkByChipIndex(
                        activeDraft.visibleArtworkInvNos,
                        visibleChips,
                        idx,
                      );
                      if (!removedInvNo) return;
                      patchActiveDraft({
                        visibleArtworkInvNos: nextInvNos,
                        autofilledChips: {
                          ...(activeDraft.autofilledChips ?? {}),
                          visibleWorks: (activeDraft.autofilledChips?.visibleWorks ?? []).filter(
                            (id) => id !== removedInvNo,
                          ),
                        },
                      });
                    }}
                  />
                );
              })()}
            </div>
          </div>
        )}

        {activeDraft.classification === 'exclude' && (
          <p className="text-[12px] m-0" style={{ color: 'var(--text-muted)' }}>
            {REJECT_HELP}
          </p>
        )}

        {activeDraft.classification !== 'exclude' && (
          <div
            className="flex flex-col gap-3 pt-3 border-t"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <label className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>Note</span>
              <input
                data-testid="ingest-shot-note-input"
                aria-label="Note"
                value={activeDraft.shotNote}
                placeholder="Optional note about this shot"
                onChange={(e) => patchActiveDraft({ shotNote: e.target.value })}
                className={inputClass}
              />
              <FileHint inFile={embedded?.shotNote} shown={activeDraft.shotNote} />
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Optional note about this shot — editing never renames the file.
              </span>
            </label>

            {originalFileName && (
              <div
                data-testid="ingest-original-filename"
                className="text-[11px] flex flex-col gap-0.5"
              >
                <span style={{ color: 'var(--text-muted)' }}>Original file</span>
                <span
                  className="font-mono text-[11px] truncate"
                  title={originalFileName}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {originalFileName}
                </span>
              </div>
            )}

            <label className="flex flex-col gap-1 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>Caption Note</span>
              <input
                value={activeDraft.captionExtra}
                onChange={(e) => patchActiveDraft({ captionExtra: e.target.value })}
                className={inputClass}
              />
              <FileHint inFile={embedded?.captionExtra} shown={activeDraft.captionExtra} />
            </label>

                <div className="flex flex-col gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>Photographer</span>
                  <SmartCombobox
                    mode="single"
                    inputTestId="ingest-photographer-input"
                    value={activeDraft.photographer}
                    autofilled={Boolean(activeDraft.autofilledFields?.photographer)}
                    requiredEmpty={isReq('photographer') && !activeDraft.photographer.trim()}
                    options={toComboboxOptions(archiveSuggestions.photographers)}
                    onChange={(val, meta) => {
                      if (activeDraft.dirtyFields.credit) {
                        patchActiveDraft(
                          { photographer: val },
                          ['photographer'],
                          { photographer: Boolean(meta?.fromSuggestion) },
                        );
                      } else {
                        const nextCredit = resolveDescribePhotographerCredit({
                          creditTemplate,
                          artistName: batchDefaults.artistName,
                          userDisplayName,
                          photographer: val,
                          venue: activeDraft.venue || batchDefaults.venue || '',
                          year: activeDraft.year || batchDefaults.year,
                        });
                        patchActiveDraft(
                          {
                            photographer: val,
                            credit: nextCredit,
                          },
                          ['photographer'],
                          {
                            photographer: Boolean(meta?.fromSuggestion),
                            credit: Boolean(nextCredit.trim()),
                          },
                        );
                      }
                    }}
                    className={inputClass}
                  />
                  <FileHint
                    inFile={embedded?.photographer}
                    shown={activeDraft.photographer}
                    isFromExif={Boolean(embedded?.exif?.photographer)}
                  />
                  {sessionWideChoice('photographer')}
                </div>
                <div className="flex flex-col gap-1 text-[11px]">
                  <div className="flex items-center justify-between gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Photo credit (as published)</span>
                    <span
                      title={PHOTO_CREDIT_HELP_TEXT}
                      aria-label={PHOTO_CREDIT_HELP_TEXT}
                      className="inline-flex items-center justify-center w-3.5 h-3.5 text-[9px] border cursor-help shrink-0"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      ?
                    </span>
                  </div>
                  <SmartCombobox
                    mode="single"
                    value={shownCredit}
                    autofilled={Boolean(activeDraft.autofilledFields?.credit)}
                    requiredEmpty={isReq('credit') && !shownCredit.trim()}
                    options={toComboboxOptions(archiveSuggestions.credits)}
                    onChange={(val, meta) =>
                      patchActiveDraft({ credit: val }, ['credit'], {
                        credit: Boolean(meta?.fromSuggestion),
                      })
                    }
                    className={inputClass}
                  />
                  <FileHint inFile={embedded?.credit} shown={shownCredit} />
                  {sessionWideChoice('credit')}
                </div>
                <div className="flex flex-col gap-1 text-[11px]">
                  <label className="flex flex-col gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Copyright</span>
                    <input
                      data-testid="ingest-copyright-input"
                      data-autofilled={
                        activeDraft.autofilledFields?.copyright ? 'true' : undefined
                      }
                      value={shownCopyright}
                      onChange={(e) =>
                        patchActiveDraft({ copyright: e.target.value }, ['copyright'])
                      }
                      className={inputClass}
                      style={
                        activeDraft.autofilledFields?.copyright
                          ? { color: 'var(--text-autofill)' }
                          : undefined
                      }
                    />
                  </label>
                  <FileHint
                    inFile={embedded?.copyright}
                    shown={shownCopyright}
                    isFromExif={Boolean(embedded?.exif?.copyright)}
                  />
                  {sessionWideChoice('copyright')}
                </div>

            <details
              key={activeCard.cardId}
              data-testid="ingest-event-fields"
              open={fileHasEventFields}
              className="text-[11px]"
            >
              <summary
                className="cursor-pointer select-none"
                style={{ color: 'var(--text-muted)' }}
              >
                Event details for this shot
              </summary>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <div className="flex flex-col gap-1 col-span-2">
                  <span style={{ color: 'var(--text-muted)' }}>Event Name</span>
                  <SmartCombobox
                    mode="single"
                    value={activeDraft.eventName}
                    autofilled={Boolean(activeDraft.autofilledFields?.eventName)}
                    requiredEmpty={
                      activeDraft.classification === 'view' &&
                      isReq('title') &&
                      !activeDraft.eventName.trim()
                    }
                    options={toComboboxOptions(archiveSuggestions.eventNames)}
                    onChange={(val, meta) =>
                      patchActiveDraft({ eventName: val }, ['eventName'], {
                        eventName: Boolean(meta?.fromSuggestion),
                      })
                    }
                    className={inputClass}
                  />
                  <FileHint inFile={embedded?.event?.title} shown={activeDraft.eventName} />
                </div>
                <div className="flex flex-col gap-1">
                  <span style={{ color: 'var(--text-muted)' }}>Venue</span>
                  <SmartCombobox
                    mode="single"
                    value={activeDraft.venue}
                    autofilled={Boolean(activeDraft.autofilledFields?.venue)}
                    requiredEmpty={isReq('venue') && !activeDraft.venue.trim()}
                    options={toComboboxOptions(archiveSuggestions.venues)}
                    onChange={(val, meta) =>
                      patchActiveDraft({ venue: val }, ['venue'], {
                        venue: Boolean(meta?.fromSuggestion),
                      })
                    }
                    className={inputClass}
                  />
                  <FileHint inFile={embedded?.place?.venue} shown={activeDraft.venue} />
                </div>
                {embedded?.place && (
                  <>
                    <label className="flex flex-col gap-1">
                      <span style={{ color: 'var(--text-muted)' }}>City</span>
                      <input
                        data-testid="ingest-shot-city-input"
                        value={activeDraft.city}
                        onChange={(e) => patchActiveDraft({ city: e.target.value }, ['city'])}
                        className={inputClass}
                      />
                      <FileHint inFile={embedded.place.city} shown={activeDraft.city} />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span style={{ color: 'var(--text-muted)' }}>Country</span>
                      <input
                        data-testid="ingest-shot-country-input"
                        value={activeDraft.country}
                        onChange={(e) =>
                          // The code belongs to the country it was delivered with.
                          patchActiveDraft({ country: e.target.value, countryCode: null }, [
                            'country',
                            'countryCode',
                          ])
                        }
                        className={inputClass}
                      />
                      <FileHint inFile={embedded.place.country} shown={activeDraft.country} />
                    </label>
                  </>
                )}
                <div className="flex flex-col gap-1 col-span-2">
                  <FieldLabel label="Curator" />
                  <SmartCombobox
                    mode="chips"
                    chipCommitPolicy="exact-only"
                    wrapperTestId="ingest-curator-chips"
                    inputTestId="ingest-curator-input"
                    chipTestId="ingest-curator-chip"
                    listTestId="ingest-curator-suggestions-list"
                    itemTestId="ingest-curator-suggestion-item"
                    chips={personNames(activeDraft.curator).map((name) => ({
                      key: name,
                      label: name,
                      value: name,
                      autofilled: Boolean(activeDraft.autofilledFields?.curator),
                    }))}
                    options={curatorOptions}
                    loadOptions={(q) => loadUnifiedOptions('curator', q, curatorOptions)}
                    showOnEmptyQuery
                    placeholder="Add curator…"
                    onAddChip={(val) => {
                      const next = personNames([...personNames(activeDraft.curator), val]);
                      recordSessionValue('curator', val);
                      recordSessionValue('person', val);
                      patchActiveDraft({ curator: next }, ['curator'], { curator: false });
                    }}
                    onRemoveChip={(idx) => {
                      const current = personNames(activeDraft.curator);
                      patchActiveDraft(
                        { curator: current.filter((_, i) => i !== idx) },
                        ['curator'],
                        { curator: false },
                      );
                    }}
                  />
                  <FileHint
                    inFile={embedded?.curator}
                    shown={personNames(activeDraft.curator)}
                  />
                  {sessionWideChoice('curator')}
                </div>
                {ownTextAuthors !== undefined && (
                  <div className="flex flex-col gap-1 col-span-2">
                    <FieldLabel label="Text by" />
                    <SmartCombobox
                      mode="chips"
                      chipCommitPolicy="exact-only"
                      wrapperTestId="ingest-shot-text-by-chips"
                      inputTestId="ingest-shot-text-by-input"
                      chipTestId="ingest-shot-text-by-chip"
                      listTestId="ingest-shot-text-by-suggestions-list"
                      itemTestId="ingest-shot-text-by-suggestion-item"
                      chips={ownTextAuthors.map((name) => ({ key: name, label: name, value: name }))}
                      options={curatorOptions}
                      loadOptions={(q) => loadUnifiedOptions('person', q, curatorOptions)}
                      placeholder="Add text author…"
                      onAddChip={(val) => {
                        recordSessionValue('person', val);
                        patchActiveDraft({
                          exhibitionTextAuthor: personNames([...ownTextAuthors, val]),
                        });
                      }}
                      onRemoveChip={(idx) =>
                        patchActiveDraft({
                          exhibitionTextAuthor: ownTextAuthors.filter((_, i) => i !== idx),
                        })
                      }
                    />
                    <FileHint inFile={embedded?.exhibitionTextAuthor} shown={ownTextAuthors} />
                  </div>
                )}
                {ownTextAuthors === undefined &&
                  personNames(batchDefaults.exhibitionTextAuthor).length > 0 && (
                  <div className="flex flex-col gap-1 col-span-2" data-testid="ingest-text-by-chips">
                    <FieldLabel label="Text by" />
                    <div className="flex flex-wrap gap-1">
                      {personNames(batchDefaults.exhibitionTextAuthor).map((name) => (
                        <FieldPill key={name} label={name} testId="ingest-text-by-chip" />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </details>
          </div>
        )}
        </fieldset>

        {/* Constituent Stack Files */}
        <div
          className="flex flex-col gap-1.5 pt-3 border-t"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Images
            </span>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {activeCard.files.length}
            </span>
          </div>
          <div
            data-testid="ingest-card-files"
            className="border flex flex-col divide-y"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--surface-app)',
            }}
          >
            {activeCard.files.map((file) => {
              const dimsLabel = formatPixelDimensions(file.pixelWidth, file.pixelHeight);
              return (
                <div
                  key={file.rawFsPath}
                  className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="px-1.5 py-0 text-[10px] border shrink-0 tabular-nums"
                      style={{
                        borderColor:
                          file.imageRole === 'master'
                            ? 'var(--text-primary)'
                            : 'var(--border-hairline)',
                        color:
                          file.imageRole === 'master'
                            ? 'var(--text-primary)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {formatMeasuredRoleLabel(file)}
                    </span>
                    <span className="truncate font-mono text-[11px]" title={file.rawFsPath}>
                      {file.fileNameNfc}
                    </span>
                  </div>
                  {dimsLabel && (
                    <span
                      className="shrink-0 tabular-nums text-[10px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {dimsLabel}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </aside>

      {renameAsk && (
        <div
          data-testid="title-rename-ask"
          role="dialog"
          aria-modal="true"
          aria-label="Rename work"
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
        >
          <div
            className="w-full max-w-md border p-5 flex flex-col gap-4 text-[12px]"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <p className="m-0">
              Other shots also use “{renameAsk.oldTitle}”. Rename it to “{renameAsk.newTitle}” for
              all of them, or make a new work for this shot?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                data-testid="title-rename-make-new"
                onClick={onMakeNewWork}
                className="h-7 px-3 border cursor-pointer"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                Make a new work
              </button>
              <button
                type="button"
                data-testid="title-rename-all"
                onClick={onRenameForAll}
                autoFocus
                className="h-7 px-3 border cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-fg)',
                  borderColor: 'var(--accent-bg)',
                }}
              >
                Rename for all
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
