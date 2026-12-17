import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

// Every color here is a CSS variable from src/themes.ts, so switching themes
// recolors open editors without rebuilding them. Only light vs dark needs a
// reconfigure (see themeSlot in editorSetup.ts), because CodeMirror picks some
// of its own defaults from it.
const v = (name: string) => `var(--${name})`;
export const C = {
  win: v('win'),
  line: v('line'),
  ink: v('ink'),
  dim: v('dim'),
  faint: v('faint'),
  acc: v('acc'),
  prod: v('prod'),
  comment: v('syn-comment'),
  string: v('syn-string'),
  keyword: v('syn-keyword'),
  number: v('syn-number'),
  variable: v('syn-variable'),
  func: v('syn-func'),
};

const styles = {
  '&': { color: C.ink, backgroundColor: C.win, height: '100%' },
  '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: '13.5px', lineHeight: '21px' },
  '.cm-content': { caretColor: C.acc, padding: '8px 0 40px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: C.acc, borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: `${v('ed-sel')} !important`,
  },
  '.cm-activeLine': { backgroundColor: v('ed-active') },
  // See selectionMarker in editorSetup.ts: let the selection show on the cursor line.
  '&.pp-has-selection .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-gutters': { backgroundColor: C.win, color: C.faint, border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 18px 0 12px', minWidth: '40px' },
  '.cm-activeLineGutter': { backgroundColor: v('ed-active'), color: C.ink },
  '.cm-foldPlaceholder': { backgroundColor: 'transparent', border: `1px solid ${C.line}`, color: C.dim },
  '.cm-matchingBracket, .cm-nonmatchingBracket': { backgroundColor: v('bracket'), outline: `1px solid ${v('bracket-line')}` },
  '.cm-selectionMatch': { backgroundColor: v('match') },
  '.cm-searchMatch': { backgroundColor: v('find'), outline: `1px solid ${v('find-line')}` },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: v('find-sel'), outline: `1px solid ${C.acc}` },
  '.cm-tooltip': { backgroundColor: v('tip'), border: `1px solid ${v('border')}`, borderRadius: '3px', color: C.ink },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: v('pal-sel'), color: C.ink },
  '.cm-panels': { backgroundColor: v('sunk'), color: C.ink },
  '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${C.line}` },
  '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${C.line}` },
  '.cm-panel.cm-search': { padding: '6px 12px', fontFamily: 'var(--mono)', fontSize: '12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': {
    fontFamily: 'var(--mono)',
    fontSize: '12px',
    borderRadius: '2px',
  },
  '.cm-textfield': { backgroundColor: v('panel'), border: `1px solid ${C.line}`, color: C.ink },
  '.cm-button': { backgroundImage: 'none', backgroundColor: v('panel'), border: `1px solid ${C.line}`, color: C.ink },
  '.cm-panel.cm-search label': { color: C.dim },
};

const darkTheme = EditorView.theme(styles, { dark: true });
const lightTheme = EditorView.theme(styles, { dark: false });
/** The editor chrome for a light or dark theme. Colors come from CSS variables either way. */
export const editorTheme = (dark: boolean) => (dark ? darkTheme : lightTheme);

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
    { tag: t.invalid, color: C.prod },
  ]),
);
