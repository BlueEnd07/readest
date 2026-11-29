// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TTSController } from '@/services/tts/TTSController';
import type { SectionCacheStatus } from '@/services/tts/downloadChapters';
import type { TOCItem } from '@/libs/document';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';

// Auto-generated narration: when a book read with a custom voice opens, the
// chapters the setting names are queued in the Offline Audio queue, and a
// controller that never speaks is bound to the book so they download without
// pressing Speak. The download manager and the session manager are fake.

const mocks = vi.hoisted(() => ({
  attachController: vi.fn(),
  releaseController: vi.fn().mockResolvedValue(undefined),
  queueChapter: vi.fn(),
  cancelItem: vi.fn(),
  getSessionByHash: vi.fn(() => null as unknown),
  stopBook: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/tts/ttsDownloadManager', () => ({
  ttsDownloadManager: {
    attachController: mocks.attachController,
    releaseController: mocks.releaseController,
    queueChapter: mocks.queueChapter,
    cancelItem: mocks.cancelItem,
  },
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: { getSessionByHash: mocks.getSessionByHash, stopBook: mocks.stopBook },
}));

import {
  AHEAD_PRIORITY,
  queueChaptersAhead,
  startAutoDownloads,
  stopAutoDownloads,
} from '@/services/tts/autoGenerate';

const toc: TOCItem[] = ['cover', 'one', 'two', 'three'].map((label, i) => ({
  id: i,
  label,
  href: String(i),
  index: i,
}));
// Section 0 is a cover: no text. The others read for minutes.
const textOf = (index: number) => (index === 0 ? '' : 'A sentence of the chapter. '.repeat(200));

const makeController = ({ initOk = true, statuses = new Map<number, SectionCacheStatus>() } = {}) =>
  ({
    view: {
      book: {
        sections: [0, 1, 2, 3].map((i) => ({
          createDocument: async () => {
            const doc = document.implementation.createHTMLDocument('');
            doc.body.textContent = textOf(i);
            return doc;
          },
        })),
      },
      resolveNavigation: async (href: string) => ({ index: Number(href) }),
    },
    initDownloads: vi.fn().mockResolvedValue(initOk),
    canDownload: () => true,
    getSectionCacheStatuses: vi.fn().mockResolvedValue(statuses),
    shutdown: vi.fn().mockResolvedValue(undefined),
  }) as unknown as TTSController & { initDownloads: ReturnType<typeof vi.fn> };

const packed: SectionCacheStatus = {
  total: 1,
  recorded: 1,
  packed: true,
  pinned: true,
  active: false,
};

const book = (controller: TTSController, mode: 'first' | 'all' = 'first', bookHash = 'hash') => ({
  bookHash,
  mode,
  lang: 'en',
  toc,
  sectionLabel: (n: number) => `Section ${n}`,
  createController: () => controller,
});

const queuedKeys = () =>
  mocks.queueChapter.mock.calls.map((call) => (call[1] as { key: string }).key);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useTTSDownloadStore.setState({ items: {} });
});

afterEach(async () => {
  await stopAutoDownloads('hash');
});

describe('auto-generated narration', () => {
  test('first chapter: queues the first chapter with text, past the cover', async () => {
    const controller = makeController();
    await startAutoDownloads(book(controller));
    expect(controller.initDownloads).toHaveBeenCalledWith('en');
    expect(queuedKeys()).toEqual(['1']);
    expect(mocks.attachController).toHaveBeenCalledWith('hash', expect.any(Function));
    expect(mocks.attachController.mock.calls[0]![1]()).toBe(controller);
  });

  test('whole book: queues every chapter not downloaded yet', async () => {
    const controller = makeController({ statuses: new Map([[2, packed]]) });
    await startAutoDownloads(book(controller, 'all'));
    expect(queuedKeys()).toEqual(['0', '1', '3']);
  });

  test('never re-queues a chapter already queued, even one that failed', async () => {
    useTTSDownloadStore
      .getState()
      .enqueue({ key: '1', label: 'one', depth: 0, startSection: 1, endSection: 2 }, 'hash');
    useTTSDownloadStore.getState().setFailed('hash:1', 'HTTP 503');
    await startAutoDownloads(book(makeController()));
    expect(mocks.queueChapter).not.toHaveBeenCalled();
  });

  test('queues once per book: not again on the next open, even after a cancel', async () => {
    await startAutoDownloads(book(makeController()));
    await stopAutoDownloads('hash');
    await startAutoDownloads(book(makeController()));
    expect(queuedKeys()).toEqual(['1']);
    // Asking for the whole book later queues the rest.
    await stopAutoDownloads('hash');
    await startAutoDownloads(book(makeController(), 'all'));
    expect(queuedKeys()).toEqual(['1', '0', '1', '2', '3']);
  });

  test('does nothing for a book not read with a custom voice', async () => {
    const controller = makeController({ initOk: false });
    await startAutoDownloads(book(controller));
    expect(mocks.queueChapter).not.toHaveBeenCalled();
    expect(mocks.attachController).not.toHaveBeenCalled();
    expect(controller.shutdown).toHaveBeenCalled();
  });

  test('stays out of the way of a live Read Aloud session for the book', async () => {
    mocks.getSessionByHash.mockReturnValueOnce({ bookHash: 'hash' });
    const controller = makeController();
    await startAutoDownloads(book(controller));
    expect(controller.initDownloads).not.toHaveBeenCalled();
  });

  test('waits for a stopped session to close the book cache before opening it', async () => {
    const order: string[] = [];
    mocks.stopBook.mockImplementationOnce(async () => {
      order.push('session closed');
    });
    const controller = makeController();
    controller.initDownloads.mockImplementation(async () => {
      order.push('downloader opened');
      return true;
    });
    await startAutoDownloads(book(controller));
    expect(order).toEqual(['session closed', 'downloader opened']);
  });

  test('stopping releases the downloads, then shuts the controller down', async () => {
    const controller = makeController();
    await startAutoDownloads(book(controller));
    const shutdown = vi.mocked(controller.shutdown);
    mocks.releaseController.mockImplementationOnce(async () => {
      expect(shutdown).not.toHaveBeenCalled();
    });
    await stopAutoDownloads('hash');
    expect(mocks.releaseController).toHaveBeenCalledWith('hash', controller);
    expect(shutdown).toHaveBeenCalled();
  });

  test('a stop while starting waits for the start, so one controller holds the cache', async () => {
    const controller = makeController();
    let finishInit: (ok: boolean) => void = () => {};
    controller.initDownloads.mockImplementation(
      () => new Promise<boolean>((resolve) => (finishInit = resolve)),
    );
    const start = startAutoDownloads(book(controller));
    const stop = stopAutoDownloads('hash');
    await vi.waitFor(() => expect(controller.initDownloads).toHaveBeenCalled());
    finishInit(true);
    await Promise.all([start, stop]);
    expect(controller.shutdown).toHaveBeenCalled();
    expect(mocks.releaseController).toHaveBeenCalledWith('hash', controller);
  });
});

// While Read Aloud plays with a custom voice, the chapter being read and the
// next ones (as many as the reader set) stay queued, so narration is ready
// before the reader gets there.
describe('chapters ahead of Read Aloud', () => {
  const chapters = Array.from({ length: 8 }, (_, i) => ({
    key: String(i),
    label: `Chapter ${i}`,
    depth: 0,
    startSection: i,
    endSection: i + 1,
  }));

  test('queues the chapter being read and the next ones, nearest first', () => {
    queueChaptersAhead('hash', chapters, 2, new Map(), 3);
    expect(queuedKeys()).toEqual(['2', '3', '4', '5']);
    expect(mocks.queueChapter.mock.calls.every((call) => call[2] === AHEAD_PRIORITY)).toBe(true);
  });

  test('queues as many chapters ahead as it is asked for', () => {
    queueChaptersAhead('hash', chapters, 1, new Map(), 5);
    expect(queuedKeys()).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  test('skips a chapter already downloaded or already queued', () => {
    useTTSDownloadStore.getState().enqueue(chapters[4]!, 'hash');
    queueChaptersAhead('hash', chapters, 2, new Map([[3, packed]]), 3);
    expect(queuedKeys()).toEqual(['2', '5']);
  });

  test('queues what is left at the end of the book, and the first ones before chapter one', () => {
    queueChaptersAhead('hash', chapters, 6, new Map(), 3);
    expect(queuedKeys()).toEqual(['6', '7']);
    mocks.queueChapter.mockClear();
    queueChaptersAhead('hash', chapters, -1, new Map(), 3);
    expect(queuedKeys()).toEqual(['0', '1', '2']);
  });

  test('drops the chapters past a number that was lowered', () => {
    const store = useTTSDownloadStore.getState();
    for (const chapter of chapters.slice(1, 6)) store.enqueue(chapter, 'hash', AHEAD_PRIORITY);
    queueChaptersAhead('hash', chapters, 1, new Map(), 2);
    expect(mocks.cancelItem.mock.calls).toEqual([['hash:4'], ['hash:5']]);
  });

  test('after a jump, drops the chapters it queued for where the reader was', () => {
    const store = useTTSDownloadStore.getState();
    store.enqueue(chapters[1]!, 'hash', AHEAD_PRIORITY);
    store.enqueue(chapters[4]!, 'hash', AHEAD_PRIORITY);
    // Tapped by the reader, and another book's: not this feature's to drop.
    store.enqueue(chapters[0]!, 'hash');
    store.enqueue(chapters[1]!, 'other', AHEAD_PRIORITY);
    queueChaptersAhead('hash', chapters, 4, new Map(), 3);
    expect(mocks.cancelItem.mock.calls).toEqual([['hash:1']]);
    expect(queuedKeys()).toEqual(['5', '6', '7']);
  });
});
