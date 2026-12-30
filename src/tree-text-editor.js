import {editableText, quoteMarkers} from './engine.js';

/** @typedef {import('./engine.js').MarkdownNode} MarkdownNode */
/** @typedef {import('./engine.js').ParsedDocument} ParsedDocument */
/** @typedef {import('@codemirror/state').ChangeDesc} ChangeDesc */
/** @typedef {{start: number, end: number}} Range */
/** @typedef {{sure: Range, wide: Range}} Place Where a text is now: `sure`, what is left of it; `wide`, that and what was added right beside it. */
/** @typedef {{doc: ParsedDocument, node: MarkdownNode, base: string, changes?: ChangeDesc, place?: Place | null}} Origin
 *  The text an edit started from: `base`, of `node` in `doc`; all the editor has changed since, and where that left the text (null: gone for good). */
/** @typedef {{origin: Origin, typedFrom: string, value: string, key: string, passing: boolean}} KeptText What was typed into an edit that closed without saving it.
 *  `typedFrom`: the text it was typed over, which `origin.base` no longer is once the text changed elsewhere. `passing`: after Escape, which gives it up unless the user goes back at once. */

const textOf = node => editableText(node)?.raw;
/** @param {MarkdownNode} node @returns {Range | null} */
const rangeOf = node => node.type === 'block' ? {start: node.titleStart, end: node.titleEnd} : /** @type {any} */ (editableText(node));
const placeOf = node => {
  const {start, end} = rangeOf(node);
  return {sure: {start, end}, wide: {start, end}};
};

/**
 * Where one change of the editor leaves a text, or null when it is not certain to be the same text afterwards: deleted
 * (the same words elsewhere, or put back, are another text), or replaced together with something beside it.
 * @param {Place} place @param {ChangeDesc} changes @returns {Place | null}
 */
function placeAfter({sure, wide}, changes) {
  let replaced = null, gone = false;
  // Changes that touch count as one: a replacement from another window is a deletion and an insertion.
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (Math.max(fromA, sure.start) >= Math.min(toA, sure.end)) return;
    if (fromA < wide.start || toA > wide.end) gone = true;
    else if (fromA <= sure.start && toA >= sure.end) {
      if (toB > fromB) replaced = {start: fromB, end: toB};
      else gone = true;
    }
  });
  if (gone) return null;
  return {
    sure: replaced ?? {start: changes.mapPos(sure.start, 1), end: changes.mapPos(sure.end, -1)},
    wide: {start: changes.mapPos(wide.start, -1), end: changes.mapPos(wide.end, 1)}
  };
}

/** Notes a change of the document an edit is in, as the editor made it. @param {Origin} origin @param {ChangeDesc} changes */
export function trackText(origin, changes) {
  const {changes: since} = origin, {desc} = /** @type {any} */ (changes);
  // After a change that went unseen nothing is certain any more.
  if ((since ? since.newLength : origin.doc.text.length) !== desc.length) origin.place = null;
  else {
    origin.changes = since ? since.composeDesc(desc) : desc;
    if (origin.place !== null) origin.place = placeAfter(origin.place ?? placeOf(origin.node), desc);
  }
}

/** Whether `changes` are all there is between two texts. @param {ChangeDesc | undefined} changes */
function isAll(changes, before, after) {
  if (!changes) return before === after;
  if (changes.length !== before.length || changes.newLength !== after.length) return false;
  let kept = true;
  changes.iterGaps((fromA, fromB, length) => {
    kept &&= before.slice(fromA, fromA + length) === after.slice(fromB, fromB + length);
  });
  return kept;
}

/**
 * The node of an edit in a newer text of the same document, and its text there, which can have been changed elsewhere.
 * Told only by the changes the editor made since (`trackText`), never by what a text reads: typing must not end up in
 * another text. Wherever that does not make it certain, null.
 * @param {Origin} origin @param {ParsedDocument} doc @returns {{node: MarkdownNode, raw: string} | null}
 */
export function findText({doc: from, node, base, changes, place}, doc) {
  if (place === null) return null;
  if (from === doc) return {node, raw: base};
  if (!doc.hasBlocks || doc.editBlock || !isAll(changes, from.text, doc.text)) return null;
  const {sure, wide} = place ?? placeOf(node), left = doc.text.slice(sure.start, sure.end);
  if (!left.trim()) return null;
  const start = sure.start + left.length - left.trimStart().length, end = sure.start + left.trimEnd().length;
  // One text of its own that holds all that is left, and nothing that was not part of it or added to it.
  const found = doc.nodes.filter(entry => {
    const range = textOf(entry) === undefined ? null : rangeOf(entry);
    return range && range.start >= wide.start && range.end <= wide.end && range.start <= start && range.end >= end;
  });
  return found.length === 1 && found[0].type === node.type ? {node: found[0], raw: textOf(found[0])} : null;
}

/**
 * The field that edits the text of a node as Markdown (docs/SPEC.md#本文の編集). It lies over the tree at the place of the
 * node, in the size of the screen at any zoom, so a redraw of the tree for a change made elsewhere never touches what
 * is being typed. Typed text is never dropped: where it cannot be saved the field stays open and says why, and where it has to
 * close, a notice keeps the text until it is taken up again, copied or discarded.
 * @param {HTMLElement} viewport
 * @param {{t: (key: string) => string, signal: AbortSignal, topInset: () => number,
 *  anchorOf: (node: MarkdownNode) => Element | null | undefined, getDocument: () => ParsedDocument | null, documentKey: () => string,
 *  refresh: () => void, save: (node: MarkdownNode, text: string, close: () => boolean) => boolean | Promise<boolean>,
 *  onOpen: (node: MarkdownNode) => boolean, onClose: (input: HTMLTextAreaElement) => boolean, explain: (error: unknown) => string,
 *  toast: (message: string) => void, keptText?: KeptText[], onUnsaved?: (unsaved: boolean) => void}} host
 *  `save` throws when the text cannot be written; otherwise it calls `close`, which tells whether the editor gets the focus.
 *  `onUnsaved`: told when there starts or stops being typed text that would be lost with the page. `keptText`: where typed text is kept, for a tree that is built again.
 */
export function createTextEditor(viewport, {t, signal, topInset, anchorOf, getDocument, documentKey, refresh, save, onOpen, onClose, explain, toast, keptText: kept = [], onUnsaved = () => {}}) {
  const make = (tag, className, parent) => {
    const element = document.createElement(tag);
    element.className = className;
    parent?.append(element);
    return element;
  };
  const button = (parent, key, action) => {
    const element = make('button', 'text-action', parent);
    element.type = 'button';
    element.textContent = t(key);
    element.addEventListener('click', action);
    return element;
  };
  /** @type {{origin: Origin, typedFrom: string, key: string, latest: string | null, lost: boolean, panel: HTMLElement, input: HTMLTextAreaElement, note: HTMLElement, at?: {left: number, top: number, width: number}, saving?: boolean} | null} */
  let edit = null;
  const notice = make('div', 'kept-text', viewport);
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  let passingTimer = 0;
  signal.addEventListener('abort', () => clearTimeout(passingTimer));

  // Nothing on the field or the notice pans the tree, selects a node or runs a shortcut of the app.
  const contain = element => {
    for (const name of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'keydown', 'contextmenu']) {
      element.addEventListener(name, event => event.stopPropagation());
    }
  };
  contain(notice);

  const unsaved = () => Boolean(edit && edit.input.value !== edit.origin.base && edit.input.value !== edit.typedFrom) || kept.some(text => !text.passing);
  let told = false;
  function tellUnsaved() {
    if (told !== unsaved()) onUnsaved(told = !told);
  }

  /** @param {MarkdownNode} node @param {{value?: string, from?: Origin, typedFrom?: string}} [typed] */
  function open(node, {value, from, typedFrom} = {}) {
    const doc = getDocument();
    if (edit || !doc || !onOpen(node)) return false;
    dropPassing();
    const panel = make('div', 'text-editor', viewport), input = make('textarea', 'text-editor-input', panel), note = make('div', 'text-editor-note', panel);
    panel.setAttribute('role', 'group');
    panel.dataset.kind = editableText(node).kind;
    input.setAttribute('aria-label', t('nodeText'));
    input.autocomplete = 'off';
    input.spellcheck = editableText(node).kind === 'paragraph';
    input.rows = 1;
    note.setAttribute('role', 'alert');
    note.hidden = true;
    contain(panel);
    const base = textOf(node);
    input.value = value ?? base;
    edit = {origin: {doc, node, base}, typedFrom: typedFrom ?? base, key: documentKey(), latest: null, lost: false, panel, input, note};
    input.addEventListener('input', () => {
      tellUnsaved();
      if (edit?.latest === null && !edit.lost) showNote();
      place();
    });
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void commit();
      } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey) continueQuote(event);
    });
    panel.addEventListener('focusout', event => {
      if (!panel.contains(/** @type {Node | null} */ (event.relatedTarget))) void commit();
    });
    place();
    input.focus({preventScroll: true});
    // Before the closing fence of code, a formula or a comment, so typing goes on where its text ends.
    const closing = /\n[ \t]*(?:`{3,}|~{3,}|\$\$|%%)[ \t]*$/.exec(input.value);
    const caret = closing && closing.index > input.value.indexOf('\n') ? closing.index : input.value.length;
    input.setSelectionRange(caret, caret);
    if (from) {
      edit.origin = from;
      follow();
    }
    return true;
  }

  // A new line in a quote goes on with its markers.
  function continueQuote(event) {
    const {input, panel} = edit, {value, selectionStart, selectionEnd} = input;
    // Elsewhere a `>` is text.
    const markers = panel.dataset.kind === 'quote' && quoteMarkers(value.slice(0, selectionStart));
    if (!markers) return;
    event.preventDefault();
    const text = `\n${markers}`;
    // Typed as by the user, so the field's own undo has it.
    if (!input.ownerDocument.execCommand('insertText', false, text)) {
      input.setRangeText(text, selectionStart, selectionEnd, 'end');
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }
  }

  function place() {
    if (!edit) return;
    const {panel, input, note, origin, lost} = edit;
    const bounds = viewport.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const anchor = lost ? null : anchorOf(origin.node)?.getBoundingClientRect();
    // Where the node is, or was last seen.
    if (anchor) edit.at = {left: anchor.left - bounds.left, top: anchor.top - bounds.top, width: anchor.width};
    const at = edit.at ?? {left: 0, top: 0, width: 0}, margin = 8;
    // The software keyboard covers the page without changing the size of everything in it.
    const screen = window.visualViewport;
    const bottom = Math.max(Math.min(bounds.height, screen ? screen.offsetTop + screen.height - bounds.top : Infinity) - margin, 2 * margin);
    // Below the tree's own controls, where there is room for that.
    const top = bottom - topInset() - margin >= 160 ? topInset() + margin : Math.max(margin, (screen?.offsetTop ?? 0) - bounds.top + margin);
    const width = Math.min(Math.max(360, at.width), bounds.width - 2 * margin);
    panel.style.width = `${width}px`;
    const room = bottom - top - (panel.offsetHeight - panel.clientHeight), line = 32, scroll = input.scrollTop;
    // The message scrolls before its buttons or the field are pushed out of sight.
    note.style.maxHeight = `${Math.max(line, room - line)}px`;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, Math.max(line, room - note.offsetHeight))}px`;
    input.scrollTop = scroll;
    const left = Math.max(margin, Math.min(at.left, bounds.width - width - margin));
    const y = Math.max(top, Math.min(at.top, bottom - panel.offsetHeight));
    panel.style.transform = `translate(${left}px,${y}px)`;
  }

  /** @param {string} [message] @param {[string, () => void][]} [actions] @param {string} [shown] */
  function showNote(message, actions = [], shown) {
    const {note, input} = edit;
    if (!message && note.hidden) return;
    note.hidden = !message;
    note.replaceChildren();
    input.toggleAttribute('aria-invalid', Boolean(message));
    if (message) {
      const about = make('div', 'text-editor-message', note);
      make('p', '', about).textContent = message;
      if (shown !== undefined) make('pre', 'text-editor-latest', about).textContent = shown;
      const row = make('div', 'text-actions', note);
      for (const [key, action] of actions) button(row, key, action);
    }
    place();
  }

  const copy = async value => {
    try {
      await navigator.clipboard.writeText(value);
      toast(t('textCopied'));
    } catch {
      toast(t('copyFailed'));
    }
  };

  // Reads the edit again in the current text of the document. Text changed elsewhere never goes unnoticed: what was typed
  // replaces it only when the user says so.
  function follow() {
    if (!edit) {
      showKept();
      return;
    }
    tellUnsaved();
    const doc = getDocument();
    if (!doc || edit.key !== documentKey()) return;
    const {origin, input} = edit, found = findText(origin, doc);
    const wasLost = edit.lost;
    edit.lost = !found;
    if (!found) {
      edit.latest = null;
      showNote(t('editedTextGone'), [['copyText', () => void copy(input.value)], ['discardText', () => close()]]);
      return;
    }
    const {node, raw} = found;
    if (origin.doc !== doc) edit.origin = {doc, node, base: raw};
    if (raw !== edit.typedFrom && raw !== input.value) {
      if (input.value !== edit.typedFrom) {
        if (edit.latest !== raw) {
          edit.latest = raw;
          showConflict();
        }
        place();
        return;
      }
      input.value = raw;
    }
    if (wasLost || edit.latest !== null) showNote();
    edit.latest = null;
    edit.typedFrom = raw;
    place();
  }

  function showConflict() {
    showNote(t('editedTextChanged'), [
      ['useTypedText', () => {
        edit.typedFrom = edit.latest;
        edit.latest = null;
        showNote();
        void commit();
      }],
      ['useLatestText', () => close(true)],
      ['copyText', () => void copy(edit.input.value)]
    ], edit.latest);
  }

  /** Saves what was typed, or leaves the field open and says why it cannot. */
  async function commit() {
    if (!edit || edit.saving || edit.lost) return;
    // The tree can be a moment behind a change made elsewhere.
    refresh();
    if (!edit || edit.lost || edit.latest !== null) return;
    const {origin, typedFrom, input, key} = edit, value = input.value;
    if (value === origin.base) {
      close();
      return;
    }
    edit.saving = true;
    try {
      const saved = save(origin.node, value, () => close(false));
      if (edit) {
        edit.saving = false;
        close();
      } else if (!await saved) {
        // Closed to be written, which another change of the document then prevented.
        kept.push({origin, typedFrom, value, key, passing: false});
        showKept();
      }
    } catch (error) {
      if (!edit) {
        kept.push({origin, typedFrom, value, key, passing: false});
        showKept();
        toast(explain(error));
        return;
      }
      edit.saving = false;
      showNote(explain(error), [['discardText', () => close(true)]]);
    }
  }

  /** Closes the field. `keep` offers what was typed again. @param {boolean} [keep] @param {boolean} [passing] */
  function close(keep = false, passing = true) {
    if (!edit) return true;
    const {origin, typedFrom, input, panel, key} = edit, value = input.value;
    edit = null;
    const focusEditor = onClose(input);
    panel.remove();
    if (keep && value !== origin.base && value !== typedFrom) {
      kept.push({origin, typedFrom, value, key, passing});
      if (passing) passingTimer = window.setTimeout(dropPassing, 10_000);
    }
    showKept();
    return focusEditor;
  }

  function dropPassing() {
    clearTimeout(passingTimer);
    const at = kept.findIndex(text => text.passing);
    if (at >= 0) kept.splice(at, 1);
    showKept();
  }

  // The latest text of this document, or else of another one.
  function showKept() {
    tellUnsaved();
    const key = documentKey(), text = kept.findLast(entry => entry.key === key) ?? kept.at(-1);
    notice.hidden = !text || Boolean(edit);
    notice.replaceChildren();
    if (notice.hidden) return;
    const drop = () => {
      kept.splice(kept.indexOf(text), 1);
      showKept();
    };
    const doc = getDocument(), found = text.key === key && doc ? findText(text.origin, doc) : null;
    make('span', '', notice).textContent = t(text.key !== key ? 'textKeptElsewhere' : text.passing ? 'textEditCanceled' : 'textKept');
    const row = make('div', 'text-actions', notice);
    if (found) button(row, 'resumeText', () => {
      const at = kept.indexOf(text);
      kept.splice(at, 1);
      if (!open(found.node, {value: text.value, from: text.origin, typedFrom: text.typedFrom})) kept.splice(at, 0, text);
      showKept();
    });
    button(row, 'copyText', () => void copy(text.value));
    button(row, 'discardText', drop);
  }

  return {
    get active() { return edit !== null; },
    get unsaved() { return unsaved(); },
    open, place, follow,
    /** A change of the document shown, as the editor made it. @param {ChangeDesc} changes */
    track(changes) {
      const key = documentKey();
      for (const entry of [edit, ...kept]) if (entry?.key === key) trackText(entry.origin, changes);
    },
    /** Closes the field for another document or view, and keeps what was typed. */
    leave() { if (edit) close(true, false); }
  };
}
