import { useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { TTSController } from '@/services/tts';
import { startAutoDownloads, stopAutoDownloads } from '@/services/tts/autoGenerate';
import { getBookHashFromKey, ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { useBookDataStore } from '@/store/bookDataStore';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { useReaderStore } from '@/store/readerStore';
import { getPDFSpeechLang } from '@/utils/lang';

// Auto-generated narration for the open book (see services/tts/autoGenerate):
// runs while the book is open in its primary pane and Read Aloud does not
// have it. `preprocessCallback` is Read Aloud's, so downloaded audio is keyed
// exactly as the session will look it up.
export const useTTSAutoGenerate = (
  bookKey: string,
  preprocessCallback: (ssml: string) => Promise<string>,
) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const bookHash = getBookHashFromKey(bookKey);
  const inited = useReaderStore((s) => !!s.viewStates[bookKey]?.inited);
  const isPrimary = useReaderStore((s) => !!s.viewStates[bookKey]?.isPrimary);
  const mode = useReaderStore(
    (s) => s.viewStates[bookKey]?.viewSettings?.ttsAutoGenerate ?? 'first',
  );
  const [sessionLive, setSessionLive] = useState(false);

  useEffect(() => {
    const sync = () => setSessionLive(!!ttsSessionManager.getSessionByHash(bookHash));
    sync();
    ttsSessionManager.addEventListener('session-changed', sync);
    return () => ttsSessionManager.removeEventListener('session-changed', sync);
  }, [bookHash]);

  useEffect(() => {
    if (mode === 'off' || !inited || !isPrimary || sessionLive) return;
    const { getView, getViewSettings } = useReaderStore.getState();
    const view = getView(bookKey);
    const viewSettings = getViewSettings(bookKey);
    const bookData = useBookDataStore.getState().getBookData(bookKey);
    if (!view || !viewSettings || !bookData?.book) return;
    const { book } = bookData;
    // As Read Aloud picks it when it starts.
    const page = view.renderer.getContents().find((x) => x.index === view.renderer.primaryIndex);
    const lang =
      (book.format === 'PDF'
        ? getPDFSpeechLang(book.primaryLanguage, page?.doc.body?.textContent || '')
        : book.primaryLanguage) || 'en';
    void startAutoDownloads({
      bookHash,
      mode,
      lang,
      toc: bookData.bookDoc?.toc ?? [],
      sectionLabel: (n) => _('Section {{index}}', { index: n }),
      createController: () => {
        const controller = new TTSController(appService, view, false, preprocessCallback);
        controller.bookKey = bookKey;
        controller.setCustomTTSServices(getEnabledCustomTTSServices);
        controller.setSkipInlineAnnotations(viewSettings.ttsSkipInlineAnnotations ?? false);
        controller.pairedAudiobook = bookData.config?.audiobook;
        controller.useNarration = viewSettings.ttsUseNarration ?? true;
        return controller;
      },
    });
    return () => void stopAutoDownloads(bookHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, inited, isPrimary, sessionLive, bookKey]);
};
