import { describe as d, expect, it } from 'vitest';
import { clampZoom, DEFAULT_ZOOM, loadZoom, saveZoom, stepZoom, ZOOM_KEY, ZOOM_LEVELS, zoomKey, zoomLabel } from './zoom';

const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const key = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; code: string }> = {}) => ({
  key,
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  ...mods,
});

d('zoom levels', () => {
  it('steps up and down and stops at the ends', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(ZOOM_LEVELS[0], -1)).toBe(ZOOM_LEVELS[0]);
    expect(stepZoom(3, 1)).toBe(3);
  });
  it('snaps odd values to a level', () => {
    expect(clampZoom(1.04)).toBe(1);
    expect(clampZoom(9)).toBe(3);
    expect(clampZoom(NaN)).toBe(DEFAULT_ZOOM);
    expect(stepZoom(1.12, 1)).toBe(1.25);
  });
  it('labels as a percent', () => {
    expect(zoomLabel(1.25)).toBe('125%');
    expect(zoomLabel(0.67)).toBe('67%');
  });
});

d('zoom keys', () => {
  it('reads Ctrl and Cmd with = + - _ 0 and the keypad', () => {
    expect(zoomKey(key('='))).toBe(1);
    expect(zoomKey(key('+'))).toBe(1);
    expect(zoomKey(key('-'))).toBe(-1);
    expect(zoomKey(key('_'))).toBe(-1);
    expect(zoomKey(key('0'))).toBe(0);
    expect(zoomKey(key('=', { ctrlKey: false, metaKey: true }))).toBe(1);
    expect(zoomKey(key('Add', { code: 'NumpadAdd' }))).toBe(1);
    expect(zoomKey(key('Subtract', { code: 'NumpadSubtract' }))).toBe(-1);
  });
  it('ignores keys without Ctrl or with Alt', () => {
    expect(zoomKey(key('=', { ctrlKey: false }))).toBeNull();
    expect(zoomKey(key('=', { altKey: true }))).toBeNull();
    expect(zoomKey(key('k'))).toBeNull();
  });
});

d('saved zoom', () => {
  it('defaults to 100% and survives a round trip', () => {
    const s = mem();
    expect(loadZoom(s)).toBe(1);
    saveZoom(s, 1.25);
    expect(s.m.get(ZOOM_KEY)).toBe('1.25');
    expect(loadZoom(s)).toBe(1.25);
  });
  it('ignores junk', () => {
    expect(loadZoom(mem({ [ZOOM_KEY]: 'huge' }))).toBe(1);
    expect(loadZoom(undefined)).toBe(1);
  });
});
