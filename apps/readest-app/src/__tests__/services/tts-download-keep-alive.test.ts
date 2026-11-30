// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Android suspends an app in the background, and a narration download with
// it. While a book downloads, a foreground service keeps the app running.

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const COMMAND = 'plugin:native-tts|set_download_keep_alive';
const TITLE = 'Downloading narration';

// The module remembers what it last told the service, so each test loads it
// as a newly opened app would.
const load = async () => {
  vi.resetModules();
  return (await import('@/services/tts/downloadKeepAlive')).setBookDownloading;
};

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('setBookDownloading', () => {
  test('keeps the app running from the first book downloading to the last one done', async () => {
    const setBookDownloading = await load();

    setBookDownloading('a', true, TITLE);
    setBookDownloading('b', true, TITLE);
    expect(invoke.mock.calls).toEqual([[COMMAND, { active: true, title: TITLE }]]);

    setBookDownloading('a', false, TITLE);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledOnce();

    setBookDownloading('b', false, TITLE);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke.mock.calls[1]).toEqual([COMMAND, { active: false, title: TITLE }]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  // Android refuses to start the service again from the background, so a
  // download that pauses for a moment must not let go of it.
  test('holds on while a download pauses for a moment', async () => {
    const setBookDownloading = await load();

    setBookDownloading('a', true, TITLE);
    setBookDownloading('a', false, TITLE);
    await vi.advanceTimersByTimeAsync(1_000);
    setBookDownloading('a', true, TITLE);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(invoke.mock.calls).toEqual([[COMMAND, { active: true, title: TITLE }]]);
  });

  test('stops a service that a reloaded page left running', async () => {
    const setBookDownloading = await load();

    setBookDownloading('a', false, TITLE);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(invoke.mock.calls).toEqual([[COMMAND, { active: false, title: TITLE }]]);
  });

  test('tries again after the service could not start', async () => {
    const setBookDownloading = await load();
    invoke.mockRejectedValueOnce(new Error('app is in background'));

    setBookDownloading('a', true, TITLE);
    await vi.advanceTimersByTimeAsync(0);
    setBookDownloading('b', true, TITLE);

    expect(invoke.mock.calls).toEqual([
      [COMMAND, { active: true, title: TITLE }],
      [COMMAND, { active: true, title: TITLE }],
    ]);
  });
});
