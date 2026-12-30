import React from 'react';
import type {
  PortfolioDeckImage,
  PortfolioDeckSlide,
  PortfolioMaster,
  PortfolioSnapshotWork,
  PortfolioVersion,
} from '../../../shared/ipc';
import { ImageThumb } from '../../components/ImageThumb';
import { deckImageSrc } from '../version/model';
import { EditText } from './EditText';
import { photoValue, withPhotoHidden, withPhotoValue, type ShotKey } from './model';
import { SettingRows } from './SettingRows';

const KEYS: ShotKey[] = [
  'showTitle',
  'showDescription',
  'showCaption',
  'textSource',
  'imageFit',
];

interface Props {
  slide: PortfolioDeckSlide;
  image: PortfolioDeckImage;
  master: PortfolioMaster;
  version: PortfolioVersion;
  works: PortfolioSnapshotWork[];
  readOnly: boolean;
  change: (edit: (version: PortfolioVersion) => PortfolioVersion) => void;
  onHidden: () => void;
  openArtwork: (workId: string) => void;
  openMaster: () => void;
}

export const PhotoPanel: React.FC<Props> = ({
  slide,
  image,
  master,
  version,
  works,
  readOnly,
  change,
  onHidden,
  openArtwork,
  openMaster,
}) => (
  <div data-testid="portfolio-photo-panel" className="flex flex-col gap-3">
    <div className="w-24">
      <ImageThumb src={deckImageSrc(image.src)} alt={image.alt || 'Selected photo'} size="sm" />
    </div>
    <SettingRows
      scope="photo"
      keys={KEYS}
      read={(key) => photoValue(key, master, version, slide.id, image.shotId)}
      readOnly={readOnly}
      set={(key, value) => change((v) => withPhotoValue(v, image.shotId, key, value))}
    />
    <button
      type="button"
      data-testid="portfolio-hide-photo"
      className="self-start text-[13px] underline-offset-2 hover:underline"
      disabled={readOnly}
      onClick={() => {
        change((v) => withPhotoHidden(v, image.shotId, true));
        onHidden();
      }}
    >
      Hide in this version
    </button>
    <EditText
      kind={slide.kind}
      workId={image.workId ?? slide.sourceId}
      works={works}
      openArtwork={openArtwork}
      openMaster={openMaster}
    />
  </div>
);
