import {getLanguage} from 'obsidian';
import {translate} from '../../src/messages.js';

export const language = (getLanguage?.() ?? 'ja').startsWith('ja') ? 'ja' : 'en';

const pluginMessages = {
  openTree: ['ツリービューを開く', 'Open tree view'],
  openFileTree: ['このファイルをTreepadで開く', 'Open this file in Treepad'],
  openFailed: ['Treepadビューを開けませんでした', 'Could not open the Treepad view.'],
  noteOpenFailed: ['ノートを開けませんでした。もう一度お試しください', 'Could not open the note. Please try again.'],
  backToNote: ['ノートに戻る', 'Back to note'],
  undo: ['元に戻す', 'Undo'],
  redo: ['やり直す', 'Redo'],
  // The Web version's "Save PDF" wording (src/messages.js) is kept there; Obsidian says "Save as" everywhere.
  savePdf: ['PDFとして保存', 'Save as PDF'],
  savePng: ['PNGとして保存', 'Save as PNG'],
  openMarkdown: ['Markdownファイルを開いてください', 'Open a Markdown file.'],
  stylesMissing: ['Treepadのスタイルを読み込めていません。表示されない場合は、このビューを閉じて開き直すか、Obsidianを再起動してください', 'Treepad\'s styles have not loaded yet. If the tree does not appear, close and reopen this view or restart Obsidian.'],
  sourceModeRequired: ['元のMarkdownを編集モードで開いてから編集してください', 'Open the Markdown note in editing mode to edit the tree.'],
  diskChanged: ['編集中のMarkdownと保存済みファイルが一致しません。保存を確認してから、もう一度操作してください', 'The editor and saved note differ. Check the saved note and try again.'],
  rangeChanged: ['Markdownの編集範囲を照合できなかったため、文書を変更しませんでした', 'The Markdown ranges could not be verified. The note was left unchanged.'],
  editFailed: ['変更を保存できませんでした', 'Could not apply the change.'],
  pdfFontDownloadNote: ['初回のみ、PDF用のフォント（約4MB）をGitHubからダウンロードします。', 'The first PDF downloads the PDF fonts (about 4 MB) from GitHub once.'],
  pdfFontDownloading: ['PDF用のフォントをダウンロードしています…', 'Downloading the PDF fonts…'],
  pdfFontDownloadFailed: ['PDF用のフォントをダウンロードできませんでした。インターネット接続を確認して、もう一度お試しください', 'Could not download the PDF fonts. Check your internet connection and try again.'],
  exportConfirm: ['ノートと同じフォルダーに「{path}」を作成します。', 'This creates "{path}" in the note\'s folder.'],
  exportSave: ['保存', 'Save'],
  exportCancel: ['キャンセル', 'Cancel'],
  exported: ['{path} を保存しました', 'Saved {path}.'],
  multicolorMarksDescription: ['ノードの左のボタンで、重要マークの色を7色から選びます。オフでも付けた色は表示します', 'The button left of a node chooses the mark from seven colors. Colors already set stay visible when this is off.'],
  tagSearchUnavailable: ['タグを検索できません。コアプラグインの「検索」を有効にしてください', 'Tag search is unavailable. Turn on the core Search plugin.'],
} as const;

export function t(key: string, values?: Record<string, string | number>) {
  const own = pluginMessages[key as keyof typeof pluginMessages];
  if (!own) return translate(language, key, values);
  const message = own[language === 'ja' ? 0 : 1];
  return values ? message.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])) : message;
}
