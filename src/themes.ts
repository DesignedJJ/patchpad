// Patchpad color themes. Every color in the UI and the editor comes from the
// CSS variables these themes set on <html>, so switching is instant.
//
// Each theme sets a small base palette. The rest (hover, selection, panels,
// search matches and so on) is mixed from it unless the theme sets it itself.
// The network colors (production, private/public IPs, localhost, MACs) are
// tuned per theme so they stay readable on that background; the published
// themes keep their own colors for everything else.

export interface Base {
  /** window frame behind everything */
  bg: string;
  /** editor and main pane */
  win: string;
  /** sidebar */
  side: string;
  /** tab bar and status bar */
  bar: string;
  /** borders and dividers */
  line: string;
  ink: string;
  dim: string;
  faint: string;
  /** the one accent color */
  acc: string;
  /** production servers */
  prod: string;
  priv: string;
  pub: string;
  loc: string;
  mac: string;
  comment: string;
  string: string;
  keyword: string;
  number: string;
  variable: string;
  func: string;
  /** six colors for server tabs, in a fixed order */
  hosts: [string, string, string, string, string, string];
}

export interface Derived {
  hover: string;
  sel: string;
  palSel: string;
  segOn: string;
  xhover: string;
  panel: string;
  border: string;
  borderHi: string;
  sunk: string;
  btn: string;
  primary: string;
  onPrimary: string;
  scroll: string;
  scrollHi: string;
  overlay: string;
  shadow: string;
  edSel: string;
  edActive: string;
  bracket: string;
  bracketLine: string;
  match: string;
  find: string;
  findLine: string;
  findSel: string;
  tip: string;
  local: string;
  onHost: string;
}

export interface Theme {
  id: string;
  name: string;
  dark: boolean;
  /** Where a published theme's colors come from. Patchpad's own themes have none. */
  credit?: { author: string; url: string; license: string };
  base: Base;
  /** Exact values that replace the mixed ones. */
  extra?: Partial<Derived>;
}

// ---------- color math ----------

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as [number, number, number];
}
const hex2 = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');

/** `t` parts of `a` mixed into `b` (t = 0 gives b, t = 1 gives a). */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return '#' + x.map((v, i) => hex2(v * t + y[i] * (1 - t))).join('');
}

export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Near-black or white, whichever reads better on `bg`. */
export function textOn(bg: string, darkInk = '#111111', lightInk = '#ffffff'): string {
  return contrast(darkInk, bg) >= contrast(lightInk, bg) ? darkInk : lightInk;
}

// ---------- themes ----------

export const THEMES: Theme[] = [
  {
    id: 'midnight',
    name: 'Midnight',
    dark: true,
    base: {
      bg: '#0a0c0f', win: '#101317', side: '#0c0f13', bar: '#0d1014', line: '#1d2229',
      ink: '#d5dae0', dim: '#7d8691', faint: '#454d57', acc: '#4d8dff', prod: '#ff5b4f',
      priv: '#4fd6c2', pub: '#ff9e64', loc: '#9aa7b4', mac: '#f08bd6',
      comment: '#5d6772', string: '#a7d18c', keyword: '#c3a6ff', number: '#e7c36e', variable: '#f28b82', func: '#7fc8f8',
      hosts: ['#b18cff', '#4fd6c2', '#e7c36e', '#7fc8f8', '#f08bd6', '#a7d18c'],
    },
    // The original Patchpad look, value for value.
    extra: {
      hover: '#151a20', sel: '#16202f', palSel: '#1b2638', segOn: '#1a2130', xhover: '#1f252d',
      panel: '#14181d', border: '#2b323b', borderHi: '#3a4450', sunk: '#0d1014', btn: '#101317',
      primary: '#1b3260', onPrimary: '#ffffff', scroll: '#232a33', scrollHi: '#2f3843',
      overlay: 'rgba(5, 7, 9, .55)', shadow: '#000000',
      edSel: '#23324a', edActive: '#141a22', bracket: '#1f2a3a', bracketLine: '#2f4466', match: '#1c2533',
      find: '#3a3220', findLine: '#6b5a2a', findSel: '#1b2a44', tip: '#171b21', local: '#1d232b', onHost: '#160806',
    },
  },
  {
    id: 'paper',
    name: 'Paper',
    dark: false,
    base: {
      bg: '#e9e6df', win: '#fbfaf7', side: '#f3f1ec', bar: '#f0eee8', line: '#e0ddd5',
      ink: '#2b2f33', dim: '#5f6670', faint: '#9aa0a7', acc: '#2f6fde', prod: '#b71c1c',
      priv: '#007366', pub: '#975700', loc: '#56616d', mac: '#9c1f87',
      comment: '#8a9199', string: '#3d7a1f', keyword: '#7a3fd1', number: '#986400', variable: '#b3372e', func: '#1f6aa8',
      hosts: ['#7a3fd1', '#007366', '#8a5a00', '#1f6aa8', '#9c1f87', '#3d7a1f'],
    },
    extra: { panel: '#ffffff', sunk: '#f3f1ec' },
  },
  {
    id: 'graphite',
    name: 'Graphite',
    dark: true,
    base: {
      bg: '#1c1e21', win: '#25282c', side: '#212327', bar: '#1f2124', line: '#33373c',
      ink: '#c9cdd2', dim: '#8d939a', faint: '#5d6369', acc: '#7aa2c8', prod: '#ff7a70',
      priv: '#72cfc1', pub: '#eba674', loc: '#a7b1ba', mac: '#e0a2d0',
      comment: '#6f767e', string: '#a9c49b', keyword: '#b8a8d9', number: '#d9c088', variable: '#e09d96', func: '#90bfdb',
      hosts: ['#b8a8d9', '#72cfc1', '#d9c088', '#90bfdb', '#e0a2d0', '#a9c49b'],
    },
  },
  {
    id: 'terminal',
    name: 'Terminal',
    dark: true,
    base: {
      bg: '#000000', win: '#000000', side: '#040604', bar: '#030503', line: '#16221a',
      ink: '#d2ddd2', dim: '#83937f', faint: '#45523f', acc: '#33ff66', prod: '#ff4d4d',
      priv: '#3fe0d0', pub: '#ffb347', loc: '#a7b4a7', mac: '#ff7ad9',
      comment: '#557355', string: '#b5f28c', keyword: '#33ff66', number: '#ffcc66', variable: '#8fefe0', func: '#66d9ff',
      hosts: ['#33ff66', '#3fe0d0', '#ffcc66', '#66d9ff', '#ff7ad9', '#b5f28c'],
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    dark: true,
    credit: { author: 'Dracula Theme (Zeno Rocha and contributors)', url: 'https://draculatheme.com', license: 'MIT' },
    base: {
      bg: '#191a21', win: '#282a36', side: '#21222c', bar: '#21222c', line: '#343746',
      ink: '#f8f8f2', dim: '#a3a7c2', faint: '#6272a4', acc: '#bd93f9', prod: '#ff7878',
      priv: '#8be9fd', pub: '#ffb86c', loc: '#b6bbd4', mac: '#ff79c6',
      comment: '#6272a4', string: '#f1fa8c', keyword: '#ff79c6', number: '#bd93f9', variable: '#f8f8f2', func: '#50fa7b',
      hosts: ['#bd93f9', '#8be9fd', '#f1fa8c', '#50fa7b', '#ff79c6', '#ffb86c'],
    },
    extra: { edSel: '#44475a', edActive: '#2e303e' },
  },
  {
    id: 'nord',
    name: 'Nord',
    dark: true,
    credit: { author: 'Arctic Ice Studio and Sven Greb', url: 'https://www.nordtheme.com', license: 'MIT' },
    base: {
      bg: '#242933', win: '#2e3440', side: '#2b303b', bar: '#272c36', line: '#3b4252',
      ink: '#d8dee9', dim: '#a3acbd', faint: '#616e88', acc: '#88c0d0', prod: '#f89299',
      priv: '#8fbcbb', pub: '#ebcb8b', loc: '#b4bccb', mac: '#c9a3c4',
      comment: '#616e88', string: '#a3be8c', keyword: '#81a1c1', number: '#b48ead', variable: '#d8dee9', func: '#88c0d0',
      hosts: ['#b48ead', '#8fbcbb', '#ebcb8b', '#81a1c1', '#d08770', '#a3be8c'],
    },
    extra: { edSel: '#434c5e', edActive: '#3b4252' },
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    dark: true,
    credit: { author: 'Pavel Pertsev (morhetz)', url: 'https://github.com/morhetz/gruvbox', license: 'MIT' },
    base: {
      bg: '#1d2021', win: '#282828', side: '#242424', bar: '#1d2021', line: '#3c3836',
      ink: '#ebdbb2', dim: '#a89984', faint: '#665c54', acc: '#fabd2f', prod: '#fd7563',
      priv: '#8ec07c', pub: '#fe8019', loc: '#bdae93', mac: '#d58b9f',
      comment: '#928374', string: '#b8bb26', keyword: '#fb4934', number: '#d3869b', variable: '#83a598', func: '#8ec07c',
      hosts: ['#d3869b', '#8ec07c', '#fabd2f', '#83a598', '#fe8019', '#b8bb26'],
    },
    extra: { edSel: '#504945', edActive: '#32302f' },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    dark: true,
    credit: { author: 'Enkia', url: 'https://github.com/enkia/tokyo-night-vscode-theme', license: 'MIT' },
    base: {
      bg: '#16161e', win: '#1a1b26', side: '#16161e', bar: '#16161e', line: '#292e42',
      ink: '#c0caf5', dim: '#8189b0', faint: '#545c7e', acc: '#7aa2f7', prod: '#f7768e',
      priv: '#73daca', pub: '#ff9e64', loc: '#a9b1d6', mac: '#bb9af7',
      comment: '#565f89', string: '#9ece6a', keyword: '#bb9af7', number: '#ff9e64', variable: '#c0caf5', func: '#7aa2f7',
      hosts: ['#bb9af7', '#73daca', '#e0af68', '#7dcfff', '#ff9e64', '#9ece6a'],
    },
    extra: { edSel: '#283457', edActive: '#1e2030' },
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    dark: true,
    credit: { author: 'Catppuccin', url: 'https://catppuccin.com', license: 'MIT' },
    base: {
      bg: '#11111b', win: '#1e1e2e', side: '#181825', bar: '#181825', line: '#313244',
      ink: '#cdd6f4', dim: '#a6adc8', faint: '#6c7086', acc: '#cba6f7', prod: '#f38ba8',
      priv: '#94e2d5', pub: '#fab387', loc: '#bac2de', mac: '#f5c2e7',
      comment: '#7f849c', string: '#a6e3a1', keyword: '#cba6f7', number: '#fab387', variable: '#cdd6f4', func: '#89b4fa',
      hosts: ['#cba6f7', '#94e2d5', '#f9e2af', '#89b4fa', '#f5c2e7', '#a6e3a1'],
    },
    extra: { edSel: '#353748' },
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    dark: false,
    credit: { author: 'Ethan Schoonover', url: 'https://ethanschoonover.com/solarized/', license: 'MIT' },
    base: {
      bg: '#e4ddc8', win: '#fdf6e3', side: '#eee8d5', bar: '#eee8d5', line: '#ddd6c1',
      ink: '#586e75', dim: '#657b83', faint: '#93a1a1', acc: '#268bd2', prod: '#c0221e',
      priv: '#11706a', pub: '#8f5600', loc: '#4f6168', mac: '#a82467',
      comment: '#93a1a1', string: '#2aa198', keyword: '#859900', number: '#d33682', variable: '#268bd2', func: '#b58900',
      hosts: ['#5a5ea3', '#11706a', '#7e6000', '#1b6399', '#a82467', '#5e6d00'],
    },
    extra: { panel: '#fdf6e3', sunk: '#eee8d5', edSel: '#eee8d5', primary: '#1d6fae' },
  },
];

export const DEFAULT_THEME = 'midnight';

export function getTheme(id: string | null | undefined): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME)!;
}

/** Every derived color, with the theme's own values taking precedence. */
export function derive(theme: Theme): Derived {
  const c = theme.base;
  const d = theme.dark;
  const panel = theme.extra?.panel ?? (d ? mix(c.ink, c.win, 0.04) : mix('#ffffff', c.win, 0.6));
  const primary = theme.extra?.primary ?? (d ? mix(c.acc, panel, 0.38) : c.acc);
  const sel = theme.extra?.sel ?? mix(c.acc, c.side, d ? 0.16 : 0.13);
  const out: Derived = {
    hover: mix(c.ink, c.side, d ? 0.06 : 0.05),
    sel,
    palSel: mix(c.acc, panel, d ? 0.18 : 0.13),
    segOn: sel,
    xhover: mix(c.ink, c.win, 0.1),
    panel,
    border: mix(c.ink, panel, d ? 0.14 : 0.16),
    borderHi: mix(c.ink, panel, d ? 0.24 : 0.3),
    sunk: c.bar,
    btn: c.win,
    primary,
    onPrimary: textOn(primary),
    scroll: mix(c.ink, c.win, d ? 0.13 : 0.18),
    scrollHi: mix(c.ink, c.win, d ? 0.2 : 0.28),
    overlay: d ? 'rgba(0, 0, 0, .55)' : 'rgba(40, 38, 34, .22)',
    shadow: d ? '#000000' : 'rgba(0, 0, 0, .28)',
    edSel: mix(c.acc, c.win, d ? 0.24 : 0.2),
    edActive: mix(c.ink, c.win, d ? 0.035 : 0.04),
    bracket: mix(c.acc, c.win, 0.14),
    bracketLine: mix(c.acc, c.win, 0.45),
    match: mix(c.acc, c.win, 0.1),
    find: mix(c.number, c.win, d ? 0.2 : 0.25),
    findLine: mix(c.number, c.win, 0.5),
    findSel: mix(c.acc, c.win, 0.22),
    tip: panel,
    local: mix(c.ink, c.bar, d ? 0.1 : 0.08),
    onHost: d ? mix('#000000', c.win, 0.6) : '#ffffff',
  };
  return { ...out, ...theme.extra };
}

/** The CSS custom properties for a theme, as [name, value] pairs. */
export function cssVars(theme: Theme): [string, string][] {
  const c = theme.base;
  const x = derive(theme);
  const kebab = (k: string) => '--' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(c)) if (k !== 'hosts') out.push([kebab(k), v as string]);
  c.hosts.forEach((h, i) => out.push([`--h${i + 1}`, h]));
  for (const [k, v] of Object.entries(x)) out.push([kebab(k), v]);
  // the syntax names collide with nothing above, but give them a clear prefix in CSS
  return out.map(([k, v]) => (['--comment', '--string', '--keyword', '--number', '--variable', '--func'].includes(k) ? ['--syn-' + k.slice(2), v] : [k, v]));
}

interface StyleTarget {
  style: { setProperty(name: string, value: string): void; colorScheme?: string };
  dataset: Record<string, string | undefined>;
}

/** Put a theme's colors on the page (normally document.documentElement). */
export function applyTheme(el: StyleTarget, theme: Theme) {
  for (const [k, v] of cssVars(theme)) el.style.setProperty(k, v);
  el.style.setProperty('color-scheme', theme.dark ? 'dark' : 'light');
  el.dataset.theme = theme.id;
}

// ---------- remembering the choice ----------

export const THEME_KEY = 'patchpad.theme';

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The saved theme id, or the default if nothing valid is saved. */
export function loadThemeId(storage: Storage | undefined): string {
  try {
    const raw = storage?.getItem(THEME_KEY);
    const id = raw ? JSON.parse(raw) : null;
    return typeof id === 'string' && THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function saveThemeId(storage: Storage | undefined, id: string) {
  try {
    storage?.setItem(THEME_KEY, JSON.stringify(getTheme(id).id));
  } catch {
    // storage full or blocked: the theme still applies for this session
  }
}
