// Messages shared by the Web app and the Obsidian plugin. Web-only interface text is in web-messages.js,
// so the plugin bundle does not carry it (for example the Web analytics consent).
// Order each pair as Japanese, then English. Use whole sentences for messages with arguments.
export const messages = {
  savePdf: ['PDFを保存', 'Save PDF'],
  savePng: ['PNGを保存', 'Save PNG'],
  treeNavigation: ['ドラッグで移動、ホイールまたはピンチで拡大縮小', 'Drag to pan, scroll or pinch to zoom'],
  fitTree: ['ツリー全体を表示', 'Fit entire tree'],
  fitSubtree: ['選択中の部分木を表示', 'Fit selected subtree'],
  zoomAndFit: ['ズーム{percent}%。ツリー全体を表示', 'Zoom {percent}%. Fit entire tree'],
  zoomAndFitSubtree: ['ズーム{percent}%。選択中の部分木を表示', 'Zoom {percent}%. Fit selected subtree'],
  alignTreeByDepth: ['階層を揃える', 'Align by depth'],
  nodeCount: ['{count}ノード', '{count} nodes'],
  oneNode: ['{count}ノード', '{count} node'],
  image: ['[画像]', '[Image]'],
  documentRoot: ['文書のルート', 'Document root'],
  addHeading: ['見出しを追加', 'Add heading'],
  addChild: ['子ノードを追加', 'Add child node'],
  addSibling: ['兄弟ノードを追加', 'Add sibling node'],
  importance: ['重要マーク', 'Important'],
  markImportant: ['重要マークを付ける', 'Mark as important'],
  unmarkImportant: ['重要マークを外す', 'Remove importance mark'],
  nodeActions: ['クリックでMarkdownに移動・ダブルクリックで編集', 'Click to jump to Markdown, double-click to edit'],
  copyAll: ['文書全体をコピー', 'Copy entire document'],
  copySubtree: ['このノードと子孫をコピー', 'Copy this node and its descendants'],
  cutAll: ['文書全体を切り取り', 'Cut entire document'],
  cutSubtree: ['このノードと子孫を切り取り', 'Cut this node and its descendants'],
  pasteAtRoot: ['最上位に貼り付け', 'Paste at the top level'],
  pasteAsChild: ['子として部分木を貼り付け', 'Paste subtree as a child'],
  newNode: ['新しいノード', 'New node'],
  nodeName: ['ノード名', 'Node name'],
  taskCheckbox: ['タスクのチェックボックス', 'Task checkbox'],
  emptyNodeName: ['ノード名を空にはできません', 'Enter a node name.'],
  missingPdfGlyphs: ['PDFの一部の文字は対応フォントがないため□で表示されます', 'Some characters appear as □ in the PDF because the fonts do not support them.'],
  pdfFailed: ['PDFを作成できませんでした', 'Could not create the PDF.'],
  pngFailed: ['PNGを作成できませんでした', 'Could not create the PNG.'],
  invalidMarkdownFile: ['UTF-8のMarkdownファイルを読み込めませんでした', 'Could not read the file as UTF-8 Markdown.'],
  copyFailed: ['コピーできませんでした', 'Could not copy.'],
  cutSourceChanged: ['切り取り元が変更されました。もう一度お試しください', 'The source changed. Try cutting again.'],
  pasteTargetChanged: ['貼り付け先が変更されました。もう一度お試しください', 'The destination changed. Try pasting again.'],
  copiedDocument: ['文書全体をコピーしました', 'Copied the entire document.'],
  copiedSubtree: ['このノードと子孫をコピーしました', 'Copied this node and its descendants.'],
  cutDocument: ['文書全体を切り取りました', 'Cut the entire document.'],
  cutComplete: ['このノードと子孫を切り取りしました', 'Cut this node and its descendants.'],
  copiedInApp: ['Treepad内にコピーしました。', 'Copied within Treepad.'],
  cutInApp: ['Treepad内に切り取りしました。', 'Cut within Treepad.'],
  clipboardNotSaved: ['再読み込み後に使うための保存はできませんでした。', 'Could not save it for use after reloading.'],
  systemClipboardUnavailable: ['システムのクリップボードへの書き込みはできませんでした。', 'Could not write to the system clipboard.'],
  cutBackupFailed: ['切り取るMarkdownを保存できなかったため、文書を変更しませんでした', 'Could not save a copy of the Markdown to cut. Your document is unchanged.'],
  emptySubtreeClipboard: ['まずTreepadのノードをコピーまたは切り取ってください', 'Copy or cut a Treepad node first.'],
  unsupportedMarkdown: ['安全に編集範囲を特定できないため、ツリー編集を停止しました', 'Tree editing is disabled because Treepad could not safely identify the ranges to edit.'],
  staleTreeEdit: ['Markdownが変更されました。ツリーを確認して、もう一度操作してください', 'The Markdown changed. Check the tree and try again.'],
  oneLineName: ['ノード名を1行で入力してください', 'Enter the node name on one line.'],
  unsupportedHeadingRename: ['この形式の見出しは直接編集できません', 'Edit this heading in the Markdown editor.'],
  selectImportantNode: ['色を付けるノードを選択してください', 'Select the node to mark as important.'],
  cannotAddHere: ['ここには追加できません', 'A node cannot be added here.'],
  selectPasteTarget: ['貼り付け先のノードを選択してください', 'Select the node to paste into.'],
  emptyClipboardText: ['クリップボードに貼り付けるテキストがありません', 'The clipboard has no text to paste.'],
  choosePasteTarget: ['貼り付け先を指定してください', 'Choose where to paste.'],
  cutHeadingAgain: ['見出しをもう一度切り取ってください', 'Cut the heading again.'],
  headingDepth: ['見出し階層が6段を超えます', 'Headings can only be nested six levels deep.'],
  pasteListAsChild: ['リストは見出しの子として貼り付けてください', 'Paste the list as a child of the heading.'],
  copySubtreeAgain: ['部分木をもう一度コピーしてください', 'Copy the subtree again.'],
  chooseSiblingPosition: ['兄弟ノードを追加する位置を指定してください', 'Choose where to add the sibling node.'],
  cannotChangeHeadingLevel: ['この見出しの階層を変更できません', 'This heading level cannot be changed.'],
  multilineSetextDepth: ['複数行の下線式見出しは3段目以降に移動できません', 'A multiline Setext heading can only move to level 1 or 2.'],
  chooseMoveTarget: ['移動先を指定してください', 'Choose where to move the node.'],
  moveIntoOwnSubtree: ['自分自身や子孫の中には移動できません', 'A node cannot move into itself or one of its descendants.'],
  chooseTargetHeading: ['移動先の見出しを指定してください', 'Choose a destination heading.'],
  moveIntoOwnRange: ['自分自身の範囲に移動できません', 'A node cannot move within its own range.'],
  moveStructureChanged: ['移動先でノードの構造を保てないため、文書を変更しませんでした', 'Treepad could not preserve the node structure at this destination. The document was left unchanged.'],
  selectNodeToDelete: ['削除するノードを選択してください', 'Select the node to delete.'],
  selectNodeToCopy: ['コピーするノードを選択してください', 'Select the node to copy.']
};

/**
 * @param {string} language
 * @param {string} key
 * @param {Record<string, string | number>} [values]
 * @param {Record<string, readonly [string, string]>} [table]
 * @returns {string}
 */
export function translate(language, key, values, table = messages) {
  const pair = table[key];
  if (!pair) throw new Error(`Unknown message: ${key}`);
  const template = pair[language === 'ja' ? 0 : 1];
  return values ? template.replace(/\{(\w+)\}/g, (_, name) => String(values[name])) : template;
}
