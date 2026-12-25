import { firstTierHint, tokenize, type QualityHint } from './tokens';
import type { StackFile } from './types';

/**
 * E2 — tier evidence. Precedence is fixed: filename hint > directory hint > reduced-copy marker.
 * A directory only speaks when a same-stem file sits in a different directory that says something
 * else — that keeps folder words from becoming tiers on their own. No hint ever demotes a file
 * here; this slice records evidence and has no role logic.
 */

/** The nearest directory segment carrying a tier token names the directory. */
export function directoryHintForSegments(segments: ReadonlyArray<string>): QualityHint | null {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const hint = firstTierHint(tokenize(segments[index]));
    if (hint !== null) return hint;
  }
  return null;
}

interface StemSibling {
  directory: string;
  hint: QualityHint | null;
}

function directoryHintApplies(
  file: StackFile,
  hint: QualityHint,
  siblingsByStem: ReadonlyMap<string, ReadonlyArray<StemSibling>>,
): boolean {
  const directory = file.directorySegments.join('/');
  const siblings = siblingsByStem.get(file.stem) ?? [];
  return siblings.some(
    (sibling) => sibling.directory !== directory && sibling.hint !== null && sibling.hint !== hint,
  );
}

export function resolveQualityHints(files: ReadonlyArray<StackFile>): void {
  const directoryHints = new Map<StackFile, QualityHint | null>();
  const siblingsByStem = new Map<string, StemSibling[]>();

  for (const file of files) {
    const hint = directoryHintForSegments(file.directorySegments);
    directoryHints.set(file, hint);
    const siblings = siblingsByStem.get(file.stem) ?? [];
    siblings.push({ directory: file.directorySegments.join('/'), hint });
    siblingsByStem.set(file.stem, siblings);
  }

  for (const file of files) {
    const filenameHint = firstTierHint(file.tokens);
    const directoryHint = directoryHints.get(file) ?? null;

    let hint: QualityHint | null = filenameHint;
    if (hint === null && directoryHint !== null && directoryHintApplies(file, directoryHint, siblingsByStem)) {
      hint = directoryHint;
    }
    if (hint === null && file.reducedCopy) {
      hint = 'low';
    }
    file.qualityHint = hint;
  }
}
