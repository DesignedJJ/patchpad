import { describe as d, expect, it } from 'vitest';
import { applyTheme, contrast, cssVars, derive, DEFAULT_THEME, getTheme, loadThemeId, mix, saveThemeId, THEME_KEY, THEMES } from './themes';

function memoryStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    map: m,
  };
}

d('theme list', () => {
  it('has the ten themes, Midnight first and default', () => {
    expect(THEMES.map((t) => t.name)).toEqual([
      'Midnight', 'Paper', 'Graphite', 'Terminal', 'Dracula', 'Nord', 'Gruvbox Dark', 'Tokyo Night', 'Catppuccin Mocha', 'Solarized Light',
    ]);
    expect(DEFAULT_THEME).toBe('midnight');
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
  });
  it('credits every published theme with its license', () => {
    for (const id of ['dracula', 'nord', 'gruvbox-dark', 'tokyo-night', 'catppuccin-mocha', 'solarized-light']) {
      expect(getTheme(id).credit?.license, id).toBe('MIT');
    }
  });
  it('keeps Midnight identical to the original look', () => {
    const v = Object.fromEntries(cssVars(getTheme('midnight')));
    expect(v['--win']).toBe('#101317');
    expect(v['--acc']).toBe('#4d8dff');
    expect(v['--prod']).toBe('#ff5b4f');
    expect(v['--hover']).toBe('#151a20');
    expect(v['--ed-sel']).toBe('#23324a');
    expect(v['--syn-string']).toBe('#a7d18c');
    expect(v['--h1']).toBe('#b18cff');
  });
  it('sets the same variables for every theme', () => {
    const names = (id: string) => cssVars(getTheme(id)).map(([k]) => k).sort();
    for (const t of THEMES) expect(names(t.id), t.id).toEqual(names('midnight'));
  });
});

d('remembering the theme', () => {
  it('starts on Midnight when nothing is saved', () => {
    expect(loadThemeId(memoryStorage())).toBe('midnight');
    expect(loadThemeId(undefined)).toBe('midnight');
  });
  it('round-trips a saved choice', () => {
    const s = memoryStorage();
    saveThemeId(s, 'dracula');
    expect(s.map.get(THEME_KEY)).toBe('"dracula"');
    expect(loadThemeId(s)).toBe('dracula');
    saveThemeId(s, 'solarized-light');
    expect(loadThemeId(s)).toBe('solarized-light');
  });
  it('falls back to Midnight for a removed or garbled theme', () => {
    expect(loadThemeId(memoryStorage({ [THEME_KEY]: '"vaporwave"' }))).toBe('midnight');
    expect(loadThemeId(memoryStorage({ [THEME_KEY]: '{not json' }))).toBe('midnight');
    expect(loadThemeId(memoryStorage({ [THEME_KEY]: '42' }))).toBe('midnight');
  });
  it('never saves an unknown id', () => {
    const s = memoryStorage();
    saveThemeId(s, 'nope');
    expect(loadThemeId(s)).toBe('midnight');
  });
  it('survives storage that throws', () => {
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
    expect(loadThemeId(broken)).toBe('midnight');
    expect(() => saveThemeId(broken, 'nord')).not.toThrow();
  });
  it('applies colors and the light/dark scheme to the page', () => {
    const props = new Map<string, string>();
    const el = { style: { setProperty: (k: string, v: string) => void props.set(k, v) }, dataset: {} as Record<string, string | undefined> };
    applyTheme(el, getTheme('paper'));
    expect(props.get('--win')).toBe('#fbfaf7');
    expect(props.get('color-scheme')).toBe('light');
    expect(el.dataset.theme).toBe('paper');
    applyTheme(el, getTheme('nord'));
    expect(props.get('color-scheme')).toBe('dark');
    expect(el.dataset.theme).toBe('nord');
  });
});

// CIE76 color difference in Lab; Midnight's red vs orange is about 34.
function lab(h: string) {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const X = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
  const Y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
  const Z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}
const deltaE = (a: string, b: string) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));

// Network highlights sit on a 12% tint of their own color (see styles.css).
const onTint = (fg: string, bg: string) => contrast(fg, mix(fg, bg, 0.12));

d.each(THEMES.map((t) => [t.name, t] as const))('%s is readable', (_, t) => {
  const c = t.base;
  const x = derive(t);
  // Patchpad's own themes aim higher; published themes keep their own text colors.
  const own = !t.credit;
  it('body text', () => {
    // Solarized's own base01 on base2 is 4.4, so published themes get 4.3
    expect(contrast(c.ink, c.win)).toBeGreaterThanOrEqual(own ? 7 : 4.5);
    expect(contrast(c.ink, c.side)).toBeGreaterThanOrEqual(own ? 7 : 4.3);
    expect(contrast(c.dim, c.bar)).toBeGreaterThanOrEqual(own ? 4.5 : 3.5);
    expect(contrast(c.dim, c.side)).toBeGreaterThanOrEqual(own ? 4.5 : 3.5);
  });
  it('production red and network colors', () => {
    for (const k of ['prod', 'priv', 'pub', 'loc', 'mac'] as const) {
      expect(onTint(c[k], c.win), k).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c[k], c.bar), k).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('production red stands apart from the other network colors', () => {
    for (const k of ['priv', 'pub', 'loc', 'mac'] as const) expect(deltaE(c.prod, c[k]), k).toBeGreaterThanOrEqual(25);
  });
  it('syntax colors', () => {
    for (const k of ['string', 'keyword', 'number', 'variable', 'func'] as const) {
      expect(contrast(c[k], c.win), k).toBeGreaterThanOrEqual(own ? 4.5 : 2.5);
    }
    expect(contrast(c.comment, c.win)).toBeGreaterThanOrEqual(own ? 2.5 : 2.3);
  });
  it('server tab colors, as text and behind the status bar label', () => {
    for (const h of [...c.hosts, c.prod]) {
      expect(contrast(h, c.bar), h).toBeGreaterThanOrEqual(4.5);
      expect(contrast(x.onHost, h), h).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('buttons, selection and the cursor', () => {
    expect(contrast(x.onPrimary, x.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.ink, x.edSel)).toBeGreaterThanOrEqual(own ? 4.5 : 4.3);
    expect(contrast(c.ink, x.palSel)).toBeGreaterThanOrEqual(own ? 4.5 : 4.3);
    expect(contrast(c.acc, c.win)).toBeGreaterThanOrEqual(3);
  });
});
