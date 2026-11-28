import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import type { SectionCacheStatus } from '@/services/tts/downloadChapters';
import type { FoliateView } from '@/types/view';
import type { AppService } from '@/types/system';

// The user's own speech server (Fish Audio behind an OpenAI-compatible API)
// is slower than real time, so its voice is read from downloaded chapters.
// With the device-voice fallback on, a section with no downloaded audio, or
// one where the service fails, is read by the device's own voice instead.
// Real controller and custom client; the other engines and the cache are fake.

vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => vi.fn() }));

const engine = (name: string): TTSClient => ({
  name,
  initialized: false,
  init: vi.fn().mockResolvedValue(true),
  shutdown: vi.fn().mockResolvedValue(undefined),
  speak: vi.fn(async function* (): AsyncGenerator<TTSMessageEvent> {
    yield { code: 'end' };
  }),
  pause: vi.fn().mockResolvedValue(true),
  resume: vi.fn().mockResolvedValue(true),
  stop: vi.fn().mockResolvedValue(undefined),
  setPrimaryLang: vi.fn(),
  setRate: vi.fn().mockResolvedValue(undefined),
  setPitch: vi.fn().mockResolvedValue(undefined),
  setVoice: vi.fn().mockResolvedValue(undefined),
  getAllVoices: vi.fn().mockResolvedValue([]),
  getVoices: vi.fn().mockResolvedValue([]),
  getGranularities: vi.fn().mockReturnValue(['sentence']),
  getCapabilities: vi.fn().mockReturnValue({
    wordBoundaries: false,
    mediaClock: false,
    gapControl: false,
    liveRateChange: false,
  }),
  getVoiceId: vi.fn().mockReturnValue(`${name}-voice`),
  getSpeakingLang: vi.fn().mockReturnValue('en'),
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, engine('web-speech'));
  }),
}));
vi.mock('@/services/tts/EdgeTTSClient', () => ({
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, engine('edge-tts'));
  }),
}));
vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, engine('native-tts'));
  }),
}));
vi.mock('@/services/tts/providers/readest', () => ({
  ReadestVoiceProvider: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, {
      id: 'readest-tts',
      getAllVoices: async () => [],
      init: async () => false,
    });
  }),
}));
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: 'highlightFn' } }));
vi.mock('@/utils/ssml', () => ({
  filterSSMLWithLang: vi.fn((ssml: string) => ssml),
  parseSSMLMarks: vi.fn((ssml: string) => ({
    plainText: ssml ? 'hello' : '',
    marks: ssml ? [{ offset: 0, name: '0', text: 'hello', language: 'en' }] : [],
  })),
  truncateSSMLAfterMark: vi.fn((ssml: string) => ssml),
}));
// One paragraph per section, so the next one read is the next section's.
vi.mock('foliate-js/tts.js', () => ({
  TTS: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, {
      start: vi.fn().mockReturnValue('<speak>start</speak>'),
      resume: vi.fn().mockReturnValue('<speak>resume</speak>'),
      next: vi.fn().mockReturnValue(undefined),
      prev: vi.fn().mockReturnValue(undefined),
      from: vi.fn().mockReturnValue('<speak>from</speak>'),
      setMark: vi.fn().mockReturnValue(new Range()),
      getLastRange: vi.fn().mockReturnValue(new Range()),
      doc: null,
    });
  }),
}));
vi.mock('foliate-js/text-walker.js', () => ({ textWalker: vi.fn() }));

import { TTSController } from '@/services/tts/TTSController';
import { TTSUtils } from '@/services/tts/TTSUtils';

const VOICE = 'home:fish';
const services = [
  {
    id: 'home',
    name: 'Home',
    baseUrl: 'http://192.168.1.70:8000/v1',
    model: 's2-pro',
    voices: 'fish',
    addedAt: 1,
    updatedAt: 1,
  },
];

const createView = (): FoliateView => {
  const doc = document.implementation.createHTMLDocument('');
  const section = () => ({ createDocument: vi.fn().mockResolvedValue(doc) });
  return {
    renderer: {
      primaryIndex: 0,
      getContents: vi.fn().mockReturnValue([{ doc, index: 0 }]),
    },
    book: { sections: [section(), section(), section()] },
    language: { isCJK: false },
    tts: null,
    getCFI: vi.fn().mockReturnValue('cfi'),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => new Range() }),
  } as unknown as FoliateView;
};

const status = (packed: boolean): SectionCacheStatus => ({
  total: 1,
  recorded: packed ? 1 : 0,
  packed,
  pinned: packed,
  active: false,
});

// The custom client's real (non-preload) utterances: a preload is a cache
// warm-up, not reading.
const readCalls = (client: TTSClient) =>
  vi.mocked(client.speak).mock.calls.filter(([, , preload]) => !preload).length;

const controllers: TTSController[] = [];

const setup = async ({ mobile = true, packed = [] as number[], deviceFallback = true } = {}) => {
  const appService = { isAndroidApp: mobile } as unknown as AppService;
  const controller = new TTSController(appService, createView());
  controllers.push(controller);
  controller.setCustomTTSServices(() => services);
  await controller.init();
  await controller.setVoice(VOICE, 'en');
  controller.deviceFallback = deviceFallback;
  const custom = controller.ttsCustomClient;
  vi.spyOn(custom, 'getSectionCacheStatuses').mockResolvedValue(
    new Map(packed.map((section) => [section, status(true)])),
  );
  // Reads until stopped, like a long paragraph.
  vi.spyOn(custom, 'speak').mockImplementation(async function* (_ssml, signal, preload) {
    if (preload) return;
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
  });
  vi.spyOn(custom, 'stop').mockResolvedValue(undefined);
  await controller.initViewTTS(0);
  return { controller, custom: custom as unknown as TTSClient };
};

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
  for (const controller of controllers) await controller.stop();
  controllers.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.restoreAllMocks();
});

describe('device-voice fallback for a custom voice', () => {
  test('reads a section without downloaded narration with the device voice', async () => {
    const { controller, custom } = await setup();
    controller.speak('<speak>hello</speak>');
    await vi.waitFor(() => expect(readCalls(controller.ttsNativeClient!)).toBeGreaterThan(0));
    expect(readCalls(custom)).toBe(0);
    // The reader's choice stays the custom voice, and downloads keep using it.
    expect(controller.getVoiceId()).toBe(VOICE);
    expect(controller.canDownload()).toBe(true);
    expect(controller.downloadsAhead()).toBe(true);
  });

  test('reads a downloaded section with the custom voice', async () => {
    const { controller, custom } = await setup({ packed: [0] });
    controller.speak('<speak>hello</speak>');
    await vi.waitFor(() => expect(readCalls(custom)).toBe(1));
    expect(readCalls(controller.ttsNativeClient!)).toBe(0);
  });

  test('goes back to the custom voice when playback reaches a downloaded section', async () => {
    const { controller, custom } = await setup({ packed: [1] });
    controller.speak('<speak>hello</speak>');
    // Section 0 by the device voice, then on into section 1.
    await vi.waitFor(() => expect(readCalls(custom)).toBe(1));
    expect(readCalls(controller.ttsNativeClient!)).toBe(1);
    expect(controller.getSectionIndex()).toBe(1);
    expect(controller.ttsClient).toBe(controller.ttsCustomClient);
  });

  test('switches to the device voice when the service fails mid-section', async () => {
    const { controller, custom } = await setup({ packed: [0] });
    vi.mocked(custom.speak).mockImplementation(async function* (_ssml, _signal, preload) {
      if (preload) return;
      yield { code: 'error', message: 'Home: HTTP 503' } as TTSMessageEvent;
    });
    const native = controller.ttsNativeClient!;
    vi.mocked(native.speak).mockImplementation(async function* (_ssml, signal, preload) {
      if (preload) return;
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
    });
    controller.speak('<speak>hello</speak>');
    await vi.waitFor(() => expect(readCalls(controller.ttsNativeClient!)).toBeGreaterThan(0));
    // It carried on rather than ending the session on the error.
    expect(controller.terminated).toBe(false);
    expect(readCalls(custom)).toBe(1);
  });

  // Near the end of a downloaded chapter the next one's opening is preloaded;
  // when that chapter is not downloaded, the device voice reads it, so asking
  // the slow server for it live would only compete with the downloads.
  test.each([
    [true, 0],
    [false, 1],
  ])('with the fallback %s, preloads of the next section opening: %i', async (fallback, n) => {
    const { controller, custom } = await setup({ packed: [0], deviceFallback: fallback });
    controller.speak('<speak>hello</speak>');
    await vi.waitFor(() => expect(readCalls(custom)).toBe(1));
    // Upcoming paragraphs preload once a paragraph has played this long.
    await new Promise((resolve) => setTimeout(resolve, 700));
    const openingPreloads = vi
      .mocked(custom.speak)
      .mock.calls.filter(([ssml, , preload]) => preload && ssml === '<speak>start</speak>');
    expect(openingPreloads).toHaveLength(n);
  });

  test('uses the first other engine where there is no device voice (web, desktop)', async () => {
    const { controller, custom } = await setup({ mobile: false });
    controller.speak('<speak>hello</speak>');
    await vi.waitFor(() => expect(readCalls(controller.ttsEdgeClient)).toBeGreaterThan(0));
    expect(readCalls(custom)).toBe(0);
  });

  test('with the setting off, reads every section with the custom voice as upstream', async () => {
    const { controller, custom } = await setup({ deviceFallback: false });
    controller.speak('<speak>hello</speak>');
    await vi.waitFor(() => expect(readCalls(custom)).toBe(1));
    expect(readCalls(controller.ttsNativeClient!)).toBe(0);
  });
});

describe('a controller that only downloads (auto-generated narration)', () => {
  test('starts only the custom engine when it is the voice for the language', async () => {
    TTSUtils.setDefaultVoice('custom-tts', 'en', VOICE);
    const controller = new TTSController({ isAndroidApp: true } as AppService, createView());
    controllers.push(controller);
    controller.setCustomTTSServices(() => services);
    expect(await controller.initDownloads('en')).toBe(true);
    expect(controller.downloadsAhead()).toBe(true);
    expect(controller.canDownload()).toBe(true);
    expect(controller.ttsEdgeClient.init).not.toHaveBeenCalled();
    expect(controller.ttsNativeClient!.init).not.toHaveBeenCalled();
  });

  test('does nothing when the language is read by another engine', async () => {
    TTSUtils.setDefaultVoice('edge-tts', 'en', 'en-US-AriaNeural');
    const controller = new TTSController({ isAndroidApp: true } as AppService, createView());
    controllers.push(controller);
    controller.setCustomTTSServices(() => services);
    expect(await controller.initDownloads('en')).toBe(false);
    expect(controller.ttsCustomClient.initialized).toBe(false);
  });
});
