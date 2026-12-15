import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/** True inside the iOS/Android app (Capacitor), false in a browser. */
export const isNative = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform(); // 'ios' | 'android' | 'web'

export type SaveResult = 'shared' | 'downloaded' | 'cancelled';

/**
 * Hands an image to the user in the way that fits the platform:
 * - native app: write to the cache and open the system share sheet
 *   ("Save Image" to Photos, AirDrop, messengers...)
 * - mobile browser: the Web Share API with the file (same share sheet)
 * - desktop browser: a regular download
 */
export async function saveOrShare(blob: Blob, filename: string): Promise<SaveResult> {
  if (isNative) return shareNative(blob, filename);

  const file = new File([blob], filename, { type: blob.type });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Black Halo' });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      // NotAllowedError: the tap's "user activation" expired during a long export.
      // Fall through to a download.
    }
  }
  download(blob, filename);
  return 'downloaded';
}

async function shareNative(blob: Blob, filename: string): Promise<SaveResult> {
  const { uri } = await Filesystem.writeFile({
    path: filename,
    data: await toBase64(blob),
    directory: Directory.Cache, // the OS cleans this up; nothing accumulates
  });
  try {
    await Share.share({ title: 'Black Halo', files: [uri] });
    return 'shared';
  } catch (err) {
    // Both plugins reject with "Share canceled" when the user dismisses the sheet.
    if (/cancel/i.test(err instanceof Error ? err.message : String(err))) return 'cancelled';
    throw err;
  }
}

function download(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Base64 without the "data:...;base64," prefix, as the Filesystem plugin expects. */
function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
