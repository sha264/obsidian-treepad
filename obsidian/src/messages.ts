import {getLanguage} from 'obsidian';
import {resolveLanguage} from '../../src/languages.js';
import {messages, translate} from '../../src/messages.js';

// Obsidian before 1.8.7 has no getLanguage.
export const language = resolveLanguage([getLanguage?.() ?? 'ja']);

const pluginMessages = {
  internalClipboard: {ja: 'ノードのコピー・切り取り・貼り付けをTreepad内だけで使う', en: 'Copy, cut and paste nodes within Treepad only',
    'zh-Hans': '仅在 Treepad 内复制、剪切和粘贴节点', 'zh-Hant': '僅在 Treepad 內複製、剪下及貼上節點'},
  internalClipboardDescription: {
    ja: 'オンにすると、ノードのコピー・切り取り・貼り付けはシステムのクリップボードを使いません。外部のMarkdownはツリーに貼り付けられなくなります。Obsidianを再起動すると切り替わります。',
    en: 'When enabled, node copy, cut and paste do not use the system clipboard. You cannot paste outside Markdown into the tree. Takes effect after restarting Obsidian.',
    'zh-Hans': '开启后，节点的复制、剪切和粘贴不会使用系统剪贴板，也无法将外部 Markdown 粘贴到树形视图。重启 Obsidian 后生效。',
    'zh-Hant': '開啟後，節點的複製、剪下及貼上不使用系統剪貼簿，也無法將外部 Markdown 貼到樹狀檢視。重新啟動 Obsidian 後生效。'},
  internalClipboardRecoveryTitle:{ja:'保全された切り取り',en:'Protected cut', 'zh-Hans':'已保留的剪切', 'zh-Hant':'已保留的剪下'},
  internalClipboardRecoveryView:{ja:'確認する',en:'Review', 'zh-Hans':'查看', 'zh-Hant':'查看'},
  internalClipboardRecoveryEmpty:{ja:'確認が必要な切り取りはありません',en:'There are no cuts to review.', 'zh-Hans':'没有需要查看的剪切', 'zh-Hant':'沒有需要查看的剪下'},
  internalClipboardRecoveryWarning:{
    ja:'元のノートに枝が残っている場合があります。ここで確認してもノートは変更されません。使うと、Treepad内の直前のコピーを置き換えます。',
    en:'The branch may still be in the original note. Reviewing it does not edit any note. Using it replaces the last item copied within Treepad.',
    'zh-Hans':'原笔记中可能仍有这个分支。查看不会更改任何笔记。使用它会替换 Treepad 内上一次复制的内容。',
    'zh-Hant':'原筆記中可能仍有這個分支。查看不會更改任何筆記。使用它會取代 Treepad 內上一次複製的內容。'},
  internalClipboardRecoveryUse:{ja:'Treepad内の貼り付けに使う',en:'Use for pasting within Treepad', 'zh-Hans':'用于在 Treepad 内粘贴', 'zh-Hant':'用於在 Treepad 內貼上'},
  internalClipboardRecoverySaved:{ja:'保全した枝をTreepad内の貼り付けに使えます',en:'The protected branch is ready to paste within Treepad.', 'zh-Hans':'已保留的分支可在 Treepad 内粘贴', 'zh-Hant':'已保留的分支可在 Treepad 內貼上'},
  openTree: {ja: 'ツリービューを開く', en: 'Open tree view',
    'zh-Hans': '打开树视图', 'zh-Hant': '開啟樹狀圖檢視'},
  openFileTree: {ja: 'このファイルをTreepadで開く', en: 'Open this file in Treepad',
    'zh-Hans': '在 Treepad 中打开此文件', 'zh-Hant': '在 Treepad 中開啟此檔案'},
  openFailed: {ja: 'Treepadビューを開けませんでした', en: 'Could not open the Treepad view.',
    'zh-Hans': '无法打开 Treepad 视图', 'zh-Hant': '無法開啟 Treepad 檢視'},
  noteOpenFailed: {ja: 'ノートを開けませんでした。もう一度お試しください', en: 'Could not open the note. Please try again.',
    'zh-Hans': '无法打开笔记，请重试', 'zh-Hant': '無法開啟筆記，請再試一次'},
  backToNote: {ja: 'ノートに戻る', en: 'Back to note',
    'zh-Hans': '返回笔记', 'zh-Hant': '返回筆記'},
  undo: {ja: '元に戻す', en: 'Undo',
    'zh-Hans': '撤销', 'zh-Hant': '復原'},
  redo: {ja: 'やり直す', en: 'Redo',
    'zh-Hans': '重做', 'zh-Hant': '重做'},
  // The Web version's "Save PDF" wording (src/messages.js) is kept there; Obsidian says "Save as" everywhere.
  savePdf: {ja: 'PDFとして保存', en: 'Save as PDF',
    'zh-Hans': '另存为 PDF', 'zh-Hant': '另存為 PDF'},
  savePng: {ja: 'PNGとして保存', en: 'Save as PNG',
    'zh-Hans': '另存为 PNG', 'zh-Hant': '另存為 PNG'},
  openMarkdown: {ja: 'Markdownファイルを開いてください', en: 'Open a Markdown file.',
    'zh-Hans': '请打开一个 Markdown 文件', 'zh-Hant': '請開啟 Markdown 檔案'},
  stylesMissing: {ja: 'Treepadのスタイルを読み込めていません。表示されない場合は、このビューを閉じて開き直すか、Obsidianを再起動してください', en: 'Treepad\'s styles have not loaded yet. If the tree does not appear, close and reopen this view or restart Obsidian.',
    'zh-Hans': 'Treepad 的样式尚未加载。如果树没有显示，请关闭并重新打开此视图，或重新启动 Obsidian', 'zh-Hant': 'Treepad 的樣式尚未載入。如果樹狀圖沒有顯示，請關閉並重新開啟此檢視，或重新啟動 Obsidian'},
  sourceModeRequired: {ja: '元のMarkdownを編集モードで開いてから編集してください', en: 'Open the Markdown note in editing mode to edit the tree.',
    'zh-Hans': '请先以编辑模式打开原 Markdown 笔记，再编辑树', 'zh-Hant': '請先以編輯模式開啟原 Markdown 筆記，再編輯樹狀圖'},
  diskChanged: {ja: '編集中のMarkdownと保存済みファイルが一致しません。保存を確認してから、もう一度操作してください', en: 'The editor and saved note differ. Check the saved note and try again.',
    'zh-Hans': '编辑器中的内容与已保存的笔记不一致。请确认已保存后重试', 'zh-Hant': '編輯器中的內容與已儲存的筆記不一致。請確認已儲存後再試一次'},
  rangeChanged: {ja: 'Markdownの編集範囲を照合できなかったため、文書を変更しませんでした', en: 'The Markdown ranges could not be verified. The note was left unchanged.',
    'zh-Hans': '无法核对 Markdown 的编辑范围，笔记未更改', 'zh-Hant': '無法核對 Markdown 的編輯範圍，筆記未變更'},
  editFailed: {ja: '変更を保存できませんでした', en: 'Could not apply the change.',
    'zh-Hans': '无法应用更改', 'zh-Hant': '無法套用變更'},
  pdfFontDownloadNote: {ja: '初回のみ、PDF用のフォント（約4MB）をGitHubからダウンロードします。', en: 'The first PDF downloads the PDF fonts (about 4 MB) from GitHub once.',
    'zh-Hans': '首次生成 PDF 时，会从 GitHub 下载一次 PDF 字体（约 4 MB）。', 'zh-Hant': '首次建立 PDF 時，會從 GitHub 下載一次 PDF 字型（約 4 MB）。'},
  pdfFontDownloading: {ja: 'PDF用のフォントをダウンロードしています…', en: 'Downloading the PDF fonts…',
    'zh-Hans': '正在下载 PDF 字体…', 'zh-Hant': '正在下載 PDF 字型…'},
  pdfFontDownloadFailed: {ja: 'PDF用のフォントをダウンロードできませんでした。インターネット接続を確認して、もう一度お試しください', en: 'Could not download the PDF fonts. Check your internet connection and try again.',
    'zh-Hans': '无法下载 PDF 字体。请检查网络连接后重试', 'zh-Hant': '無法下載 PDF 字型。請檢查網路連線後再試一次'},
  exportConfirm: {ja: 'ノートと同じフォルダーに「{path}」を作成します。', en: 'This creates "{path}" in the note\'s folder.',
    'zh-Hans': '将在笔记所在的文件夹中创建“{path}”。', 'zh-Hant': '將在筆記所在的資料夾中建立「{path}」。'},
  exportSave: {ja: '保存', en: 'Save',
    'zh-Hans': '保存', 'zh-Hant': '儲存'},
  exportCancel: {ja: 'キャンセル', en: 'Cancel',
    'zh-Hans': '取消', 'zh-Hant': '取消'},
  exported: {ja: '{path} を保存しました', en: 'Saved {path}.',
    'zh-Hans': '已保存 {path}', 'zh-Hant': '已儲存 {path}'},
  showBlocksDescription: {ja: '段落・コード・表・引用もノードとして表示します。オフでも、移動や切り取りで本文は失われません', en: 'Paragraphs, code, tables and quotes are shown as nodes too. When this is off, moving or cutting a node still keeps its text.',
    'zh-Hans': '段落、代码、表格和引用也会显示为节点。关闭时，移动或剪切节点仍会保留其正文', 'zh-Hant': '段落、程式碼、表格和引用也會顯示為節點。關閉時，移動或剪下節點仍會保留其內文'},
  multicolorMarksDescription: {ja: 'ノードの左のボタンで、重要マークの色を7色から選びます。オフでも付けた色は表示します', en: 'The button left of a node chooses the mark from seven colors. Colors already set stay visible when this is off.',
    'zh-Hans': '使用节点左侧的按钮从七种颜色中选择标记颜色。关闭时，已设置的颜色仍会显示', 'zh-Hant': '使用節點左側的按鈕從七種顏色中選擇標記顏色。關閉時，已設定的顏色仍會顯示'},
  tagSearchUnavailable: {ja: 'タグを検索できません。コアプラグインの「検索」を有効にしてください', en: 'Tag search is unavailable. Turn on the core Search plugin.',
    'zh-Hans': '无法搜索标签。请启用核心插件“搜索”', 'zh-Hant': '無法搜尋標籤。請啟用核心外掛「搜尋」'},
} as const;

export function t(key: string, values?: Record<string, string | number>) {
  return translate(language, key, values, key in pluginMessages ? pluginMessages : messages);
}
