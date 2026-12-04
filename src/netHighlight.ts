// CodeMirror extension: color IPs, subnets and MACs and explain them on hover.

import { Decoration, type DecorationSet, EditorView, hoverTooltip, showTooltip, type Tooltip, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, StateEffect, StateField, type EditorState } from '@codemirror/state';
import { describe, loadOui, scanLine, type NetInfo } from './net';

/** Supplies CIDRs from every open tab, so a tooltip can say which subnet an address is in. */
let subnetSource: () => { cidr: string; where: string }[] = () => [];
export function setSubnetSource(f: typeof subnetSource) {
  subnetSource = f;
}

const marks = {
  priv: Decoration.mark({ class: 'nt nt-priv' }),
  pub: Decoration.mark({ class: 'nt nt-pub' }),
  loc: Decoration.mark({ class: 'nt nt-loc' }),
  mac: Decoration.mark({ class: 'nt nt-mac' }),
};

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (line.length < 4000) for (const tk of scanLine(line.text, line.from)) b.add(tk.from, tk.to, marks[tk.cls]);
      pos = line.to + 1;
    }
  }
  return b.finish();
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

/** The network token under `pos`, if any. */
export function tokenAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  return scanLine(line.text, line.from).find((t) => pos >= t.from && pos <= t.to) ?? null;
}

function render(info: NetInfo): HTMLElement {
  const dom = document.createElement('div');
  dom.className = 'net-tip';
  const head = document.createElement('div');
  head.className = 'th';
  const b = document.createElement('b');
  b.className = 'tc tc-' + info.cls;
  b.textContent = info.token;
  const s = document.createElement('span');
  s.textContent = info.kind;
  head.append(b, s);
  const dl = document.createElement('dl');
  for (const [k, v] of info.rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dd.title = v;
    dl.append(dt, dd);
  }
  dom.append(head, dl);
  return dom;
}

async function tooltipFor(state: EditorState, pos: number): Promise<Tooltip | null> {
  const tk = tokenAt(state, pos);
  if (!tk) return null;
  if (tk.cls === 'mac') await loadOui();
  const info = describe(tk.text, subnetSource());
  if (!info) return null;
  return { pos: tk.from, end: tk.to, above: false, create: () => ({ dom: render(info) }) };
}

const hover = hoverTooltip((view, pos) => tooltipFor(view.state, pos), { hoverTime: 250 });

// "Subnet info at cursor" pins a tooltip until the cursor moves or you type.
const pinEffect = StateEffect.define<Tooltip | null>();
const pinned = StateField.define<Tooltip | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(pinEffect)) return e.value;
    if (tr.docChanged || tr.selection) return null;
    return v;
  },
  provide: (f) => showTooltip.from(f),
});

/** Show the network tooltip for the token at the cursor. Returns false if there is none. */
export async function pinAtCursor(view: EditorView): Promise<boolean> {
  const tip = await tooltipFor(view.state, view.state.selection.main.head);
  view.dispatch({ effects: pinEffect.of(tip) });
  return !!tip;
}

export function networkHighlighting() {
  return [plugin, hover, pinned];
}
