import { describe as d, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { hasSelection, selectionMarker } from './editorSetup';

const doc = 'line one\nline two\nline three';
const classes = (s: EditorState) =>
  s.facet(EditorView.editorAttributes).map((a) => (typeof a === 'function' ? '' : a.class ?? '')).join(' ');

d('selection marker (active line must not hide a selection)', () => {
  it('is off with a plain cursor, so the active line keeps its highlight', () => {
    const s = EditorState.create({ doc, extensions: [selectionMarker] });
    expect(hasSelection(s)).toBe(false);
    expect(classes(s)).not.toContain('pp-has-selection');
  });

  it('is on after select-all, whichever end the cursor is on', () => {
    for (const sel of [EditorSelection.single(0, doc.length), EditorSelection.single(doc.length, 0)]) {
      const s = EditorState.create({ doc, selection: sel, extensions: [selectionMarker] });
      expect(classes(s)).toContain('pp-has-selection');
    }
  });

  it('turns back off when the selection collapses', () => {
    const s = EditorState.create({ doc, selection: EditorSelection.single(0, doc.length), extensions: [selectionMarker] });
    const t = s.update({ selection: EditorSelection.cursor(3) }).state;
    expect(classes(t)).not.toContain('pp-has-selection');
  });

  it('is on when any one of several cursors has a selection', () => {
    const sel = EditorSelection.create([EditorSelection.cursor(1), EditorSelection.range(10, 14)]);
    const s = EditorState.create({ doc, selection: sel, extensions: [EditorState.allowMultipleSelections.of(true), selectionMarker] });
    expect(classes(s)).toContain('pp-has-selection');
  });
});
