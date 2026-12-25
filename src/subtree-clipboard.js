import {EditError, formatSubtree, parseDocument} from './engine.js';
import {translate} from './messages.js';
import {startDeferredCutWrite} from './protected-ios-cut-native.js';

const subtreeStorageKey = 'treepad.subtreeClipboard';
const cutBackupKey = 'treepad.cutBackup';
const headingCutKey = 'treepad.headingCut';
let cachedPaste = {text: ''};
let storageFailed = false;
let copyRevision = 0;
let cutPending = false;
let exporting = 0;
// Counts the copies and cuts started.
let operations = 0;
// How the last copy reached the system clipboard: with its HTML, as text alone, or not at all (null).
/** @type {'html' | 'text' | null} */
let lastExport = 'html';
// An attribute in the HTML of a copy that tells it from the same text copied elsewhere. Only where Treepad reads it back.
const copyAttribute = 'data-treepad-copy';
const copyMark = new RegExp(`${copyAttribute}="([\\w-]+)"`);
const newMark = marked => marked ? {copy: crypto.randomUUID()} : null;

// What was copied besides its text: the whole document, or a block, which is pasted as a block where the tree shows them.
const scopeOf = node => node?.type === 'virtual' ? {wholeDocument: true} : node?.type === 'block' ? {block: true} : null;

function saveSubtreeText(text, scope) {
  cachedPaste = {text, ...scope};
  try {
    localStorage.removeItem(headingCutKey);
    localStorage.setItem(subtreeStorageKey, text);
    if (scope) localStorage.setItem(headingCutKey, JSON.stringify({text, ...scope}));
    storageFailed = false;
  } catch {
    storageFailed = true;
    // Avoid restoring an older copy after a failed save.
    try { localStorage.removeItem(subtreeStorageKey); } catch {}
  }
  return !storageFailed;
}

/** A block other than a list: a paragraph with its formatting, a quote with what it holds, anything else as its Markdown. */
function blockElement({kind, raw}, renderLabel) {
  if (kind === 'paragraph') {
    const paragraph = document.createElement('p');
    paragraph.append(renderLabel(raw));
    return paragraph;
  }
  if (kind === 'quote') {
    const inside = parseDocument(raw.replace(/^ {0,3}> ?/gm, ''), {blocks: true});
    if (!inside.editBlock && inside.roots.length) {
      const quote = document.createElement('blockquote');
      appendLists(quote, inside.roots, renderLabel);
      return quote;
    }
  }
  const source = document.createElement('pre');
  source.textContent = raw;
  return source;
}

function appendLists(parent, nodes, renderLabel) {
  let list;
  for (const node of nodes) {
    if (node.type === 'block') {
      parent.append(blockElement(node, renderLabel));
      list = undefined;
      continue;
    }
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
    // An item that starts with a block has it as its title too (`- ```js`); the block alone says it all.
    if (!node.body || node.body.kind === 'paragraph') item.append(renderLabel(node.raw));
    if (node.body) item.append(blockElement(node.body, renderLabel));
    appendLists(item, node.children, renderLabel);
    list.append(item);
  }
}

/**
 * @typedef {{
 *   exclusive:<T>(callback:()=>Promise<T>)=>Promise<T>,
 *   copy:(entry:{text:string,heading?:string,wholeDocument?:boolean,block?:boolean})=>Promise<void>,
 *   read:(strict?:boolean)=>Promise<{text:string,heading?:string,wholeDocument?:boolean,block?:boolean,copy?:string,cutId?:number}|null>,
 *   prepare:(entry:{text:string,heading?:string,wholeDocument?:boolean,block?:boolean},original:string)=>Promise<number>,
 *   finish:(id:number,applied:boolean)=>Promise<void>
 * }} DurableSubtreeClipboard
 */

/** @param {DurableSubtreeClipboard|null} durable */
export async function copySubtree(node, renderLabel, text = formatSubtree(node), marked = false, internalOnly = false, durable = null, requireRich = false, writeMarker = null, mirrorInternalNodeCopy = false) {
  if(internalOnly && durable && cutPending)throw new EditError('clipboardBusy');
  copyRevision++;
  operations++;
  if (internalOnly && durable) {
    // Start the existing HTML/plain write in the Copy gesture, before waiting for IDB.
    // The two copies are independent: a failed OS write must not cancel an internal copy.
    let copy;
    if(mirrorInternalNodeCopy)try { copy=newMark(true)?.copy; } catch {}
    const nativeWrite = mirrorInternalNodeCopy ? writeSubtreeClipboard(node, renderLabel, text, copy).catch(()=>null) : null;
    await durable.copy({text,...scopeOf(node),...(copy&&{copy})});
    return {persisted:true,exported:Boolean(nativeWrite && await nativeWrite)};
  }
  const mark = writeMarker && marked && !internalOnly ? {copy:writeMarker} : newMark(marked && !internalOnly);
  const persisted = saveSubtreeText(text, mark || scopeOf(node) ? {...scopeOf(node), ...mark} : null);
  const exported = !internalOnly && Boolean(await writeSubtreeClipboard(node, renderLabel, text, mark?.copy, requireRich));
  return {persisted, exported};
}

/**
 * Keeps a subtree for pasting, then removes it with `commit`. `marked`, where pasting reads the system clipboard: the
 * copy there is what gives the subtree back as it was, so it is written before anything is removed, and without it the
 * cut is refused. If the removal fails after that, the subtree stays in the clipboard as a copy.
 * @param {DurableSubtreeClipboard|null} durable
 */
export async function cutSubtreeToClipboard(node, renderLabel, text, original, commit, preserveHeading = false, marked = false, internalOnly = false, durable = null, writeMarker = null, protectedIosNodeCut = false) {
  if (cutPending) return null;
  cutPending = true;
  const revision = copyRevision;
  const scope = scopeOf(node);
  const heading = preserveHeading && node?.type === 'heading';
  let entry;
  const staged = [];
  let previousPaste = cachedPaste;
  let copied = false;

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
    // The marker is required for external-aware cut. If its API is unavailable, fail before
    // staging anything, but still release the cut lock so subsequent actions can run.
    let mark;
    try { mark = writeMarker && marked && !internalOnly ? {copy:writeMarker} : newMark(marked && !internalOnly); }
    catch { throw new EditError('cutMarkerFailed'); }
    operations++;
    entry = heading ? {text, heading: original, ...mark} : {text, ...scope, ...mark};
    if(internalOnly && durable) {
     const native = protectedIosNodeCut ? prepareProtectedCutWrite(node,renderLabel,text) : null;
     if(native?.copy) entry.copy=native.copy;
     try { return await durable.exclusive(async()=>{
      const id = await durable.prepare(entry,original);
      let applied;
      try { applied = Boolean(await commit()); }
      catch(error) {
        if(!(error instanceof EditError) || error.code!=='cutSourceChanged')throw new EditError('internalClipboardRecoveryPending');
        try { await durable.finish(id,false); }
        catch { throw new EditError('internalClipboardRecoveryPending'); }
        throw error;
      }
      try { await durable.finish(id,applied); }
      catch { throw new EditError('internalClipboardRecoveryPending'); }
      if(!applied)return null;
      native?.complete();
      return native ? {persisted:true,exported:false,cutId:id,nativeOutcome:native.outcome} : {persisted:true,exported:false};
     }); } finally { native?.cancel(); }
    }
    const metadata = scope || heading || mark ? {text, ...scope, ...(heading && {original}), ...mark} : null;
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
    if (mark) {
      const written = await writeSubtreeClipboard(node, renderLabel, text, mark.copy, true);
      // A copy made meanwhile took the place of this one.
      if (written !== 'html' || revision !== copyRevision) throw new EditError('cutNotExported');
      copied = true;
      cachedPaste = entry;
      storageFailed = false;
    }
    if (!await commit()) {
      if (!copied) restore();
      return null;
    }
  } catch (error) {
    if (!copied) restore();
    throw error;
  } finally {
    cutPending = false;
  }
  if (revision !== copyRevision) return null;
  if (copied) return {persisted: true, exported: true};
  cachedPaste = entry;
  storageFailed = false;
  return {persisted: true, exported: !internalOnly && Boolean(await writeSubtreeClipboard(node, renderLabel, text))};
}

function writeStorage(key, value) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
}

/** `htmlOnly`: leaves the system clipboard as it is rather than write text alone. @returns {Promise<'html' | 'text' | null>} */
async function writeSubtreeClipboard(node, renderLabel, text, copy, htmlOnly = false) {
  const operation = operations;
  exporting++;
  try {
    const written = await writeSystemClipboard(node, renderLabel, text, copy, htmlOnly);
    // A refused cut changes nothing, so the copy before it is still the last one.
    if (operation === operations && (written || !htmlOnly)) lastExport = written;
    return written;
  } finally {
    exporting--;
  }
}

function clipboardHtml(node, renderLabel, text, copy) {
 const container=document.createElement('div');
 if(node?.type==='virtual'){
  const source=document.createElement('pre');source.textContent=text;container.append(source);
 }else appendLists(container,[node],renderLabel);
 if(copy)container.firstElementChild?.setAttribute(copyAttribute,copy);
 return container.innerHTML;
}

function prepareProtectedCutWrite(node,renderLabel,text){
 try {
  const copy=newMark(true).copy, html=clipboardHtml(node,renderLabel,text,copy);
  return {copy,...startDeferredCutWrite(navigator.clipboard,globalThis.ClipboardItem,{'text/plain':text,'text/html':html})};
 } catch { return startDeferredCutWrite(null,null,null); }
}

export function classifyProtectedIosPaste(system, confirmed){
 const text=withoutReturns(system.text);
 const mark=copyMark.exec(system.html)?.[1];
 if(mark && confirmed?.copy===mark && withoutReturns(confirmed.text)===text)return confirmed;
 if(mark || ((confirmed?.wholeDocument || confirmed?.block || confirmed?.heading) &&
   withoutReturns(confirmed.text)===text))throw new EditError('clipboardUncertain');
 return {text,external:true};
}


async function writeSystemClipboard(node, renderLabel, text, copy, htmlOnly) {
  const clipboard = navigator.clipboard;
  if (!clipboard) return null;
  if (clipboard.write && typeof ClipboardItem === 'function') {
    try {
      const html = clipboardHtml(node,renderLabel,text,copy);
      await clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], {type: 'text/plain'}),
        'text/html': new Blob([html], {type: 'text/html'})
      })]);
      return 'html';
    } catch {
      // Some clipboard providers accept plain text only.
    }
  }
  if (htmlOnly) return null;
  try {
    await clipboard.writeText(text);
    return 'text';
  } catch {
    return null;
  }
}

export function subtreeClipboardMessage(action, {persisted, exported}, wholeDocument = false, language = 'ja', internalOnly = false) {
  const copying = action === 'copy';
  const message = key => translate(language, key);
  if (persisted && exported) {
    return message(copying ? (wholeDocument ? 'copiedDocument' : 'copiedSubtree')
      : (wholeDocument ? 'cutDocument' : 'cutComplete'));
  }
  const parts = [message(copying ? 'copiedInApp' : 'cutInApp')];
  if (!persisted) parts.push(message('clipboardNotSaved'));
  if (!exported && !internalOnly) parts.push(message('systemClipboardUnavailable'));
  return parts.join(language === 'en' ? ' ' : '');
}

export const subtreeCutLabel = translate('ja', 'cutSubtree');
const cutIcon = 'M7.1 10.9 13.5 4 M7.1 7.1l6.4 6.9 M7.2 6A1.9 1.9 0 1 1 3.4 6a1.9 1.9 0 0 1 3.8 0z M7.2 12A1.9 1.9 0 1 1 3.4 12a1.9 1.9 0 0 1 3.8 0z';
export const subtreePasteLabel = 'ここに部分木を貼り付け';
const pasteIcon = 'M7 5H5.5A1.5 1.5 0 0 0 4 6.5v6A1.5 1.5 0 0 0 5.5 14h7a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 12.5 5H11 M7 4h4v2H7z M7 10h4';

export const nodeControlIcons = {
  exportBranch: 'M9 2v8m-3-5 3-3 3 3M3 10v5h12v-5',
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
    if (entry?.text !== text) return {text};
    const mark = typeof entry.copy === 'string' ? {copy: entry.copy} : null;
    if (entry.wholeDocument === true) return {text, wholeDocument: true, ...mark};
    if (entry.block === true) return {text, block: true, ...mark};
    if (typeof entry.original === 'string') return {text, heading: entry.original, ...mark};
    return {text, ...mark};
  } catch {}
  return {text};
}

const withoutReturns = text => text.replace(/\r\n?/g, '\n');

/**
 * What to paste where the system clipboard can be read. It is the last copy made in Treepad, with what is known of it
 * besides its text, only if the clipboard holds the mark of that copy with its text; the same text copied elsewhere has no
 * mark. Anything else was copied outside (`external`). When that cannot be told, nothing is pasted.
 * `read` is called before anything is awaited: iOS allows it only during the tap.
 * Web also refuses an unmarked match to a known whole document, block, or original heading:
 * without the mark it cannot choose between external branch insertion and internal scope.
 * @param {() => Promise<{text: string, html: string}>} read
 * @param {{preferSystem?:boolean}} [options]
 * @returns {Promise<{text: string, heading?: string, wholeDocument?: boolean, block?: boolean, external?: boolean}>}
 */
export async function readSubtreePaste(read, {preferSystem=false}={}) {
  if (exporting || cutPending) throw new EditError('clipboardBusy');
  const before = operations;
  let system;
  try { system = await read(); } catch { throw new EditError('clipboardReadFailed'); }
  // Copied or cut meanwhile: what was read is no longer the latest.
  if (before !== operations) throw new EditError('clipboardBusy');
  if (!lastExport) throw new EditError('clipboardUncertain');
  const text = withoutReturns(system.text);
  let own = null;
  try { own = getSubtreePaste(); } catch {}
  const systemMark=copyMark.exec(system.html)?.[1];
  if (own?.copy && systemMark === own.copy && withoutReturns(own.text) === text) return own;
  // A recognized Treepad-format marker which isn't the most recent local copy may be a
  // superseded copy (including another tab's write). Do not silently insert it as external.
  if (preferSystem && systemMark) throw new EditError('clipboardUncertain');
  // Written as text alone, a whole document or a block has no mark to tell that it is one.
  if ((preferSystem || lastExport === 'text') && (own?.wholeDocument || own?.block || preferSystem && own?.heading) && withoutReturns(own.text) === text) {
    throw new EditError('clipboardUncertain');
  }
  return {text, external: true};
}

/** Whether the system clipboard can be read, and written so that a copy made in Treepad is known again. */
export function canReadClipboard() {
  const {clipboard} = navigator;
  return typeof clipboard?.read === 'function' && typeof clipboard.write === 'function' &&
    typeof ClipboardItem === 'function' && ClipboardItem.supports?.('text/html') !== false;
}

export function canReviewSubtreeRecovery() { return !cutPending; }

/** @param {DurableSubtreeClipboard} durable */
export async function readDurableSubtreePaste(durable, strict = false) {
  if(cutPending)throw new EditError('clipboardBusy');
  const before=operations;
  const entry=await durable.read(strict);
  if(cutPending || before!==operations)throw new EditError('clipboardBusy');
  if(!entry?.text)throw new EditError('emptySubtreeClipboard');
  return entry;
}

export function getSubtreePaste(internalOnly = false) {
  if (internalOnly && cutPending) throw new EditError('clipboardBusy');
  let entry = cachedPaste;
  if (!storageFailed) {
    try {
      entry = storedPaste(localStorage.getItem(subtreeStorageKey), localStorage.getItem(headingCutKey));
    } catch {}
  }
  if (!entry.text) throw new EditError('emptySubtreeClipboard');
  return entry;
}
