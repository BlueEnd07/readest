// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TTSController } from '@/services/tts/TTSController';

// While Read Aloud plays with a custom voice, the reader keeps the chapter
// being read and the ones after it queued, moving on with the reader.

const mocks = vi.hoisted(() => ({ queueChaptersAhead: vi.fn() }));

vi.mock('@/services/tts/autoGenerate', () => ({
  queueChaptersAhead: mocks.queueChaptersAhead,
}));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  getBookHashFromKey: (key: string) => key.split('-')[0]!,
}));

import { useTTSDownloadAhead } from '@/app/reader/hooks/useTTSDownloadAhead';

// Two chapters of three pages each, as in a PDF.
const chapters = [0, 3].map((startSection) => ({
  key: String(startSection),
  label: '',
  depth: 0,
  startSection,
  endSection: startSection + 3,
}));
const statuses = new Map();
const controller = {
  getSectionCacheStatuses: vi.fn(async () => statuses),
} as unknown as TTSController;
const getController = () => controller;

const render = (sectionIndex: number | null, enabled = true) =>
  renderHook(
    (props) =>
      useTTSDownloadAhead('hash-1', getController, chapters, props.sectionIndex, props.enabled),
    { initialProps: { sectionIndex, enabled } },
  );

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('useTTSDownloadAhead', () => {
  test('queues from the chapter being read, with what is already downloaded', async () => {
    render(4);
    await waitFor(() =>
      expect(mocks.queueChaptersAhead).toHaveBeenCalledWith('hash', chapters, 1, statuses),
    );
  });

  test('moves on when the reader enters another chapter, not on every page', async () => {
    const { rerender } = render(0);
    await waitFor(() => expect(mocks.queueChaptersAhead).toHaveBeenCalledTimes(1));
    rerender({ sectionIndex: 2, enabled: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.queueChaptersAhead).toHaveBeenCalledTimes(1);
    rerender({ sectionIndex: 3, enabled: true });
    await waitFor(() =>
      expect(mocks.queueChaptersAhead).toHaveBeenLastCalledWith('hash', chapters, 1, statuses),
    );
  });

  test('does nothing while it is off or nothing is being read', async () => {
    render(4, false);
    render(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.queueChaptersAhead).not.toHaveBeenCalled();
  });
});
