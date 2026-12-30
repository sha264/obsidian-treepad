// Cloud documents in the IndexedDB document library (docs/SYNC-PLAN.md). A cloud record is an ordinary library
// record with `source: 'cloud'` and the Firebase UID of its account. Its text is a Yjs document (document-body.js)
// that the server keeps in a Durable Object; the server's D1 keeps its name and the other metadata.
// `metaAt` is when its name or trash state last changed (the newest change wins between devices). `cloud` holds what
// the server confirmed: `sentAt`, the `metaAt` of the metadata the server last took, and `unsaved`, set while the text
// has edits made on this device that the server has not stored yet.
import {DEVICE} from './document-sources.js';

export const CLOUD = 'cloud';
export const isCloud = record => record?.source === CLOUD;

/** When the name or trash state of a record last changed. */
export const metaTime = record => record.metaAt ?? record.createdAt ?? 0;

/**
 * A new cloud document nobody has written to, named, or trashed yet stays on the device. Closing the untouched tab
 * removes it locally (library-merge.js); a document explicitly sent to the trash is part of the synced deletion.
 */
export const untouchedCloud = record => isCloud(record) && !record.cloud?.sentAt && record.autoName === true &&
  typeof record.deletedAt !== 'number' && !record.cloud?.unsaved && !record.cloud?.edits;

/** Whether the server has not stored the record's name and trash state as they are here. */
export const metadataPending = record => isCloud(record) && !untouchedCloud(record) && record.cloud?.sentAt !== metaTime(record);

/** Whether a cloud record holds a change the server does not have yet: its metadata or an edit of its text. */
export const cloudPending = record => metadataPending(record) || (isCloud(record) && !!record.cloud?.unsaved);

/**
 * The sync state of a cloud document, shown on its mark (#437): `overLimit` (its text is over 1 MB, so it is not sent
 * and stays on this device), `quotaExceeded` (the server did not store it: the account's total is reached), `pending`
 * (a change the server does not have yet) or `saved`. `status` is what this window knows of its open text
 * (cloud-documents.js `status`), which may be ahead of the record.
 */
export function cloudState(record, status) {
  if (!isCloud(record)) return null;
  if (record.cloud?.overLimit || status?.overLimit) return 'overLimit';
  if (record.cloud?.quotaExceeded) return 'quotaExceeded';
  return cloudPending(record) ? 'pending' : 'saved';
}

/**
 * Which records this window may show: documents on this device always, cloud documents only for the account
 * signed in. Another account's cloud documents stay in IndexedDB (with any unsent edits) but are never shown or sent.
 */
export const visibleTo = account => record => !isCloud(record) || (typeof account === 'string' && record.account === account);

export const sourceLabel = record => isCloud(record) ? CLOUD : DEVICE;
