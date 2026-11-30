import { invoke } from '@tauri-apps/api/core';

// Android suspends an app that is in the background or behind a dark screen,
// and a narration download with it. While a book downloads, a foreground
// service (NarrationDownloadService, with its notification) keeps the app
// running.

// Android refuses to start the service again from the background, so it is
// let go only once nothing has downloaded for this long: one download handing
// over to the next must not stop it.
const STOP_DELAY_MS = 5000;

const downloading = new Set<string>();
// What the service was last told. Unknown until the first call: a page that
// was reloaded may have left it running.
let active: boolean | undefined;
let pendingStop: ReturnType<typeof setTimeout> | undefined;

const apply = (next: boolean, title: string) => {
  active = next;
  invoke('plugin:native-tts|set_download_keep_alive', { active: next, title }).catch((err) => {
    console.warn('Failed to set the download keep-alive', err);
    active = undefined;
  });
};

// `title` is the notification's.
export const setBookDownloading = (bookHash: string, isDownloading: boolean, title: string) => {
  if (isDownloading) downloading.add(bookHash);
  else downloading.delete(bookHash);
  clearTimeout(pendingStop);
  const next = downloading.size > 0;
  if (next === active) return;
  if (next) apply(true, title);
  else pendingStop = setTimeout(() => apply(false, title), STOP_DELAY_MS);
};
