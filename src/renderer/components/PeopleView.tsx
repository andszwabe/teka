import React, { useMemo, useState } from 'react';
import type {
  ArtworkSummary,
  EventSummary,
  PersonRole,
  PersonSummary,
} from '../../shared/types';
import { countWords } from '../../shared/plain-words';
import { ArtistProfile } from './ArtistProfile';
import { DraftStore } from '../lib/draft-store';
import type { ProfileDraft } from '../lib/profile-draft';

interface PeopleViewProps {
  people: PersonSummary[];
  artworks: ArtworkSummary[];
  events: EventSummary[];
  selectedPersonKey: string | null;
  selectedRole?: PersonRole | null;
  onSelectPerson: (personKey: string | null) => void;
  onSelectRole?: (role: PersonRole | null) => void;
  onOpenArtwork: (invNo: string) => void;
  onOpenEvent: (eventId: string) => void;
  headingTitle: string;
  headingSubtitle: string;
  vaultId?: string | null;
  onArtistSaved?: () => void;
  /** Typed profile changes, held by the app; without it they last as long as this screen. */
  profileDrafts?: DraftStore<ProfileDraft>;
  profileDraftKey?: string;
  /** Person records, shown above the names found in the vault. */
  records?: React.ReactNode;
}

export function formatPersonRoleLabel(role: PersonRole): string {
  switch (role) {
    case 'artist':
      return 'Artist';
    case 'curator':
      return 'Curator';
    case 'text_author':
      return 'Text author';
  }
}

const PEOPLE_LIST_GRID_COLS =
  'grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_minmax(0,1fr)]';

export const PeopleView: React.FC<PeopleViewProps> = ({
  people,
  artworks,
  events,
  selectedPersonKey,
  onSelectPerson,
  onOpenArtwork,
  onOpenEvent,
  headingTitle,
  vaultId,
  onArtistSaved,
  profileDrafts,
  profileDraftKey,
  records,
}) => {
  const [ownDrafts] = useState(() => new DraftStore<ProfileDraft>());
  const drafts = profileDrafts ?? ownDrafts;
  const draftKey = profileDraftKey ?? vaultId ?? '';
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [meOpen, setMeOpen] = useState(false);

  const artworkByInv = useMemo(
    () => new Map(artworks.map((a) => [a.artworkInvNo, a])),
    [artworks],
  );
  const eventById = useMemo(
    () => new Map(events.map((e) => [e.eventId, e])),
    [events],
  );

  const selectedPerson = useMemo(
    () =>
      selectedPersonKey
        ? people.find((p) => p.personKey === selectedPersonKey) ?? null
        : null,
    [people, selectedPersonKey],
  );
  const selectedPersonRoles = selectedPerson
    ? selectedPerson.roles.map(formatPersonRoleLabel).join(' · ')
    : '';
  const selectedPersonCounts = selectedPerson
    ? countWords([selectedPerson.artworkCount, 'artwork'], [selectedPerson.eventCount, 'event'])
    : '';

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderPersonRelations = (person: PersonSummary, indented: boolean) => {
    const linkedWorks = person.artworkInvNos
      .map((id) => artworkByInv.get(id))
      .filter((w): w is ArtworkSummary => Boolean(w));
    const linkedEvents = person.eventIds
      .map((id) => eventById.get(id))
      .filter((ev): ev is EventSummary => Boolean(ev));

    if (linkedEvents.length === 0 && linkedWorks.length === 0) {
      return !indented ? (
        <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
          No artworks or events linked yet.
        </div>
      ) : null;
    }

    return (
      <div
        data-testid="person-relations"
        className={
          indented
            ? 'pl-4 pr-1 pt-1.5 pb-2.5 flex flex-col gap-3'
            : 'flex flex-col gap-5'
        }
      >
        {linkedEvents.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Events ({linkedEvents.length})
            </div>
            <div className="flex flex-wrap gap-1 -ml-2">
              {linkedEvents.map((ev) => (
                <button
                  key={ev.eventId}
                  type="button"
                  data-testid="person-event-link"
                  onClick={() => onOpenEvent(ev.eventId)}
                  className="px-2 py-1 border-0 rounded-[5px] bg-transparent text-left text-[12px] cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span className="font-editorial">{ev.title}</span>
                  {(ev.year || ev.venue) && (
                    <span
                      className="ml-1.5 text-[11px] tabular-nums"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {[ev.year, ev.venue].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {linkedWorks.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Artworks ({linkedWorks.length})
            </div>
            <div className="flex flex-wrap gap-1 -ml-2">
              {linkedWorks.map((w) => (
                <button
                  key={w.artworkInvNo}
                  type="button"
                  data-testid="person-artwork-link"
                  onClick={() => onOpenArtwork(w.artworkInvNo)}
                  className="px-2 py-1 border-0 rounded-[5px] bg-transparent text-left text-[12px] cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span className="font-editorial">{w.title}</span>
                  {w.year && (
                    <span
                      className="ml-1.5 text-[11px] tabular-nums"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {w.year}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  // The vault's own artist sorts first; they are shown apart and are not counted among the others.
  const me = people.find((p) => p.isSelf) ?? null;
  const others = people.filter((p) => p !== me);

  const handleProfileSaved = () => {
    // A new name gives the row a new key, so go back to the list with Me still open.
    setMeOpen(true);
    if (selectedPersonKey) onSelectPerson(null);
    onArtistSaved?.();
  };

  const renderRow = (person: PersonSummary) => {
    const isMe = person === me;
    const isOpen = isMe ? meOpen : Boolean(expandedKeys[person.personKey]);

    return (
      <div key={person.personKey} data-testid={isMe ? 'people-me' : undefined}>
        <button
          type="button"
          data-testid="person-row"
          data-person-key={person.personKey}
          aria-expanded={isOpen}
          onClick={() => (isMe ? setMeOpen((open) => !open) : toggleExpanded(person.personKey))}
          className={`w-full text-left grid ${PEOPLE_LIST_GRID_COLS} gap-3 px-3 py-2.5 items-center border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
            isOpen
              ? 'bg-[var(--state-selected)]'
              : 'bg-transparent hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)]'
          }`}
          style={isOpen ? { backgroundColor: 'var(--state-selected)' } : undefined}
        >
          <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className="font-editorial text-[16px] leading-snug break-words"
              style={{ color: 'var(--text-primary)' }}
            >
              {person.name}
            </span>
            {person.isSelf && (
              <span
                data-testid="person-self-label"
                className="text-[10px] shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                Me
              </span>
            )}
          </div>

          <div data-testid="person-roles" className="min-w-0 flex items-center gap-1 flex-wrap">
            {person.roles.map((role, i) => (
              <span
                key={role}
                data-testid="person-role-label"
                className="text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                {i > 0 ? ' · ' : ''}
                {formatPersonRoleLabel(role)}
              </span>
            ))}
          </div>

          <div
            className="min-w-0 text-[11px] tabular-nums text-right leading-snug"
            style={{ color: 'var(--text-muted)' }}
          >
            {countWords([person.artworkCount, 'artwork'], [person.eventCount, 'event'])}
          </div>
        </button>

        {isOpen && isMe && (
          <div className="px-3 pt-3 pb-2">
            <ArtistProfile
              key={draftKey}
              drafts={drafts}
              draftKey={draftKey}
              vaultId={vaultId}
              onSaved={handleProfileSaved}
            />
          </div>
        )}
        {isOpen && renderPersonRelations(person, true)}
      </div>
    );
  };

  return (
    <main data-testid="people-browse-view" className="flex-1 flex flex-col min-w-0 min-h-0">
      {selectedPerson ? (
        <div
          className="px-6 pt-5 pb-3 flex flex-wrap items-baseline justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--surface-app)',
          }}
        >
          <div className="min-w-0 flex items-center gap-3">
            <button
              type="button"
              data-testid="person-detail-back"
              onClick={() => onSelectPerson(null)}
              className="text-[11px] px-2 py-1 -ml-2 rounded-[5px] border-0 bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              ← All People
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h1 className="font-editorial text-[24px] font-normal leading-tight break-words m-0">
                  {selectedPerson.name}
                </h1>
                {selectedPerson.isSelf && (
                  <span
                    data-testid="person-self-label"
                    className="text-[10px] shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Me
                  </span>
                )}
              </div>
              {selectedPersonRoles && (
                <p
                  className="text-[12px] mt-0.5 mb-0 break-words"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {selectedPersonRoles}
                </p>
              )}
            </div>
          </div>
          {selectedPersonCounts && (
            <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
              {selectedPersonCounts}
            </div>
          )}
        </div>
      ) : (
        <div
          className="px-6 pt-3 pb-2 flex items-center justify-between gap-4 shrink-0"
          style={{ backgroundColor: 'var(--surface-app)' }}
        >
          <h1 className="sr-only">{headingTitle}</h1>
          <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
            {others.length} {others.length === 1 ? 'person' : 'people'}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {/* Hidden, not removed, while one name is open, so typing is not lost. */}
        <div hidden={Boolean(selectedPerson)}>{records}</div>
        {selectedPerson ? (
          selectedPerson === me ? (
            <div className="flex flex-col gap-6">
              <ArtistProfile
                key={draftKey}
                drafts={drafts}
                draftKey={draftKey}
                vaultId={vaultId}
                onSaved={handleProfileSaved}
              />
              {renderPersonRelations(selectedPerson, false)}
            </div>
          ) : (
            renderPersonRelations(selectedPerson, false)
          )
        ) : people.length === 0 ? (
          <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            No people match the current filters.
          </div>
        ) : (
          <div data-testid="people-list">
            <div
              data-testid="people-list-header"
              className={`grid ${PEOPLE_LIST_GRID_COLS} gap-3 px-3 py-2 border-b text-[10px] uppercase tracking-[0.08em]`}
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-muted)',
              }}
            >
              <span>Name</span>
              <span>Roles</span>
              <span className="text-right">In your vault</span>
            </div>

            <div className="flex flex-col gap-1 pt-2">
              {me && renderRow(me)}
              {me && others.length > 0 && (
                <div
                  data-testid="people-others-label"
                  className="px-3 pt-4 pb-1 text-[10px] uppercase tracking-[0.08em]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  People
                </div>
              )}
              {others.map(renderRow)}
            </div>
          </div>
        )}
      </div>
    </main>
  );
};
