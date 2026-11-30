import { useEffect, useSyncExternalStore } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { setBookDownloading } from '@/services/tts/downloadKeepAlive';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { getBookHashFromKey } from '@/services/tts/TTSSessionManager';
import { useReaderStore } from '@/store/readerStore';

// Keeps the app running on Android while narration downloads for the open
// book, so it goes on in the background and with the screen off
// (TTSConfig.ttsBackgroundDownload).
export const useTTSBackgroundDownload = (bookKey: string) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const isAndroid = !!appService?.isAndroidApp;
  const bookHash = getBookHashFromKey(bookKey);
  const enabled = useReaderStore(
    (s) => s.viewStates[bookKey]?.viewSettings?.ttsBackgroundDownload ?? true,
  );
  const busy = useSyncExternalStore(
    ttsDownloadManager.subscribe,
    () => ttsDownloadManager.isBusy(bookHash),
    () => false,
  );

  useEffect(() => {
    if (!isAndroid) return;
    const title = _('Downloading narration');
    setBookDownloading(bookHash, enabled && busy, title);
    return () => setBookDownloading(bookHash, false, title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAndroid, bookHash, enabled, busy]);
};
