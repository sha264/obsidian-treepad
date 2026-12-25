/**
 * @param {unknown} title
 * @param {string} extension
 * @param {string} [untitled]
 * @returns {string}
 */
export function documentFilename(title, extension, untitled = '無題') {
  const suffix = `.${extension}`;
  const name = (typeof title === 'string' ? title : '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  const stem = name.toLowerCase().endsWith(suffix) ? name.slice(0, -suffix.length) : name;
  return (stem.replace(/[ .]+$/, '') || untitled) + suffix;
}

export function downloadFile(content, filename, mime) {
  const uri = URL.createObjectURL(new Blob([content], {type: mime}));
  const link = document.createElement('a');
  link.href = uri;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(uri), 3000);
}

// Phones and tablets save through the share sheet, where "Save to Files" lets people choose the folder.
// A download there leaves the page for a preview or the downloads list without saying where the file went.
const touchDevice = typeof matchMedia === 'function' ? matchMedia('(hover: none) and (pointer: coarse)') : null;

export const isTouchExportDevice = () => touchDevice?.matches === true;

/** Returns the file to share on this device, trying the given types in order, or null to download instead. */
export function shareableFile(content, filename, types) {
  if (!isTouchExportDevice() || typeof navigator.canShare !== 'function') return null;
  for (const type of types) {
    const file = new File([content], filename, {type});
    if (navigator.canShare({files: [file]})) return file;
  }
  return null;
}

/** Opens the share sheet for a file. Returns false when the sheet could not open; cancelling counts as done. */
export async function shareFile(file) {
  try {
    await navigator.share({files: [file]});
  } catch (error) {
    return error?.name === 'AbortError';
  }
  return true;
}
