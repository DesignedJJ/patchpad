import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

// Colors match the approved mockup: near-black ground, cool grey ink,
// one blue accent.
export const C = {
  win: '#101317',
  line: '#1d2229',
  ink: '#d5dae0',
  dim: '#7d8691',
  faint: '#454d57',
  acc: '#4d8dff',
  comment: '#5d6772',
  string: '#a7d18c',
  keyword: '#c3a6ff',
  number: '#e7c36e',
  variable: '#f28b82',
  func: '#7fc8f8',
};

export const editorTheme = EditorView.theme(
  {
    '&': { color: C.ink, backgroundColor: C.win, height: '100%' },
    '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: '13.5px', lineHeight: '21px' },
    '.cm-content': { caretColor: C.acc, padding: '8px 0 40px' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: C.acc, borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: '#23324a !important',
    },
    '.cm-activeLine': { backgroundColor: '#141a22' },
    '.cm-gutters': { backgroundColor: C.win, color: C.faint, border: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 18px 0 12px', minWidth: '40px' },
    '.cm-activeLineGutter': { backgroundColor: '#141a22', color: C.ink },
    '.cm-foldPlaceholder': { backgroundColor: 'transparent', border: `1px solid ${C.line}`, color: C.dim },
    '.cm-matchingBracket, .cm-nonmatchingBracket': { backgroundColor: '#1f2a3a', outline: `1px solid #2f4466` },
    '.cm-selectionMatch': { backgroundColor: '#1c2533' },
    '.cm-searchMatch': { backgroundColor: '#3a3220', outline: '1px solid #6b5a2a' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#1b2a44', outline: `1px solid ${C.acc}` },
    '.cm-tooltip': { backgroundColor: '#171b21', border: '1px solid #2b323b', borderRadius: '3px', color: C.ink },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#1b2638', color: C.ink },
    '.cm-panels': { backgroundColor: '#0d1014', color: C.ink },
    '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${C.line}` },
    '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${C.line}` },
    '.cm-panel.cm-search': { padding: '6px 12px', fontFamily: 'var(--mono)', fontSize: '12px' },
    '.cm-panel.cm-search input, .cm-panel.cm-search button': {
      fontFamily: 'var(--mono)',
      fontSize: '12px',
      borderRadius: '2px',
    },
    '.cm-textfield': { backgroundColor: '#14181d', border: `1px solid ${C.line}`, color: C.ink },
    '.cm-button': { backgroundImage: 'none', backgroundColor: '#14181d', border: `1px solid ${C.line}`, color: C.ink },
    '.cm-panel.cm-search label': { color: C.dim },
  },
  { dark: true },
);

export const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: C.comment, fontStyle: 'italic' },
    { tag: [t.string, t.special(t.string), t.regexp, t.character, t.attributeValue], color: C.string },
    { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier, t.self], color: C.keyword },
    { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: C.number },
    { tag: [t.variableName, t.special(t.variableName), t.propertyName, t.attributeName, t.labelName], color: C.variable },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: C.func },
    { tag: [t.typeName, t.className, t.namespace, t.tagName], color: C.func },
    { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: C.ink },
    { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: C.dim },
    { tag: t.heading, color: C.ink, fontWeight: '700' },
    { tag: t.strong, color: C.ink, fontWeight: '700' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: [t.link, t.url], color: C.acc },
    { tag: t.monospace, color: C.string },
    { tag: t.list, color: C.acc },
    { tag: t.meta, color: C.dim },
    { tag: t.invalid, color: '#ff5b4f' },
  ]),
);
