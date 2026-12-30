// Where a document is saved. Every document is a record in the IndexedDB document library (its text is a Yjs
// document of its own), so the tabs, list, search, renaming, trash, and the updates between windows of this
// browser work the same for every source. A record without `source` is saved on this device. Cloud documents
// set `source` and sync their Yjs text with the server (cloud-documents.js). In the desktop app, local files set
// `source: 'local'` and a `path`; the file on disk is their text, and the Yjs text only a cache (local-files.js).
export const DEVICE = 'device';
export const LOCAL = 'local';

/** The source of a document or record; a record without one is on the device. */
export const sourceOf = document => typeof document?.source === 'string' ? document.source : DEVICE;
