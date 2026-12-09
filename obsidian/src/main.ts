import {Prec, RangeSet, StateEffect, StateField} from '@codemirror/state';
import {Decoration, EditorView, GutterMarker, gutterLineClass, keymap} from '@codemirror/view';
import {
  addIcon, App, editorInfoField, ItemView, MarkdownView, Modal, normalizePath, Notice, Platform, Plugin, PluginSettingTab, requestUrl, Setting, TFile,
  type Editor, type WorkspaceLeaf
} from 'obsidian';
import {documentFilename} from '../../src/document-download.js';
import {decodeMarkdown, prepareTreeEdit, type ParsedDocument, type TreeEdit} from '../../src/engine.js';
import {createTree, type TreeEditor} from '../../src/tree-view.js';
import {linkOfElement, obsidianLinkTarget} from '../../src/links.js';
import {createTreePdf} from '../../src/pdf-export.js';
import {createTreePng} from '../../src/png-export.js';
import {language, t} from './messages';

const VIEW_TYPE = 'treepad-view';
// How long a restored view waits for styles.css before saying so (it keeps waiting; #194).
const STYLE_WAIT_NOTICE_MS = 5000;
// The branch glyph from the Treepad app icon (public/icons/treepad-mark.svg), drawn like Obsidian's line icons.
const ICON = 'treepad';
// The glyph is centered and enlarged to the size of Obsidian's built-in icons, keeping their stroke width.
const ICON_SVG = '<g transform="scale(4.1667) translate(12 12) scale(1.2) translate(-11.25 -12)" fill="none" stroke="currentColor" ' +
  'stroke-linecap="round" stroke-linejoin="round" style="stroke-width:calc(var(--icon-stroke, 2px) / 1.2)">' +
  '<path d="M5 12h5m0 0V5h5m-5 7v7h5M15 5h4M15 19h4"/><circle cx="5" cy="12" r="1.5" fill="currentColor"/></g>';
type Range = {from: number; to: number};
type OwnedRange = Range & {editor: Editor};
type PreviewSection = {start: number; end: number; path: string};
// Phones show the tree as a full-screen tab and switch to the note instead of splitting the screen.
const phoneLayout = () => Platform.isPhone;

// Like the Web version's compact layout, switching to the note marks the node's first line instead of keeping the range selected.
const markTreeLine = StateEffect.define<number>();
const treeLine = StateField.define<number | null>({
  create: () => null,
  update(line, transaction) {
    for (const effect of transaction.effects) if (effect.is(markTreeLine)) return effect.value;
    return transaction.selection || transaction.docChanged ? null : line;
  }
});
const treeLineMarker = new class extends GutterMarker {
  elementClass = 'treepad-tree-line-gutter';
};
const treeLineDecoration = Decoration.line({class: 'treepad-tree-line'});
const treeLineExtension = [
  treeLine,
  EditorView.decorations.compute([treeLine], state => {
    const line = state.field(treeLine);
    return line === null ? Decoration.none : Decoration.set(treeLineDecoration.range(line));
  }),
  gutterLineClass.compute([treeLine], state => {
    const line = state.field(treeLine);
    return RangeSet.of<GutterMarker>(line === null ? [] : [treeLineMarker.range(line)]);
  })
];

type ExportFormat = 'pdf' | 'png';

// SHA-256 of each PDF font, set at build time, so downloaded fonts are checked before use.
declare const TREEPAD_PDF_FONTS: Readonly<Record<string, string>>;
// The community plugin store installs only main.js, manifest.json and styles.css, so the PDF fonts are
// attached to the same GitHub release and downloaded on the first PDF export.
const fontRelease = 'https://github.com/sha264/obsidian-treepad/releases/download';

async function sha256(data: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Confirms the file a tree export will create before writing it to the vault. */
class ExportConfirmModal extends Modal {
  constructor(app: TreepadPlugin['app'], private readonly format: ExportFormat, private readonly path: string,
    private readonly onConfirm: () => void, private readonly downloadsFonts = false) {
    super(app);
  }

  onOpen() {
    const confirm = () => {
      this.close();
      this.onConfirm();
    };
    this.titleEl.setText(t(this.format === 'pdf' ? 'savePdf' : 'savePng'));
    this.contentEl.createEl('p', {text: t('exportConfirm', {path: this.path})});
    if (this.downloadsFonts) this.contentEl.createEl('p', {text: t('pdfFontDownloadNote'), cls: 'treepad-plugin-export-note'});
    new Setting(this.contentEl)
      .addButton(button => button.setButtonText(t('exportCancel')).onClick(() => this.close()))
      .addButton(button => button.setButtonText(t('exportSave')).setCta().onClick(confirm));
    this.scope.register([], 'Enter', event => {
      event.preventDefault();
      confirm();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

class TreepadView extends ItemView {
  private tree: ReturnType<typeof createTree> | null = null;
  private file: TFile | null = null;
  private requestedFile: TFile | null = null;
  private request = 0;
  private revision = 0;
  private text = '';
  private cursor: number | null = null;
  private sourceEditor: Editor | null = null;
  private lastDiskText: string | null = null;
  private ownedRange: OwnedRange | null = null;
  private manualSelectionRequired = false;
  private writing = false;
  private publishing = false;
  private exporting = false;
  private fileLabel: HTMLElement | null = null;
  private readOnlyNotice: HTMLElement | null = null;
  private status: HTMLElement | null = null;
  private noticeTimer = 0;
  private previewRange: Range | null = null;
  private previewFrame = 0;
  private stopWaitingForStyles: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: TreepadPlugin) {
    super(leaf);
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Treepad'; }
  getIcon() { return ICON; }

  async onOpen() {
    this.contentEl.classList.add('treepad-plugin-content');
    this.contentEl.replaceChildren();
    // When the plugin is updated or turned off and on, Obsidian restores this view before it adds the new styles.css
    // (#194). The tree measures its nodes when it lays them out, so it is built once the styles apply, not before.
    const opening = this.request;
    if (!await this.stylesApplied() || opening !== this.request) return;
    const panel = this.contentEl.createDiv('treepad-plugin-view');
    this.fileLabel = panel.createDiv('treepad-plugin-file');
    this.fileLabel.textContent = t('openMarkdown');
    this.readOnlyNotice = panel.createDiv('treepad-plugin-readonly');
    this.readOnlyNotice.textContent = t('sourceModeRequired');
    this.readOnlyNotice.hidden = true;
    const treeHost = panel.createDiv();
    this.status = panel.createDiv('treepad-plugin-status');
    this.status.setAttribute('role', 'status');
    this.status.hidden = true;
    // The shared tree reads the note state through live getters.
    const adapter = Object.defineProperties({
      reveal: (from: number, to: number, focus?: boolean) => this.reveal({from, to}, Boolean(focus) && !phoneLayout()),
      clearTreeSelection: () => this.clearTreeSelection(),
      applyTreeChange: (change: TreeEdit, next?: number | null, focus?: boolean) =>
        this.apply(change, next, Boolean(focus) && !phoneLayout())
    }, {
      text: {get: () => this.text},
      sourceText: {get: () => this.text},
      cursor: {get: () => this.cursor},
      readOnly: {get: () => !this.sourceEditor || this.file !== this.requestedFile},
      treeRemovalActive: {get: () => this.ownedRange !== null},
      treeRemovalEnded: {get: () => this.manualSelectionRequired && this.ownedRange === null}
    }) as TreeEditor;
    this.tree = createTree(treeHost, adapter, {
      t, getLanguage: () => language, toast: (message: string) => this.showToast(message),
      compactTouchLayout: {get matches() { return phoneLayout(); }}, allowTouch: Platform.isMobile,
      preserveHeadingOnCut: true, onAlignment: (align: boolean) => this.plugin.setAlignment(align),
      obsidianSyntax: true, multicolorMarks: this.plugin.markPalette, openLink: (link: HTMLAnchorElement) => this.openLink(link),
      onFinishEditing: (input: HTMLElement) => {
        if (!phoneLayout()) return true;
        // Keep the software keyboard closed instead of moving focus to the hidden note.
        if (activeDocument.activeElement === input) input.blur();
        return false;
      }
    });
    if (Platform.isMobile) {
      // Obsidian's edge swipes and pull-down gesture would otherwise compete with panning the tree.
      for (const type of ['touchstart', 'touchmove'] as const) {
        this.registerDomEvent(treeHost, type, event => event.stopPropagation(), {passive: true});
      }
      const viewport = window.visualViewport;
      if (viewport) {
        const update = () => this.tree?.updateTreeForViewport();
        viewport.addEventListener('resize', update);
        this.register(() => viewport.removeEventListener('resize', update));
      }
    }
    this.tree.setAlignment(this.plugin.alignByDepth);
    this.tree.update();
    for (const format of ['pdf', 'png'] as const) {
      this.addAction(format === 'pdf' ? 'file-text' : 'image',
        t(format === 'pdf' ? 'savePdf' : 'savePng'), () => void this.exportTree(format));
    }
    if (phoneLayout()) this.addAction('pencil', t('backToNote'), () => void this.plugin.showNote(this.requestedFile));
    await this.follow(this.plugin.currentFile());
  }

  /**
   * Resolves true once the plugin's styles.css applies to this view, false if the view closes first. The tree is
   * never laid out without the styles: after a few seconds the view says so and keeps waiting, so styles that
   * arrive late still bring the tree (#194).
   */
  private stylesApplied() {
    const content = this.contentEl, win = content.win;
    const applied = () => win.getComputedStyle(content).getPropertyValue('--treepad-styles').trim() !== '';
    if (applied()) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      let notice: HTMLElement | null = null;
      const finish = (ok: boolean) => {
        observer.disconnect();
        win.clearTimeout(timer);
        notice?.remove();
        this.stopWaitingForStyles = null;
        resolve(ok);
      };
      const observer = new MutationObserver(() => { if (applied()) finish(true); });
      const timer = win.setTimeout(() => {
        notice = content.createDiv({cls: 'treepad-plugin-styles-missing', text: t('stylesMissing')});
        notice.setAttribute('role', 'status');
      }, STYLE_WAIT_NOTICE_MS);
      this.stopWaitingForStyles = () => finish(false);
      observer.observe(content.doc.head, {childList: true, subtree: true, characterData: true, attributes: true});
    });
  }

  async onClose() {
    this.stopWaitingForStyles?.();
    this.request++;
    this.revision++;
    this.tree?.destroy();
    this.clearPreviewSelection();
    this.tree = null;
    this.file = this.requestedFile = null;
    this.sourceEditor = null;
    this.ownedRange = null;
    this.fileLabel = null;
    this.readOnlyNotice = null;
    this.status = null;
    window.clearTimeout(this.noticeTimer);
    this.contentEl.replaceChildren();
  }

  async follow(file: TFile | null) {
    if (!this.tree) return;
    const switched = file !== this.requestedFile;
    if (switched) {
      this.requestedFile = file;
      this.revision++;
      this.sourceEditor = null;
      this.lastDiskText = null;
      this.ownedRange = null;
      this.manualSelectionRequired = false;
      this.cursor = null;
      this.clearPreviewSelection();
      this.tree.reset();
      this.text = '';
      this.file = null;
      this.fileLabel!.textContent = file?.path ?? t('openMarkdown');
      this.tree.update();
    }
    const request = ++this.request;
    const markdown = file && this.plugin.markdownView(file);
    const editor = markdown?.getMode() === 'source' ? markdown.editor : null;
    let text: string;
    try {
      text = editor?.getValue() ?? (file ? await this.app.vault.cachedRead(file) : '');
    } catch {
      if (request === this.request) this.showToast(t('invalidMarkdownFile'));
      return;
    }
    if (!this.tree || request !== this.request) return;
    const opened = this.file !== file || switched;
    const editorChanged = this.sourceEditor !== editor;
    const textChanged = this.text !== text;
    this.file = file;
    this.sourceEditor = editor;
    this.text = text;
    if (editorChanged || opened) {
      if (!opened) this.tree.cancelInteraction();
      this.lastDiskText = editor ? text : null;
      this.ownedRange = null;
      this.manualSelectionRequired = false;
      this.cursor = editor && editor.posToOffset(editor.getCursor('from'));
    }
    const renamed = this.fileLabel!.textContent !== (file?.path ?? t('openMarkdown'));
    this.fileLabel!.textContent = file?.path ?? t('openMarkdown');
    if (opened || renamed) this.tree.setTitle(file?.basename ?? '');
    if (opened || renamed || textChanged || editorChanged) this.tree.update(undefined, !textChanged && !editorChanged && !opened);
    if (opened && !this.tree.fit()) this.tree.queueFit();
    this.syncReadOnlyNotice();
  }

  private syncReadOnlyNotice() {
    // Reading mode, or a non-Markdown file in the note's place, leaves the tree read-only.
    if (this.readOnlyNotice) this.readOnlyNotice.hidden = !this.file || this.sourceEditor !== null;
  }

  private openLink(link: HTMLAnchorElement) {
    const {workspace} = this.app;
    const {tag} = link.dataset;
    const target = linkOfElement(link);
    const linkText = obsidianLinkTarget(link);
    if (linkText !== null) {
      // Obsidian resolves the link as it does one clicked in its editor, and opens it where the current note is shown,
      // not in the tree's pane.
      const note = this.plugin.markdownView(this.file)?.leaf;
      if (note) workspace.setActiveLeaf(note, {focus: false});
      void workspace.openLinkText(linkText, this.file?.path ?? '', note ? false : 'tab');
    } else if (tag) {
      // The public API has no way to open search with a query, so this uses the core Search plugin's
      // undocumented openGlobalSearch, as Obsidian does for tags in notes. If it is missing or Search is
      // turned off, the tree says so instead of failing silently.
      const search = (this.app as unknown as {internalPlugins?: {getPluginById(id: string): {enabled?: boolean, instance?: {openGlobalSearch?(query: string): void}} | null}})
        .internalPlugins?.getPluginById('global-search');
      if (search?.enabled !== false && typeof search?.instance?.openGlobalSearch === 'function') search.instance.openGlobalSearch(`tag:${tag}`);
      else this.showToast(t('tagSearchUnavailable'));
    } else if (target) {
      window.open(link.href, '_blank', 'noopener,noreferrer');
    }
  }

  /** Marks the selected node's first line after switching to the note on a phone. */
  showTreeLine() {
    // Obsidian's documented way to reach the CodeMirror view; the API does not type it.
    // https://docs.obsidian.md/Plugins/Editor/Communicating+with+editor+extensions
    const editor: object | null = this.sourceEditor;
    const view = editor && 'cm' in editor ? (editor as {cm: EditorView}).cm : undefined;
    if (!view || this.cursor === null) return;
    const from = view.state.selection.main.from;
    const line = view.state.doc.lineAt(from).from;
    view.dispatch({selection: {anchor: from}, effects: [markTreeLine.of(line), EditorView.scrollIntoView(line, {y: 'center'})]});
  }

  onEditorUpdate(file: TFile, editor: Editor, text: string, selection: Range) {
    if (this.publishing || !this.tree || this.file !== file || this.requestedFile !== file || this.sourceEditor !== editor) return;
    if (this.ownedRange && (this.text !== text || this.ownedRange.from !== selection.from || this.ownedRange.to !== selection.to)) {
      this.ownedRange = null;
    }
    this.manualSelectionRequired = false;
    this.cursor = selection.from;
    if (this.text !== text) {
      this.text = text;
      this.tree.refreshTree();
    } else if (!this.ownedRange) {
      this.tree.selectFromEditor();
    }
  }

  handleDelete(editor: Editor | undefined, from: number, to: number) {
    const owned = this.ownedRange;
    if (!owned || editor !== owned.editor || owned.from !== from || owned.to !== to || from === to ||
        this.sourceEditor !== editor || this.tree?.editing) return false;
    void this.tree?.deleteSelectedTreeNode(from, to);
    return true;
  }

  refreshIfCurrent(file: TFile) {
    if (file === this.requestedFile && !this.writing) void this.follow(file);
  }

  setAlignment(align: boolean) { this.tree?.setAlignment(align); }
  setMarkPalette(on: boolean) { this.tree?.setMulticolorMarks(on); }

  private selectEditor(editor: Editor, range: Range, focus: boolean, own: boolean) {
    const from = editor.offsetToPos(range.from), to = editor.offsetToPos(range.to);
    this.ownedRange = own && range.from !== range.to ? {...range, editor} : null;
    this.publishing = true;
    try {
      editor.setSelection(from, to);
      editor.scrollIntoView({from, to}, true);
      if (focus) editor.focus();
    } finally {
      this.publishing = false;
    }
  }

  private clearPreviewSelection() {
    this.previewRange = null;
    window.cancelAnimationFrame(this.previewFrame);
    this.plugin.markdownView(this.file)?.previewMode.containerEl
      .querySelectorAll('.treepad-plugin-preview-selected')
      .forEach(element => element.classList.remove('treepad-plugin-preview-selected'));
  }

  private clearTreeSelection() {
    this.clearPreviewSelection();
    const owned = this.ownedRange;
    this.manualSelectionRequired = false;
    if (owned && owned.editor === this.sourceEditor) {
      this.selectEditor(owned.editor, {from: owned.from, to: owned.from}, false, false);
    }
    this.ownedRange = null;
  }

  private reveal(range: Range, focus: boolean) {
    if (!this.file || this.file !== this.requestedFile) return;
    this.clearPreviewSelection();
    this.manualSelectionRequired = false;
    const editor = this.sourceEditor;
    if (editor) {
      if (editor.getValue() === this.text) this.selectEditor(editor, range, focus, true);
      return;
    }
    const view = this.plugin.markdownView(this.file);
    if (view?.getMode() !== 'preview') return;
    const start = this.text.slice(0, range.from).split('\n').length - 1;
    const end = this.text.slice(0, Math.max(range.from, range.to - 1)).split('\n').length - 1;
    this.previewRange = {from: start, to: end};
    if (!this.highlightPreview(view)) view.previewMode.applyScroll(start);
    this.previewRendered(this.file.path);
  }

  previewRendered(path: string) {
    if (this.file?.path !== path || !this.previewRange) return;
    window.cancelAnimationFrame(this.previewFrame);
    this.previewFrame = window.requestAnimationFrame(() => {
      const view = this.plugin.markdownView(this.file);
      if (view?.getMode() === 'preview') this.highlightPreview(view);
    });
  }



  private highlightPreview(view: MarkdownView) {
    const range = this.previewRange;
    if (!range) return false;
    const elements = view.previewMode.containerEl.querySelectorAll<HTMLElement>('*');
    const matches: HTMLElement[] = [];
    for (const element of elements) {
      const lines = this.plugin.previewSection(element);
      if (lines && lines.path === this.file?.path && lines.start <= range.to && lines.end >= range.from) {
        matches.push(element);
      }
    }
    // When Obsidian renders explicit line anchors, prioritize those inside the selected range.
    const anchors = Array.from(view.previewMode.containerEl.querySelectorAll<HTMLElement>('[data-line]'))
      .filter(element => Number(element.dataset.line) >= range.from && Number(element.dataset.line) <= range.to);
    const targets = anchors.length ? anchors : matches;
    for (const target of targets) target.classList.add('treepad-plugin-preview-selected');
    targets[0]?.scrollIntoView({block: 'center'});
    return targets.length > 0;
  }

  private async apply(change: TreeEdit, nextStart?: number | null, focus = true): Promise<ParsedDocument | null> {
    const {file, revision, sourceEditor: editor} = this;
    if (!file || !editor || this.plugin.markdownView(file)?.getMode() !== 'source') throw new Error(t('sourceModeRequired'));
    if (this.writing || file !== this.requestedFile || this.text !== change.before) throw new Error(t('staleTreeEdit'));
    const patch = prepareTreeEdit(editor.getValue(), change);
    if (!patch) return null;
    const path = file.path;
    this.writing = true;
    try {
      const disk = decodeMarkdown(await this.app.vault.readBinary(file));
      if (this.revision !== revision || this.sourceEditor !== editor || file.path !== path ||
          this.plugin.markdownView(file)?.getMode() !== 'source' || editor.getValue() !== change.before) {
        throw new Error(t('staleTreeEdit'));
      }
      // Obsidian saves asynchronously. Successive edits can use its current buffer
      // while the file still contains the previously observed contents.
      if (disk !== change.before && disk !== this.lastDiskText) throw new Error(t('diskChanged'));
      this.lastDiskText = disk;
      const changes = patch.edits.map(({start, end, text}) => {
        const from = editor.offsetToPos(start), to = editor.offsetToPos(end);
        if (editor.getRange({line: 0, ch: 0}, from) !== change.before.slice(0, start) ||
            editor.getRange(from, to) !== change.before.slice(start, end)) throw new Error(t('rangeChanged'));
        return {from, to, text};
      });
      const next = nextStart == null ? undefined : patch.document.nodes.find(node => node.start === nextStart);
      this.publishing = true;
      try {
        editor.transaction({changes});
        const range = next ? {from: next.start, to: next.end} : {from: change.focusOffset, to: change.focusOffset};
        const text = editor.getValue();
        this.text = text;
        this.cursor = range.from;
        this.manualSelectionRequired = nextStart !== undefined;
        if (focus || next) this.selectEditor(editor, range, focus, Boolean(next));
        else this.ownedRange = null;
        return patch.document;
      } finally {
        this.publishing = false;
      }
    } finally {
      this.writing = false;
    }
  }

  private showToast(message: string) {
    const status = this.status;
    if (!status) return;
    window.clearTimeout(this.noticeTimer);
    status.textContent = message;
    status.hidden = false;
    // Obsidian's floating navigation bar on phones covers the bottom of the view.
    const navbar = activeDocument.querySelector<HTMLElement>('.mobile-navbar');
    const overlap = navbar?.offsetParent ? this.contentEl.getBoundingClientRect().bottom - navbar.getBoundingClientRect().top : 0;
    status.style.bottom = overlap > 0 ? `${overlap + 12}px` : '';
    this.noticeTimer = window.setTimeout(() => { status.hidden = true; }, 4000);
  }

  /** Asks before creating the export, because the file is written into the vault immediately. */
  async exportTree(format: ExportFormat) {
    const file = this.file;
    if (!file || this.exporting || !this.tree) return;
    const downloadsFonts = format === 'pdf' && !await this.plugin.hasPdfFonts();
    new ExportConfirmModal(this.app, format, this.exportPath(file, format), () => void this.writeExport(format), downloadsFonts).open();
  }

  private exportPath(file: TFile, format: ExportFormat) {
    const stem = documentFilename(file.basename, format).slice(0, -(format.length + 1));
    const folder = file.parent?.path ?? '';
    let number = 1;
    let path: string;
    do {
      const name = number === 1 ? stem : `${stem} ${number}`;
      path = normalizePath(`${folder}/${name}.${format}`);
      number++;
    } while (this.app.vault.getAbstractFileByPath(path));
    return path;
  }

  private async writeExport(format: ExportFormat) {
    const file = this.file;
    if (!file || this.exporting) return;
    const snapshot = this.tree?.measureExport();
    if (!snapshot) return;
    this.exporting = true;
    try {
      if (format === 'pdf' && !await this.plugin.hasPdfFonts()) this.showToast(t('pdfFontDownloading'));
      const result = format === 'pdf'
        ? await createTreePdf(snapshot.layout, snapshot.bounds, {loadFont: name => this.plugin.readFont(name)})
        : await createTreePng(snapshot.layout, snapshot.bounds);
      const {content} = result;
      const bytes = await new Blob([content as BlobPart]).arrayBuffer();
      // Recheck the name in case a file appeared while the dialog was open.
      const path = this.exportPath(file, format);
      await this.app.vault.createBinary(path, bytes);
      this.showToast(t('exported', {path}));
      if ('missingGlyphs' in result && result.missingGlyphs) this.showToast(t('missingPdfGlyphs'));
    } catch (error) {
      console.error('Treepad tree export:', error);
      const fontFailed = error instanceof Error && error.message === t('pdfFontDownloadFailed');
      this.showToast(fontFailed ? t('pdfFontDownloadFailed') : t(format === 'pdf' ? 'pdfFailed' : 'pngFailed'));
    } finally {
      this.exporting = false;
    }
  }
}

export default class TreepadPlugin extends Plugin {
  private lastView: MarkdownView | null = null;
  private lastFile: TFile | null = null;
  private readonly actionViews = new WeakSet<MarkdownView>();
  private readonly fileActions = new Set<HTMLElement>();
  private readonly previewSections = new WeakMap<HTMLElement, PreviewSection>();
  alignByDepth = false;
  /** Whether the left button of a node opens the color palette instead of toggling the orange mark. */
  markPalette = false;

  async onload() {
    addIcon(ICON, ICON_SVG);
    const data: unknown = await this.loadData();
    const saved = typeof data === 'object' && data !== null ? data as {alignByDepth?: unknown, markPalette?: unknown} : {};
    this.alignByDepth = saved.alignByDepth === true;
    this.markPalette = saved.markPalette === true;
    this.addSettingTab(new TreepadSettingTab(this.app, this));
    this.registerView(VIEW_TYPE, leaf => new TreepadView(leaf, this));
    this.registerMarkdownPostProcessor((element, context) => {
      const section = context.getSectionInfo(element);
      if (section) {
        this.previewSections.set(element, {start: section.lineStart, end: section.lineEnd, path: context.sourcePath});
        for (const view of this.views()) view.previewRendered(context.sourcePath);
      }
    });
    this.addRibbonIcon(ICON, t('openTree'), () => void this.activateView());
    this.addCommand({id: 'open-tree-view', name: t('openTree'), callback: () => void this.activateView()});
    for (const format of ['pdf', 'png'] as const) {
      this.addCommand({
        id: `export-tree-${format}`,
        name: t(format === 'pdf' ? 'savePdf' : 'savePng'),
        checkCallback: checking => {
          const view = this.views()[0];
          if (!view) return false;
          if (!checking) void view.exportTree(format);
          return true;
        }
      });
    }
    this.registerEditorExtension([
      treeLineExtension,
      EditorView.updateListener.of(update => {
        if (!update.docChanged && !update.selectionSet) return;
        const info = update.state.field(editorInfoField, false);
        if (!info?.file || !info.editor || this.markdownView(info.file)?.editor !== info.editor) return;
        for (const view of this.views()) view.onEditorUpdate(info.file, info.editor, update.state.doc.toString(), update.state.selection.main);
      }),
      Prec.highest(keymap.of(['Backspace', 'Delete'].map(key => ({
        key,
        run: view => {
          const editor = view.state.field(editorInfoField, false)?.editor;
          const {from, to} = view.state.selection.main;
          return this.views().some(tree => tree.handleDelete(editor, from, to));
        }
      }))))
    ]);
    this.registerEvent(this.app.workspace.on('file-open', file => {
      if (file?.extension === 'md') this.follow(file);
    }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      if (leaf?.view instanceof MarkdownView && leaf.view.file) {
        this.lastView = leaf.view;
        this.follow(leaf.view.file);
      }
    }));
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      this.installMarkdownActions();
      this.follow(this.currentFile());
    }));
    const refresh = (file: unknown) => {
      if (file instanceof TFile) for (const view of this.views()) view.refreshIfCurrent(file);
    };
    this.registerEvent(this.app.vault.on('modify', refresh));
    this.registerEvent(this.app.vault.on('rename', refresh));
    this.registerEvent(this.app.vault.on('delete', file => {
      if (file === this.lastFile) this.follow(null);
    }));
    this.app.workspace.onLayoutReady(() => {
      this.installMarkdownActions();
      this.follow(this.currentFile());
    });
  }

  onunload() {
    for (const element of this.fileActions) element.remove();
    this.fileActions.clear();
    // Leave tree views open: Obsidian restores them in place when the plugin is updated or re-enabled.
  }

  setAlignment(align: boolean) {
    this.alignByDepth = align;
    for (const view of this.views()) view.setAlignment(align);
    this.saveSettings();
  }

  setMarkPalette(on: boolean) {
    this.markPalette = on;
    for (const view of this.views()) view.setMarkPalette(on);
    this.saveSettings();
  }

  private saveSettings() {
    void this.saveData({alignByDepth: this.alignByDepth, markPalette: this.markPalette})
      .catch(() => new Notice(t('editFailed')));
  }

  /** Where the PDF fonts are downloaded from; tests point it at a local server. */
  fontBaseUrl = '';

  private fontPath(name: string) {
    return normalizePath(`${this.manifest.dir ?? ''}/fonts/${name}.ttf.gz`);
  }

  /** Whether the Japanese PDF font is already in the plugin folder, so a PDF export needs no download. */
  async hasPdfFonts() {
    return this.app.vault.adapter.exists(this.fontPath('NotoSansJP-Regular'));
  }

  /**
   * Returns a PDF font from the plugin folder, downloading it from the plugin's GitHub release first when it
   * is missing or damaged. The download is checked against the digest recorded at build time.
   */
  async readFont(name: string): Promise<ArrayBuffer> {
    const expected = TREEPAD_PDF_FONTS[name];
    if (!expected) throw new Error(`Unknown PDF font: ${name}`);
    const {adapter} = this.app.vault;
    const path = this.fontPath(name);
    if (await adapter.exists(path)) {
      const saved = await adapter.readBinary(path);
      if (await sha256(saved) === expected) return saved;
    }
    let data: ArrayBuffer;
    try {
      const base = this.fontBaseUrl || `${fontRelease}/${this.manifest.version}/`;
      data = (await requestUrl({url: `${base}${name}.ttf.gz`})).arrayBuffer;
    } catch (error) {
      throw new Error(t('pdfFontDownloadFailed'), {cause: error});
    }
    if (await sha256(data) !== expected) throw new Error(t('pdfFontDownloadFailed'));
    const folder = normalizePath(`${this.manifest.dir ?? ''}/fonts`);
    if (!await adapter.exists(folder)) await adapter.mkdir(folder);
    await adapter.writeBinary(path, data);
    return data;
  }

  previewSection(element: HTMLElement) { return this.previewSections.get(element); }

  currentFile() {
    const active = this.app.workspace.getActiveFile();
    return active?.extension === 'md' ? active : this.lastFile;
  }

  markdownView(file: TFile | null) {
    if (!file) return null;
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active?.file === file) return active;
    const leaves = this.app.workspace.getLeavesOfType('markdown');
    if (this.lastView?.file === file && leaves.some(leaf => leaf.view === this.lastView)) return this.lastView;
    return leaves.map(leaf => leaf.view).find(view => view instanceof MarkdownView && view.file === file) as MarkdownView | undefined;
  }

  private views() {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).map(leaf => leaf.view)
      .filter((view): view is TreepadView => view instanceof TreepadView);
  }

  private follow(file: TFile | null) {
    this.lastFile = file;
    for (const view of this.views()) void view.follow(file);
  }

  private installMarkdownActions() {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || this.actionViews.has(view)) continue;
      this.actionViews.add(view);
      this.fileActions.add(view.addAction(ICON, t('openFileTree'), () => void this.activateView(view.file)));
    }
  }

  async showNote(file: TFile | null) {
    if (!file) return;
    const view = this.markdownView(file);
    const leaf = view?.leaf ?? this.app.workspace.getLeaf('tab');
    if (!view) await leaf.openFile(file, {active: true, state: {mode: 'source'}});
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, {focus: false});
    // Scroll after the note's tab is visible so CodeMirror can measure it.
    window.requestAnimationFrame(() => { for (const tree of this.views()) tree.showTreeLine(); });
  }

  private async activateView(file = this.currentFile()) {
    const {workspace} = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE)[0];
    // As in the Web version, desktops place the tree beside the note; phones switch between full-screen tabs.
    const note = this.markdownView(file)?.leaf;
    const leaf = existing ?? (phoneLayout() ? workspace.getLeaf('tab')
      : note ? workspace.createLeafBySplit(note, 'vertical') : workspace.getLeaf('split', 'vertical'));
    if (!leaf) {
      new Notice(t('openFailed'));
      return;
    }
    if (leaf.view instanceof TreepadView) workspace.setActiveLeaf(leaf, {focus: false});
    else await leaf.setViewState({type: VIEW_TYPE, active: true});
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof TreepadView) await leaf.view.follow(file);
  }
}

class TreepadSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: TreepadPlugin) {
    super(app, plugin);
  }

  display() {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName(t('multicolorMarks'))
      .setDesc(t('multicolorMarksDescription'))
      .addToggle(toggle => toggle.setValue(this.plugin.markPalette).onChange(on => this.plugin.setMarkPalette(on)));
  }
}
