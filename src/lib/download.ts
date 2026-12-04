/** Offline file export: a[download] with a Blob, plus the Web Share sheet where available (iOS). */

export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export function safeName(s: string): string {
  return s.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'camp';
}

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function canShareFiles(): boolean {
  try {
    const f = new File(['x'], 'x.json', { type: 'application/json' });
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [f] });
  } catch {
    return false;
  }
}

export const SHARE_FALLBACK_EVENT = 'awm-share-fallback';

/**
 * Share a file via the system share sheet. Browsers restrict which file types may be shared
 * (Chrome/Edge on Android refuse .json, and sometimes .html, with "Permission denied"), so on any
 * refusal the file is saved as a normal download instead and an event is raised for a notice.
 */
export async function shareText(filename: string, text: string, mime: string): Promise<'shared' | 'cancelled' | 'downloaded'> {
  const file = new File([text], filename, { type: mime });
  const fallback = (reason: string) => {
    downloadText(filename, text, mime);
    window.dispatchEvent(new CustomEvent(SHARE_FALLBACK_EVENT, { detail: { filename, reason } }));
    return 'downloaded' as const;
  };
  try {
    if (typeof navigator.share !== 'function') return fallback('unsupported');
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) return fallback('type-not-allowed');
    await navigator.share({ files: [file], title: filename });
    return 'shared';
  } catch (e) {
    if ((e as Error).name === 'AbortError') return 'cancelled';
    return fallback((e as Error).name || 'error');
  }
}
