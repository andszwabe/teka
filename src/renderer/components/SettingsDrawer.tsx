import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CREDIT_TEMPLATE, migrateProfileCreditFields } from '../../shared/credit';
export { migrateProfileCreditFields } from '../../shared/credit';
import {
  CONFIGURABLE_REQUIRED_FIELDS,
  DEFAULT_REQUIRED_FIELDS,
  normalizeRequiredFields,
} from '../../shared/required-fields';
import {
  ALLOWED_PROFILE_ROLES,
  normalizeRepresentedGalleries,
  normalizeVaultNameParts,
  PROFILE_ROLE_LABELS,
  vaultNameDisplay,
  type VaultFolderOutcome,
  type VaultNameParts,
} from '../../shared/profile';
import type { SaveVaultNameInput, SaveVaultNameResult } from '../../shared/ipc';
import {
  buildVaultFolderName,
  isVaultFolderNamedAfter,
  nameCharacterProblem,
  vaultNameProblem,
} from '../../shared/vault-folder-name';
import { FolderName } from './FolderName';
import type {
  AppSettings,
  ArtistProfile,
  ExportPackDefinition,
  RoutingDestination,
  UserProfile,
  VaultState,
} from '../../shared/types';
import {
  isKnownMediumPart,
  mergeMediumParts,
  mediumPartLabel,
  mediumPartSuggestionValues,
  parseMediumInput,
  parseMediumParts,
  renderMediumParts,
  type MediumPart,
} from '../../shared/medium-parts';
import {
  ARTWORK_TYPE_SEEDS,
  formatArtworkTypeLabel,
  normalizeArtworkTypeValue,
  parseMultiValueString,
} from '../../shared/vocabularies';
import { SettingsDiagnostics } from './SettingsDiagnostics';
import { useDateFormat } from './DateField';
import { UpdateControls } from './UpdateControls';
import { SaveButton } from './SaveButton';
import { InterfaceScaleControl } from './InterfaceScaleControl';
import { changeInterfaceScale } from '../../shared/interface-scale';
import { DraftStore } from '../lib/draft-store';
import { attachModalEscapeListener } from '../lib/modal-escape';
export {
  attachModalEscapeListener,
  type ModalKeyboardEventLike,
  type ModalWindowLike,
} from '../lib/modal-escape';
import { useSaveShortcut } from './save-shortcut';
import { SmartCombobox } from './SmartCombobox';
import {
  DATE_FORMAT_OPTIONS,
  formatIsoDate,
  normalizeDateFormatPreference,
  setActiveDateFormat,
  setActiveSystemLocale,
} from '../../shared/date-format';
import {
  DEFAULT_MAIN_LANGUAGE,
  LANGUAGE_OPTIONS,
  normalizeMainLanguage,
  normalizeSecondLanguage,
  type VaultLanguages,
} from '../../shared/title-languages';

const ALL_DESTINATIONS: RoutingDestination[] = ['website', 'instagram', 'press', 'portfolio'];

export const SETTINGS_FIELD_TOOLTIPS = {
  displayName: 'Name shown in TEKA for your profile. Stored locally; never written into artwork files.',
  role: 'Choose whether you keep one artist’s work or the work of several artists.',
  vaultName: 'The person this vault belongs to. Write the name as it is spelled; TEKA names the vault folder after it.',
  roleLocked: 'Artist, Curator or Gallerist. You chose this when you first set up TEKA, and it cannot be changed here.',
  roleArtist: 'An artist vault holds your own works.',
  roleCurator: 'A curator keeps works by one or more artists.',
  roleGallerist: 'A gallerist profile can hold vaults for several artists and switch between them.',
  mainLanguage:
    'Language of artwork titles and file names. Changing it does not rename anything by itself; names change on the next save.',
  secondLanguage:
    'Optional second language for titles. It is kept inside the file and never used in a folder or file name.',
  preferencesPath: 'The folder on this computer where TEKA keeps your settings and the list of your vaults.',
  vaultLabel: 'Display name for this vault inside TEKA; does not rename the folder on disk.',
  vaultArtistName: 'Default artist name associated with this vault when browsing or importing as a gallerist.',
  artistName: 'Default artist name pre-filled on new artwork imports and written to artwork metadata.',
  defaultMedium: 'Default materials and support pre-filled on new artwork imports (for example: oil, charcoal, on canvas).',
  defaultArtworkType: 'Single default artwork type pre-filled on new artwork imports (for example: Painting).',
  defaultCity: 'Default city pre-filled on new studio and event imports.',
  defaultCountry: 'Default country pre-filled on new studio and event imports.',
  defaultCopyright: 'Copyright notice written into each image on import. TEKA fills in {artist} and {year}: the year of the artwork, then of the event, then of the photo. Leave empty for none.',
  defaultCreditLine:
    'The credit line to print when the photo is published. TEKA fills in {artist}, {photographer}, {venue}, {gallery} and {year}.',
  representedGalleries:
    'Galleries that represent this artist. Kept with this vault only; never written into your images.',
  artworkFilenameTemplate: 'How TEKA names artwork files. Leave empty for the usual names: title, size, then master or web.',
  exhibitionFilenameTemplate: 'How TEKA names photos from events. Leave empty for the usual names: year, event, view, number, then master or web.',
  folderStructurePreset: 'How TEKA arranges the folders in your vault when you import.',
  showStackIndicators: 'Show on each shot how many files it has (master, web, RAW).',
  jpegLongEdge: 'The longest side of the web JPEGs TEKA makes, from 1200 to 4800 pixels.',
  enableTpdfDither: 'Skies and soft shadows can show visible steps in a JPEG. TEKA smooths them out when it makes the web JPEG.',
  exportPackLabel: 'The name shown in the Export window.',
  exportPackSlug: 'The exported folder or ZIP file is named “pack-” followed by this.',
  exportPackIncludeTexts: 'Also export text files, such as statements and press notes.',
  dateFormat:
    'How dates are shown and typed in TEKA. In files and file names, dates are always written year first: 2026-12-04.',
  interfaceScale:
    "Size of TEKA's own text and controls (80%–140%). Changes apply immediately and never change how many pictures fit in the grid.",
  sessionRootPath: 'The folder in your vault that keeps the originals, exports and report of every import.',
} as const;

export const REQUIRED_FIELD_TOOLTIPS: Readonly<Record<string, string>> = {
  title: 'Highlight works or events without a title. Never blocks saving or import.',
  year: 'Highlight works or events missing a creation or exhibition year.',
  dimensions: 'Highlight artworks missing height or width dimensions (cm).',
  depth: 'Highlight artworks missing a depth dimension (useful for sculptures and installations).',
  medium: 'Highlight artworks without a medium (materials or support).',
  artwork_type: 'Highlight artworks missing an artwork type (for example: Painting or Sculpture).',
  photographer: 'Highlight images missing the photographer who took the photo.',
  credit: 'Highlight images missing a published photo credit line.',
  venue: 'Highlight event views or works missing a gallery or museum venue.',
};

export function getRequiredFieldTooltip(key: string, label: string): string {
  return (
    REQUIRED_FIELD_TOOLTIPS[key] ??
    `Highlight ${label} when it is empty.`
  );
}

export const DEFAULT_COPYRIGHT_EXAMPLE_NAME = 'Anna Kowalska';

export function formatDefaultCopyrightExample(
  artistName?: string | null,
  year: number = new Date().getFullYear(),
): string {
  return `© ${artistName?.trim() || DEFAULT_COPYRIGHT_EXAMPLE_NAME}, ${year}`;
}

export function normalizeSingleDefaultArtworkType(raw: string | null | undefined): string {
  if (!raw) return '';
  const first = parseMultiValueString(raw)[0] ?? '';
  return first ? normalizeArtworkTypeValue(first) : '';
}

export function toSingleDefaultArtworkTypes(
  input: string | readonly string[] | null | undefined,
): string[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    for (const item of input) {
      const norm = normalizeSingleDefaultArtworkType(
        typeof item === 'string' ? item : String(item),
      );
      if (norm) return [norm];
    }
    return [];
  }
  const norm = normalizeSingleDefaultArtworkType(input as string);
  return norm ? [norm] : [];
}

function normalizeArtistProfileForDrawer(prof: ArtistProfile): ArtistProfile {
  const creditFields = migrateProfileCreditFields(prof);
  return {
    ...prof,
    defaultTypes: toSingleDefaultArtworkTypes(prof.defaultTypes),
    defaultPhotographer: creditFields.defaultPhotographer,
    defaultCreditLine: creditFields.defaultCreditLine,
    defaultCreditTemplate: creditFields.defaultCreditLine,
    defaultCity: prof.defaultCity ?? '',
    defaultCountry: prof.defaultCountry ?? '',
    representedGalleries: normalizeRepresentedGalleries(prof.representedGalleries),
  };
}

export interface FocusableElement {
  focus: (options?: FocusOptions) => void;
  isConnected?: boolean;
}

export interface BackdropDismissController {
  onMouseDown: (e: { target: unknown; currentTarget: unknown }) => void;
  onClick: (e: { target: unknown; currentTarget: unknown }) => void;
}

export function captureReturnFocusTarget(
  explicitTarget?: FocusableElement | null,
  doc:
    | Pick<Document, 'activeElement' | 'body' | 'documentElement'>
    | null
    | undefined = typeof document !== 'undefined' ? document : null,
): FocusableElement | null {
  if (explicitTarget && typeof explicitTarget.focus === 'function') {
    return explicitTarget;
  }
  if (!doc) return null;
  const active = doc.activeElement;
  if (
    active &&
    active !== doc.body &&
    active !== doc.documentElement &&
    typeof (active as unknown as FocusableElement).focus === 'function'
  ) {
    return active as unknown as FocusableElement;
  }
  return null;
}

export function restoreFocusToElement(target: FocusableElement | null | undefined): boolean {
  if (!target || typeof target.focus !== 'function' || target.isConnected === false) {
    return false;
  }
  target.focus();
  return true;
}

export function createBackdropDismissController(
  onDismiss: () => void,
): BackdropDismissController {
  let pointerStartedInside = false;
  return {
    onMouseDown: (e) => {
      pointerStartedInside = e.target !== e.currentTarget;
    },
    onClick: (e) => {
      const startedInside = pointerStartedInside;
      pointerStartedInside = false;
      if (startedInside) return;
      if (e.target === e.currentTarget) {
        onDismiss();
      }
    },
  };
}

export type SettingsTabId = 'you' | 'vault' | 'import' | 'display' | 'advanced';

export interface SettingsTabDefinition {
  id: SettingsTabId;
  label: string;
}

export const DEFAULT_SETTINGS_TAB: SettingsTabId = 'you';

export const SETTINGS_TABS: readonly SettingsTabDefinition[] = [
  { id: 'you', label: 'You' },
  { id: 'vault', label: 'Vault' },
  { id: 'import', label: 'Import' },
  { id: 'display', label: 'Display' },
  { id: 'advanced', label: 'Advanced' },
] as const;

/** One panel serves every tab; `SettingsGroup` shows the part that belongs to the open one. */
export const SETTINGS_TABPANEL_ID = 'settings-tabpanel';

/** Hidden groups stay mounted, so nothing typed on one tab is lost by opening another. */
const SettingsGroup: React.FC<{
  tab: SettingsTabId;
  activeTab: SettingsTabId;
  children: React.ReactNode;
}> = ({ tab, activeTab, children }) => {
  const open = tab === activeTab;
  return (
    <div
      data-settings-group={tab}
      hidden={!open}
      className={open ? 'flex flex-col gap-5' : undefined}
    >
      {children}
    </div>
  );
};

export type SettingsSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface SettingsSaveFeedback {
  status: SettingsSaveStatus;
  message: string | null;
}

export const INITIAL_SAVE_FEEDBACK: SettingsSaveFeedback = {
  status: 'idle',
  message: null,
};

export function transitionSaveFeedback(
  event: 'start' | 'success' | 'dirty' | 'error',
  errorMessage?: string,
): SettingsSaveFeedback {
  switch (event) {
    case 'start':
      return { status: 'saving', message: 'Saving…' };
    case 'success':
      return { status: 'saved', message: 'Saved' };
    case 'dirty':
      return INITIAL_SAVE_FEEDBACK;
    case 'error':
      return { status: 'error', message: errorMessage?.trim() || 'Failed to save settings.' };
  }
}

export function isIdentityLocked(
  userProfile: UserProfile | null | undefined,
  vaultCount: number,
  override?: boolean,
): boolean {
  if (typeof override === 'boolean') return override;
  if (!userProfile) return false;
  if (userProfile.displayName.trim().length > 0) return true;
  return vaultCount > 0;
}

/** The names Settings never saves empty; null when they are all there. */
export function settingsNameProblem(input: {
  userProfile: UserProfile;
  artistName: string;
  hasVault: boolean;
  /** Only for a vault TEKA named after somebody. */
  vaultName?: VaultNameParts | null;
}): string | null {
  if (!input.userProfile.displayName.trim()) return 'Enter a display name.';
  if (input.vaultName) {
    const problem = vaultNameProblem(normalizeVaultNameParts(input.vaultName));
    if (problem) return problem.message;
  }
  // A curator or gallerist vault can hold several artists, so only an artist's own vault needs one.
  if (input.hasVault && input.userProfile.role === 'artist' && !input.artistName.trim()) {
    return 'Enter an artist name.';
  }
  return null;
}

/**
 * What saving a changed name does to the vault folder, or null when the name is the same. The engine
 * decides again when it saves; this is for telling the user first.
 */
export function planVaultNameChange(
  saved: VaultNameParts | undefined,
  draft: VaultNameParts | null,
  vaultPath: string,
  birthDate?: string,
): { folder: VaultFolderOutcome; folderName: string } | null {
  if (!saved || !draft) return null;
  const next = normalizeVaultNameParts(draft);
  const keys = ['firstName', 'secondName', 'surname', 'pseudonym'] as const;
  if (keys.every((key) => next[key] === saved[key])) return null;
  const folderName = buildVaultFolderName(next, birthDate) ?? '';
  if (!isVaultFolderNamedAfter(vaultPath, saved, birthDate)) {
    return { folder: 'kept-hand-named', folderName };
  }
  const moves = !isVaultFolderNamedAfter(vaultPath, next, birthDate);
  return { folder: moves ? 'renamed' : 'unchanged', folderName };
}

export interface PersistSettingsFormInput {
  userProfile: UserProfile;
  identityLocked: boolean;
  vaultState: VaultState;
  vaultDrafts: Record<string, { label: string; artistName: string }>;
  profile: ArtistProfile;
  defaultTypeText: string;
  pendingRepresentedGallery?: string;
  settings: AppSettings;
  /** D-143: the vault's title languages, saved with the rest of the profile. */
  vaultLanguages?: VaultLanguages;
  expectedVaultId?: string | null;
  saveUserProfile: (profile: UserProfile) => Promise<UserProfile>;
  saveVaultLanguages?: (
    languages: VaultLanguages,
    expectedVaultId?: string | null,
  ) => Promise<VaultLanguages>;
  onUpdateVault: (
    vaultId: string,
    patch: { label?: string; artistName?: string | null },
  ) => Promise<void>;
  saveArtistProfile: (
    profile: ArtistProfile,
    expectedVaultId?: string | null,
  ) => Promise<ArtistProfile>;
  saveAppSettings: (settings: AppSettings) => Promise<AppSettings>;
}

export interface PersistSettingsFormResult {
  userProfile: UserProfile;
  userProfileSaved: boolean;
  profile: ArtistProfile;
  settings: AppSettings;
  vaultLanguages?: VaultLanguages;
}

export async function persistSettingsForm(
  input: PersistSettingsFormInput,
): Promise<PersistSettingsFormResult> {
  if (
    input.expectedVaultId !== undefined &&
    input.expectedVaultId !== (input.vaultState.activeVaultId ?? null)
  ) {
    throw new Error(
      `Cannot save settings: form was loaded for vault "${input.expectedVaultId ?? 'none'}", but active vault is "${input.vaultState.activeVaultId ?? 'none'}".`,
    );
  }

  const profileToSave: ArtistProfile = {
    ...input.profile,
    defaultTypes: toSingleDefaultArtworkTypes(input.defaultTypeText),
    defaultCreditLine: input.profile.defaultCreditLine ?? '',
    defaultCreditTemplate: input.profile.defaultCreditLine ?? '',
    defaultCity: input.profile.defaultCity.trim(),
    defaultCountry: input.profile.defaultCountry.trim(),
    representedGalleries: normalizeRepresentedGalleries([
      ...(input.profile.representedGalleries ?? []),
      ...(input.pendingRepresentedGallery ? [input.pendingRepresentedGallery] : []),
    ]),
  };
  await input.saveArtistProfile(profileToSave, input.expectedVaultId);
  const savedLanguages =
    input.vaultLanguages && input.saveVaultLanguages
      ? await input.saveVaultLanguages(input.vaultLanguages, input.expectedVaultId)
      : undefined;

  // D-141: the display name is a workspace label, editable at any time — always persist it.
  const savedUserProfile = await input.saveUserProfile(input.userProfile);
  const userProfileSaved = true;

  for (const v of input.vaultState.vaults) {
    const draft = input.vaultDrafts[v.id];
    if (!draft) continue;
    if (draft.label !== v.label || (draft.artistName.trim() || null) !== (v.artistName ?? null)) {
      await input.onUpdateVault(v.id, {
        label: draft.label,
        artistName: draft.artistName.trim() || null,
      });
    }
  }

  const savedSettings = await input.saveAppSettings(input.settings);

  return {
    userProfile: savedUserProfile,
    userProfileSaved,
    profile: profileToSave,
    settings: savedSettings,
    ...(savedLanguages ? { vaultLanguages: savedLanguages } : {}),
  };
}

export interface SettingsDrawerInitialData {
  userProfile: UserProfile;
  profile: ArtistProfile;
  settings: AppSettings;
  prefsPath?: string;
  activeTab?: SettingsTabId;
  saveFeedback?: SettingsSaveFeedback;
  identityLocked?: boolean;
  /** D-143: the vault's title languages; fetched when omitted. */
  mainLanguage?: string;
  secondLanguage?: string | null;
}

/** The part of the form that is read from TEKA's stored preferences. */
interface SettingsForm {
  userProfile: UserProfile;
  profile: ArtistProfile;
  defaultTypeText: string;
  settings: AppSettings;
  mainLanguage: string;
  secondLanguage: string | null;
}

/** Unsaved Settings edits, kept per vault while Settings is closed. */
export interface SettingsDraft {
  /** What was stored when the form was opened, so only what the user changed is brought back. */
  base: SettingsForm;
  form: SettingsForm;
  vaultDrafts: Record<string, { label: string; artistName: string }>;
  nameEdit: VaultNameParts | null;
  galleryDraft: string;
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function carryEdits<T extends object>(fresh: T, base: T, edited: T): T {
  const out = { ...fresh };
  for (const key of Object.keys({ ...base, ...edited }) as Array<keyof T>) {
    if (!sameValue(base[key], edited[key])) out[key] = edited[key];
  }
  return out;
}

/** The stored values as they are now, with the user's unsaved edits on top. */
function openSettingsForm(fresh: SettingsForm, draft: SettingsDraft | undefined): SettingsDraft {
  if (!draft) {
    return { base: fresh, form: fresh, vaultDrafts: {}, nameEdit: null, galleryDraft: '' };
  }
  const { base, form } = draft;
  return {
    ...draft,
    base: fresh,
    form: {
      ...carryEdits(fresh, base, form),
      userProfile: carryEdits(fresh.userProfile, base.userProfile, form.userProfile),
      profile: carryEdits(fresh.profile, base.profile, form.profile),
      settings: carryEdits(fresh.settings, base.settings, form.settings),
    },
  };
}

function hasUnsavedSettings(
  { base, form, vaultDrafts, galleryDraft }: SettingsDraft,
  vaults: VaultState['vaults'],
): boolean {
  return (
    !sameValue(form, base) ||
    galleryDraft.trim() !== '' ||
    vaults.some((v) => {
      const draft = vaultDrafts[v.id];
      return (
        draft !== undefined &&
        (draft.label !== v.label || (draft.artistName.trim() || null) !== (v.artistName ?? null))
      );
    })
  );
}

const toSettingsForm = (
  userProfile: UserProfile,
  profile: ArtistProfile,
  settings: AppSettings,
  mainLanguage: string | null | undefined,
  secondLanguage: string | null | undefined,
): SettingsForm => {
  const normalized = normalizeArtistProfileForDrawer(profile);
  const type = normalized.defaultTypes?.[0];
  return {
    userProfile,
    profile: normalized,
    defaultTypeText: type ? formatArtworkTypeLabel(type) : '',
    settings,
    mainLanguage: normalizeMainLanguage(mainLanguage ?? DEFAULT_MAIN_LANGUAGE),
    secondLanguage: normalizeSecondLanguage(secondLanguage),
  };
};

interface SettingsDrawerProps {
  onClose: () => void;
  /** Keeps unsaved edits while Settings is closed; without it they go away with the form. */
  drafts?: DraftStore<SettingsDraft>;
  onSettingsSaved: (settings: AppSettings) => void;
  onUserProfileSaved?: (profile: UserProfile) => void;
  onVaultLanguagesSaved?: (languages: VaultLanguages) => void;
  vaultState: VaultState;
  onAddVault: () => void;
  onCreateVault?: () => void;
  onSwitchVault: (vaultId: string) => void;
  /** Lets the user point at the folder of a missing vault. */
  onLocateVault?: () => void;
  onUpdateVault: (
    vaultId: string,
    patch: { label?: string; artistName?: string | null },
  ) => Promise<void>;
  onRemoveVault: (vaultId: string) => Promise<void>;
  initialData?: SettingsDrawerInitialData;
  returnFocusTo?: FocusableElement | null;
  identityLocked?: boolean;
  /** Rescan the active archive from Settings → Diagnostics. */
  onRescan?: () => void | Promise<void>;
  /** An Import is open, so restarting to update is held back. */
  importActive?: boolean;
  /** The name TEKA made the active vault's folder from; absent for a vault opened from a folder. */
  vaultNameParts?: VaultNameParts;
  /** Stays in the folder name when the name changes. */
  vaultBirthDate?: string;
  onSaveVaultName?: (input: SaveVaultNameInput) => Promise<SaveVaultNameResult>;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  onClose,
  drafts: draftsProp,
  onSettingsSaved,
  onUserProfileSaved,
  onVaultLanguagesSaved,
  vaultState,
  onAddVault,
  onCreateVault,
  onSwitchVault,
  onLocateVault,
  onUpdateVault,
  onRemoveVault,
  initialData,
  returnFocusTo,
  identityLocked: identityLockedProp,
  onRescan,
  importActive,
  vaultNameParts,
  vaultBirthDate,
  onSaveVaultName,
}) => {
  const [ownDrafts] = useState(() => new DraftStore<SettingsDraft>());
  const drafts = draftsProp ?? ownDrafts;
  const [opened] = useState<SettingsDraft | null>(() =>
    initialData
      ? openSettingsForm(
          toSettingsForm(
            initialData.userProfile,
            initialData.profile,
            initialData.settings,
            initialData.mainLanguage,
            initialData.secondLanguage,
          ),
          drafts.get(vaultState.activeVaultId ?? ''),
        )
      : null,
  );
  /** The stored values the form is compared with; null until they are read. */
  const [base, setBase] = useState<SettingsForm | null>(opened?.base ?? null);
  /** The form came back with edits from an earlier visit. */
  const [restored, setRestored] = useState<boolean>(() =>
    Boolean(opened && drafts.get(vaultState.activeVaultId ?? '')),
  );
  const [userProfile, setUserProfileState] = useState<UserProfile | null>(
    opened?.form.userProfile ?? null,
  );
  const [profile, setProfileState] = useState<ArtistProfile | null>(opened?.form.profile ?? null);
  const [defaultTypeText, setDefaultTypeTextState] = useState<string>(
    opened?.form.defaultTypeText ?? '',
  );
  const [settings, setSettingsState] = useState<AppSettings | null>(opened?.form.settings ?? null);
  const [mainLanguage, setMainLanguageState] = useState<string>(
    opened?.form.mainLanguage ?? DEFAULT_MAIN_LANGUAGE,
  );
  const [secondLanguage, setSecondLanguageState] = useState<string | null>(
    opened?.form.secondLanguage ?? null,
  );
  const [prefsPath, setPrefsPath] = useState<string>(initialData?.prefsPath ?? '');
  const systemDateFormat = useDateFormat('system');
  const [activeTab, setActiveTab] = useState<SettingsTabId>(
    initialData?.activeTab ?? DEFAULT_SETTINGS_TAB,
  );
  const explicitIdentityLocked =
    typeof identityLockedProp === 'boolean' ? identityLockedProp : initialData?.identityLocked;
  const [saveFeedback, setSaveFeedback] = useState<SettingsSaveFeedback>(
    initialData?.saveFeedback ?? INITIAL_SAVE_FEEDBACK,
  );
  const [identityLocked, setIdentityLocked] = useState<boolean>(() =>
    isIdentityLocked(initialData?.userProfile, vaultState.vaults.length, explicitIdentityLocked),
  );
  const [confirmRemoveVaultId, setConfirmRemoveVaultId] = useState<string | null>(null);
  /** Only the vaults the user edited; the list may be read again while they type. */
  const [vaultDrafts, setVaultDraftsState] = useState<SettingsDraft['vaultDrafts']>(
    opened?.vaultDrafts ?? {},
  );
  /** Null until the user types in the name of the vault. */
  const [nameEdit, setNameEditState] = useState<VaultNameParts | null>(opened?.nameEdit ?? null);
  const nameDraft = nameEdit ?? vaultNameParts ?? null;
  /** Set while the user is asked whether the vault folder may be renamed to this. */
  const [confirmFolderName, setConfirmFolderName] = useState<string | null>(null);
  const [galleryDraft, setGalleryDraftState] = useState<string>(opened?.galleryDraft ?? '');
  const [loadedVaultId, setLoadedVaultId] = useState<string | null>(
    initialData ? (vaultState.activeVaultId ?? null) : null,
  );

  const dialogRef = useRef<HTMLFormElement | null>(null);
  const returnFocusRef = useRef<FocusableElement | null>(null);
  const vaultCountRef = useRef(vaultState.vaults.length);
  vaultCountRef.current = vaultState.vaults.length;
  const explicitIdentityLockedRef = useRef<boolean | undefined>(explicitIdentityLocked);
  explicitIdentityLockedRef.current = explicitIdentityLocked;

  useEffect(() => {
    if (typeof explicitIdentityLocked === 'boolean') {
      setIdentityLocked(explicitIdentityLocked);
    }
  }, [explicitIdentityLocked]);

  const markDirty = useCallback(() => {
    setSaveFeedback((prev) => (prev.status === 'idle' ? prev : transitionSaveFeedback('dirty')));
  }, []);
  const withDirty = <T,>(setter: React.Dispatch<React.SetStateAction<T>>) =>
    (next: React.SetStateAction<T>) => {
      setter(next);
      markDirty();
    };
  const setUserProfile = withDirty(setUserProfileState);
  const setProfile = withDirty(setProfileState);
  const setDefaultTypeText = withDirty(setDefaultTypeTextState);
  const setSettings = withDirty(setSettingsState);
  const setVaultDrafts = withDirty(setVaultDraftsState);
  const setMainLanguage = withDirty(setMainLanguageState);
  const setSecondLanguage = withDirty(setSecondLanguageState);
  const setGalleryDraft = withDirty(setGalleryDraftState);
  const setNameDraft = withDirty(setNameEditState);

  const activeVaultPath =
    vaultState.vaults.find((v) => v.id === vaultState.activeVaultId)?.path ??
    vaultState.vaults[0]?.path ??
    '';

  const nameChange = planVaultNameChange(
    vaultNameParts,
    nameDraft,
    activeVaultPath,
    vaultBirthDate,
  );

  const nameProblem = nameDraft
    ? Object.values(nameDraft).map(nameCharacterProblem).find(Boolean)
    : undefined;
  const folderHandNamed =
    vaultNameParts !== undefined &&
    !isVaultFolderNamedAfter(activeVaultPath, vaultNameParts, vaultBirthDate);
  /** The folder the typed name gives; null while the name is unfinished or TEKA leaves the folder alone. */
  const nameFolder =
    nameDraft && !folderHandNamed && !vaultNameProblem(normalizeVaultNameParts(nameDraft))
      ? buildVaultFolderName(normalizeVaultNameParts(nameDraft), vaultBirthDate)
      : null;

  const currentDraft: SettingsDraft | null =
    base && userProfile && profile && settings
      ? {
          base,
          form: { userProfile, profile, defaultTypeText, settings, mainLanguage, secondLanguage },
          vaultDrafts,
          nameEdit,
          galleryDraft,
        }
      : null;
  const hasUnsaved =
    currentDraft !== null &&
    (nameChange !== null || hasUnsavedSettings(currentDraft, vaultState.vaults));

  const latestDraftRef = useRef({ draft: currentDraft, hasUnsaved, vaultId: loadedVaultId });
  latestDraftRef.current = { draft: currentDraft, hasUnsaved, vaultId: loadedVaultId };
  const mountedRef = useRef(false);

  const applyDraft = useCallback((next: SettingsDraft) => {
    setBase(next.base);
    setUserProfileState(next.form.userProfile);
    setProfileState(next.form.profile);
    setDefaultTypeTextState(next.form.defaultTypeText);
    setSettingsState(next.form.settings);
    setMainLanguageState(next.form.mainLanguage);
    setSecondLanguageState(next.form.secondLanguage);
    setVaultDraftsState(next.vaultDrafts);
    setNameEditState(next.nameEdit);
    setGalleryDraftState(next.galleryDraft);
  }, []);

  // Close, Esc, a click outside and a vault switch all end here, so none of them loses an edit.
  useEffect(() => {
    mountedRef.current = true;
    const detach = drafts.attach(() => {
      const latest = latestDraftRef.current;
      if (!latest.draft) return;
      const key = latest.vaultId ?? '';
      if (latest.hasUnsaved) drafts.set(key, latest.draft);
      else drafts.delete(key);
    });
    return () => {
      mountedRef.current = false;
      detach();
    };
  }, [drafts, vaultState.activeVaultId]);

  const handleDiscard = () => {
    if (!base) return;
    applyDraft(openSettingsForm(base, undefined));
    setSaveFeedback(INITIAL_SAVE_FEEDBACK);
    setRestored(false);
  };

  // Capture the opener before moving focus into the modal; guard against StrictMode double-mount.
  useEffect(() => {
    if (returnFocusRef.current === null) {
      returnFocusRef.current = captureReturnFocusTarget(returnFocusTo);
    }
  }, [returnFocusTo]);

  const handleDismiss = useCallback(() => {
    onClose();
    restoreFocusToElement(returnFocusRef.current);
  }, [onClose]);

  // N-21: the modal closes on Esc — capture-phase listener on window.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    // While the rename question is open, Esc answers that question with "no" and Settings stays.
    return attachModalEscapeListener(
      window,
      confirmFolderName ? () => setConfirmFolderName(null) : handleDismiss,
    );
  }, [handleDismiss, confirmFolderName]);

  useSaveShortcut('[data-testid="settings-save-btn"]', true);

  const isReady = Boolean(userProfile && profile && settings);
  useEffect(() => {
    if (!isReady) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (!active || !dialog.contains(active)) {
      dialog.focus({ preventScroll: true });
    }
  }, [isReady]);

  const backdropDismiss = useMemo(
    () => createBackdropDismissController(handleDismiss),
    [handleDismiss],
  );

  useEffect(() => {
    if (initialData) return;
    const targetVaultId = vaultState.activeVaultId ?? null;
    let cancelled = false;
    setSaveFeedback(INITIAL_SAVE_FEEDBACK);
    void Promise.all([
      window.teka.getUserProfile(),
      window.teka.getArtistProfile(),
      window.teka.getAppSettings(),
      typeof window.teka.getPreferencesPath === 'function'
        ? window.teka.getPreferencesPath()
        : Promise.resolve(''),
      typeof window.teka.getVaultLanguages === 'function'
        ? window.teka.getVaultLanguages()
        : Promise.resolve(null),
    ]).then(([uProf, prof, sett, pPath, languages]) => {
      if (cancelled) return;
      const stored = drafts.get(targetVaultId ?? '');
      applyDraft(
        openSettingsForm(
          toSettingsForm(uProf, prof, sett, languages?.mainLanguage, languages?.secondLanguage),
          stored,
        ),
      );
      setRestored(Boolean(stored));
      setActiveDateFormat(sett?.dateFormat);
      if (sett?.systemLocale || sett?.systemDate) {
        setActiveSystemLocale(sett.systemLocale, sett.systemDate?.customFormat);
      }
      setPrefsPath(pPath);
      setIdentityLocked(
        isIdentityLocked(uProf, vaultCountRef.current, explicitIdentityLockedRef.current),
      );
      setLoadedVaultId(targetVaultId);
    });
    return () => {
      cancelled = true;
    };
  }, [initialData, vaultState.activeVaultId, drafts, applyDraft]);

  const handleInterfaceScaleChange = useCallback((next: number) => {
    // D-145: apply and persist immediately — the slider needs no Save to be felt, but the value
    // still goes through saveAppSettings so it survives a restart. Local state keeps the modal in
    // step in case a later Save runs too. It is stored already, so it does not count as unsaved.
    setSettingsState((prev) => (prev ? { ...prev, interfaceScale: next } : prev));
    setBase((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, interfaceScale: next } } : prev,
    );
    if (typeof window === 'undefined') return;
    const bridge = window.teka;
    if (!bridge || typeof bridge.setInterfaceScale !== 'function') return;
    void changeInterfaceScale(next, bridge).catch(() => undefined);
  }, []);

  if (!userProfile || !profile || !settings) return null;

  const copyrightExample = formatDefaultCopyrightExample(profile.artistName);

  const addRepresentedGallery = () => {
    const trimmed = galleryDraft.trim();
    if (!trimmed) return;
    const next = normalizeRepresentedGalleries([
      ...(profile.representedGalleries ?? []),
      trimmed,
    ]);
    setProfile({ ...profile, representedGalleries: next });
    setGalleryDraftState('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem =
      settingsNameProblem({
        userProfile,
        artistName: profile.artistName,
        hasVault: vaultState.vaults.length > 0,
        // An untouched name is not saved again, so it does not block the other settings.
        vaultName: nameChange ? nameDraft : null,
      }) ??
      (nameChange?.folder === 'renamed' && importActive
        ? 'Finish or close the import first: changing the name renames the vault folder.'
        : null);
    if (problem) {
      setSaveFeedback(transitionSaveFeedback('error', problem));
      return;
    }
    if (nameChange?.folder === 'renamed') {
      setConfirmFolderName(nameChange.folderName);
      return;
    }
    await save(false);
  };

  /** Runs last: a renamed folder reopens the vault, and everything else must be on disk by then. */
  const saveVaultName = async (renameFolder: boolean) => {
    if (!nameChange || !nameDraft || !vaultNameParts || !onSaveVaultName) return;
    const res = await onSaveVaultName({
      name: nameDraft,
      renameFolder,
      expectedVaultId: loadedVaultId,
    });
    if (!res.ok) throw new Error(`${res.error} The other settings were saved.`);
    // The engine moved these along with the name; a later save must not bring the old one back.
    const oldName = vaultNameDisplay(vaultNameParts);
    const newName = vaultNameDisplay(normalizeVaultNameParts(nameDraft));
    const follow = (value: string) => (value.trim() === oldName ? newName : value);
    const followProfile = (prev: ArtistProfile) => ({
      ...prev,
      artistName: follow(prev.artistName),
    });
    const followUser = (prev: UserProfile) => ({ ...prev, displayName: follow(prev.displayName) });
    setProfileState((prev) => prev && followProfile(prev));
    setUserProfileState((prev) => prev && followUser(prev));
    setBase(
      (prev) =>
        prev && {
          ...prev,
          profile: followProfile(prev.profile),
          userProfile: followUser(prev.userProfile),
        },
    );
    setNameEditState(null);
  };

  const save = async (renameFolder: boolean) => {
    setSaveFeedback(transitionSaveFeedback('start'));
    try {
      const saved = await persistSettingsForm({
        userProfile,
        identityLocked,
        vaultState,
        vaultDrafts,
        profile,
        defaultTypeText,
        pendingRepresentedGallery: galleryDraft,
        settings,
        vaultLanguages: { mainLanguage, secondLanguage },
        expectedVaultId: loadedVaultId,
        saveUserProfile: (u) => window.teka.saveUserProfile(u),
        ...(typeof window.teka.saveVaultLanguages === 'function'
          ? { saveVaultLanguages: (l, vid) => window.teka.saveVaultLanguages(l, vid) }
          : {}),
        onUpdateVault,
        saveArtistProfile: (p, vid) => window.teka.saveArtistProfile(p, vid),
        saveAppSettings: (s) => window.teka.saveAppSettings(s),
      });
      setProfileState(saved.profile);
      setGalleryDraftState('');
      setSettingsState(saved.settings);
      setVaultDraftsState({});
      setBase({
        userProfile: saved.userProfile,
        profile: saved.profile,
        defaultTypeText,
        settings: saved.settings,
        mainLanguage: saved.vaultLanguages?.mainLanguage ?? mainLanguage,
        secondLanguage: saved.vaultLanguages ? saved.vaultLanguages.secondLanguage : secondLanguage,
      });
      if (saved.vaultLanguages) {
        setMainLanguageState(saved.vaultLanguages.mainLanguage);
        setSecondLanguageState(saved.vaultLanguages.secondLanguage);
        onVaultLanguagesSaved?.(saved.vaultLanguages);
      }
      if (saved.userProfileSaved) {
        setUserProfileState(saved.userProfile);
        onUserProfileSaved?.(saved.userProfile);
        setIdentityLocked(
          isIdentityLocked(
            saved.userProfile,
            vaultState.vaults.length,
            saved.userProfile.displayName.trim().length > 0
              ? true
              : explicitIdentityLockedRef.current,
          ),
        );
      }
      setActiveDateFormat(saved.settings.dateFormat);
      if (saved.settings.systemLocale || saved.settings.systemDate) {
        setActiveSystemLocale(
          saved.settings.systemLocale,
          saved.settings.systemDate?.customFormat,
        );
      }
      onSettingsSaved(saved.settings);
      await saveVaultName(renameFolder);
      setRestored(false);
      // Closed while the save ran: what was put aside then is saved now.
      if (!mountedRef.current) drafts.delete(loadedVaultId ?? '');
      setSaveFeedback(transitionSaveFeedback('success'));
    } catch (err) {
      setSaveFeedback(
        transitionSaveFeedback('error', err instanceof Error ? err.message : undefined),
      );
    }
  };

  const inputClass =
    'w-full h-8 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]';

  return (
    <div
      data-testid="settings-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onMouseDown={backdropDismiss.onMouseDown}
      onClick={backdropDismiss.onClick}
    >
      {confirmFolderName && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-6"
          style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="rename-vault-title"
            aria-describedby="rename-vault-warning"
            data-testid="rename-vault-dialog"
            className="w-full max-w-md max-h-[86vh] overflow-y-auto border rounded-[8px] shadow-lg p-6 flex flex-col gap-4"
            style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
          >
            <h2 id="rename-vault-title" className="font-editorial text-[20px] font-normal m-0">
              Rename the vault folder?
            </h2>
            <p
              id="rename-vault-warning"
              className="text-[12px] m-0 leading-relaxed"
              style={{ color: 'var(--text-secondary)' }}
            >
              This will rename your vault folder and may break links to it: shortcuts, shared links and
              other programs that use the old path will no longer find it. The files inside do not
              change, and Undo keeps working.
            </p>
            <div
              data-testid="rename-vault-paths"
              className="text-[11px] font-mono break-all"
              style={{ color: 'var(--text-secondary)' }}
            >
              <div>{activeVaultPath}</div>
              <div style={{ color: 'var(--text-primary)' }}>
                →
                <FolderName testId="settings-folder-preview" name={confirmFolderName} />
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                autoFocus
                data-testid="rename-vault-cancel"
                onClick={() => setConfirmFolderName(null)}
                className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="rename-vault-confirm"
                onClick={() => {
                  setConfirmFolderName(null);
                  void save(true);
                }}
                className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-fg)',
                }}
              >
                Rename Folder
              </button>
            </div>
          </div>
        </div>
      )}
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        data-testid="settings-modal"
        tabIndex={-1}
        onSubmit={(e) => void handleSave(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[86vh] border rounded-[8px] flex flex-col overflow-hidden outline-none shadow-lg"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-3 shrink-0">
          <h2 id="settings-modal-title" className="font-editorial text-[20px] font-normal m-0">
            Settings
          </h2>
          <button
            type="button"
            data-testid="settings-modal-close"
            onClick={handleDismiss}
            className="h-7 px-2.5 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            Close
          </button>
        </div>

        {restored && hasUnsaved && (
          <div
            data-testid="settings-unsaved-notice"
            role="status"
            className="mx-5 mb-2 px-3 py-2 rounded-[5px] flex flex-wrap items-center gap-2 text-[12px] shrink-0"
            style={{
              backgroundColor: 'var(--state-hover)',
              color: 'var(--text-primary)',
            }}
          >
            <span className="flex-1 min-w-0">Unsaved changes</span>
            <button
              type="submit"
              data-testid="settings-unsaved-save"
              disabled={saveFeedback.status === 'saving'}
              className="h-7 px-2.5 text-[11px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: 'var(--text-primary)' }}
            >
              Save
            </button>
            <button
              type="button"
              data-testid="settings-unsaved-discard"
              disabled={saveFeedback.status === 'saving'}
              onClick={handleDiscard}
              className="h-7 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-selected)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
              style={{ color: 'var(--text-secondary)' }}
            >
              Discard
            </button>
          </div>
        )}

        <div
          role="tablist"
          aria-label="Settings sections"
          data-testid="settings-tablist"
          className="px-5 border-b flex items-center gap-4 overflow-x-auto shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {SETTINGS_TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`settings-tab-${tab.id}`}
                data-testid={`settings-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={SETTINGS_TABPANEL_ID}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                className="py-2 text-[12px] border-0 border-b-2 bg-transparent cursor-pointer whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                style={{
                  borderColor: selected ? 'var(--accent-bg)' : 'transparent',
                  color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontWeight: selected ? 500 : 400,
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={SETTINGS_TABPANEL_ID}
          data-testid={SETTINGS_TABPANEL_ID}
          aria-labelledby={`settings-tab-${activeTab}`}
          className="flex-1 overflow-y-auto p-5 flex flex-col gap-6"
        >
          <SettingsGroup tab="you" activeTab={activeTab}>
          <section data-testid="settings-profile-section" className="flex flex-col gap-3">
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Profile
            </div>
            <label className="flex flex-col gap-1 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.displayName}>
              <span style={{ color: 'var(--text-muted)' }}>Display Name</span>
              <input
                data-testid="profile-display-name"
                value={userProfile.displayName}
                onChange={(e) => setUserProfile({ ...userProfile, displayName: e.target.value })}
                aria-required="true"
                placeholder="TEKA"
                title={SETTINGS_FIELD_TOOLTIPS.displayName}
                className={inputClass}
              />
            </label>
            {nameDraft && vaultNameParts && (
              <div
                data-testid="settings-vault-name"
                className="flex flex-col gap-1 text-[11px]"
                title={SETTINGS_FIELD_TOOLTIPS.vaultName}
              >
                <div className="flex gap-2">
                  {(vaultNameParts.pseudonym
                    ? ([['pseudonym', 'Pseudonym']] as const)
                    : ([
                        ['firstName', 'First Name'],
                        ['secondName', 'Second Name (optional)'],
                        ['surname', 'Surname'],
                      ] as const)
                  ).map(([key, label]) => (
                    <label key={key} className="flex-1 min-w-0 flex flex-col gap-1">
                      <span style={{ color: 'var(--text-muted)' }}>{label}</span>
                      <input
                        data-testid={`settings-vault-name-${key}`}
                        aria-required={key !== 'secondName'}
                        aria-invalid={nameCharacterProblem(nameDraft[key]) ? true : undefined}
                        value={nameDraft[key]}
                        onChange={(e) => setNameDraft({ ...nameDraft, [key]: e.target.value })}
                        className={inputClass}
                      />
                    </label>
                  ))}
                </div>
                {nameProblem && (
                  <span
                    role="alert"
                    data-testid="settings-vault-name-error"
                    style={{ color: 'var(--alert-error)' }}
                  >
                    {nameProblem}
                  </span>
                )}
                {nameFolder && (
                  <div className="flex">
                    <FolderName testId="settings-vault-name-folder" name={nameFolder} />
                  </div>
                )}
                <span data-testid="settings-vault-name-note" style={{ color: 'var(--text-muted)' }}>
                  {folderHandNamed
                    ? 'This vault folder was renamed by hand, so TEKA leaves the folder as it is and changes only the name.'
                    : 'TEKA names the vault folder after this name, without accents. If the folder name changes, TEKA asks first.'}
                </span>
              </div>
            )}
            {identityLocked ? (
              <>
                <label className="flex flex-col gap-1 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.roleLocked}>
                  <span style={{ color: 'var(--text-muted)' }}>Role</span>
                  <input
                    readOnly
                    aria-readonly="true"
                    data-testid="profile-role-readonly"
                    value={PROFILE_ROLE_LABELS[userProfile.role]}
                    onFocus={(e) => e.currentTarget.select()}
                    title={SETTINGS_FIELD_TOOLTIPS.roleLocked}
                    className="w-full h-7 px-0 text-[12px] border-0 bg-transparent outline-none"
                    style={{ color: 'var(--text-secondary)' }}
                  />
                </label>
                <p
                  data-testid="profile-identity-locked-note"
                  className="text-[11px] m-0 leading-relaxed"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Role is chosen at first setup for this vault. The display name stays editable any time.
                </p>
              </>
            ) : (
              <div className="flex flex-col gap-1.5 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.role}>
                <span style={{ color: 'var(--text-muted)' }}>Role</span>
                <div className="grid grid-cols-3 gap-1">
                  {ALLOWED_PROFILE_ROLES.map((r) => {
                    const active = userProfile.role === r;
                    return (
                      <button
                        key={r}
                        type="button"
                        data-testid={`profile-role-${r}`}
                        onClick={() => setUserProfile({ ...userProfile, role: r })}
                        title={
                          r === 'artist'
                            ? SETTINGS_FIELD_TOOLTIPS.roleArtist
                            : r === 'curator'
                              ? SETTINGS_FIELD_TOOLTIPS.roleCurator
                              : SETTINGS_FIELD_TOOLTIPS.roleGallerist
                        }
                        className={`h-8 text-[12px] border-0 rounded-[5px] cursor-pointer capitalize transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                          active ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
                        }`}
                        style={{
                          backgroundColor: active ? 'var(--state-selected)' : 'transparent',
                          color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {PROFILE_ROLE_LABELS[r]}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  An artist vault holds their own works; a gallerist profile can hold several artists
                  and switches between them.
                </p>
              </div>
            )}
          </section>
          </SettingsGroup>

          <SettingsGroup tab="vault" activeTab={activeTab}>
          <section data-testid="settings-vaults-section" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="text-[10px] uppercase tracking-[0.08em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Vaults
              </span>
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  data-testid="settings-add-vault"
                  onClick={onAddVault}
                  className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Switch to another vault…
                </button>
                {onCreateVault && (
                  <button
                    type="button"
                    data-testid="settings-create-vault"
                    onClick={onCreateVault}
                    className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Create new…
                  </button>
                )}
              </div>
            </div>

            {vaultState.vaults.length === 0 ? (
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No vaults yet. Open one you already have, or create a new one.
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {vaultState.vaults.map((vault) => {
                  const isActive = vault.id === vaultState.activeVaultId;
                  const draft = vaultDrafts[vault.id] ?? {
                    label: vault.label,
                    artistName: vault.artistName ?? '',
                  };
                  const confirmingRemove = confirmRemoveVaultId === vault.id;
                  return (
                    <div
                      key={vault.id}
                      data-testid="settings-vault-item"
                      className="flex flex-col gap-2"
                    >
                      <div className="grid grid-cols-1 gap-1.5">
                        <label className="flex flex-col gap-0.5 text-[10px]" title={SETTINGS_FIELD_TOOLTIPS.vaultLabel}>
                          <span style={{ color: 'var(--text-muted)' }}>Vault Label</span>
                          <input
                            value={draft.label}
                            onChange={(e) =>
                              setVaultDrafts((prev) => ({
                                ...prev,
                                [vault.id]: { ...draft, label: e.target.value },
                              }))
                            }
                            title={SETTINGS_FIELD_TOOLTIPS.vaultLabel}
                            className="h-7 px-2 text-[12px] border outline-none bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)]"
                          />
                        </label>
                        {userProfile.role === 'gallerist' && (
                          <label className="flex flex-col gap-0.5 text-[10px]" title={SETTINGS_FIELD_TOOLTIPS.vaultArtistName}>
                            <span style={{ color: 'var(--text-muted)' }}>Artist Name</span>
                            <input
                              value={draft.artistName}
                              onChange={(e) =>
                                setVaultDrafts((prev) => ({
                                  ...prev,
                                  [vault.id]: { ...draft, artistName: e.target.value },
                                }))
                              }
                              placeholder="Artist represented by this vault"
                              title={SETTINGS_FIELD_TOOLTIPS.vaultArtistName}
                              className="h-7 px-2 text-[12px] border outline-none bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)]"
                            />
                          </label>
                        )}
                      </div>

                      <div
                        className="text-[10px] font-mono break-all"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {vault.path}
                      </div>

                      {confirmingRemove ? (
                        <div className="py-1 flex flex-col gap-2 text-[11px]">
                          <div style={{ color: 'var(--text-secondary)' }}>
                            Remove &ldquo;{vault.label}&rdquo; from TEKA? This only forgets the
                            vault — no files on disk are deleted or moved.
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmRemoveVaultId(null);
                                void onRemoveVault(vault.id);
                              }}
                              className="h-7 px-2 text-[11px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                              style={{
                                color: 'var(--alert-error)',
                              }}
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveVaultId(null)}
                              className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                              style={{
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          {vault.missing ? (
                            <span className="flex items-center gap-2">
                              <span
                                data-testid="settings-vault-missing"
                                className="text-[10px] uppercase tracking-[0.06em]"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                Missing
                              </span>
                              <button
                                type="button"
                                data-testid="settings-vault-locate"
                                onClick={() => onLocateVault?.()}
                                className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                                style={{
                                  color: 'var(--text-primary)',
                                }}
                              >
                                Locate…
                              </button>
                            </span>
                          ) : isActive ? (
                            <span
                              className="text-[10px] uppercase tracking-[0.06em] font-medium"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              Active Vault
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSwitchVault(vault.id)}
                              className="h-7 px-2 -ml-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                              style={{
                                color: 'var(--text-primary)',
                              }}
                            >
                              Set active
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveVaultId(vault.id)}
                            className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                            style={{
                              color: 'var(--text-secondary)',
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3 pt-2">
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Titles
            </div>
            <label className="flex flex-col gap-1 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.mainLanguage}>
              <span style={{ color: 'var(--text-muted)' }}>Language of Titles</span>
              <select
                data-testid="settings-main-language"
                value={mainLanguage}
                onChange={(e) => {
                  const next = e.target.value;
                  setMainLanguage(next);
                  if (secondLanguage === next) setSecondLanguage(null);
                }}
                title={SETTINGS_FIELD_TOOLTIPS.mainLanguage}
                className={inputClass}
              >
                {LANGUAGE_OPTIONS.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.secondLanguage}>
              <span style={{ color: 'var(--text-muted)' }}>Second Language (optional)</span>
              <select
                data-testid="settings-second-language"
                value={secondLanguage ?? ''}
                onChange={(e) => setSecondLanguage(e.target.value || null)}
                title={SETTINGS_FIELD_TOOLTIPS.secondLanguage}
                className={inputClass}
              >
                <option value="">None</option>
                {LANGUAGE_OPTIONS.filter((option) => option.code !== mainLanguage).map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span data-testid="settings-language-note" style={{ color: 'var(--text-muted)' }}>
                The second title is only shown in TEKA, never used in folder or file names.
              </span>
            </label>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="import" activeTab={activeTab}>
          <section className="flex flex-col gap-3">
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Filled in for you on new imports
            </div>
            <label className="flex flex-col gap-1 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.artistName}>
              <span style={{ color: 'var(--text-muted)' }}>Artist Name</span>
              <input
                data-testid="settings-artist-name"
                aria-required={userProfile.role === 'artist'}
                value={profile.artistName}
                onChange={(e) => setProfile({ ...profile, artistName: e.target.value })}
                title={SETTINGS_FIELD_TOOLTIPS.artistName}
                className={inputClass}
              />
            </label>
            <div className="flex flex-col gap-1 text-[11px]" title={SETTINGS_FIELD_TOOLTIPS.defaultMedium}>
              <span style={{ color: 'var(--text-muted)' }}>Default Medium</span>
              {(() => {
                const parts: MediumPart[] =
                  profile.defaultMediumParts && profile.defaultMediumParts.length > 0
                    ? profile.defaultMediumParts
                    : parseMediumParts(
                        (profile.defaultMedia ?? parseMultiValueString(profile.defaultMedium)).join(
                          '; ',
                        ),
                      );
                const applyParts = (next: MediumPart[]) => {
                  const merged = mergeMediumParts(next);
                  const rendered = renderMediumParts(merged);
                  setProfile({
                    ...profile,
                    defaultMediumParts: merged,
                    defaultMedia: rendered ? [rendered] : [],
                    defaultMedium: rendered,
                  });
                };
                return (
                  <SmartCombobox
                    mode="chips"
                    wrapperTestId="settings-default-media"
                    inputTestId="settings-default-media-input"
                    chipTestId="settings-default-media-chip"
                    chips={parts.map((part) => ({
                      label: mediumPartLabel(part),
                      value: mediumPartLabel(part),
                      isExtension: !isKnownMediumPart(part.text),
                    }))}
                    options={mediumPartSuggestionValues().map((m) => ({ value: m }))}
                    showOnEmptyQuery
                    placeholder="oil, charcoal, on canvas…"
                    onAddChip={(val) => applyParts([...parts, ...parseMediumInput(val)])}
                    onRemoveChip={(idx) => applyParts(parts.filter((_, i) => i !== idx))}
                  />
                );
              })()}
            </div>
            <div
              data-testid="settings-default-types"
              title={SETTINGS_FIELD_TOOLTIPS.defaultArtworkType}
              className="flex flex-col gap-1 text-[11px]"
            >
              <span style={{ color: 'var(--text-muted)' }}>Default Artwork Type</span>
              <SmartCombobox
                mode="single"
                inputTestId="settings-default-types-input"
                value={defaultTypeText}
                options={ARTWORK_TYPE_SEEDS.map((d) => ({
                  key: d.slug,
                  value: d.label,
                  label: d.label,
                }))}
                showOnEmptyQuery
                placeholder="e.g. Painting"
                onChange={(nextVal) => {
                  setDefaultTypeText(nextVal);
                  setProfile({ ...profile, defaultTypes: toSingleDefaultArtworkTypes(nextVal) });
                }}
                onSelectOption={(opt) => {
                  const label = opt.label ?? opt.value;
                  setDefaultTypeText(label);
                  setProfile({
                    ...profile,
                    defaultTypes: toSingleDefaultArtworkTypes(opt.key ?? label),
                  });
                }}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label
                className="flex flex-col gap-1 text-[11px]"
                title={SETTINGS_FIELD_TOOLTIPS.defaultCity}
              >
                <span style={{ color: 'var(--text-muted)' }}>Default City</span>
                <input
                  data-testid="settings-default-city"
                  value={profile.defaultCity}
                  onChange={(e) => setProfile({ ...profile, defaultCity: e.target.value })}
                  placeholder="e.g. Warsaw"
                  title={SETTINGS_FIELD_TOOLTIPS.defaultCity}
                  className={inputClass}
                />
              </label>
              <label
                className="flex flex-col gap-1 text-[11px]"
                title={SETTINGS_FIELD_TOOLTIPS.defaultCountry}
              >
                <span style={{ color: 'var(--text-muted)' }}>Default Country</span>
                <input
                  data-testid="settings-default-country"
                  value={profile.defaultCountry}
                  onChange={(e) => setProfile({ ...profile, defaultCountry: e.target.value })}
                  placeholder="e.g. Poland"
                  title={SETTINGS_FIELD_TOOLTIPS.defaultCountry}
                  className={inputClass}
                />
              </label>
            </div>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.defaultCopyright}
            >
              <span style={{ color: 'var(--text-muted)' }}>Default Copyright</span>
              <input
                data-testid="settings-default-copyright"
                value={profile.defaultCopyright}
                onChange={(e) => setProfile({ ...profile, defaultCopyright: e.target.value })}
                placeholder={copyrightExample}
                title={SETTINGS_FIELD_TOOLTIPS.defaultCopyright}
                className={inputClass}
              />
              <span data-testid="settings-default-copyright-example" style={{ color: 'var(--text-muted)' }}>
                Leave blank to omit. Example: {copyrightExample}
              </span>
            </label>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.defaultCreditLine}
            >
              <span style={{ color: 'var(--text-muted)' }}>Credit line (as published)</span>
              <input
                data-testid="settings-credit-line"
                value={profile.defaultCreditLine ?? ''}
                onChange={(e) =>
                  setProfile({
                    ...profile,
                    defaultCreditLine: e.target.value,
                    defaultCreditTemplate: e.target.value,
                  })
                }
                placeholder={DEFAULT_CREDIT_TEMPLATE}
                title={SETTINGS_FIELD_TOOLTIPS.defaultCreditLine}
                className={inputClass}
              />
              <span style={{ color: 'var(--text-muted)' }}>
                TEKA fills in {'{artist}, {photographer}, {venue}, {gallery} and {year}'} for you.
                Leave empty for no credit line.
              </span>
            </label>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="you" activeTab={activeTab}>
          <section className="flex flex-col gap-3 pt-2">
            <div
              data-testid="settings-represented-galleries"
              title={SETTINGS_FIELD_TOOLTIPS.representedGalleries}
              className="flex flex-col gap-1.5 text-[11px]"
            >
              <label
                htmlFor="settings-represented-galleries-input"
                title={SETTINGS_FIELD_TOOLTIPS.representedGalleries}
                style={{ color: 'var(--text-muted)' }}
              >
                Galleries that represent the artist (optional)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="settings-represented-galleries-input"
                  data-testid="settings-represented-galleries-input"
                  value={galleryDraft}
                  onChange={(e) => setGalleryDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      addRepresentedGallery();
                    }
                  }}
                  placeholder="e.g. Example Gallery"
                  title={SETTINGS_FIELD_TOOLTIPS.representedGalleries}
                  className={inputClass}
                />
                <button
                  type="button"
                  data-testid="settings-add-gallery"
                  disabled={!galleryDraft.trim()}
                  onClick={addRepresentedGallery}
                  title={SETTINGS_FIELD_TOOLTIPS.representedGalleries}
                  className="h-8 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Add
                </button>
              </div>
              {(profile.representedGalleries ?? []).length > 0 && (
                <div
                  data-testid="settings-represented-galleries-list"
                  className="flex flex-wrap gap-x-3 gap-y-1"
                >
                  {(profile.representedGalleries ?? []).map((gallery, idx) => (
                    <span
                      key={gallery}
                      data-testid="settings-represented-gallery-chip"
                      className="inline-flex items-center gap-1 text-[11px]"
                      style={{
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span>{gallery}</span>
                      <button
                        type="button"
                        data-testid={`settings-remove-gallery-${idx}`}
                        aria-label={`Remove ${gallery}`}
                        onClick={() =>
                          setProfile({
                            ...profile,
                            representedGalleries: (profile.representedGalleries ?? []).filter(
                              (_, i) => i !== idx,
                            ),
                          })
                        }
                        className="cursor-pointer border-0 bg-transparent px-0.5 leading-none opacity-70 hover:opacity-100"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <span style={{ color: 'var(--text-muted)' }}>
                Kept with this vault only; never written into your images.
              </span>
            </div>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="advanced" activeTab={activeTab}>
          <section className="flex flex-col gap-3">
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              File and folder names
            </div>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.artworkFilenameTemplate}
            >
              <span style={{ color: 'var(--text-muted)' }}>
                Pattern for artwork file names (leave empty for the usual names)
              </span>
              <input
                value={settings.artworkFilenameTemplate}
                onChange={(e) =>
                  setSettings({ ...settings, artworkFilenameTemplate: e.target.value })
                }
                placeholder="{title}_{dims}_{tier}_{variant}_{seq}"
                title={SETTINGS_FIELD_TOOLTIPS.artworkFilenameTemplate}
                className={inputClass}
              />
            </label>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.exhibitionFilenameTemplate}
            >
              <span style={{ color: 'var(--text-muted)' }}>
                Pattern for event file names (leave empty for the usual names)
              </span>
              <input
                value={settings.exhibitionFilenameTemplate}
                onChange={(e) =>
                  setSettings({ ...settings, exhibitionFilenameTemplate: e.target.value })
                }
                placeholder="{yy}_{show}_{view}_{seq}_{tier}"
                title={SETTINGS_FIELD_TOOLTIPS.exhibitionFilenameTemplate}
                className={inputClass}
              />
            </label>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.folderStructurePreset}
            >
              <span style={{ color: 'var(--text-muted)' }}>How folders are arranged</span>
              {/* Legacy compat: stored preset key stays 'default_yy' / 'exhibition_grouped'. */}
              <select
                value={settings.folderStructurePreset}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    folderStructurePreset: e.target.value as AppSettings['folderStructurePreset'],
                  })
                }
                title={SETTINGS_FIELD_TOOLTIPS.folderStructurePreset}
                className={inputClass}
              >
                <option value="default_yy">By year (the usual way)</option>
                <option value="exhibition_grouped">By event</option>
              </select>
            </label>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="display" activeTab={activeTab}>
          <section className="flex flex-col gap-3">
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Display
            </div>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.dateFormat}
            >
              <span style={{ color: 'var(--text-muted)' }}>Date Format</span>
              <select
                data-testid="settings-date-format"
                value={normalizeDateFormatPreference(settings.dateFormat)}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    dateFormat: normalizeDateFormatPreference(e.target.value),
                  })
                }
                title={SETTINGS_FIELD_TOOLTIPS.dateFormat}
                className={inputClass}
              >
                {DATE_FORMAT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span
                data-testid="settings-date-format-system"
                className="tabular-nums"
                style={{ color: 'var(--text-secondary)' }}
              >
                System: {formatIsoDate('2026-12-04', systemDateFormat)}
              </span>
            </label>
            <InterfaceScaleControl
              value={settings.interfaceScale}
              onChange={handleInterfaceScaleChange}
            />
            <label
              className="flex items-center gap-2 text-[12px] cursor-pointer"
              title={SETTINGS_FIELD_TOOLTIPS.showStackIndicators}
            >
              <input
                type="checkbox"
                checked={settings.showStackIndicators}
                onChange={(e) =>
                  setSettings({ ...settings, showStackIndicators: e.target.checked })
                }
                title={SETTINGS_FIELD_TOOLTIPS.showStackIndicators}
              />
              <span>Show how many files each shot has</span>
            </label>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="advanced" activeTab={activeTab}>
          <section className="flex flex-col gap-3 pt-2">
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Web JPEG
            </div>
            <label
              className="flex flex-col gap-1 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.jpegLongEdge}
            >
              <span style={{ color: 'var(--text-muted)' }}>Longest side, in pixels</span>
              <input
                type="number"
                min={1200}
                max={4800}
                value={settings.jpegLongEdge}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    jpegLongEdge: Math.max(1200, Number(e.target.value) || 2400),
                  })
                }
                title={SETTINGS_FIELD_TOOLTIPS.jpegLongEdge}
                className={`${inputClass} tabular-nums`}
              />
            </label>
            <label
              className="flex items-center gap-2 text-[12px] cursor-pointer"
              title={SETTINGS_FIELD_TOOLTIPS.enableTpdfDither}
            >
              <input
                type="checkbox"
                checked={settings.enableTpdfDither}
                onChange={(e) =>
                  setSettings({ ...settings, enableTpdfDither: e.target.checked })
                }
                title={SETTINGS_FIELD_TOOLTIPS.enableTpdfDither}
              />
              <span>Keep smooth gradients free of visible bands</span>
            </label>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="import" activeTab={activeTab}>
          <section
            data-testid="settings-required-fields"
            className="flex flex-col gap-2.5 pt-2"
          >
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Remind me when these are empty
            </div>
            <p className="text-[11px] m-0" style={{ color: 'var(--text-secondary)' }}>
              TEKA marks these with a thin red border until you fill them in. You can always import
              and save without them.
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {CONFIGURABLE_REQUIRED_FIELDS.map((field) => {
                const current = normalizeRequiredFields(
                  settings.requiredFields ?? DEFAULT_REQUIRED_FIELDS,
                );
                const checked = current.includes(field.key);
                const fieldTooltip = getRequiredFieldTooltip(field.key, field.label);
                return (
                  <label
                    key={field.key}
                    className="flex items-center gap-2 text-[11px] cursor-pointer"
                    title={fieldTooltip}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = checked
                          ? current.filter((k) => k !== field.key)
                          : [...current, field.key];
                        setSettings({ ...settings, requiredFields: next });
                      }}
                      title={fieldTooltip}
                    />
                    <span>{field.label}</span>
                  </label>
                );
              })}
            </div>
          </section>
          </SettingsGroup>

          <SettingsGroup tab="advanced" activeTab={activeTab}>
          <section
            data-testid="settings-packs-section"
            className="flex flex-col gap-3 pt-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[10px] uppercase tracking-[0.08em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Saved exports
              </span>
              <button
                type="button"
                onClick={() => {
                  const existingSlugs = new Set(settings.exportPacks.map((p) => p.slug));
                  let n = settings.exportPacks.length + 1;
                  let slug = `custom-${n}`;
                  while (existingSlugs.has(slug)) slug = `custom-${++n}`;
                  const nextPack: ExportPackDefinition = {
                    slug,
                    label: `Export ${n}`,
                    destinations: ['website'],
                    includeTexts: true,
                    format: 'folder',
                  };
                  setSettings({
                    ...settings,
                    exportPacks: [...settings.exportPacks, nextPack],
                  });
                }}
                className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                style={{ color: 'var(--text-primary)' }}
              >
                + Add
              </button>
            </div>

            {settings.exportPacks.length === 0 ? (
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No saved exports yet. Add one to export the images you marked for the website,
                Instagram, press or portfolio in one go.
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {settings.exportPacks.map((pack, idx) => {
                  const updatePack = (patch: Partial<ExportPackDefinition>) => {
                    const next = settings.exportPacks.map((p, i) =>
                      i === idx ? { ...p, ...patch } : p,
                    );
                    setSettings({ ...settings, exportPacks: next });
                  };
                  const toggleDest = (dest: RoutingDestination) => {
                    const has = pack.destinations.includes(dest);
                    updatePack({
                      destinations: has
                        ? pack.destinations.filter((d) => d !== dest)
                        : [...pack.destinations, dest],
                    });
                  };
                  return (
                    <div
                      key={`${pack.slug}-${idx}`}
                      className="flex flex-col gap-2"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-1.5 items-end">
                        <label
                          className="flex flex-col gap-0.5 text-[10px]"
                          title={SETTINGS_FIELD_TOOLTIPS.exportPackLabel}
                        >
                          <span style={{ color: 'var(--text-muted)' }}>Name</span>
                          <input
                            value={pack.label}
                            onChange={(e) => updatePack({ label: e.target.value })}
                            title={SETTINGS_FIELD_TOOLTIPS.exportPackLabel}
                            className="h-7 px-2 text-[12px] border outline-none bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)]"
                          />
                        </label>
                        <label
                          className="flex flex-col gap-0.5 text-[10px]"
                          title={SETTINGS_FIELD_TOOLTIPS.exportPackSlug}
                        >
                          <span style={{ color: 'var(--text-muted)' }}>Folder name, after “pack-”</span>
                          <input
                            value={pack.slug}
                            onChange={(e) => updatePack({ slug: e.target.value })}
                            title={SETTINGS_FIELD_TOOLTIPS.exportPackSlug}
                            className="h-7 px-2 text-[12px] border outline-none bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)] font-mono"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setSettings({
                              ...settings,
                              exportPacks: settings.exportPacks.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label={`Delete saved export ${pack.label}`}
                          className="h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer justify-self-start sm:justify-self-auto transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                          style={{
                            color: 'var(--text-secondary)',
                          }}
                        >
                          Delete
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1 text-[11px]">
                        {ALL_DESTINATIONS.map((dest) => {
                          const active = pack.destinations.includes(dest);
                          return (
                            <button
                              key={dest}
                              type="button"
                              aria-pressed={active}
                              onClick={() => toggleDest(dest)}
                              title={`Include images marked for ${dest}.`}
                              className={`h-6 px-2 border-0 rounded-[5px] capitalize cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                                active ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
                              }`}
                              style={{
                                backgroundColor: active ? 'var(--state-selected)' : 'transparent',
                                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                              }}
                            >
                              {dest}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-0.5">
                        <label
                          className="flex items-center gap-1.5 cursor-pointer"
                          title={SETTINGS_FIELD_TOOLTIPS.exportPackIncludeTexts}
                        >
                          <input
                            type="checkbox"
                            checked={pack.includeTexts}
                            onChange={(e) => updatePack({ includeTexts: e.target.checked })}
                            title={SETTINGS_FIELD_TOOLTIPS.exportPackIncludeTexts}
                          />
                          <span>Include texts</span>
                        </label>
                        <div className="flex items-center gap-1">
                          {(['folder', 'zip'] as const).map((fmt) => {
                            const active = pack.format === fmt;
                            return (
                              <button
                                key={fmt}
                                type="button"
                                aria-pressed={active}
                                onClick={() => updatePack({ format: fmt })}
                                title={
                                  fmt === 'folder'
                                    ? 'Export into an ordinary folder.'
                                    : 'Export as one ZIP file.'
                                }
                                className={`h-6 px-2 border-0 rounded-[5px] uppercase text-[10px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                                  active ? 'font-medium' : 'bg-transparent hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
                                }`}
                                style={{
                                  backgroundColor: active ? 'var(--state-selected)' : 'transparent',
                                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                                }}
                              >
                                {fmt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          </SettingsGroup>

          <SettingsGroup tab="import" activeTab={activeTab}>
          <section
            data-testid="settings-session-root-section"
            className="flex flex-col gap-3 pt-2"
          >
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Imports folder
            </div>
            {!activeVaultPath ? (
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No vault is open.
              </div>
            ) : (
              <>
                <div
                  className="flex flex-col gap-1 text-[11px]"
                  title={SETTINGS_FIELD_TOOLTIPS.sessionRootPath}
                >
                  <span style={{ color: 'var(--text-muted)' }}>TEKA keeps the originals and the report of every import here</span>
                  <input
                    readOnly
                    aria-readonly="true"
                    data-testid="settings-session-root-path"
                    value={`${activeVaultPath}/imports`}
                    onFocus={(e) => e.currentTarget.select()}
                    title={SETTINGS_FIELD_TOOLTIPS.sessionRootPath}
                    className="w-full h-7 px-0 font-mono text-[11px] border-0 bg-transparent outline-none"
                    style={{ color: 'var(--text-secondary)' }}
                  />
                </div>
              </>
            )}
          </section>
          </SettingsGroup>

          <SettingsGroup tab="advanced" activeTab={activeTab}>
          <UpdateControls
            checkOnStartup={settings.checkForUpdatesOnStartup ?? true}
            onCheckOnStartupChange={(enabled) =>
              setSettings({ ...settings, checkForUpdatesOnStartup: enabled })
            }
            installUpdatesAutomatically={settings.installUpdatesAutomatically ?? false}
            onInstallUpdatesAutomaticallyChange={(enabled) =>
              setSettings({ ...settings, installUpdatesAutomatically: enabled })
            }
            importActive={importActive}
          />

          <section
            data-testid="settings-diagnostics-section"
            className="flex flex-col gap-3 pt-2"
          >
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Check the vault
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Read the vault folder again. Nothing is renamed, moved or deleted.
              </p>
              <button
                type="button"
                data-testid="settings-rescan-btn"
                disabled={!onRescan}
                onClick={() => void onRescan?.()}
                className="h-7 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                style={{ color: 'var(--text-primary)' }}
              >
                Read again
              </button>
            </div>
            <p className="text-[11px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Past imports: what was added to your vault, what was left out and why.
            </p>
            <SettingsDiagnostics vaultPath={activeVaultPath} systemDate={settings?.systemDate} />
          </section>

          {prefsPath && (
            <section
              className="flex flex-col gap-1 pt-2 text-[11px]"
              title={SETTINGS_FIELD_TOOLTIPS.preferencesPath}
            >
              <span style={{ color: 'var(--text-muted)' }}>Where TEKA keeps these settings</span>
              <input
                readOnly
                aria-readonly="true"
                data-testid="settings-preferences-path"
                value={prefsPath}
                onFocus={(e) => e.currentTarget.select()}
                title={SETTINGS_FIELD_TOOLTIPS.preferencesPath}
                className="w-full h-7 px-0 font-mono text-[11px] border-0 bg-transparent outline-none"
                style={{ color: 'var(--text-secondary)' }}
              />
            </section>
          )}
          </SettingsGroup>
        </div>

        <div
          data-testid="settings-modal-footer"
          className="p-4 border-t flex items-center justify-end gap-3 shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <span
            data-testid="settings-save-status"
            data-save-status={saveFeedback.status}
            role="status"
            aria-live="polite"
            title={
              saveFeedback.status === 'saved'
                ? 'Your settings are saved on this computer.'
                : undefined
            }
            className="text-[12px]"
            style={{
              color:
                saveFeedback.status === 'error'
                  ? 'var(--alert-error)'
                  : saveFeedback.status === 'saved'
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
              fontWeight: saveFeedback.status === 'saved' ? 500 : 400,
            }}
          >
            {saveFeedback.status === 'saved'
              ? 'Saved'
              : saveFeedback.status === 'saving'
                ? 'Saving…'
                : saveFeedback.status === 'error'
                  ? saveFeedback.message
                  : ''}
          </span>
          <SaveButton
            type="submit"
            data-testid="settings-save-btn"
            state={saveFeedback.status}
            label="Save Settings"
          />
        </div>
      </form>
    </div>
  );
};
