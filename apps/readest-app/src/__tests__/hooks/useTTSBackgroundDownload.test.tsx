// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// While narration downloads for the open book, the reader asks Android to
// keep the app running in the background.

const mocks = vi.hoisted(() => ({
  setBookDownloading: vi.fn(),
  isAndroidApp: true,
  enabled: undefined as boolean | undefined,
  busy: false,
  listeners: new Set<() => void>(),
}));

vi.mock('@/services/tts/downloadKeepAlive', () => ({
  setBookDownloading: mocks.setBookDownloading,
}));
vi.mock('@/services/tts/ttsDownloadManager', () => ({
  ttsDownloadManager: {
    subscribe: (listener: () => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
    isBusy: (bookHash: string) => bookHash === 'hash' && mocks.busy,
  },
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  getBookHashFromKey: (key: string) => key.split('-')[0]!,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: mocks.isAndroidApp } }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (selector: (state: unknown) => unknown) =>
    selector({
      viewStates: { 'hash-1': { viewSettings: { ttsBackgroundDownload: mocks.enabled } } },
    }),
}));

import { useTTSBackgroundDownload } from '@/app/reader/hooks/useTTSBackgroundDownload';

const setBusy = (busy: boolean) =>
  act(() => {
    mocks.busy = busy;
    for (const listener of mocks.listeners) listener();
  });
const lastCall = () => mocks.setBookDownloading.mock.calls.at(-1);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isAndroidApp = true;
  mocks.enabled = undefined;
  mocks.busy = false;
});
afterEach(cleanup);

describe('useTTSBackgroundDownload', () => {
  test('keeps the app running while the book downloads, and lets go when it is done', () => {
    renderHook(() => useTTSBackgroundDownload('hash-1'));
    expect(lastCall()).toEqual(['hash', false, 'Downloading narration']);

    setBusy(true);
    expect(lastCall()).toEqual(['hash', true, 'Downloading narration']);

    setBusy(false);
    expect(lastCall()).toEqual(['hash', false, 'Downloading narration']);
  });

  test('lets go when the book is closed mid-download', () => {
    mocks.busy = true;
    const { unmount } = renderHook(() => useTTSBackgroundDownload('hash-1'));
    expect(lastCall()).toEqual(['hash', true, 'Downloading narration']);

    unmount();
    expect(lastCall()).toEqual(['hash', false, 'Downloading narration']);
  });

  test('does not keep the app running when the reader turned it off', () => {
    mocks.enabled = false;
    mocks.busy = true;
    renderHook(() => useTTSBackgroundDownload('hash-1'));

    expect(mocks.setBookDownloading).not.toHaveBeenCalledWith('hash', true, expect.anything());
  });

  test('does nothing off Android', () => {
    mocks.isAndroidApp = false;
    mocks.busy = true;
    renderHook(() => useTTSBackgroundDownload('hash-1'));

    expect(mocks.setBookDownloading).not.toHaveBeenCalled();
  });
});
