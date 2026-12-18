import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { openSearchPanel } from '@codemirror/search';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { api, errText, isErr, type Entry, type Env, type Host, type Note } from './api';
import { LANGS, detectLang, langExtension, type Lang } from './languages';
import { langSlot, makeState, setEditorDark, themeSlot, wrapSlot } from './editorSetup';
import { editorTheme } from './theme';
import { applyTheme, getTheme, loadThemeId, saveThemeId, THEMES } from './themes';
import { pinAtCursor, setSubnetSource } from './netHighlight';
import { findSubnets, loadOui } from './net';
import { DEFAULT_ZOOM, loadZoom, saveZoom, stepZoom, zoomKey, zoomLabel } from './zoom';

// ---------- types ----------

type Kind = 'local' | 'remote' | 'scratch';
interface Tab {
  id: string;
  kind: Kind;
  name: string;
  path?: string;
  host?: string;
  noteId?: string;
  lang: Lang;
  expect: { mtime: number; size: number } | null;
  dirty: boolean;
  eol: '\n' | '\r\n';
  confirmedLive?: boolean;
}
type HostStatus = { state: 'idle' | 'connecting' | 'connected' | 'error'; home?: string; error?: string };
interface PalItem {
  label: string;
  hint?: string;
  run: () => void;
}
type Palette =
  | { mode: 'list'; placeholder: string; items: PalItem[] }
  | { mode: 'input'; placeholder: string; initial: string; submit: (v: string) => void };
interface ModalBtn {
  label: string;
  value: string;
  kind?: 'primary' | 'danger';
}
interface Modal {
  title: string;
  body: ReactNode;
  buttons: ModalBtn[];
  resolve: (v: string) => void;
}

// ---------- helpers ----------

// Server colors come from the current theme (src/themes.ts).
const HOST_COLORS = ['var(--h1)', 'var(--h2)', 'var(--h3)', 'var(--h4)', 'var(--h5)', 'var(--h6)'];
const PROD = 'var(--prod)';
const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
let seq = 0;
const newId = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`;
function noteStamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem('patchpad.' + key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
const store = (key: string, v: unknown) => localStorage.setItem('patchpad.' + key, JSON.stringify(v));
const short = (p: string, home: string) => (home && home !== '/' && p.startsWith(home) ? '~' + p.slice(home.length) : p);

// ---------- tree ----------

function Tree(props: {
  root: string;
  load: (dir: string) => Promise<Entry[]>;
  onOpen: (path: string) => void;
  activePath?: string;
  depth?: number;
  reloadKey: number;
}) {
  const { root, load: loadDir, onOpen, activePath, reloadKey } = props;
  const depth = props.depth ?? 0;
  const [items, setItems] = useState<Entry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let live = true;
    loadDir(root).then(
      (e) => live && (setItems(e), setErr(null)),
      (e) => live && setErr(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [root, loadDir, reloadKey]);
  const pad = { paddingLeft: 14 + (depth + 1) * 14 };
  if (err) return <div className="fi note" style={pad}>{err}</div>;
  if (!items) return <div className="fi note" style={pad}>Loading</div>;
  if (!items.length) return <div className="fi note" style={pad}>Empty folder</div>;
  return (
    <>
      {items.map((e) => (
        <div key={e.path}>
          <button
            className={'fi' + (e.path === activePath ? ' on' : '')}
            style={pad}
            title={e.path}
            onClick={() => (e.is_dir ? setOpen((o) => ({ ...o, [e.path]: !o[e.path] })) : onOpen(e.path))}
          >
            {e.is_dir ? <FolderIcon open={!!open[e.path]} /> : <FileIcon />}
            <span className="nm">{e.name}</span>
          </button>
          {e.is_dir && open[e.path] && (
            <Tree root={e.path} load={loadDir} onOpen={onOpen} activePath={activePath} depth={depth + 1} reloadKey={reloadKey} />
          )}
        </div>
      ))}
    </>
  );
}

const FolderIcon = ({ open }: { open: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    {open ? <path d="M1 3h4l1.5 1.5H13V6H3.5L1 12z M1 12l2.5-6H14l-2.5 6z" fill="none" stroke="currentColor" /> : <path d="M1 3h4l1.5 1.5H13V12H1z" fill="none" stroke="currentColor" />}
  </svg>
);
const FileIcon = () => (
  <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
    <path d="M1 1h6l4 4v8H1z" fill="none" stroke="currentColor" />
  </svg>
);
const NoteIcon = () => (
  <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
    <path d="M1 1h10v12H1zM3 5h6M3 8h4" fill="none" stroke="currentColor" />
  </svg>
);

// ---------- app ----------

export default function App() {
  const [env, setEnv] = useState<Env | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [hostStatus, setHostStatus] = useState<Record<string, HostStatus>>({});
  const [prodMap, setProdMap] = useState<Record<string, boolean>>(() => load('production', {}));
  const [notes, setNotes] = useState<Note[]>([]);
  const [root, setRoot] = useState<string>(() => load('root', ''));
  const [hidden, setHidden] = useState<boolean>(() => load('hidden', false));
  const [sidebar, setSidebar] = useState<boolean>(() => load('sidebar', true));
  // Word wrap is on unless you turn it off (Alt Z). Stored under a new key so
  // installs that saved the old off default start wrapped.
  const [wrap, setWrap] = useState<boolean>(() => load('wrapLines', true));
  const [themeId, setThemeId] = useState<string>(() => loadThemeId(localStorage));
  const [zoom, setZoom] = useState<number>(() => loadZoom(localStorage));
  const [openHosts, setOpenHosts] = useState<Record<string, boolean>>({});
  const [pal, setPal] = useState<Palette | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [msg, setMsgText] = useState<{ text: string; tone?: 'err' } | null>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [reloadKey, setReloadKey] = useState(0);
  const [lastFile, setLastFile] = useState<string | null>(null);

  const edRef = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const scrolls = useRef(new Map<string, unknown>());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeRef = useRef(active);
  activeRef.current = active;
  const noteTimers = useRef(new Map<string, number>());
  const msgTimer = useRef<number>(0);

  const say = useCallback((text: string, tone?: 'err') => {
    setMsgText({ text, tone });
    window.clearTimeout(msgTimer.current);
    msgTimer.current = window.setTimeout(() => setMsgText(null), tone ? 9000 : 4200);
  }, []);

  const ask = useCallback(
    (title: string, body: ReactNode, buttons: ModalBtn[]) => new Promise<string>((resolve) => setModal({ title, body, buttons, resolve })),
    [],
  );

  // Zoom: the whole window, like a browser. Saved between launches.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    getCurrentWebview()
      .setZoom(zoom)
      .catch(() => {});
    saveZoom(localStorage, zoom);
  }, [zoom]);
  const zoomBy = useCallback(
    (dir: 1 | -1 | 0) => {
      const z = dir === 0 ? DEFAULT_ZOOM : stepZoom(zoomRef.current, dir);
      setZoom(z);
      say(`Zoom: ${zoomLabel(z)}`);
    },
    [say],
  );
  // Ctrl + mouse wheel (or a trackpad pinch) zooms too.
  useEffect(() => {
    let acc = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      acc += e.deltaY;
      if (Math.abs(acc) >= 50) {
        zoomBy(acc < 0 ? 1 : -1);
        acc = 0;
      }
    };
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', onWheel, { capture: true });
  }, [zoomBy]);

  const isProd = useCallback((alias?: string) => !!alias && (prodMap[alias] ?? /prod/i.test(alias)), [prodMap]);
  const hostColor = useCallback(
    (alias?: string) => {
      if (!alias) return undefined;
      if (isProd(alias)) return PROD;
      let h = 0;
      for (const c of alias) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      return HOST_COLORS[h % HOST_COLORS.length];
    },
    [isProd],
  );

  const patchTab = useCallback((id: string, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t))), []);
  const stateOf = (id: string) => (id === activeRef.current && view.current ? view.current.state : states.current.get(id));

  // ----- scratch autosave -----
  const flushNote = useCallback(
    async (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id);
      const st = stateOf(id);
      window.clearTimeout(noteTimers.current.get(id));
      noteTimers.current.delete(id);
      if (!t || t.kind !== 'scratch' || !t.noteId || !st) return;
      try {
        await api.noteWrite(t.noteId, st.doc.toString());
        const title = st.doc.toString().split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean);
        patchTab(id, { dirty: false, name: title ? (title.length > 24 ? title.slice(0, 23) + '…' : title) : 'Scratch' });
        api.notes().then(setNotes, () => {});
      } catch (e) {
        say('Scratch note was not saved: ' + errText(e), 'err');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [patchTab, say],
  );

  const onUpdate = useCallback(
    (id: string) =>
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          const t = tabsRef.current.find((x) => x.id === id);
          if (t && !t.dirty) patchTab(id, { dirty: true });
          if (t?.kind === 'scratch') {
            window.clearTimeout(noteTimers.current.get(id));
            noteTimers.current.set(id, window.setTimeout(() => flushNote(id), 700));
          }
        }
        if ((u.selectionSet || u.docChanged) && id === activeRef.current) {
          const head = u.state.selection.main.head;
          const line = u.state.doc.lineAt(head);
          setCursor({ line: line.number, col: head - line.from + 1 });
        }
      }),
    [patchTab, flushNote],
  );

  // ----- editor view -----
  useEffect(() => {
    if (!edRef.current) return;
    const v = new EditorView({ parent: edRef.current, state: EditorState.create({ doc: '' }) });
    view.current = v;
    return () => v.destroy();
  }, []);

  // Swap the editor's state when the active tab changes.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const prev = shown.current;
    if (prev === active) return;
    if (prev && states.current.has(prev)) {
      states.current.set(prev, v.state);
      scrolls.current.set(prev, v.scrollSnapshot());
    }
    shown.current = active;
    if (active && states.current.has(active)) {
      v.setState(states.current.get(active)!);
      const snap = scrolls.current.get(active);
      if (snap) v.dispatch({ effects: snap as never });
      const head = v.state.selection.main.head;
      const line = v.state.doc.lineAt(head);
      setCursor({ line: line.number, col: head - line.from + 1 });
      requestAnimationFrame(() => v.focus());
    }
  }, [active, tabs]);

  // Every CIDR in every open tab feeds the "Inside" row of IP tooltips.
  useEffect(() => {
    setSubnetSource(() => {
      const out: { cidr: string; where: string }[] = [];
      for (const t of tabsRef.current) {
        const st = stateOf(t.id);
        if (st && st.doc.length < 2_000_000) for (const c of findSubnets(st.doc.toString())) out.push({ cidr: c, where: t.name });
      }
      return out;
    });
    loadOui();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ----- opening -----
  const addTab = useCallback(
    async (t: Tab, text: string) => {
      const st = makeState(text, await langExtension(t.lang), wrap, onUpdate(t.id));
      states.current.set(t.id, st);
      tabsRef.current = [...tabsRef.current, t];
      setTabs((ts) => [...ts, t]);
      setActive(t.id);
      if (t.kind !== 'scratch') setLastFile(t.id);
    },
    [wrap, onUpdate],
  );

  const openLocal = useCallback(
    async (path: string) => {
      const ex = tabsRef.current.find((t) => t.kind === 'local' && t.path === path);
      if (ex) return setActive(ex.id);
      try {
        const f = await api.lread(path);
        await addTab(
          {
            id: newId(),
            kind: 'local',
            name: basename(path),
            path,
            lang: detectLang(path, f.text),
            expect: { mtime: f.mtime, size: f.size },
            dirty: false,
            eol: f.text.includes('\r\n') ? '\r\n' : '\n',
          },
          f.text,
        );
      } catch (e) {
        if (isErr(e, 'not_found')) {
          // A path from the command line that doesn't exist yet: start it empty.
          await addTab({ id: newId(), kind: 'local', name: basename(path), path, lang: detectLang(path, ''), expect: null, dirty: false, eol: '\n' }, '');
          say(`New file ${path}. Ctrl+S creates it.`);
        } else say(errText(e), 'err');
      }
    },
    [addTab, say],
  );

  const connect = useCallback(
    async (alias: string, accept?: string): Promise<boolean> => {
      setHostStatus((s) => ({ ...s, [alias]: { state: 'connecting' } }));
      try {
        const c = await api.connect(alias, accept);
        setHostStatus((s) => ({ ...s, [alias]: { state: 'connected', home: c.home } }));
        setOpenHosts((o) => ({ ...o, [alias]: true }));
        say(`Connected to ${alias} as ${c.user} over SFTP, using ${c.auth}`);
        return true;
      } catch (e) {
        if (isErr(e, 'unknown_host')) {
          setHostStatus((s) => ({ ...s, [alias]: { state: 'idle' } }));
          const v = await ask(
            `Trust ${alias}?`,
            <>
              <p>
                <b>{e.host}</b> isn't in your known_hosts yet. Check that this fingerprint matches the server before you trust it.
              </p>
              <pre className="fp">
                {e.key_type}
                {'\n'}
                {e.fingerprint}
              </pre>
              <p className="dim">On the server, this prints it: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</p>
            </>,
            [
              { label: 'Cancel', value: 'no' },
              { label: 'Trust and connect', value: 'yes', kind: 'primary' },
            ],
          );
          if (v === 'yes') return connect(alias, e.fingerprint);
          return false;
        }
        if (isErr(e, 'host_key_changed')) {
          setHostStatus((s) => ({ ...s, [alias]: { state: 'error', error: 'host key changed' } }));
          await ask(
            `${alias}: server key changed`,
            <>
              <p>
                The key {e.host} sent doesn't match your known_hosts. This happens when a server is rebuilt, but it can also mean something is
                intercepting the connection, so Patchpad won't connect.
              </p>
              <pre className="fp">{e.fingerprint}</pre>
              <p className="dim">If you expected the change, remove the old entry with ssh-keygen -R {e.host} and connect again.</p>
            </>,
            [{ label: 'OK', value: 'ok', kind: 'primary' }],
          );
          return false;
        }
        setHostStatus((s) => ({ ...s, [alias]: { state: 'error', error: errText(e) } }));
        const m = errText(e);
        say(m.includes(alias) ? m : `${alias}: ${m}`, 'err');
        return false;
      }
    },
    [ask, say],
  );

  const openRemote = useCallback(
    async (alias: string, path: string) => {
      const ex = tabsRef.current.find((t) => t.kind === 'remote' && t.host === alias && t.path === path);
      if (ex) return setActive(ex.id);
      if (hostStatus[alias]?.state !== 'connected' && !(await connect(alias))) return;
      try {
        say(`Opening ${alias}:${path}`);
        const f = await api.rread(alias, path);
        await addTab(
          {
            id: newId(),
            kind: 'remote',
            name: basename(path),
            path,
            host: alias,
            lang: detectLang(path, f.text),
            expect: { mtime: f.mtime, size: f.size },
            dirty: false,
            eol: f.text.includes('\r\n') ? '\r\n' : '\n',
          },
          f.text,
        );
        say(`Opened ${alias}:${path}`);
      } catch (e) {
        if (isErr(e, 'not_found')) {
          const v = await ask(`Create ${basename(path)}?`, <p>{alias}:{path} doesn't exist yet. Start it as a new file? Nothing is written until you save.</p>, [
            { label: 'Cancel', value: 'no' },
            { label: 'New file', value: 'yes', kind: 'primary' },
          ]);
          if (v === 'yes')
            await addTab({ id: newId(), kind: 'remote', name: basename(path), path, host: alias, lang: detectLang(path, ''), expect: null, dirty: false, eol: '\n' }, '');
        } else say(`${alias}: ${errText(e)}`, 'err');
      }
    },
    [hostStatus, connect, addTab, say, ask],
  );

  const openNote = useCallback(
    async (noteId: string, title?: string) => {
      const ex = tabsRef.current.find((t) => t.kind === 'scratch' && t.noteId === noteId);
      if (ex) return setActive(ex.id);
      try {
        const text = await api.noteRead(noteId);
        await addTab({ id: newId(), kind: 'scratch', name: title || 'Scratch', noteId, lang: 'Markdown', expect: null, dirty: false, eol: '\n' }, text);
      } catch (e) {
        say(errText(e), 'err');
      }
    },
    [addTab, say],
  );

  const newScratch = useCallback(async () => {
    const noteId = noteStamp() + '-' + Math.random().toString(36).slice(2, 6);
    await addTab({ id: newId(), kind: 'scratch', name: 'Scratch', noteId, lang: 'Markdown', expect: null, dirty: false, eol: '\n' }, '');
    say('New scratch note. It autosaves as you type.');
  }, [addTab, say]);

  const openFileDialog = useCallback(async () => {
    const p = await openDialog({ multiple: true, directory: false, defaultPath: root || env?.home });
    const list = Array.isArray(p) ? p : p ? [p] : [];
    for (const f of list) await openLocal(f);
  }, [openLocal, root, env]);

  // ----- saving -----
  const textOf = (t: Tab) => {
    const st = stateOf(t.id)!;
    return st.doc.sliceString(0, st.doc.length, t.eol);
  };

  const saveTab = useCallback(
    async (id: string, force = false): Promise<boolean> => {
      const t = tabsRef.current.find((x) => x.id === id);
      if (!t) return false;
      if (t.kind === 'scratch') {
        await flushNote(id);
        say('Scratch notes save on their own. Ctrl+Shift+S makes one a file.');
        return true;
      }
      const text = textOf(t);
      try {
        if (t.kind === 'local') {
          const s = await api.lwrite(t.path!, text, t.expect, force);
          patchTab(id, { dirty: false, expect: { mtime: s.mtime, size: s.size } });
          say(`Saved ${short(t.path!, env?.home ?? '')}, ${(s.size / 1024).toFixed(1)} KB`);
        } else {
          if (isProd(t.host) && !t.confirmedLive && !force) {
            const v = await ask(
              `Write to ${t.host}?`,
              <p>
                {t.host} is marked as production. Saving writes {t.path} on the live server.
              </p>,
              [
                { label: 'Cancel', value: 'no' },
                { label: 'Save to server', value: 'yes', kind: 'danger' },
              ],
            );
            if (v !== 'yes') return false;
            patchTab(id, { confirmedLive: true });
          }
          const s = await api.rwrite(t.host!, t.path!, text, t.expect, force);
          patchTab(id, { dirty: false, expect: { mtime: s.mtime, size: s.size }, confirmedLive: true });
          say(`Saved to ${t.host}:${t.path} over SFTP, ${(s.size / 1024).toFixed(1)} KB`);
        }
        return true;
      } catch (e) {
        if (isErr(e, 'conflict')) {
          const v = await ask(
            'File changed since you opened it',
            <p>
              {e.message}. Saving now replaces their version with yours.
            </p>,
            [
              { label: 'Cancel', value: 'no' },
              { label: 'Reload theirs', value: 'reload' },
              { label: 'Overwrite', value: 'yes', kind: 'danger' },
            ],
          );
          if (v === 'yes') return saveTab(id, true);
          if (v === 'reload') await reloadTab(id, true);
          return false;
        }
        say(errText(e), 'err');
        return false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flushNote, patchTab, say, ask, isProd, env],
  );

  const reloadTab = useCallback(
    async (id: string, skipAsk = false) => {
      const t = tabsRef.current.find((x) => x.id === id);
      if (!t || t.kind === 'scratch') return;
      if (t.dirty && !skipAsk) {
        const v = await ask('Discard your changes?', <p>Reloading replaces the text in this tab with the saved copy.</p>, [
          { label: 'Cancel', value: 'no' },
          { label: 'Reload', value: 'yes', kind: 'danger' },
        ]);
        if (v !== 'yes') return;
      }
      try {
        const f = t.kind === 'local' ? await api.lread(t.path!) : await api.rread(t.host!, t.path!);
        const st = stateOf(id)!;
        const tr = st.update({ changes: { from: 0, to: st.doc.length, insert: f.text } });
        if (id === activeRef.current && view.current) view.current.dispatch(tr);
        else states.current.set(id, tr.state);
        patchTab(id, { dirty: false, expect: { mtime: f.mtime, size: f.size } });
        say(`Reloaded ${t.name}`);
      } catch (e) {
        say(errText(e), 'err');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ask, patchTab, say],
  );

  const saveAs = useCallback(
    async (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id);
      if (!t) return;
      if (t.kind === 'remote') {
        setPal({
          mode: 'input',
          placeholder: `Save as: path on ${t.host}`,
          initial: t.path!,
          submit: async (p) => {
            if (!p.trim()) return;
            const text = textOf(t);
            try {
              const s = await api.rwrite(t.host!, p.trim(), text, null, false);
              patchTab(id, { path: p.trim(), name: basename(p.trim()), dirty: false, expect: { mtime: s.mtime, size: s.size } });
              say(`Saved to ${t.host}:${p.trim()}`);
            } catch (e) {
              say(errText(e), 'err');
            }
          },
        });
        return;
      }
      const suggested = t.kind === 'local' ? t.path! : `${root || env?.home || ''}/${(t.name || 'note').replace(/[^\w.-]+/g, '-')}.md`;
      const p = await saveDialog({ defaultPath: suggested });
      if (!p) return;
      try {
        const text = textOf(t);
        const s = await api.lwrite(p, text, null, true);
        const wasNote = t.kind === 'scratch' ? t.noteId : undefined;
        const lang = detectLang(p, text);
        patchTab(id, { kind: 'local', path: p, name: basename(p), noteId: undefined, dirty: false, lang, expect: { mtime: s.mtime, size: s.size } });
        const ext = await langExtension(lang);
        if (id === activeRef.current && view.current) view.current.dispatch({ effects: langSlot.reconfigure(ext) });
        if (wasNote) {
          window.clearTimeout(noteTimers.current.get(id));
          await api.noteDelete(wasNote).catch(() => {});
          api.notes().then(setNotes, () => {});
          say(`Saved as ${short(p, env?.home ?? '')}. The scratch note became this file.`);
        } else say(`Saved as ${short(p, env?.home ?? '')}`);
        setLastFile(id);
      } catch (e) {
        say(errText(e), 'err');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [patchTab, say, root, env],
  );

  // ----- closing -----
  const dropTab = useCallback((id: string) => {
    const ts = tabsRef.current;
    const i = ts.findIndex((x) => x.id === id);
    const rest = ts.filter((x) => x.id !== id);
    window.clearTimeout(noteTimers.current.get(id));
    noteTimers.current.delete(id);
    states.current.delete(id);
    scrolls.current.delete(id);
    if (shown.current === id) shown.current = null;
    tabsRef.current = rest;
    setTabs(rest);
    if (activeRef.current === id) setActive(rest.length ? rest[Math.min(i, rest.length - 1)].id : null);
    if (!rest.length && view.current) view.current.setState(EditorState.create({ doc: '' }));
  }, []);

  const closeTab = useCallback(
    async (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id);
      if (!t) return;
      if (t.kind === 'scratch') await flushNote(id);
      else if (t.dirty) {
        const v = await ask(`Save ${t.name}?`, <p>Your changes are lost if you close without saving.</p>, [
          { label: 'Cancel', value: 'cancel' },
          { label: "Don't save", value: 'drop', kind: 'danger' },
          { label: 'Save', value: 'save', kind: 'primary' },
        ]);
        if (v === 'cancel') return;
        if (v === 'save' && !(await saveTab(id))) return;
      }
      dropTab(id);
    },
    [flushNote, ask, saveTab, dropTab],
  );

  // keep the active tab visible when the tab bar is too narrow for all of them
  useEffect(() => {
    if (!active) return;
    const el = document.querySelector<HTMLElement>(`.tabs [data-tab="${CSS.escape(active)}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);

  // ----- language, wrap, mode -----
  const setLang = useCallback(
    async (id: string, lang: Lang) => {
      patchTab(id, { lang });
      const ext = await langExtension(lang);
      if (id === activeRef.current && view.current) view.current.dispatch({ effects: langSlot.reconfigure(ext) });
      else {
        const st = states.current.get(id);
        if (st) states.current.set(id, st.update({ effects: langSlot.reconfigure(ext) }).state);
      }
    },
    [patchTab],
  );

  useEffect(() => {
    store('wrapLines', wrap);
    const ext = wrap ? EditorView.lineWrapping : [];
    for (const [id, st] of states.current) {
      if (id === activeRef.current && view.current) view.current.dispatch({ effects: wrapSlot.reconfigure(ext) });
      else states.current.set(id, st.update({ effects: wrapSlot.reconfigure(ext) }).state);
    }
  }, [wrap]);

  // Theme: colors are CSS variables, so applying them recolors everything at
  // once. Editors only need a reconfigure for CodeMirror's light/dark defaults.
  useEffect(() => {
    const theme = getTheme(themeId);
    applyTheme(document.documentElement, theme);
    saveThemeId(localStorage, theme.id);
    setEditorDark(theme.dark);
    const ext = editorTheme(theme.dark);
    for (const [id, st] of states.current) {
      if (id === activeRef.current && view.current) view.current.dispatch({ effects: themeSlot.reconfigure(ext) });
      else states.current.set(id, st.update({ effects: themeSlot.reconfigure(ext) }).state);
    }
    const w = getCurrentWindow();
    w.setTheme(theme.dark ? 'dark' : 'light').catch(() => {});
    w.setBackgroundColor(theme.base.win).catch(() => {});
  }, [themeId]);

  const switchMode = useCallback(
    async (m: 'File' | 'Scratch') => {
      const cur = tabsRef.current.find((t) => t.id === activeRef.current);
      if (m === 'Scratch') {
        if (cur?.kind === 'scratch') return;
        const s = [...tabsRef.current].reverse().find((t) => t.kind === 'scratch');
        if (s) setActive(s.id);
        else await newScratch();
      } else {
        if (cur && cur.kind !== 'scratch') return;
        const f = tabsRef.current.find((t) => t.id === lastFile) ?? [...tabsRef.current].reverse().find((t) => t.kind !== 'scratch');
        if (f) setActive(f.id);
        else await openFileDialog();
      }
    },
    [newScratch, openFileDialog, lastFile],
  );

  const toggleProd = useCallback(
    (alias: string) => {
      const next = { ...prodMap, [alias]: !isProd(alias) };
      setProdMap(next);
      store('production', next);
      say(next[alias] ? `${alias} is marked as production. Saves there ask first.` : `${alias} is no longer marked as production`);
    },
    [prodMap, isProd, say],
  );

  const refreshHosts = useCallback(() => {
    api.hosts().then(setHosts, (e) => say(errText(e), 'err'));
  }, [say]);

  // Don't write the session until startup has read it back, or the first empty render wipes it.
  const restored = useRef(false);
  const saveSession = useCallback((ts: Tab[]) => {
    if (!restored.current) return;
    store('session', {
      local: ts.filter((t) => t.kind === 'local' && t.path && t.expect).map((t) => t.path),
      notes: ts.filter((t) => t.kind === 'scratch').map((t) => t.noteId),
    });
  }, []);
  useEffect(() => saveSession(tabs), [tabs, saveSession]);

  // ----- startup -----
  useEffect(() => {
    (async () => {
      const e = await api.env();
      setEnv(e);
      setRoot((r) => r || e.home);
      refreshHosts();
      const noteList = await api.notes().catch(() => [] as Awaited<ReturnType<typeof api.notes>>);
      setNotes(noteList);
      const sess = load<{ local: string[]; notes: string[] }>('session', { local: [], notes: [] });
      for (const n of sess.notes) {
        const title = noteList.find((x) => x.id === n)?.title;
        await openNote(n, title && (title.length > 24 ? title.slice(0, 23) + '…' : title));
      }
      for (const p of sess.local) await openLocal(p);
      for (const a of e.args) await openLocal(a);
      // Open straight into a scratch note, unless files were passed on the command line.
      // Reuse an empty restored note so launches don't pile up blank notes.
      if (!e.args.length) {
        const blank = tabsRef.current.find((t) => t.kind === 'scratch' && states.current.get(t.id)?.doc.length === 0);
        if (blank) setActive(blank.id);
        else await newScratch();
      }
    })()
      .catch((e) => say(errText(e), 'err'))
      .finally(() => {
        restored.current = true;
        saveSession(tabsRef.current);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => store('root', root), [root]);
  useEffect(() => store('hidden', hidden), [hidden]);
  useEffect(() => store('sidebar', sidebar), [sidebar]);

  // Window title and unsaved-changes guard on close.
  const cur = tabs.find((t) => t.id === active) ?? null;
  useEffect(() => {
    const title = !cur ? 'Patchpad' : cur.kind === 'remote' ? `${cur.name} on ${cur.host} · Patchpad` : `${cur.name} · Patchpad`;
    document.title = title;
    getCurrentWindow().setTitle(title).catch(() => {});
  }, [cur?.name, cur?.host, cur?.kind]);

  useEffect(() => {
    const w = getCurrentWindow();
    const un = w.onCloseRequested(async (ev) => {
      for (const t of tabsRef.current) if (t.kind === 'scratch') await flushNote(t.id);
      const dirty = tabsRef.current.filter((t) => t.dirty && t.kind !== 'scratch');
      if (!dirty.length) return;
      ev.preventDefault();
      const v = await ask(
        `${dirty.length} unsaved ${dirty.length === 1 ? 'file' : 'files'}`,
        <p>{dirty.map((t) => (t.host ? `${t.host}:${t.path}` : t.path)).join(', ')} has changes that aren't saved.</p>,
        [
          { label: 'Cancel', value: 'cancel' },
          { label: 'Quit without saving', value: 'quit', kind: 'danger' },
        ],
      );
      if (v === 'quit') await w.destroy();
    });
    return () => {
      un.then((f) => f());
    };
  }, [ask, flushNote]);

  // ----- palette -----
  const goToLine = useCallback(() => {
    setPal({
      mode: 'input',
      placeholder: 'Go to line',
      initial: '',
      submit: (v) => {
        const vw = view.current;
        const n = parseInt(v, 10);
        if (!vw || !n) return;
        const line = vw.state.doc.line(Math.max(1, Math.min(n, vw.state.doc.lines)));
        vw.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
        vw.focus();
      },
    });
  }, []);

  const openOnServer = useCallback(
    (alias?: string) => {
      const pick = (a: string) =>
        setPal({
          mode: 'input',
          placeholder: `Path on ${a}`,
          initial: (hostStatus[a]?.home ?? '') + '/',
          submit: (p) => p.trim() && openRemote(a, p.trim()),
        });
      if (alias) return pick(alias);
      setPal({
        mode: 'list',
        placeholder: 'Open a file on which server?',
        items: hosts.map((h) => ({ label: h.alias, hint: `${h.user ? h.user + '@' : ''}${h.hostname}`, run: () => pick(h.alias) })),
      });
    },
    [hosts, hostStatus, openRemote],
  );

  const chooseTheme = useCallback(() => {
    setPal({
      mode: 'list',
      placeholder: 'Pick a theme',
      items: THEMES.map((t) => ({
        label: t.name,
        hint: (t.id === themeId ? 'current · ' : '') + (t.dark ? 'dark' : 'light'),
        run: () => {
          setThemeId(t.id);
          say(`Theme: ${t.name}`);
        },
      })),
    });
  }, [themeId, say]);

  const commands = useCallback((): PalItem[] => {
    const c = tabsRef.current.find((t) => t.id === activeRef.current);
    const items: PalItem[] = tabsRef.current.map((t) => ({
      label: `Go to ${t.name}`,
      hint: t.kind === 'remote' ? t.host : t.kind === 'scratch' ? 'scratch' : 'local',
      run: () => setActive(t.id),
    }));
    items.push(
      { label: 'Save', hint: 'Ctrl S', run: () => c && saveTab(c.id) },
      { label: 'Save as', hint: 'Ctrl Shift S', run: () => c && saveAs(c.id) },
      { label: 'Open file', hint: 'Ctrl O', run: openFileDialog },
      { label: 'Open file on server', hint: 'Ctrl Shift O', run: () => openOnServer() },
      { label: 'New scratch note', hint: 'Ctrl N', run: newScratch },
      { label: 'Close tab', hint: 'Ctrl W', run: () => c && closeTab(c.id) },
      { label: 'Subnet info at cursor', hint: 'Ctrl I', run: () => view.current && pinAtCursor(view.current).then((ok) => ok || say('No IP, subnet or MAC at the cursor')) },
      { label: 'Find and replace', hint: 'Ctrl F', run: () => view.current && openSearchPanel(view.current) },
      { label: 'Go to line', hint: 'Ctrl G', run: goToLine },
      {
        label: 'Change language',
        hint: c?.lang ?? '',
        run: () =>
          c &&
          setPal({ mode: 'list', placeholder: 'Language for this tab', items: LANGS.map((l) => ({ label: l, hint: l === c.lang ? 'current' : '', run: () => setLang(c.id, l) })) }),
      },
      { label: 'Switch mode: File / Scratch', run: () => switchMode(c?.kind === 'scratch' ? 'File' : 'Scratch') },
      { label: wrap ? 'Turn off word wrap' : 'Turn on word wrap', hint: 'Alt Z', run: () => setWrap((w) => !w) },
      { label: sidebar ? 'Hide sidebar' : 'Show sidebar', hint: 'Ctrl B', run: () => setSidebar((s) => !s) },
      { label: 'Change theme', hint: getTheme(themeId).name, run: chooseTheme },
      { label: 'Zoom in', hint: 'Ctrl +', run: () => zoomBy(1) },
      { label: 'Zoom out', hint: 'Ctrl -', run: () => zoomBy(-1) },
      { label: 'Reset zoom', hint: `Ctrl 0 · now ${zoomLabel(zoom)}`, run: () => zoomBy(0) },
      { label: 'Open folder in sidebar', run: async () => { const d = await openDialog({ directory: true, defaultPath: root }); if (typeof d === 'string') setRoot(d); } },
      { label: hidden ? 'Hide dotfiles in sidebar' : 'Show dotfiles in sidebar', run: () => setHidden((h) => !h) },
      { label: 'Reload servers from ~/.ssh/config', run: refreshHosts },
      { label: 'Where are my scratch notes?', run: () => say(`Scratch notes live in ${env?.notes_dir}`) },
    );
    if (c && c.kind !== 'scratch') items.push({ label: c.kind === 'remote' ? 'Reload from server' : 'Reload from disk', run: () => reloadTab(c.id) });
    if (c?.kind === 'remote' && c.host) {
      items.push({ label: isProd(c.host) ? `Unmark ${c.host} as production` : `Mark ${c.host} as production`, run: () => toggleProd(c.host!) });
      items.push({ label: `Open another file on ${c.host}`, run: () => openOnServer(c.host) });
    }
    if (c?.kind === 'scratch' && c.noteId)
      items.push({
        label: 'Delete this scratch note',
        run: async () => {
          const v = await ask('Delete this scratch note?', <p>It's removed from your notes folder. This can't be undone.</p>, [
            { label: 'Cancel', value: 'no' },
            { label: 'Delete', value: 'yes', kind: 'danger' },
          ]);
          if (v !== 'yes') return;
          window.clearTimeout(noteTimers.current.get(c.id));
          noteTimers.current.delete(c.id);
          await api.noteDelete(c.noteId!);
          dropTab(c.id);
          api.notes().then(setNotes, () => {});
        },
      });
    for (const h of hosts) {
      if (hostStatus[h.alias]?.state === 'connected') items.push({ label: `Disconnect ${h.alias}`, run: () => api.disconnect(h.alias).then(() => setHostStatus((s) => ({ ...s, [h.alias]: { state: 'idle' } }))) });
    }
    return items;
  }, [saveTab, saveAs, openFileDialog, openOnServer, newScratch, closeTab, goToLine, setLang, switchMode, wrap, sidebar, hidden, root, refreshHosts, env, reloadTab, isProd, toggleProd, hosts, hostStatus, ask, say, dropTab, themeId, chooseTheme, zoom, zoomBy]);

  const openPalette = useCallback(() => setPal({ mode: 'list', placeholder: 'Type a command or a tab name', items: commands() }), [commands]);

  // ----- keyboard -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modal) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const c = tabsRef.current.find((t) => t.id === activeRef.current);
      let handled = true;
      const zk = zoomKey(e);
      if (zk !== null) zoomBy(zk);
      else if (mod && !e.shiftKey && k === 'k') pal ? setPal(null) : openPalette();
      else if (mod && e.shiftKey && k === 'p') openPalette();
      else if (mod && !e.shiftKey && k === 's') c && saveTab(c.id);
      else if (mod && e.shiftKey && k === 's') c && saveAs(c.id);
      else if (mod && !e.shiftKey && k === 'o') openFileDialog();
      else if (mod && e.shiftKey && k === 'o') openOnServer(c?.kind === 'remote' ? c.host : undefined);
      else if (mod && !e.shiftKey && k === 'n') newScratch();
      else if (mod && !e.shiftKey && k === 'w') c && closeTab(c.id);
      else if (mod && !e.shiftKey && k === 'b') setSidebar((s) => !s);
      else if (mod && !e.shiftKey && k === 'g') goToLine();
      else if (mod && !e.shiftKey && k === 'i') view.current && pinAtCursor(view.current).then((ok) => ok || say('No IP, subnet or MAC at the cursor'));
      else if (e.altKey && k === 'z') setWrap((w) => !w);
      else if (mod && (k === 'tab' || k === 'pagedown' || k === 'pageup')) {
        const ts = tabsRef.current;
        if (ts.length) {
          const i = ts.findIndex((t) => t.id === activeRef.current);
          const back = k === 'pageup' || (k === 'tab' && e.shiftKey);
          setActive(ts[(i + (back ? -1 : 1) + ts.length) % ts.length].id);
        }
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [modal, pal, openPalette, saveTab, saveAs, openFileDialog, openOnServer, newScratch, closeTab, goToLine, say, zoomBy]);

  // ----- render -----
  const home = env?.home ?? '';
  const loadLocal = useCallback((d: string) => api.llist(d, hidden), [hidden]);
  const remoteLoaders = useMemo(() => {
    const m: Record<string, (d: string) => Promise<Entry[]>> = {};
    for (const h of hosts) m[h.alias] = (d: string) => api.rlist(h.alias, d);
    return m;
  }, [hosts]);

  const color = hostColor(cur?.host);
  const prod = cur?.kind === 'remote' && isProd(cur.host);

  return (
    <div className="app">
      <div className="body" style={{ gridTemplateColumns: sidebar ? '236px minmax(0,1fr)' : 'minmax(0,1fr)' }}>
        {sidebar && (
          <nav className="sb" aria-label="Files and servers">
            <div className="sh">
              <span>Local</span>
              <button className="sa" title="Open folder" onClick={async () => { const d = await openDialog({ directory: true, defaultPath: root }); if (typeof d === 'string') setRoot(d); }}>
                {short(root, home) || '~'}
              </button>
            </div>
            {root && <Tree root={root} load={loadLocal} onOpen={openLocal} activePath={cur?.kind === 'local' ? cur.path : undefined} depth={-1} reloadKey={reloadKey} />}

            <div className="sh">
              <span>Scratch</span>
              <button className="sa" title="New scratch note (Ctrl N)" onClick={newScratch}>
                + new
              </button>
            </div>
            {notes.length === 0 && <div className="fi note">No notes yet</div>}
            {notes.slice(0, 12).map((n) => (
              <button key={n.id} className={'fi' + (cur?.noteId === n.id ? ' on' : '')} onClick={() => openNote(n.id, n.title)} title={n.id}>
                <NoteIcon />
                <span className="nm">{n.title}</span>
              </button>
            ))}

            <div className="sh">
              <span>Servers</span>
              <button className="sa" title="Reload ~/.ssh/config" onClick={refreshHosts}>
                ~/.ssh/config
              </button>
            </div>
            {hosts.length === 0 && <div className="fi note">No hosts in ~/.ssh/config</div>}
            {hosts.map((h) => {
              const st = hostStatus[h.alias]?.state ?? 'idle';
              const p = isProd(h.alias);
              const label = h.proxy ? 'via proxy' : st === 'connecting' ? 'connecting' : st === 'error' ? 'offline' : p ? 'production' : st === 'connected' ? 'connected' : '';
              return (
                <div key={h.alias}>
                  <button
                    className={'fi' + (p ? ' prod' : '') + (st === 'error' || h.proxy ? ' off' : '')}
                    title={`${h.user ? h.user + '@' : ''}${h.hostname}${h.port !== 22 ? ':' + h.port : ''}${hostStatus[h.alias]?.error ? '\n' + hostStatus[h.alias]!.error : ''}\nRight-click to mark as production`}
                    onClick={async () => {
                      if (st === 'connected') setOpenHosts((o) => ({ ...o, [h.alias]: !o[h.alias] }));
                      else if (st !== 'connecting') await connect(h.alias);
                    }}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      toggleProd(h.alias);
                    }}
                  >
                    <span className="hs" style={{ background: hostColor(h.alias) }} />
                    <span className="nm">{h.alias}</span>
                    <em>{label}</em>
                  </button>
                  {st === 'connected' && openHosts[h.alias] && (
                    <>
                      <button className="fi sub" onClick={() => openOnServer(h.alias)}>
                        <span className="nm">Open path…</span>
                      </button>
                      <Tree
                        root={hostStatus[h.alias]!.home ?? '/'}
                        load={remoteLoaders[h.alias]}
                        onOpen={(p) => openRemote(h.alias, p)}
                        activePath={cur?.host === h.alias ? cur.path : undefined}
                        reloadKey={reloadKey}
                      />
                    </>
                  )}
                </div>
              );
            })}
            <p className="sbf">
              Hosts come from your SSH config. Keys stay in ssh-agent or ~/.ssh, and Patchpad stores no passwords.{' '}
              <button className="lnk" onClick={() => setReloadKey((k) => k + 1)}>
                Refresh trees
              </button>
            </p>
          </nav>
        )}

        <div className="main">
          <div className="tabs" role="tablist">
            <button
              className={'sbt' + (sidebar ? ' on' : '')}
              onClick={() => setSidebar((v) => !v)}
              title={(sidebar ? 'Hide' : 'Show') + ' sidebar (Ctrl B)'}
              aria-label={(sidebar ? 'Hide' : 'Show') + ' sidebar'}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" />
                <path d="M5.5 2.5v11" stroke="currentColor" strokeWidth="1.2" />
                {sidebar && <rect x="2.1" y="3.1" width="2.8" height="9.8" fill="currentColor" opacity=".45" />}
              </svg>
            </button>
            {tabs.map((t) => {
              const c = t.kind === 'remote' ? hostColor(t.host) : undefined;
              return (
                <div
                  key={t.id}
                  data-tab={t.id}
                  className={'tab' + (t.id === active ? ' on' : '')}
                  role="tab"
                  tabIndex={0}
                  aria-selected={t.id === active}
                  title={t.kind === 'remote' ? `${t.host}:${t.path}` : t.path ?? 'Scratch note'}
                  style={{ borderTopColor: c ?? (t.id === active ? 'var(--acc)' : 'transparent') }}
                  onClick={() => setActive(t.id)}
                  onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setActive(t.id)}
                >
                  {c && (
                    <span className="hl" style={{ color: c }}>
                      {t.host}
                    </span>
                  )}
                  {t.kind === 'scratch' && <span className="sc">scratch</span>}
                  <span className="nm">{t.name}</span>
                  <button
                    className={'x' + (t.dirty && t.kind !== 'scratch' ? ' dirty' : '')}
                    title={t.dirty && t.kind !== 'scratch' ? 'Unsaved changes. Close (Ctrl W)' : 'Close (Ctrl W)'}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(t.id);
                    }}
                  >
                    <span className="dot" />
                    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                      <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.4" />
                    </svg>
                  </button>
                </div>
              );
            })}
            <div className="tabfill" />
            <button className="pk" onClick={openPalette} title="Command palette">
              <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
                <circle cx="5.5" cy="5.5" r="4" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="m8.5 8.5 3.5 3.5" stroke="currentColor" strokeWidth="1.4" />
              </svg>
              Ctrl K
            </button>
          </div>

          <div className={'crumb' + (prod ? ' prod' : '')}>
            {!cur && <span>No file open</span>}
            {cur?.kind === 'local' && (
              <>
                <span>local</span>
                <span className="sep">/</span>
                {short(cur.path!, home)
                  .split('/')
                  .filter(Boolean)
                  .map((s, i, a) => (
                    <span key={i}>
                      {s}
                      {i < a.length - 1 && <span className="sep"> / </span>}
                    </span>
                  ))}
                {!cur.expect && <span className="w dim">New file, not on disk yet</span>}
              </>
            )}
            {cur?.kind === 'remote' && (
              <>
                <span style={{ color }}>{cur.host}</span>
                <span className="sep">:</span>
                <span>{cur.path}</span>
                {prod && <span className="w">Production host. Ctrl+S writes to the live server.</span>}
              </>
            )}
            {cur?.kind === 'scratch' && <span>Scratch note, autosaved to your notes folder. Ctrl+Shift+S turns it into a file.</span>}
          </div>

          <div className="edwrap">
            <div ref={edRef} className="ed" style={{ display: cur ? 'block' : 'none' }} />
            {!cur && (
              <div className="empty">
                <div className="mark">
                  <img src="/logo.png" width="56" height="56" alt="" />
                  <b>Patchpad</b>
                </div>
                <ul>
                  <li><span>Command palette</span><kbd>Ctrl K</kbd></li>
                  <li><span>Open file</span><kbd>Ctrl O</kbd></li>
                  <li><span>Open file on server</span><kbd>Ctrl Shift O</kbd></li>
                  <li><span>New scratch note</span><kbd>Ctrl N</kbd></li>
                  <li><span>Subnet info at cursor</span><kbd>Ctrl I</kbd></li>
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="st">
        <div
          className="host"
          style={
            cur?.kind === 'remote'
              ? { background: color, color: 'var(--on-host)' }
              : { background: 'var(--local)', color: 'var(--ink)' }
          }
        >
          {cur?.kind === 'remote' ? (
            <>
              <b>{cur.host}</b> SFTP
            </>
          ) : cur?.kind === 'scratch' ? (
            'scratch'
          ) : (
            'local'
          )}
        </div>
        <span className={'msg' + (msg?.tone === 'err' ? ' err' : '')} style={{ opacity: msg ? 1 : 0 }}>
          {msg?.text}
        </span>
        {cur && (
          <>
            <span>
              Ln {cursor.line}, Col {cursor.col}
            </span>
            <button className="stb" onClick={() => setPal({ mode: 'list', placeholder: 'Language for this tab', items: LANGS.map((l) => ({ label: l, hint: l === cur.lang ? 'current' : '', run: () => setLang(cur.id, l) })) })}>
              {cur.lang}
            </button>
            <span className="opt">UTF-8</span>
            <span className="opt">{cur.eol === '\r\n' ? 'CRLF' : 'LF'}</span>
          </>
        )}
        {zoom !== DEFAULT_ZOOM && (
          <button className="stb" onClick={() => zoomBy(0)} title="Reset zoom (Ctrl 0)">
            {zoomLabel(zoom)}
          </button>
        )}
        <div className="seg" role="group" aria-label="Tab mode">
          <button className={cur && cur.kind !== 'scratch' ? 'on' : ''} onClick={() => switchMode('File')}>
            File
          </button>
          <button className={cur?.kind === 'scratch' ? 'on' : ''} onClick={() => switchMode('Scratch')}>
            Scratch
          </button>
        </div>
      </div>

      {pal && <PaletteView pal={pal} close={() => { setPal(null); view.current?.focus(); }} />}
      {modal && (
        <div className="ovl" onKeyDown={(e) => e.key === 'Escape' && (modal.resolve(modal.buttons[0].value), setModal(null))}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={modal.title}>
            <h2>{modal.title}</h2>
            <div className="mb">{modal.body}</div>
            <div className="mbtns">
              {modal.buttons.map((b, i) => (
                <button
                  key={b.value}
                  autoFocus={i === modal.buttons.length - 1 && b.kind !== 'danger'}
                  className={b.kind ?? ''}
                  onClick={() => {
                    modal.resolve(b.value);
                    setModal(null);
                    requestAnimationFrame(() => view.current?.focus());
                  }}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PaletteView({ pal, close }: { pal: Palette; close: () => void }) {
  const [q, setQ] = useState(pal.mode === 'input' ? pal.initial : '');
  const [sel, setSel] = useState(0);
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setQ(pal.mode === 'input' ? pal.initial : '');
    setSel(0);
    inp.current?.focus();
  }, [pal]);
  const items = pal.mode === 'list' ? pal.items.filter((i) => (i.label + ' ' + (i.hint ?? '')).toLowerCase().includes(q.toLowerCase())) : [];
  const run = (i: number) => {
    if (pal.mode === 'input') {
      close();
      pal.submit(q);
      return;
    }
    const it = items[i];
    close();
    it?.run();
  };
  return (
    <div className="pal" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="pb" role="dialog" aria-label="Command palette">
        <input
          ref={inp}
          value={q}
          placeholder={pal.placeholder}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'Enter') {
              e.preventDefault();
              run(sel);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => (s + 1) % Math.max(1, items.length));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => (s - 1 + items.length) % Math.max(1, items.length));
            } else return;
            e.stopPropagation();
          }}
        />
        {pal.mode === 'list' && (
          <ul>
            {items.length ? (
              items.map((it, i) => (
                <li key={it.label + i} className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)} onClick={() => run(i)}>
                  {it.label}
                  <span>{it.hint}</span>
                </li>
              ))
            ) : (
              <li className="none">No matching command</li>
            )}
          </ul>
        )}
        {pal.mode === 'input' && <p className="ph">Enter to confirm, Esc to cancel</p>}
      </div>
    </div>
  );
}
