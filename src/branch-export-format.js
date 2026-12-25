// Native radios provide one tab stop, arrow-key selection, and an announced checked state.
let groupId = 0;
const formats = /** @type {const} */ (['png', 'pdf', 'svg']);

/**
 * @param {HTMLElement} container
 * @param {string} label
 * @param {typeof formats[number]} initial
 * @param {(value: typeof formats[number]) => void} onChange
 */
export function attachBranchExportFormats(container, label, initial, onChange) {
  const doc = container.ownerDocument;
  const name = 'treepad-branch-format-' + ++groupId;
  container.classList.add('treepad-branch-formats');
  container.setAttribute('role', 'radiogroup');
  container.setAttribute('aria-label', label);
  // The sliding pill follows the checked format (tree.css).
  container.setAttribute('data-format', initial);
  const inputs = formats.map(format => {
    const item = doc.createElement('label');
    const input = doc.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = format;
    input.checked = format === initial;
    const text = doc.createElement('span');
    text.textContent = format.toUpperCase();
    item.append(input, text);
    container.append(item);
    input.addEventListener('change', () => {
      if (!input.checked) return;
      container.setAttribute('data-format', format);
      onChange(format);
    });
    return input;
  });
  return () => {
    for (const input of inputs) input.checked = input.value === initial;
    container.setAttribute('data-format', initial);
  };
}
