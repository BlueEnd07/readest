// Auto-generated narration (TTSConfig.ttsAutoGenerate): when a book read with
// a custom voice (TTSCapabilities.downloadsAhead) opens, the chapters the
// setting names join the Offline Audio queue.
//
// The queue only runs for a book with a controller bound to it. Read Aloud's
// session binds its own; while the book is merely open, this binds one that
// never speaks and starts only the custom engine, so these chapters, and any
// others already queued for the book, download without pressing Speak. Read
// Aloud stops it (stopAutoDownloads) before its own session opens the book's
// cache, so two controllers never hold that database at once.
//
// While Read Aloud plays (TTSConfig.ttsDownloadAhead), the chapter being read
// and the ones after it are queued too (queueChaptersAhead).

import type { TOCItem } from '@/libs/document';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';
import {
  chapterDownloadStatus,
  type DownloadChapter,
  deriveDownloadChapters,
  firstChapterWithText,
  type SectionCacheStatus,
} from './downloadChapters';
import type { TTSController } from './TTSController';
import { ttsDownloadManager } from './ttsDownloadManager';
import { ttsSessionManager } from './TTSSessionManager';
import type { TTSAutoGenerate } from './types';

// The setting each book was last auto-generated for, on this device: a
// chapter is queued once, not on every open, so a cancelled one stays so.
const GENERATED_KEY = 'readest-tts-auto-generated';
// Less text than this is front matter, not the first chapter: about two
// minutes of speech.
const FIRST_CHAPTER_MIN_CHARS = 2000;
// Behind the chapters a reader taps (priority 10).
const AUTO_PRIORITY = 20;
// Chapters kept ready past the one Read Aloud is in.
const AHEAD_CHAPTERS = 3;
// Between the two: the reader is about to hear these.
export const AHEAD_PRIORITY = 15;

export interface AutoGenerateBook {
  bookHash: string;
  mode: Exclude<TTSAutoGenerate, 'off'>;
  lang: string;
  toc: TOCItem[];
  sectionLabel: (oneBasedIndex: number) => string;
  createController: () => TTSController;
}

const controllers = new Map<string, TTSController>();
const tails = new Map<string, Promise<void>>();

// A book's starts and stops run one after another.
const inOrder = (bookHash: string, task: () => Promise<void>): Promise<void> => {
  const tail = (tails.get(bookHash) ?? Promise.resolve())
    .then(task)
    .catch((err) => console.warn('TTS auto-generated narration failed', err));
  tails.set(bookHash, tail);
  return tail;
};

const readGenerated = (): Record<string, TTSAutoGenerate> => {
  try {
    return JSON.parse(localStorage.getItem(GENERATED_KEY) ?? '{}');
  } catch {
    return {};
  }
};

const writeGenerated = (bookHash: string, mode: TTSAutoGenerate) => {
  try {
    localStorage.setItem(GENERATED_KEY, JSON.stringify({ ...readGenerated(), [bookHash]: mode }));
  } catch {
    // No storage: the chapters are checked again on the next open.
  }
};

const queueChapters = async (controller: TTSController, book: AutoGenerateBook) => {
  const done = readGenerated()[book.bookHash];
  if (done === 'all' || done === book.mode) return;
  const view = controller.view;
  const sections = view.book.sections ?? [];
  const chapters = await deriveDownloadChapters(
    book.toc,
    async (href) => {
      try {
        return (await view.resolveNavigation(href))?.index ?? null;
      } catch {
        return null;
      }
    },
    sections.length,
    book.sectionLabel,
  );
  const textLength = async (index: number) => {
    try {
      const doc = await sections[index]?.createDocument?.();
      return doc?.body?.textContent?.trim().length ?? 0;
    } catch {
      return 0;
    }
  };
  const wanted =
    book.mode === 'all'
      ? chapters
      : [await firstChapterWithText(chapters, textLength, FIRST_CHAPTER_MIN_CHARS)];
  const statuses = await controller.getSectionCacheStatuses();
  const store = useTTSDownloadStore.getState();
  for (const chapter of wanted) {
    if (!chapter || chapterDownloadStatus(chapter, statuses) === 'complete') continue;
    if (store.itemForChapter(book.bookHash, chapter.key)) continue;
    ttsDownloadManager.queueChapter(book.bookHash, chapter, AUTO_PRIORITY);
  }
  writeGenerated(book.bookHash, book.mode);
};

export const startAutoDownloads = (book: AutoGenerateBook): Promise<void> =>
  inOrder(book.bookHash, async () => {
    const { bookHash } = book;
    if (controllers.has(bookHash) || ttsSessionManager.getSessionByHash(bookHash)) return;
    // A session just stopped may still be closing the book's cache.
    await ttsSessionManager.stopBook(bookHash);
    const controller = book.createController();
    if (!(await controller.initDownloads(book.lang)) || !controller.canDownload()) {
      await controller.shutdown();
      return;
    }
    controllers.set(bookHash, controller);
    // Bound first: it loads the persisted queue the chapters are checked in.
    ttsDownloadManager.attachController(bookHash, () => controller);
    await queueChapters(controller, book);
  });

export const stopAutoDownloads = (bookHash: string): Promise<void> =>
  inOrder(bookHash, async () => {
    const controller = controllers.get(bookHash);
    if (!controller) return;
    controllers.delete(bookHash);
    await ttsDownloadManager.releaseController(bookHash, controller);
    await controller.shutdown();
  });

// Read Aloud is in chapter `at` (-1: before the first): queue it and the next
// AHEAD_CHAPTERS, nearest first. Chapters this queued for another place (the
// reader jumped) are dropped, so the service works on what is heard next.
export const queueChaptersAhead = (
  bookHash: string,
  chapters: DownloadChapter[],
  at: number,
  statuses: Map<number, SectionCacheStatus>,
): void => {
  const wanted = chapters.slice(Math.max(at, 0), at + 1 + AHEAD_CHAPTERS);
  const store = useTTSDownloadStore.getState();
  for (const item of store.itemsForBook(bookHash)) {
    if (item.priority !== AHEAD_PRIORITY) continue;
    if (!wanted.some((chapter) => chapter.key === item.chapterKey)) {
      ttsDownloadManager.cancelItem(item.id);
    }
  }
  for (const chapter of wanted) {
    if (chapterDownloadStatus(chapter, statuses) === 'complete') continue;
    if (store.itemForChapter(bookHash, chapter.key)) continue;
    ttsDownloadManager.queueChapter(bookHash, chapter, AHEAD_PRIORITY);
  }
};
