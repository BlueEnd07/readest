import { useEffect } from 'react';
import { queueChaptersAhead } from '@/services/tts/autoGenerate';
import { chapterIndexAt, type DownloadChapter } from '@/services/tts/downloadChapters';
import type { TTSController } from '@/services/tts/TTSController';
import { getBookHashFromKey } from '@/services/tts/TTSSessionManager';

// While Read Aloud plays with a voice that is downloaded ahead, keeps the
// chapter being read and the ones after it queued (see services/tts/
// autoGenerate). `sectionIndex` is the section being read, null when none is.
export const useTTSDownloadAhead = (
  bookKey: string,
  getController: () => TTSController | null,
  chapters: DownloadChapter[],
  sectionIndex: number | null,
  enabled: boolean,
) => {
  const bookHash = getBookHashFromKey(bookKey);
  // The queue moves on with the chapter, not with every section (a PDF page).
  const at = sectionIndex === null ? null : chapterIndexAt(chapters, sectionIndex);

  useEffect(() => {
    if (!enabled || at === null || !chapters.length) return;
    let current = true;
    void getController()
      ?.getSectionCacheStatuses()
      .then((statuses) => {
        if (current) queueChaptersAhead(bookHash, chapters, at, statuses);
      });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, bookHash, chapters, at]);
};
