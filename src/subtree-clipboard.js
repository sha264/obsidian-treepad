import {EditError, formatSubtree} from './engine.js';
import {translate} from './messages.js';

const subtreeStorageKey = 'treepad.subtreeClipboard';
const cutBackupKey = 'treepad.cutBackup';
const headingCutKey = 'treepad.headingCut';
let cachedPaste = {text: ''};
let storageFailed = false;
let copyRevision = 0;
let cutPending = false;

function saveSubtreeText(text, wholeDocument) {
  cachedPaste = wholeDocument ? {text, wholeDocument: true} : {text};
  try {
    localStorage.removeItem(headingCutKey);
    localStorage.setItem(subtreeStorageKey, text);
    if (wholeDocument) localStorage.setItem(headingCutKey, JSON.stringify({text, wholeDocument}));
    storageFailed = false;
  } catch {
    storageFailed = true;
    // Avoid restoring an older copy after a failed save.
    try { localStorage.removeItem(subtreeStorageKey); } catch {}
  }
  return !storageFailed;
}

function appendLists(parent, nodes, renderLabel) {
  let list;
  for (const node of nodes) {
    const numbered = node.type === 'item' && /^\d+[.)]$/.test(node.marker);
    const tag = numbered ? 'OL' : 'UL';
    const number = numbered ? Number.parseInt(node.marker, 10) : null;
    if (list?.tagName !== tag) {
      list = document.createElement(tag);
      if (numbered) list.start = number;
      parent.append(list);
    }
    const item = document.createElement('li');
    if (numbered) item.value = number;
    item.append(renderLabel(node.raw));
    appendLists(item, node.children, renderLabel);
    list.append(item);
  }
}

export async function copySubtree(node, renderLabel, text = formatSubtree(node)) {
  copyRevision++;
  const persisted = saveSubtreeText(text, node?.type === 'virtual');
  const exported = await writeSubtreeClipboard(node, renderLabel, text);
  return {persisted, exported};
}

export async function cutSubtreeToClipboard(node, renderLabel, text, original, commit, preserveHeading = false) {
  if (cutPending) return null;
  cutPending = true;
  const revision = copyRevision;
  const wholeDocument = node?.type === 'virtual';
  const heading = preserveHeading && node?.type === 'heading';
  const entry = wholeDocument ? {text, wholeDocument} : heading ? {text, heading: original} : {text};
  const metadata = wholeDocument ? {text, wholeDocument} : heading ? {text, original} : null;
  const staged = [];
  let previousPaste = cachedPaste;

  function restore() {
    for (const {key, before, after} of staged.toReversed()) {
      if (revision !== copyRevision && key !== cutBackupKey) continue;
      try {
        if (localStorage.getItem(key) === after) writeStorage(key, before);
      } catch {
        if (revision === copyRevision) {
          cachedPaste = previousPaste;
          storageFailed = true;
        }
      }
    }
  }

  try {
    try {
      const changes = [
        [subtreeStorageKey, text],
        [headingCutKey, metadata && JSON.stringify(metadata)],
        [cutBackupKey, original]
      ].map(([key, after]) => ({key, before: localStorage.getItem(key), after}));
      if (!storageFailed) previousPaste = storedPaste(changes[0].before, changes[1].before);
      for (const change of changes) {
        if (change.before === change.after) continue;
        writeStorage(change.key, change.after);
        staged.push(change);
      }
    } catch {
      throw new EditError('cutBackupFailed');
    }
    if (!await commit()) {
      restore();
      return null;
    }
  } catch (error) {
    restore();
    throw error;
  } finally {
    cutPending = false;
  }
  if (revision !== copyRevision) return null;
  cachedPaste = entry;
  storageFailed = false;
  return {persisted: true, exported: await writeSubtreeClipboard(node, renderLabel, text)};
}

function writeStorage(key, value) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
}

async function writeSubtreeClipboard(node, renderLabel, text) {
  const clipboard = navigator.clipboard;
  if (!clipboard) return false;
  if (clipboard.write && typeof ClipboardItem === 'function') {
    try {
      const container = document.createElement('div');
      if (node?.type === 'virtual') {
        const source = document.createElement('pre');
        source.textContent = text;
        container.append(source);
      } else appendLists(container, [node], renderLabel);
      await clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], {type: 'text/plain'}),
        'text/html': new Blob([container.innerHTML], {type: 'text/html'})
      })]);
      return true;
    } catch {
      // Some clipboard providers accept plain text only.
    }
  }
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function subtreeClipboardMessage(action, {persisted, exported}, wholeDocument = false, language = 'ja') {
  const copying = action === 'copy';
  const message = key => translate(language, key);
  if (persisted && exported) {
    return message(copying ? (wholeDocument ? 'copiedDocument' : 'copiedSubtree')
      : (wholeDocument ? 'cutDocument' : 'cutComplete'));
  }
  const parts = [message(copying ? 'copiedInApp' : 'cutInApp')];
  if (!persisted) parts.push(message('clipboardNotSaved'));
  if (!exported) parts.push(message('systemClipboardUnavailable'));
  return parts.join(language === 'ja' ? '' : ' ');
}

export const subtreeCutLabel = translate('ja', 'cutSubtree');
const cutIcon = 'M7.1 10.9 13.5 4 M7.1 7.1l6.4 6.9 M7.2 6A1.9 1.9 0 1 1 3.4 6a1.9 1.9 0 0 1 3.8 0z M7.2 12A1.9 1.9 0 1 1 3.4 12a1.9 1.9 0 0 1 3.8 0z';
export const subtreePasteLabel = 'ここに部分木を貼り付け';
const pasteIcon = 'M7 5H5.5A1.5 1.5 0 0 0 4 6.5v6A1.5 1.5 0 0 0 5.5 14h7a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 12.5 5H11 M7 4h4v2H7z M7 10h4';

export const nodeControlIcons = {
  add: 'M5 9h8M9 5v8',
  importance: 'M4.5 14V4.5c3-2 6 2 9 0v6c-3 2-6-2-9 0',
  // A painter's palette: the button opens the color palette instead of toggling the flag.
  palette: 'M9 3.5a5.5 5.5 0 0 0 0 11c.85 0 1.25-.65.9-1.35l-.3-.6c-.4-.8.2-1.65 1.05-1.65h1.35a2.5 2.5 0 0 0 2.5-2.5C14.5 5.6 12.05 3.5 9 3.5Z M6.1 8.4h.01 M7.6 5.9h.01 M10.6 6h.01',
  copy: 'M7.25 6.25h4.5c.69 0 1.25.56 1.25 1.25v4.25c0 .69-.56 1.25-1.25 1.25h-4.5C6.56 13 6 12.44 6 11.75V7.5c0-.69.56-1.25 1.25-1.25ZM10.5 6.25v-1C10.5 4.56 9.94 4 9.25 4h-4C4.56 4 4 4.56 4 5.25v4C4 9.94 4.56 10.5 5.25 10.5H6',
  cut: cutIcon,
  paste: pasteIcon,
  // Arrows that swap a node with the sibling before or after it.
  moveUp: 'M9 14V4.5M5 8.5l4-4 4 4',
  moveDown: 'M9 4v9.5M5 9.5l4 4 4-4'
};

export function getCopiedSubtreeText() {
  return getSubtreePaste().text;
}

function storedPaste(text, metadata) {
  try {
    const entry = JSON.parse(metadata);
    if (entry?.text === text && entry.wholeDocument === true) return {text, wholeDocument: true};
    if (entry?.text === text && typeof entry.original === 'string') return {text, heading: entry.original};
  } catch {}
  return {text};
}

export function getSubtreePaste() {
  let entry = cachedPaste;
  if (!storageFailed) {
    try {
      entry = storedPaste(localStorage.getItem(subtreeStorageKey), localStorage.getItem(headingCutKey));
    } catch {}
  }
  if (!entry.text) throw new EditError('emptySubtreeClipboard');
  return entry;
}
