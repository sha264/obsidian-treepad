import {isCloud, metaTime} from './cloud-records.js';
import {sourceOf} from './document-sources.js';

export const isFolder = record => record?.kind === 'folder';
export const isTrashed = record => typeof record?.deletedAt === 'number';

export function validFolderName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  return !!trimmed && trimmed !== '.' && trimmed !== '..' && !trimmed.includes('/');
}

/**
 * Whether two records belong to the same storage: the device, the same cloud account, or the files on disk (the
 * desktop app's local source), so folders, moves and links never mix them.
 */
export function sameLibrarySection(left, right) {
  return sourceOf(left) === sourceOf(right) && (!isCloud(left) || left.account === right.account);
}

/** The effective hierarchy of a metadata snapshot. Broken parent links never hide their children. */
export function libraryHierarchy(records) {
  const entries = new Map([...records].filter(record => !record.purged).map(record => [record.id, record]));
  const parents = new Map();
  for (const record of entries.values()) {
    const parent = entries.get(record.parentId);
    if (isFolder(parent) && sameLibrarySection(record, parent)) parents.set(record.id, parent.id);
  }

  // Cut one edge per cycle. Compare IDs by code units so the result is independent of the device's locale.
  const visited = new Set();
  for (const id of parents.keys()) {
    const path = new Set();
    let cursor = id;
    while (parents.has(cursor) && !visited.has(cursor) && !path.has(cursor)) {
      path.add(cursor);
      cursor = parents.get(cursor);
    }
    if (path.has(cursor)) {
      let cut = entries.get(cursor);
      for (let next = parents.get(cursor); next !== cursor; next = parents.get(next)) {
        const record = entries.get(next);
        if (metaTime(record) > metaTime(cut) || (metaTime(record) === metaTime(cut) && record.id > cut.id)) cut = record;
      }
      parents.delete(cut.id);
    }
    for (const member of path) visited.add(member);
  }

  const children = new Map();
  const roots = [];
  for (const record of entries.values()) {
    const parent = parents.get(record.id);
    if (parent === undefined) roots.push(record);
    else {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(record);
    }
  }

  // A live child makes every ancestor effectively live, without changing any deletion timestamps.
  const live = new Set();
  for (const record of entries.values()) {
    if (isTrashed(record)) continue;
    for (let id = record.id; id !== undefined && !live.has(id); id = parents.get(id)) live.add(id);
  }
  const ancestors = id => {
    const result = [];
    for (let parent = parents.get(id); parent !== undefined; parent = parents.get(parent)) result.push(entries.get(parent));
    return result;
  };
  const descendants = id => {
    const result = [...(children.get(id) ?? [])];
    for (let i = 0; i < result.length; i++) result.push(...(children.get(result[i].id) ?? []));
    return result;
  };
  return {entries, parents, children, roots, live, ancestors, descendants};
}

/** A folder can expire only after all its stored children are gone, even if a display edge was cut. */
export function foldersWithChildren(records) {
  const occupied = new Set();
  for (const record of records.values()) {
    if (record.purged) continue;
    const parent = records.get(record.parentId);
    if (isFolder(parent) && sameLibrarySection(record, parent)) occupied.add(parent.id);
  }
  return occupied;
}

export function subtreeSnapshot(hierarchy, id) {
  return [hierarchy.entries.get(id), ...hierarchy.descendants(id)]
    .map(record => [record.id, record.parentId ?? null, record.name, record.deletedAt ?? null,
      record.metaAt ?? null, record.updatedAt ?? null, record.editedAt ?? null, record.kind ?? null,
      record.cloud?.version ?? null, record.cloud?.edits ?? null])
    .sort(([left], [right]) => left < right ? -1 : Number(left > right));
}
