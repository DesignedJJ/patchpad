// Zoom for the whole window (editor, sidebar, tabs, status bar), like a
// browser's Ctrl + / Ctrl - / Ctrl 0. The level is saved between launches.

export const ZOOM_KEY = 'patchpad.zoom';
export const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export const DEFAULT_ZOOM = 1;

/** Snap any number to the nearest allowed level. */
export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return DEFAULT_ZOOM;
  let best = ZOOM_LEVELS[0];
  for (const l of ZOOM_LEVELS) if (Math.abs(l - z) < Math.abs(best - z)) best = l;
  return best;
}

/** The next level up (dir 1) or down (dir -1), stopping at the ends. */
export function stepZoom(z: number, dir: 1 | -1): number {
  const i = ZOOM_LEVELS.indexOf(clampZoom(z));
  return ZOOM_LEVELS[Math.max(0, Math.min(ZOOM_LEVELS.length - 1, i + dir))];
}

export const zoomLabel = (z: number) => `${Math.round(z * 100)}%`;

/** What a key press does to the zoom: 1 in, -1 out, 0 reset, null nothing. */
export function zoomKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): 1 | -1 | 0 | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key;
  const c = e.code ?? '';
  if (k === '=' || k === '+' || c === 'NumpadAdd') return 1;
  if (k === '-' || k === '_' || c === 'NumpadSubtract') return -1;
  if (k === '0' || c === 'Numpad0') return 0;
  return null;
}

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadZoom(storage: Storage | undefined): number {
  try {
    const v = storage?.getItem(ZOOM_KEY);
    return v ? clampZoom(parseFloat(v)) : DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

export function saveZoom(storage: Storage | undefined, z: number) {
  try {
    storage?.setItem(ZOOM_KEY, String(clampZoom(z)));
  } catch {
    /* storage full or blocked: zoom still works for this session */
  }
}
