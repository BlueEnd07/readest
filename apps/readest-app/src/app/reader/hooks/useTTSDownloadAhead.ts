import { useEffect } from 'react';
import { queueChaptersAhead } from '@/services/tts/autoGenerate';
import { chapterIndexAt, type DownloadChapter } from '@/services/tts/downloadChapters';
import type { TTSController } from '@/services/tts/TTSController';
import { getBookHashFromKey } from '@/services/tts/TTSSessionManager';

// While Read Aloud plays with a voice that is downloaded ahead, keeps the
// chapter being read and the ones after it queued (see services/tts/
// autoGenerate). `sectionIndex` is the section being read, null when none is;
// `ahead` the chapters to keep ready past it, 0 for none of this.
export const useTTSDownloadAhead = (
  bookKey: string,
  getController: () => TTSController | null,
  chapters: DownloadChapter[],
  sectionIndex: number | null,
  ahead: number,
) => {
  const bookHash = getBookHashFromKey(bookKey);
  // The queue moves on with the chapter, not with every section (a PDF page).
  const at = sectionIndex === null ? null : chapterIndexAt(chapters, sectionIndex);

  useEffect(() => {
    if (!ahead || at === null || !chapters.length) return;
    let current = true;
    void getController()
      ?.getSectionCacheStatuses()
      .then((statuses) => {
        if (current) queueChaptersAhead(bookHash, chapters, at, statuses, ahead);
      });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ahead, bookHash, chapters, at]);
};
