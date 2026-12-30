import { useRef, useState } from 'react';
import type { PortfolioDeckSlide } from '../../../shared/ipc';

export type SettingsLevel = 'version' | 'slide' | 'photo';

/**
 * Which slide and photo the settings are about. When a change rebuilds the slides, the selection
 * stays with the same photo, then the same work, then the same place in the list.
 */
export function useSlideSelection(
  slides: PortfolioDeckSlide[],
  remembered: string | null,
  remember: (slideId: string | null) => void,
) {
  const [slideId, setSlideId] = useState<string | null>(remembered);
  const [open, setOpen] = useState(remembered !== null);
  const [photoId, setPhotoId] = useState<string | null>(null);
  const lastRef = useRef<{ slide: PortfolioDeckSlide; index: number } | null>(null);

  let index = slides.findIndex((s) => s.id === slideId);
  const last = lastRef.current;
  if (index < 0 && last) {
    const shots = new Set(last.slide.images.map((i) => i.shotId));
    index = slides.findIndex((s) => s.images.some((i) => shots.has(i.shotId)));
    if (index < 0) index = slides.findIndex((s) => s.sourceId === last.slide.sourceId);
    if (index < 0) index = Math.min(last.index, slides.length - 1);
  }
  index = Math.max(0, index);
  const slide = slides[index] ?? null;
  if (slide) lastRef.current = { slide, index };

  const photo = open ? (slide?.images.find((i) => i.shotId === photoId) ?? null) : null;
  const level: SettingsLevel = !open || !slide ? 'version' : photo ? 'photo' : 'slide';

  return {
    slide,
    index,
    photo,
    level,
    selectSlide: (id: string) => {
      setSlideId(id);
      setOpen(true);
      setPhotoId(null);
      remember(id);
    },
    selectPhoto: setPhotoId,
    showVersion: () => {
      setOpen(false);
      setPhotoId(null);
      remember(null);
    },
  };
}
