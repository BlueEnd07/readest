// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The reader starts auto-generated narration for an open book, and stops it
// while Read Aloud has the book (its session downloads instead).

const mocks = vi.hoisted(() => ({
  startAutoDownloads: vi.fn().mockResolvedValue(undefined),
  stopAutoDownloads: vi.fn().mockResolvedValue(undefined),
  session: null as unknown,
  listeners: new Set<() => void>(),
}));

vi.mock('@/services/tts/autoGenerate', () => ({
  startAutoDownloads: mocks.startAutoDownloads,
  stopAutoDownloads: mocks.stopAutoDownloads,
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  getBookHashFromKey: (key: string) => key.split('-')[0]!,
  ttsSessionManager: {
    getSessionByHash: () => mocks.session,
    addEventListener: (_type: string, listener: () => void) => mocks.listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => mocks.listeners.delete(listener),
  },
}));
vi.mock('@/services/tts', () => ({
  TTSController: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, { setCustomTTSServices: vi.fn(), setSkipInlineAnnotations: vi.fn() });
  }),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

import { useTTSAutoGenerate } from '@/app/reader/hooks/useTTSAutoGenerate';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import type { ViewSettings } from '@/types/book';
import type { BookData } from '@/store/bookDataStore';

const KEY = 'hash-1';
const view = { renderer: { primaryIndex: 0, getContents: () => [] } };

const openBook = (viewSettings: Partial<ViewSettings> = {}, inited = true) =>
  useReaderStore.setState({
    viewStates: {
      [KEY]: {
        key: KEY,
        view,
        isPrimary: true,
        inited,
        viewSettings: { ttsAutoGenerate: 'first', ...viewSettings },
      },
    },
  } as unknown as Parameters<typeof useReaderStore.setState>[0]);

const changeSession = (session: unknown) =>
  act(() => {
    mocks.session = session;
    for (const listener of mocks.listeners) listener();
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = null;
  useBookDataStore.setState({
    booksData: {
      hash: {
        id: 'hash',
        book: { format: 'EPUB', primaryLanguage: 'fr' },
        bookDoc: { toc: [{ label: 'One', href: 'a' }] },
        config: {},
      } as unknown as BookData,
    },
  });
});

afterEach(cleanup);

describe('useTTSAutoGenerate', () => {
  test('starts for an open book in its language, with the TOC, by default the first chapter', () => {
    openBook();
    renderHook(() => useTTSAutoGenerate(KEY, async (ssml) => ssml));
    expect(mocks.startAutoDownloads).toHaveBeenCalledTimes(1);
    expect(mocks.startAutoDownloads.mock.calls[0]![0]).toMatchObject({
      bookHash: 'hash',
      mode: 'first',
      lang: 'fr',
      toc: [{ label: 'One', href: 'a' }],
    });
  });

  test('does nothing when the setting is off, or before the book view is ready', () => {
    openBook({ ttsAutoGenerate: 'off' });
    renderHook(() => useTTSAutoGenerate(KEY, async (ssml) => ssml));
    openBook({}, false);
    renderHook(() => useTTSAutoGenerate(KEY, async (ssml) => ssml));
    expect(mocks.startAutoDownloads).not.toHaveBeenCalled();
  });

  test('stops while Read Aloud has the book, and starts again once it ends', () => {
    openBook();
    renderHook(() => useTTSAutoGenerate(KEY, async (ssml) => ssml));
    changeSession({ bookHash: 'hash' });
    expect(mocks.stopAutoDownloads).toHaveBeenCalledWith('hash');
    changeSession(null);
    expect(mocks.startAutoDownloads).toHaveBeenCalledTimes(2);
  });

  test('stops when the book closes', () => {
    openBook();
    const { unmount } = renderHook(() => useTTSAutoGenerate(KEY, async (ssml) => ssml));
    unmount();
    expect(mocks.stopAutoDownloads).toHaveBeenCalledWith('hash');
  });
});
