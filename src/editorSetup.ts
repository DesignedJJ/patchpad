import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { editorTheme, highlight } from './theme';
import { networkHighlighting } from './netHighlight';

export const langSlot = new Compartment();
export const wrapSlot = new Compartment();
export const themeSlot = new Compartment();

let dark = true;
/** Light or dark editor chrome for editors created from now on. */
export function setEditorDark(d: boolean) {
  dark = d;
}

// The active-line background is opaque and sits above CodeMirror's selection
// layer, so on the cursor line it hid the selection (select-all showed one line
// unhighlighted). While any text is selected, tag the editor so the theme can
// drop the active-line background; with a plain cursor it stays as before.
export function hasSelection(state: EditorState): boolean {
  return state.selection.ranges.some((r) => !r.empty);
}
const noAttrs: Record<string, string> = {};
export const selectionMarker = EditorView.editorAttributes.compute(['selection'], (state) =>
  hasSelection(state) ? { class: 'pp-has-selection' } : noAttrs,
);

export function makeState(doc: string, lang: Extension, wrap: boolean, onUpdate: Extension): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter({ markerDOM: (open) => {
        const s = document.createElement('span');
        s.className = 'fold';
        s.textContent = open ? '⌄' : '›';
        return s;
      } }),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      selectionMarker,
      highlightSelectionMatches(),
      search({ top: true }),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
      themeSlot.of(editorTheme(dark)),
      highlight,
      networkHighlighting(),
      langSlot.of(lang),
      wrapSlot.of(wrap ? EditorView.lineWrapping : []),
      onUpdate,
    ],
  });
}
