import React from 'react';
import type { PortfolioSlideKind, PortfolioSnapshotWork } from '../../../shared/ipc';

const link = 'self-start text-[13px] underline underline-offset-2';

interface Props {
  kind: PortfolioSlideKind;
  workId: string;
  works: PortfolioSnapshotWork[];
  openArtwork: (workId: string) => void;
  openMaster: () => void;
}

/** Text is edited where it lives: the artwork in Browse, or the introduction on Master. */
export const EditText: React.FC<Props> = ({ kind, workId, works, openArtwork, openMaster }) => {
  if (works.some((w) => w.id === workId)) {
    return (
      <button
        type="button"
        data-testid="portfolio-edit-text"
        className={link}
        onClick={() => openArtwork(workId)}
      >
        Edit text in Browse
      </button>
    );
  }
  if (kind === 'project-opener') {
    return <p>To change this text, open the exhibition in Browse under Events.</p>;
  }
  return (
    <button type="button" data-testid="portfolio-edit-intro" className={link} onClick={openMaster}>
      Edit introduction on Master
    </button>
  );
};
