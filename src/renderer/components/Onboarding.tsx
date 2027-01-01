import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateVaultInput, CreateVaultResult } from '../../shared/ipc';
import {
  ALLOWED_PROFILE_ROLES,
  PROFILE_ROLE_LABELS,
  normalizeBirthDate,
  normalizeVaultNameParts,
  type VaultNameParts,
} from '../../shared/profile';
import type { UserRole } from '../../shared/types';
import { DateField, INCOMPLETE_DATE_MESSAGE } from './DateField';
import {
  buildVaultFolderName,
  nameCharacterProblem,
  vaultNameProblem,
} from '../../shared/vault-folder-name';
import { FolderName } from './FolderName';
import { AccentPicker } from './AccentPicker';
import { accentCssVariables } from '../../shared/accent';

export type OnboardingStep = 'greeting' | 'name' | 'birth-date' | 'role' | 'folder';

const STEPS: readonly OnboardingStep[] = ['greeting', 'name', 'birth-date', 'role', 'folder'];

export const ONBOARDING_QUESTIONS: Readonly<Record<OnboardingStep, string>> = {
  greeting:
    'Welcome to TEKA. It keeps the photographs of artworks in order, in plain folders that stay yours.',
  name: "What's your name?",
  'birth-date': 'What is your real date of birth?',
  role: 'What do you do?',
  folder: 'Where should your vault be kept?',
};

export const BIRTH_DATE_NOTICE =
  'The date becomes part of your vault folder’s name, so anyone you share the folder with can see it. ' +
  'If you skip this, the folder name has no date. You cannot change this later.';

export interface OnboardingNameDraft {
  firstName: string;
  secondName: string;
  /** Holds the pseudonym while `usesPseudonym` is on: one field, two labels. */
  surname: string;
  usesPseudonym: boolean;
}

export function onboardingNameParts(draft: OnboardingNameDraft): VaultNameParts {
  return normalizeVaultNameParts(
    draft.usesPseudonym
      ? { pseudonym: draft.surname }
      : { firstName: draft.firstName, secondName: draft.secondName, surname: draft.surname },
  );
}

/** What keeps the name question from being answered, or null. */
export function onboardingNameError(draft: OnboardingNameDraft): string | null {
  const name = onboardingNameParts(draft);
  if (draft.usesPseudonym && !name.pseudonym) return 'Enter a pseudonym.';
  return vaultNameProblem(name)?.message ?? null;
}

/** `/home/me` + `Marcel-Broodthaers_870512_teka`, with the separator the chosen folder already uses. */
export function previewVaultPath(parentFolder: string, folderName: string): string {
  const separator = parentFolder.includes('\\') && !parentFolder.includes('/') ? '\\' : '/';
  return `${parentFolder.replace(/[\\/]+$/, '')}${separator}${folderName}`;
}

const LETTER_MS = 34;
/** A long sentence types faster instead of keeping people waiting. */
const LONGEST_TYPING_MS = 1700;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** How much of `text` has been typed so far, and a way to finish at once. */
function useTyping(text: string): { typed: number; finish: () => void } {
  const [typed, setTyped] = useState(() => (prefersReducedMotion() ? text.length : 0));
  const finish = useCallback(() => setTyped(text.length), [text]);

  useEffect(() => {
    if (typed >= text.length) return undefined;
    const pace = Math.min(LETTER_MS, LONGEST_TYPING_MS / text.length);
    // A hand rests after a sentence or a comma; without that the letters arrive like a machine's.
    const last = text[typed - 1];
    const rest = last === '.' ? 9 : last === ',' ? 5 : 1;
    const timer = setTimeout(() => setTyped((count) => count + 1), pace * rest);
    return () => clearTimeout(timer);
  }, [text, typed]);

  return { typed, finish };
}

interface QuestionProps {
  text: string;
  onSubmit?: () => void;
  children: React.ReactNode;
}

/** One question typed in, then its answer. Mounted afresh for every step. */
const Question: React.FC<QuestionProps> = ({ text, onSubmit, children }) => {
  const { typed, finish } = useTyping(text);
  const shown = typed >= text.length;
  const questionRef = useRef<HTMLHeadingElement | null>(null);
  const answerRef = useRef<HTMLDivElement | null>(null);

  // Focus is taken as soon as the page opens, so an answer typed ahead of the question is not lost.
  // Without a field the question itself takes it, and a screen reader reads it out.
  useEffect(() => {
    const field = answerRef.current?.querySelector<HTMLElement>('input');
    (field ?? questionRef.current)?.focus();
  }, []);

  useEffect(() => {
    if (shown) return undefined;
    const handleKey = (e: KeyboardEvent) => {
      // This Enter only hurries the question along; it does not answer it too.
      if (e.key === 'Enter') e.preventDefault();
      finish();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [shown, finish]);

  return (
    <form
      className="onboarding__page"
      noValidate
      onClick={shown ? undefined : finish}
      onSubmit={(e) => {
        e.preventDefault();
        if (shown) onSubmit?.();
      }}
    >
      <h1
        ref={questionRef}
        tabIndex={-1}
        className="onboarding__question font-editorial"
        aria-label={text}
      >
        <span aria-hidden="true">{text.slice(0, typed)}</span>
        <span aria-hidden="true" className="onboarding__untyped">
          {text.slice(typed)}
        </span>
      </h1>
      <div ref={answerRef} className="onboarding__answer" data-shown={shown}>
        {children}
      </div>
    </form>
  );
};

const ErrorLine: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <p role="alert" data-testid="onboarding-error" className="onboarding__error">
      {message}
    </p>
  ) : null;

const Next: React.FC<{ label?: string; disabled?: boolean }> = ({
  label = 'Continue',
  disabled,
}) => (
  <button
    type="submit"
    data-testid="onboarding-next"
    className="onboarding__next"
    disabled={disabled}
  >
    {label}
  </button>
);

export interface OnboardingProps {
  /** "I already use TEKA": the ordinary Open Vault path. */
  onOpenExisting: () => Promise<void> | void;
  /** Opens a vault whose folder is known, offered when the new vault's folder is already there. */
  onOpenPath: (vaultPath: string) => Promise<void> | void;
  onPickParentFolder: () => Promise<string | null>;
  /** Creates the vault and, when that works, leaves this screen for it. */
  onCreate: (input: CreateVaultInput) => Promise<CreateVaultResult>;
  /** Leads back to where the user came from; not given on a first run. */
  onBack?: () => void;
  backLabel?: string;
  /** Somebody who already uses TEKA is not greeted as new. */
  firstStep?: OnboardingStep;
  /** A vault is being opened. */
  busy?: boolean;
  /** Why the last attempt to open a vault failed. */
  openError?: string | null;
}

/**
 * What a person without a vault sees instead of the app: a greeting, then one question at a time, then
 * the folder the vault is created in. Escape goes back one question, and from the first one to where the
 * user came from.
 */
export const Onboarding: React.FC<OnboardingProps> = ({
  onOpenExisting,
  onOpenPath,
  onPickParentFolder,
  onCreate,
  onBack,
  backLabel = 'Back to the missing vault',
  firstStep = 'greeting',
  busy = false,
  openError = null,
}) => {
  const [step, setStep] = useState<OnboardingStep>(firstStep);
  const [name, setName] = useState<OnboardingNameDraft>({
    firstName: '',
    secondName: '',
    surname: '',
    usesPseudonym: false,
  });
  const [birthDate, setBirthDate] = useState('');
  /** Typed text that is not a date yet; kept between the questions, never used as the date. */
  const [unfinishedBirthDate, setUnfinishedBirthDate] = useState('');
  const knownBirthDate = unfinishedBirthDate
    ? undefined
    : (normalizeBirthDate(birthDate) ?? undefined);
  const [role, setRole] = useState<UserRole | null>(null);
  const [parentFolder, setParentFolder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [existingPath, setExistingPath] = useState<string | null>(null);
  const [accent, setAccent] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const locked = busy || creating;

  const goTo = useCallback((next: OnboardingStep) => {
    setError(null);
    setExistingPath(null);
    setStep(next);
  }, []);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || locked) return;
      if (step === firstStep) onBack?.();
      else goTo(STEPS[STEPS.indexOf(step) - 1]);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [step, firstStep, locked, goTo, onBack]);

  const editName = (patch: Partial<OnboardingNameDraft>) => {
    setError(null);
    setName((prev) => ({ ...prev, ...patch }));
  };

  const pickParentFolder = async () => {
    const picked = await onPickParentFolder();
    if (!picked) return;
    setError(null);
    setExistingPath(null);
    setParentFolder(picked);
  };

  const create = async () => {
    if (!parentFolder || !role || locked) return;
    setError(null);
    setExistingPath(null);
    setCreating(true);
    try {
      const result = await onCreate({
        parentFolder,
        name: onboardingNameParts(name),
        birthDate: knownBirthDate,
        role,
        ...(accent ? { accent } : {}),
      });
      if (!result.ok) {
        setError(result.error);
        setExistingPath(result.existingPath ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The vault could not be created.');
    } finally {
      setCreating(false);
    }
  };

  const text = ONBOARDING_QUESTIONS[step];
  let question: React.ReactNode;

  if (step === 'greeting') {
    question = (
      <Question key={step} text={text}>
        <button
          type="button"
          data-testid="onboarding-new-user"
          className="onboarding__choice"
          disabled={locked}
          onClick={() => goTo('name')}
        >
          I am new here
        </button>
        <button
          type="button"
          data-testid="onboarding-open-existing"
          className="onboarding__choice"
          disabled={locked}
          onClick={() => void onOpenExisting()}
        >
          I already use TEKA, open my vault
        </button>
        <ErrorLine message={openError} />
      </Question>
    );
  } else if (step === 'name') {
    const lastLabel = name.usesPseudonym ? 'Pseudonym' : 'Surname';
    // Said while typing. The fields hidden by the pseudonym switch do not count.
    const invalid = (value: string) => (nameCharacterProblem(value) ? true : undefined);
    const characterProblem = (
      name.usesPseudonym ? [name.surname] : [name.firstName, name.secondName, name.surname]
    )
      .map(nameCharacterProblem)
      .find(Boolean);
    const folder = onboardingNameError(name)
      ? null
      : buildVaultFolderName(onboardingNameParts(name), knownBirthDate);
    // The date is asked next; until then its place in the folder name is left open.
    const namedFolder = knownBirthDate ? folder : (folder?.replace(/_teka$/, '_…_teka') ?? null);
    question = (
      <Question
        key={step}
        text={text}
        onSubmit={() => {
          const problem = onboardingNameError(name);
          if (problem) setError(problem);
          else goTo('birth-date');
        }}
      >
        {!name.usesPseudonym && (
          <>
            <input
              data-testid="onboarding-first-name"
              className="onboarding__field"
              aria-label="First name"
              aria-required="true"
              placeholder="First name"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid(name.firstName)}
              value={name.firstName}
              onChange={(e) => editName({ firstName: e.target.value })}
            />
            <input
              data-testid="onboarding-second-name"
              className="onboarding__field"
              aria-label="Second name (optional)"
              placeholder="Second name (optional)"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid(name.secondName)}
              value={name.secondName}
              onChange={(e) => editName({ secondName: e.target.value })}
            />
          </>
        )}
        <input
          key="surname"
          data-testid="onboarding-surname"
          className="onboarding__field"
          aria-label={lastLabel}
          aria-required="true"
          placeholder={lastLabel}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid(name.surname)}
          value={name.surname}
          onChange={(e) => editName({ surname: e.target.value })}
        />
        <ErrorLine message={characterProblem ?? error} />
        {namedFolder && (
          <FolderName
            testId="onboarding-folder-preview"
            className="onboarding__path"
            name={namedFolder}
          />
        )}
        <button
          type="button"
          role="switch"
          aria-checked={name.usesPseudonym}
          data-testid="onboarding-pseudonym-switch"
          className="onboarding__switch"
          onClick={() => editName({ usesPseudonym: !name.usesPseudonym })}
        >
          <span aria-hidden="true" className="onboarding__track" />
          Use a pseudonym
        </button>
        <Next />
      </Question>
    );
  } else if (step === 'birth-date') {
    question = (
      <Question
        key={step}
        text={text}
        onSubmit={() => {
          if (knownBirthDate) goTo('role');
          else if (unfinishedBirthDate) {
            setError(`${INCOMPLETE_DATE_MESSAGE} Finish it, or skip this question.`);
          } else setError('Enter your date of birth, or skip this question.');
        }}
      >
        <div data-empty={!birthDate && !unfinishedBirthDate}>
          <DateField
            value={birthDate}
            invalidText={unfinishedBirthDate}
            onInvalidTextChange={(text) => {
              setError(null);
              setUnfinishedBirthDate(text);
            }}
            onChange={(iso) => {
              setError(null);
              setBirthDate(iso);
            }}
            className="onboarding__field"
            data-testid="onboarding-birth-date"
            aria-label="Date of birth"
            placeholder="Date of birth"
          />
        </div>
        <p data-testid="onboarding-birth-date-notice" className="onboarding__note font-editorial">
          {BIRTH_DATE_NOTICE}
        </p>
        <ErrorLine message={error} />
        <Next />
        <button
          type="button"
          data-testid="onboarding-skip-birth-date"
          onClick={() => {
            // Also forgets a date typed before, so a skipped date is never in the folder name.
            // Unfinished text is never in it, so it stays for when the user comes back.
            setBirthDate('');
            goTo('role');
          }}
        >
          Skip
        </button>
      </Question>
    );
  } else if (step === 'role') {
    question = (
      <Question key={step} text={text}>
        {ALLOWED_PROFILE_ROLES.map((option) => (
          <button
            key={option}
            type="button"
            data-testid={`onboarding-role-${option}`}
            className="onboarding__choice"
            aria-pressed={role === option}
            onClick={() => {
              setRole(option);
              goTo('folder');
            }}
          >
            {PROFILE_ROLE_LABELS[option]}
          </button>
        ))}
        <p data-testid="onboarding-role-notice" className="onboarding__note font-editorial">
          Your choice cannot be changed later.
        </p>
      </Question>
    );
  } else {
    // Never null here: the name question refuses a name that cannot be a folder.
    const folderName = buildVaultFolderName(onboardingNameParts(name), knownBirthDate) ?? '';
    const previewPath = previewVaultPath(parentFolder ?? '…', folderName);
    question = (
      <Question key={step} text={text} onSubmit={() => void create()}>
        <button
          type="button"
          data-testid="onboarding-pick-folder"
          className="onboarding__choice"
          disabled={locked}
          onClick={() => void pickParentFolder()}
        >
          {parentFolder ? 'Choose another folder' : 'Choose a folder'}
        </button>
        <FolderName
          testId="onboarding-folder-preview"
          className="onboarding__path"
          name={folderName}
        />
        {parentFolder && (
          <p data-testid="onboarding-vault-path" className="onboarding__path">
            {previewPath}
          </p>
        )}
        <AccentPicker value={accent} onChange={setAccent} />
        <ErrorLine message={error ?? openError} />
        {existingPath && (
          <button
            type="button"
            data-testid="onboarding-open-existing-folder"
            disabled={locked}
            onClick={() => void onOpenPath(existingPath)}
          >
            Open that folder as my vault
          </button>
        )}
        {parentFolder && (
          <Next label={creating ? 'Creating the vault…' : 'Create the vault'} disabled={locked} />
        )}
      </Question>
    );
  }

  return (
    <main
      data-testid="onboarding"
      data-step={step}
      className="onboarding"
      // This page is white in either theme, so it takes the light shade of the colour.
      style={accentCssVariables(accent, 'light') as React.CSSProperties}
    >
      {onBack && (
        <button
          type="button"
          data-testid="onboarding-back"
          className="onboarding__back"
          disabled={locked}
          onClick={onBack}
        >
          {backLabel}
        </button>
      )}
      {question}
    </main>
  );
};
