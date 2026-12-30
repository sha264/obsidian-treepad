import {reconcileOrderedSiblingSwap} from './ordered-sibling-normalization.js';
import {isolateHistory, redo, undo} from '@codemirror/commands';
import {Prec, RangeSet, StateEffect, StateField, type ChangeDesc, type EditorState, type Transaction} from '@codemirror/state';
import {Decoration, EditorView, GutterMarker, gutterLineClass, keymap} from '@codemirror/view';
import {
  addIcon, App, editorInfoField, FileSystemAdapter, getIcon, getLinkpath, ItemView, MarkdownView, Menu, Modal, normalizePath, Notice, Platform, Plugin, PluginSettingTab, requestUrl, sanitizeHTMLToDom, Scope, Setting, TFile, View,
  type Editor, type SettingDefinitionItem, type ViewState, type ViewStateResult, type WorkspaceLeaf
} from 'obsidian';
import {attachBranchExportFormats} from '../../src/branch-export-format.js';
import {documentFilename} from '../../src/document-download.js';
import {canReadClipboard,canReviewSubtreeRecovery} from '../../src/subtree-clipboard.js';
import {decodeMarkdown, prepareTreeEdit, type ParsedDocument, type TreeEdit} from '../../src/engine.js';
import {diagrams} from '../../src/diagram.js';
import {math} from '../../src/math.js';
import {createTree, type TreeEditor} from '../../src/tree-view.js';
import type {KeptText} from '../../src/tree-text-editor.js';
import {linkOfElement, obsidianLinkTarget} from '../../src/links.js';
import {createTreePdf} from '../../src/pdf-export.js';
import {createTreePng} from '../../src/png-export.js';
import {fromKeyboard} from '../../src/drawing-svg.js';
import {createInternalClipboardStore} from './internal-clipboard-store.js';
import {createClipboardRecoveryAccess} from './clipboard-recovery-access.js';
import {makeTreeThumbnail,normalizeTreeExportPhoto} from '../../src/local-image-preview.js';
import {createImageByteRate,createTurns,photoRetryAfter} from '../../src/local-image-budget.js';
import {decodeVaultImage,findVaultImage,isVaultImage,readVaultImage} from './vault-images.js';
import {createContainedRasterReader} from './contained-raster-reader.js';
import {language, t} from './messages';

const VIEW_TYPE = 'treepad-view';
// How long a restored view waits for styles.css before saying so (it keeps waiting; #194).
const STYLE_WAIT_NOTICE_MS = 5000;
// Files that arrive together (a paste, a sync) are looked up once.
const IMAGE_REFRESH_MS = 300;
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

// The id Obsidian saves with each tab in the workspace layout. getLeafById is public, but the API does not type the id;
// without it, the tree simply starts without a known note tab.
const leafId = (leaf: WorkspaceLeaf | null): string | null => {
  const id = (leaf as {id?: unknown} | null)?.id;
  return typeof id === 'string' ? id : null;
};
const shownPath = (leaf: WorkspaceLeaf) => leaf.getViewState().state?.file;

// Obsidian's documented way to reach the CodeMirror view; the API does not type it.
// https://docs.obsidian.md/Plugins/Editor/Communicating+with+editor+extensions
const editorView = (editor: Editor | null): EditorView | undefined => {
  const value: object | null = editor;
  return value && 'cm' in value ? (value as {cm: EditorView}).cm : undefined;
};

// The tree's Undo and Redo run the note editor's own history (@codemirror/commands, the instance Obsidian provides to
// plugins), so they share their steps with the note's Undo and Redo instead of keeping a second history (#174).
type HistorySide = 'undo' | 'redo';
const historyCommands = {undo, redo} as const;
const historyIcons = {undo: 'undo-2', redo: 'redo-2'} as const;
/** Whether the note's history has a step to undo or redo, without applying it. */
const canRunHistory = (side: HistorySide, state: EditorState) =>
  historyCommands[side]({state, dispatch: (_: Transaction) => {}});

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
// The exports in the tree's ⋯ menu, in order.
const exportIcons = [['pdf', 'file-text'], ['png', 'image']] as const;
const exportLabel = (format: ExportFormat) => format === 'pdf' ? 'savePdf' : 'savePng';

// SHA-256 of each PDF font, set at build time, so downloaded fonts are checked before use.
declare const TREEPAD_PDF_FONTS: Readonly<Record<string, string>>;
// The community plugin store installs only main.js, manifest.json and styles.css, so the PDF fonts are downloaded on the
// first PDF export from a GitHub release of their own, whose tag is set at build time (scripts/plugin-build-options.mjs).
declare const TREEPAD_PDF_FONT_RELEASE: string;
const fontRelease = 'https://github.com/sha264/obsidian-treepad/releases/download';

async function sha256(data: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

type BranchExportFormat = ExportFormat | 'svg';
type BranchExportSnapshot = NonNullable<ReturnType<ReturnType<typeof createTree>['measureExport']>>;

// Obsidian's full-tree export keeps its confirmation. The new scoped preview uses the same native Modal/Setting.
class BranchExportModal extends Modal {
  constructor(app: TreepadPlugin['app'], private readonly preview: string,
    private readonly save: (format: BranchExportFormat) => Promise<void>) { super(app); }
  onOpen() {
    this.titleEl.setText(t('exportBranch'));
    this.contentEl.createEl('img', {cls:'treepad-plugin-branch-preview', attr:{src:this.preview,alt:t('exportBranch')}});
    let chosen: BranchExportFormat = 'png';
    let busy=false;
    const formats=this.contentEl.createDiv({cls:'treepad-plugin-branch-formats'});
    attachBranchExportFormats(formats,t('branchExportFormat'),chosen,value=>{chosen=value;});
    const controls=new Setting(this.contentEl);
    controls.addButton(button=>button.setButtonText(t('exportCancel')).onClick(()=>{if(!busy)this.close();}));
    controls.addButton(button=>button.setButtonText(t('exportSave')).setCta().onClick(async()=>{
      if(busy)return;
      busy=true;button.setDisabled(true);
      try {await this.save(chosen); this.close();}
      catch {button.setDisabled(false);}
      finally {busy=false;}
    }));
  }
  onClose(){this.contentEl.empty();}
}

/** Confirms the file a tree export will create before writing it to the vault. */
class ExportConfirmModal extends Modal {
  constructor(app: TreepadPlugin['app'], private readonly title: string, private readonly path: string,
    private readonly onConfirm: () => void, private readonly downloadsFonts = false) {
    super(app);
  }

  onOpen() {
    const confirm = () => {
      this.close();
      this.onConfirm();
    };
    this.titleEl.setText(this.title);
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

/** The system clipboard's text, with the HTML that marks Treepad's own copies. Asks only once on iOS. */
async function readClipboard() {
  const items = await navigator.clipboard.read();
  const read = async (type: string) => {
    const item = items.find(each => each.types.includes(type));
    return item ? (await item.getType(type)).text() : '';
  };
  return {text: await read('text/plain'), html: await read('text/html')};
}

/** Read one item so a Treepad marker cannot be paired with a different item's text. */
async function readProtectedIosClipboardItem() {
  const items = await navigator.clipboard.read();
  const item = items.find(each => each.types.includes('text/plain'));
  if (!item) return {text: '', html: ''};
  const text = await (await item.getType('text/plain')).text();
  const html = item.types.includes('text/html') ? await (await item.getType('text/html')).text() : '';
  return {text, html};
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
  private readonly calloutIcons = new Map<string, Element | null>();
  /** The tree and its exports read together: on phones and tablets one image at a time is in memory at its full size. */
  private readonly imageTurns = createTurns(Platform.isMobile ? 1 : 2);
  private readonly admitLocalImageBytes = createImageByteRate();
  private historyActions: Record<HistorySide, HTMLElement> | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: TreepadPlugin) {
    super(leaf);
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Treepad'; }
  getIcon() { return ICON; }
  get shownFile() { return this.requestedFile; }

  /** Saved in the workspace layout, so the tree shows the same note after Obsidian restarts (#237). */
  getState() {
    return {...super.getState(), file: this.requestedFile?.path ?? null, noteTab: leafId(this.plugin.noteTab())};
  }

  async setState(state: unknown, result: ViewStateResult) {
    await super.setState(state, result);
    const {file: path, noteTab} = (state ?? {}) as {file?: unknown, noteTab?: unknown};
    // A note that was renamed or deleted while Obsidian was closed is not replaced by a guess: the tree asks for one.
    const file = typeof path === 'string' ? this.app.vault.getFileByPath(path) : null;
    if (file?.extension === 'md') await this.plugin.restoreTree(this, file, typeof noteTab === 'string' ? noteTab : null);
  }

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
    // Obsidian's hotkeys would take these keys of the tree (open a link in a new tab, rename the file) before it does.
    // A key of the view's own scope that handles nothing goes on to the focused element.
    this.scope = new Scope(this.app.scope);
    this.scope.register(['Mod'], 'Enter', () => {});
    this.scope.register([], 'F2', () => {});
    // The shared tree reads the note state through live getters.
    const adapter = Object.defineProperties({
      reveal: (from: number, to: number, focus?: boolean) => this.reveal({from, to}, Boolean(focus) && !phoneLayout()),
      clearTreeSelection: () => this.clearTreeSelection(),
      applyTreeChange: (change: TreeEdit, next?: number | null, focus?: boolean, siblingSwap?: boolean) =>
        this.apply(change, next, Boolean(focus) && !phoneLayout(), siblingSwap)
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
      internalSubtreeClipboard: this.plugin.internalClipboardActive,
      allowExternalParagraphPaste: true,
      mirrorInternalNodeCopy: this.plugin.internalClipboardActive,
      protectedIosNodeCut: this.plugin.internalClipboardActive,
      clipboardRecoveryAccess: this.plugin.clipboardRecoveryAccess,
      readProtectedIosNodeClipboard: this.plugin.internalClipboardActive && typeof navigator.clipboard?.read === 'function' ? readProtectedIosClipboardItem : null,
      durableSubtreeClipboard: this.plugin.internalClipboardActive ? this.plugin.internalClipboardStore : null,
      allowImageClipboard: () => !Platform.isMobile,
      allowPointerBranchExport: true, exportBranch: capture => void this.previewBranchExport(capture),
      preserveHeadingOnCut: true, readClipboard: !this.plugin.internalClipboardActive && canReadClipboard() ? readClipboard : null, onAlignment: (align: boolean) => this.plugin.setAlignment(align),
      embedImages: true,
      canResolveLocalImage: (target: string) => {
        const image = this.vaultImagePath(target);
        // A label drawn again before the refresh does not hide that the image changed since it was read.
        if (!this.shownImages.has(target)) this.shownImages.set(target, image);
        return image !== null;
      },
      resolveLocalImage: target => this.resolveVaultLocalImage(target),
      // What is read is a thumbnail already; an empty one is an image that could not be decoded.
      makeImageThumbnail: async image => image instanceof Blob && image.size ? image : null,
      exportRasterImages: {
        scope: () => this.requestedFile?.path ?? null,
        read: target => this.resolveVaultLocalImage(target),
        normalize: source => normalizeTreeExportPhoto(source, true),
        // Each image is a thumbnail of at most 320 × 200 pixels. The reads are spread over time (createImageByteRate).
        maxCount: 300, maxBytes: 48 * 1024 * 1024, timeout: 120_000
      },
      obsidianSyntax: true, obsidianMarkdown: true, calloutIcon: (type: string) => this.calloutIcon(type), multicolorMarks: this.plugin.markPalette, showBlocks: this.plugin.showBlocks, math, diagrams, documentKey: () => this.requestedFile?.path ?? '',
      saveDrawing: (svg: string, kind: 'diagram' | 'formula') => this.saveDrawing(svg, kind),
      showDrawingMenu: (event: MouseEvent, items: {label: string, run: () => void}[]) => this.showDrawingMenu(event, items), keptText: this.plugin.keptText, openLink: (link: HTMLAnchorElement | SVGAElement) => this.openLink(link),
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
    this.registerEvent(this.app.workspace.on('css-change', () => this.calloutIcons.clear()));
    this.tree.setAlignment(this.plugin.alignByDepth);
    this.tree.update();
    // Every device has the same header: Undo, Redo and Obsidian's ⋯, with Back to note first on phones. The exports
    // are in the ⋯ menu (onPaneMenu). Obsidian places each new action before the earlier ones, so they are added from
    // right to left.
    const action = (side: HistorySide) => {
      const element = this.addAction(historyIcons[side], t(side), () => void this.runHistory(side));
      element.addClass('treepad-plugin-history');
      element.dataset.treepadHistory = side;
      return element;
    };
    const redoElement = action('redo');
    this.historyActions = {undo: action('undo'), redo: redoElement};
    if (phoneLayout()) this.addAction('pencil', t('backToNote'), () => void this.plugin.showNote(this.requestedFile));
    // Opening and closing a node editor changes whether the history can run.
    for (const type of ['focusin', 'focusout'] as const) {
      this.registerDomEvent(treeHost, type, () => window.requestAnimationFrame(() => this.syncHistoryActions()));
    }
    await this.follow(this.plugin.currentFile());
  }

  /** The icon of a type of callout, as the theme and the snippets set it (`--callout-icon`: an icon's name, or an SVG). */
  private calloutIcon(type: string) {
    let icon = this.calloutIcons.get(type);
    if (icon === undefined) {
      const probe = this.contentEl.createDiv({cls: 'callout treepad-plugin-callout-probe', attr: {'data-callout': type}});
      const value = probe.win.getComputedStyle(probe).getPropertyValue('--callout-icon').trim().replace(/^(['"])(.*)\1$/s, '$2');
      probe.remove();
      icon = value.startsWith('<svg') ? sanitizeHTMLToDom(value).querySelector('svg') : getIcon(value);
      this.calloutIcons.set(type, icon);
    }
    const shown = icon?.cloneNode(true) as SVGSVGElement | undefined;
    shown?.setAttribute('aria-hidden', 'true');
    return shown ?? null;
  }

  onPaneMenu(menu: Menu, source: string) {
    super.onPaneMenu(menu, source);
    for (const [format, icon] of exportIcons) {
      menu.addItem(item => item.setTitle(t(exportLabel(format))).setIcon(icon).setSection('action')
        .onClick(() => void this.exportTree(format)));
    }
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
    this.historyActions = null;
    window.clearTimeout(this.noticeTimer);
    this.contentEl.replaceChildren();
  }

  async follow(file: TFile | null) {
    if (!this.tree) return;
    const switched = file !== this.requestedFile;
    if (switched) {
      this.requestedFile = file;
      this.syncHistoryActions();
      this.revision++;
      this.sourceEditor = null;
      this.lastDiskText = null;
      this.ownedRange = null;
      this.manualSelectionRequired = false;
      this.cursor = null;
      this.clearPreviewSelection();
      this.tree.reset();
      this.shownImages.clear();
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
    if (opened || renamed) {
      this.tree.setTitle(file?.basename ?? '');
      this.app.workspace.requestSaveLayout();
    }
    if (opened || renamed || textChanged || editorChanged) this.tree.update(undefined, !textChanged && !editorChanged && !opened);
    if (opened && !this.tree.fit()) this.tree.queueFit();
    this.syncReadOnlyNotice();
    this.syncHistoryActions();
  }

  private syncReadOnlyNotice() {
    // Reading mode, or a non-Markdown file in the note's place, leaves the tree read-only.
    if (this.readOnlyNotice) this.readOnlyNotice.hidden = !this.file || this.sourceEditor !== null;
  }

  private openLink(link: HTMLAnchorElement | SVGAElement) {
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
    } else if (target?.kind === 'external' && 'href' in target && typeof target.href === 'string') {
      window.open(target.href, '_blank', 'noopener,noreferrer');
    }
  }

  /** Marks the selected node's first line after switching to the note on a phone. */
  showTreeLine() {
    const view = editorView(this.sourceEditor);
    if (!view || this.cursor === null) return;
    const from = view.state.selection.main.from;
    const line = view.state.doc.lineAt(from).from;
    view.dispatch({selection: {anchor: from}, effects: [markTreeLine.of(line), EditorView.scrollIntoView(line, {y: 'center'})]});
  }

  onEditorUpdate(file: TFile, editor: Editor, text: string, selection: Range, changes: ChangeDesc) {
    if (this.file === file && this.requestedFile === file && this.sourceEditor === editor && !changes.empty) this.tree?.trackChange(changes);
    if (this.publishing || !this.tree || this.file !== file || this.requestedFile !== file || this.sourceEditor !== editor) return;
    if (this.ownedRange && (this.text !== text || this.ownedRange.from !== selection.from || this.ownedRange.to !== selection.to)) {
      this.ownedRange = null;
    }
    this.manualSelectionRequired = false;
    this.cursor = selection.from;
    if (this.text !== text) {
      this.text = text;
      // Typing redraws the tree when it pauses (#436).
      this.tree.queueUpdate();
    } else if (!this.ownedRange) {
      this.tree.selectFromEditor();
    }
    this.syncHistoryActions();
  }

  /**
   * The note editor whose history the tree's Undo and Redo may run now, or null while they must not: the tree follows
   * the requested note, the note is shown in editing mode by the very editor the tree read (not a replaced one, such
   * as after the note's tab was closed and opened again), and no node is being renamed. `whileWriting` is for the
   * check made again by a running Undo or Redo, which itself holds the tree's write.
   */
  private historyTarget(whileWriting = false) {
    const {file, sourceEditor: editor} = this;
    if (!this.tree || !file || !editor || file !== this.requestedFile || (this.writing && !whileWriting) ||
        this.tree.editing) return null;
    const markdown = this.plugin.markdownView(file);
    if (markdown?.getMode() !== 'source' || markdown.editor !== editor) return null;
    const view = editorView(editor);
    return view ? {file, editor, view} : null;
  }

  private syncHistoryActions() {
    if (!this.historyActions) return;
    const target = this.historyTarget();
    for (const side of ['undo', 'redo'] as const) {
      const enabled = Boolean(target && canRunHistory(side, target.view.state));
      const element = this.historyActions[side];
      // aria-disabled keeps the button in place and announced; the click checks again before running.
      element.toggleClass('is-disabled', !enabled);
      element.setAttribute('aria-disabled', String(!enabled));
    }
  }

  /**
   * Undoes or redoes one step of the note's history from the tree, with the same checks as a tree edit: the tree
   * shows the editor's text and the saved file matches it or the text last confirmed. The editor applies the step
   * without taking focus, so the tree stays in front and the keyboard stays closed; the tree then follows the editor.
   */
  private async runHistory(side: HistorySide) {
    const target = this.historyTarget();
    if (!target || !canRunHistory(side, target.view.state)) return;
    const {file, editor, view} = target, {revision} = this, before = this.text, path = file.path;
    if (editor.getValue() !== before) {
      this.showToast(t('staleTreeEdit'));
      return;
    }
    this.writing = true;
    this.syncHistoryActions();
    try {
      const disk = decodeMarkdown(await this.app.vault.readBinary(file));
      // The note, its editor or its text may have changed while the file was read: run only on the same editor and
      // text, so the step never lands on another note or on an editor that has replaced this one.
      const current = this.historyTarget(true);
      if (this.revision !== revision || current?.file !== file || current.editor !== editor || current.view !== view ||
          file.path !== path || editor.getValue() !== before || this.text !== before || !canRunHistory(side, view.state)) {
        this.showToast(t('staleTreeEdit'));
        return;
      }
      if (disk !== before && disk !== this.lastDiskText) {
        this.showToast(t('diskChanged'));
        return;
      }
      this.lastDiskText = disk;
      this.tree?.cancelInteraction();
      historyCommands[side](view);
    } catch (error) {
      console.error('Treepad history:', error);
      this.showToast(t('editFailed'));
    } finally {
      this.writing = false;
      this.syncHistoryActions();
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
  setShowBlocks(on: boolean) { this.tree?.setShowBlocks(on); }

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

  private async apply(change: TreeEdit, nextStart?: number | null, focus = true, siblingSwap = false): Promise<ParsedDocument | null> {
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
        return {from, to, text, start, end};
      });
      const view = editorView(editor);
      const next = nextStart == null ? undefined : patch.document.nodes.find(node => node.start === nextStart);
      this.publishing = true;
      try {
        // One tree edit is one step of the note's history: CodeMirror would otherwise join it with an adjacent edit
        // made within half a second, such as the next tree edit or typing in the note.
        if (view) {
          view.dispatch({changes: changes.map(({start, end, text}) => ({from: start, to: end, insert: text})),
            annotations: isolateHistory.of('full')});
        } else {
          editor.transaction({changes: changes.map(({from, to, text}) => ({from, to, text}))});
        }
        const text = editor.getValue();
        const prepared = siblingSwap && text !== patch.document.text
          ? reconcileOrderedSiblingSwap(patch.document, text, change.focusOffset) ?? patch.document
          : patch.document;
        const offset = prepared.treeFocusOffset ?? change.focusOffset;
        const range = next ? {from: next.start, to: next.end} : {from: offset, to: offset};
        this.text = text;
        this.cursor = range.from;
        this.manualSelectionRequired = nextStart !== undefined;
        if (focus || next) this.selectEditor(editor, range, focus, Boolean(next));
        else this.ownedRange = null;
        return prepared;
      } finally {
        this.publishing = false;
      }
    } finally {
      this.writing = false;
      this.syncHistoryActions();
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
    const valid=this.pinTreeExport(file);
    const downloadsFonts = format === 'pdf' && !await this.plugin.hasPdfFonts();
    if(!valid())return;
    new ExportConfirmModal(this.app, t(exportLabel(format)), this.exportPath(file, format), () => void this.writeExport(format,file,valid), downloadsFonts).open();
  }

  /**
   * Saves one diagram or formula of the tree as SVG next to the note (docs/SPEC.md#本文のブロック), after the same
   * confirmation as the tree's exports. The SVG is made when the menu item is chosen, so a later change does not alter it.
   */
  saveDrawing(svg: string, kind: 'diagram' | 'formula') {
    const file = this.file;
    if (!file) return;
    const suffix = t(kind === 'diagram' ? 'svgDiagramName' : 'svgFormulaName');
    new ExportConfirmModal(this.app, t('saveSvg'), this.exportPath(file, 'svg', suffix), () => void this.writeDrawing(file, svg, suffix)).open();
  }

  private async writeDrawing(file: TFile, svg: string, suffix: string) {
    if (this.file !== file) {
      this.showToast(t('exportDocumentChanged'));
      return;
    }
    try {
      // Recheck the name in case a file appeared while the dialog was open.
      const path = this.exportPath(file, 'svg', suffix);
      await this.app.vault.create(path, svg);
      this.showToast(t('exported', {path}));
    } catch (error) {
      console.error('Treepad SVG export:', error);
      this.showToast(t('svgFailed'));
    }
  }

  /** Obsidian's own context menu for a drawing of the tree; from the context menu key it opens at the drawing. */
  private showDrawingMenu(event: MouseEvent, items: {label: string, run: () => void}[]) {
    const menu = new Menu();
    for (const {label, run} of items) menu.addItem(item => item.setTitle(label).setIcon('image').onClick(run));
    const node = event.target instanceof Element ? event.target.closest('.node') ?? event.target : null;
    if (fromKeyboard(event) && node) {
      const box = node.getBoundingClientRect();
      menu.showAtPosition({x: box.left, y: box.top + Math.min(box.height, 24)});
    } else menu.showAtMouseEvent(event);
  }

  private exportPath(file: TFile, format: ExportFormat | 'svg', suffix = '') {
    const stem = documentFilename(suffix ? `${file.basename} ${suffix}` : file.basename, format).slice(0, -(format.length + 1));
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

  /** The thumbnail of an image of the note: null when there is none, empty when it could not be decoded. */
  private resolveVaultLocalImage(target: string) {
    return this.imageTurns(async () => {
      const image = await this.readVaultLocalImage(target);
      return image instanceof Blob ? await vaultThumbnail(image) ?? new Blob([]) : image;
    });
  }

  private async readVaultLocalImage(target: string) {
    const source = this.requestedFile;
    const requestRevision = this.revision;
    if (!source) return null;
    try {
      const read = vaultImageReader(this.app);
      if (!read) return null;
      let retryAfter:number|null=0;
      const blob = await readVaultImage(this.app,source,target,vaultFiles,read,bytes=>{
        if(this.requestedFile!==source || this.revision!==requestRevision)return false;
        if(this.admitLocalImageBytes(bytes))return true;
        retryAfter=this.admitLocalImageBytes.retryAfter(bytes);
        return false;
      });
      if(retryAfter)return photoRetryAfter(retryAfter);
      return this.tree && source === this.requestedFile && this.revision===requestRevision ? blob : null;
    } catch {return null}
  }

  private imageRefresh = 0;
  /** The path each image of the tree had when it was first drawn since the last refresh, or null without a file to show. */
  private readonly shownImages = new Map<string, string | null>();
  /** The files that came, changed or went since the last refresh. */
  private readonly changedFiles = new Set<string>();
  /** The path of the image file a target of the shown note means, or null when there is none to show. */
  private vaultImagePath(target: string) {
    return findVaultImage(this.app, this.requestedFile, target, vaultFiles)?.path ?? null;
  }

  /** After a file of the vault came, changed or went: an attachment can sync later than its note, for example. */
  queueImageRefresh(path: string) {
    this.changedFiles.add(path);
    this.scheduleImageRefresh();
  }

  private scheduleImageRefresh() {
    window.clearTimeout(this.imageRefresh);
    this.imageRefresh = window.setTimeout(() => {
      if (this.tree?.editing) return this.scheduleImageRefresh();
      // A target means another file now, or the file it means was written, whatever its date and size say.
      const changed = [...this.shownImages].some(([target, path]) => this.vaultImagePath(target) !== path || path !== null && this.changedFiles.has(path));
      this.changedFiles.clear();
      if (!changed) return;
      this.shownImages.clear();
      this.tree?.refreshImages();
    }, IMAGE_REFRESH_MS);
  }

  private pinTreeExport(file: TFile) {
    const {tree,revision,text}=this, path=file.path;
    return () => Boolean(tree && this.tree===tree && !tree.editing && this.file===file &&
      this.requestedFile===file && this.revision===revision && this.text===text && file.path===path);
  }

  private async previewBranchExport(capture: () => Promise<BranchExportSnapshot | null>) {
    const file=this.file;
    if(!file || this.exporting)return;
    const valid=this.pinTreeExport(file);
    this.exporting=true;
    try{
      const snapshot=await capture();
      if(!snapshot || !valid())return;
      const {content:png}=await createTreePng(snapshot.layout,snapshot.bounds);
      const preview=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result));
        reader.onerror=()=>reject(reader.error ?? new Error('The branch preview could not be read'));
        reader.readAsDataURL(png);
      });
      if(!valid())return;
      new BranchExportModal(this.app,preview,async(format)=>{
        if(!valid()){this.showToast(t('exportDocumentChanged'));throw new Error('Document changed');}
        try{
          if(format==='pdf'&&!await this.plugin.hasPdfFonts())this.showToast(t('pdfFontDownloading'));
          const result=format==='png'?{content:png}:format==='svg'
            ? (await import('../../src/tree-svg-export.js')).createTreeSvg(snapshot.layout,snapshot.bounds)
            : await createTreePdf(snapshot.layout,snapshot.bounds,{loadFont:name=>this.plugin.readFont(name),language});
          const bytes=await new Blob([result.content as BlobPart]).arrayBuffer();
          if(!valid())throw Error('Document changed');
          const path=this.exportPath(file,format,'branch');
          await this.app.vault.createBinary(path,bytes);
          this.showToast(t('exported',{path}));
          if('missingGlyphs' in result && result.missingGlyphs)this.showToast(t('missingPdfGlyphs'));
        }catch(error){
          this.showToast(t(format==='svg'?'svgFailed':format==='pdf'?'pdfFailed':'pngFailed'));
          throw error;
        }
      }).open();
    }catch(error){if(valid())this.showToast(t(error instanceof Error && error.name==='TreeRasterExportError'?'imageExportIncomplete':'pngFailed'));}
    finally{this.exporting=false;}
  }

  private async writeExport(format: ExportFormat, file: TFile, valid: () => boolean) {
    if (!valid()){this.showToast(t('exportDocumentChanged'));return;}
    if (this.exporting) return;
    this.exporting = true;
    try {
      await this.tree?.drawn();
      // Another note can be opened meanwhile: the tree then shows that one, which is not what was to be exported.
      if (!valid()) {
        this.showToast(t('exportDocumentChanged'));
        return;
      }
      const snapshot = await this.tree?.capturePhotoExport(null,valid);
      if (!snapshot || !valid()) return;
      if (format === 'pdf' && !await this.plugin.hasPdfFonts()) this.showToast(t('pdfFontDownloading'));
      const result = format === 'pdf'
        ? await createTreePdf(snapshot.layout, snapshot.bounds, {loadFont: name => this.plugin.readFont(name), language})
        : await createTreePng(snapshot.layout, snapshot.bounds);
      const {content} = result;
      const bytes = await new Blob([content as BlobPart]).arrayBuffer();
      if (!valid()){this.showToast(t('exportDocumentChanged'));return;}
      // Recheck the name in case a file appeared while the dialog was open.
      const path = this.exportPath(file, format);
      await this.app.vault.createBinary(path, bytes);
      this.showToast(t('exported', {path}));
      if ('missingGlyphs' in result && result.missingGlyphs) this.showToast(t('missingPdfGlyphs'));
    } catch (error) {
      console.error('Treepad tree export:', error);
      const fontFailed = error instanceof Error && error.message === t('pdfFontDownloadFailed');
      if(valid())this.showToast(t(error instanceof Error && error.name==='TreeRasterExportError'?'imageExportIncomplete':fontFailed?'pdfFontDownloadFailed':format==='pdf'?'pdfFailed':'pngFailed'));
    } finally {
      this.exporting = false;
    }
  }
}

/** What finds the images of a note (vault-images.js), from Obsidian's API. */
const vaultFiles = {getLinkpath, isFile: (file: unknown): file is TFile => file instanceof TFile};
const vaultThumbnail = (image: Blob) => makeTreeThumbnail(image, {decode: (blob: ImageBitmapSource) => decodeVaultImage(blob as Blob)});

/**
 * How the app reads the bytes of a vault image. On phones and tablets a vault is a folder the system gives the app, and
 * Obsidian's own API reads it. On desktop, where a link in the vault can lead out of it, the file is checked first.
 */
function vaultImageReader(app: App) {
  const disk = app.vault.adapter;
  if (Platform.isDesktopApp) return disk instanceof FileSystemAdapter ? desktopRasterReader(disk) : null;
  return (file: TFile) => app.vault.readBinary(file);
}

/**
 * Reads vault images with the containment checks of contained-raster-reader.js, which need Node.js and so only run in
 * the desktop app. Obsidian's desktop plugin loader exposes CommonJS require in this renderer; a dynamic node: import is
 * not available under its renderer URL scheme.
 */
function desktopRasterReader(disk: FileSystemAdapter) {
  if (Platform.isDesktopApp) {
    const {promises: fs, constants} = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    return createContainedRasterReader(fs, path, constants, disk.getBasePath(), (file: TFile) => disk.getFullPath(file.path));
  }
  return null;
}

export default class TreepadPlugin extends Plugin {
  private lastView: MarkdownView | null = null;
  private lastFile: TFile | null = null;
  /** The tab whose note the tree follows. It is known by the tab itself, never guessed from a file name. */
  private noteLeaf: WorkspaceLeaf | null = null;
  private loadingLeaf: WorkspaceLeaf | null = null;
  private showingNote: TFile | null = null;
  private readonly actionViews = new WeakSet<MarkdownView>();
  private readonly fileActions = new Set<HTMLElement>();
  private readonly previewSections = new WeakMap<HTMLElement, PreviewSection>();
  alignByDepth = false;
  /** Whether the left button of a node opens the color palette instead of toggling the orange mark. */
  markPalette = false;
  /** Text typed in the tree that could not be written to its note, which outlives the view. */
  readonly keptText: KeptText[] = [];
  /** Whether the tree shows the text between headings and list items too. On until it is turned off. */
  showBlocks = true;
  /** Active mode is frozen until the plugin is loaded again; pending gestures keep their mode. */
  internalClipboardActive = false;
  readonly internalClipboardStore = createInternalClipboardStore();
  readonly clipboardRecoveryAccess = createClipboardRecoveryAccess(this.internalClipboardStore);
  private legacyInternalClipboardSetting: boolean | undefined;
  private settingsWrite: Promise<void> = Promise.resolve();

  async onload() {
    addIcon(ICON, ICON_SVG);
    const data: unknown = await this.loadData();
    const saved = typeof data === 'object' && data !== null ? data as {alignByDepth?: unknown, markPalette?: unknown, showBlocks?: unknown, internalClipboard?: unknown} : {};
    this.alignByDepth = saved.alignByDepth === true;
    this.markPalette = saved.markPalette === true;
    this.showBlocks = saved.showBlocks !== false;
    this.legacyInternalClipboardSetting = typeof saved.internalClipboard === 'boolean' ? saved.internalClipboard : undefined;
    this.internalClipboardActive = Platform.isIosApp || this.legacyInternalClipboardSetting === true;
    this.addSettingTab(new TreepadSettingTab(this.app, this));
    void this.clipboardRecoveryAccess.refresh();
    this.registerDomEvent(window, 'focus', () => void this.clipboardRecoveryAccess.refresh());
    this.registerDomEvent(document, 'visibilitychange', () => {
      if (document.hidden) this.clipboardRecoveryAccess.cancel();
      else void this.clipboardRecoveryAccess.refresh();
    });
    this.addCommand({
      id: 'review-pending-treepad-cut',
      name: t('internalClipboardRecoveryTitle'),
      checkCallback: checking => {
        if (!this.clipboardRecoveryAccess.available()) return false;
        if (!checking) void this.showInternalClipboardRecovery();
        return true;
      }
    });
    this.registerView(VIEW_TYPE, leaf => new TreepadView(leaf, this));
    this.registerMarkdownPostProcessor((element, context) => {
      const section = context.getSectionInfo(element);
      if (section) {
        this.previewSections.set(element, {start: section.lineStart, end: section.lineEnd, path: context.sourcePath});
        for (const view of this.views()) view.previewRendered(context.sourcePath);
      }
    });
    this.reuseNoteTab();
    this.addRibbonIcon(ICON, t('openTree'), () => void this.activateView());
    this.addCommand({id: 'open-tree-view', name: t('openTree'), callback: () => void this.activateView()});
    for (const format of ['pdf', 'png'] as const) {
      this.addCommand({
        id: `export-tree-${format}`,
        name: t(exportLabel(format)),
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
        for (const view of this.views()) view.onEditorUpdate(info.file, info.editor, update.state.doc.toString(), update.state.selection.main, update.changes);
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
      this.clipboardRecoveryAccess.watchNote(file?.extension==='md'?file.path:null);
      if (file?.extension === 'md') this.follow(file);
    }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      if (leaf?.view instanceof MarkdownView && leaf.view.file) {
        this.clipboardRecoveryAccess.watchNote(leaf.view.file.path);
        this.lastView = leaf.view;
        this.pairNote(leaf);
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
      this.pairActiveNote();
      this.follow(this.currentFile());
      // Obsidian also reports every file it finds while it starts, before this.
      const images = (file: unknown, oldPath?: unknown) => {
        if (!(file instanceof TFile) || !isVaultImage(file) && typeof oldPath !== 'string') return;
        for (const view of this.views()) view.queueImageRefresh(file.path);
      };
      this.registerEvent(this.app.vault.on('create', images));
      this.registerEvent(this.app.vault.on('modify', images));
      this.registerEvent(this.app.vault.on('rename', images));
      this.registerEvent(this.app.vault.on('delete', images));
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
    void this.saveSettings().catch(() => new Notice(t('editFailed')));
  }

  setMarkPalette(on: boolean) {
    this.markPalette = on;
    for (const view of this.views()) view.setMarkPalette(on);
    void this.saveSettings().catch(() => new Notice(t('editFailed')));
  }

  setShowBlocks(on: boolean) {
    this.showBlocks = on;
    for (const view of this.views()) view.setShowBlocks(on);
    void this.saveSettings().catch(() => new Notice(t('editFailed')));
  }

  async showInternalClipboardRecovery() {
    const targetKey=this.currentFile()?.path;
    const review=this.clipboardRecoveryAccess.beginReview(targetKey);
    if(!canReviewSubtreeRecovery()){
      this.clipboardRecoveryAccess.dismissReview(review);
      new Notice(t('clipboardBusy'));return;
    }
    try {
      const pending = await this.internalClipboardStore.recovery();
      if(!this.clipboardRecoveryAccess.isReviewing(review)||this.currentFile()?.path!==targetKey)return;
      if (!pending) {
        this.clipboardRecoveryAccess.dismissReview(review);
        void this.clipboardRecoveryAccess.refresh();
        new Notice(t('internalClipboardRecoveryEmpty'));return;
      }
      const modal = new Modal(this.app);
      modal.onClose=()=>this.clipboardRecoveryAccess.dismissReview(review);
      modal.setTitle(t('internalClipboardRecoveryTitle'));
      modal.contentEl.createEl('p', {text:t('internalClipboardRecoveryWarning')});
      const source = modal.contentEl.createEl('textarea', {text:pending.original});
      source.readOnly = true;
      source.setAttribute('aria-label', t('internalClipboardRecoveryTitle'));
      source.rows = 7;
      new Setting(modal.contentEl)
        .addButton(button => button.setButtonText(t('exportCancel')).onClick(() => modal.close()))
        .addButton(button => button.setButtonText(t('internalClipboardRecoveryUse')).setCta().onClick(async () => {
          button.setDisabled(true);
          try {
            if(!canReviewSubtreeRecovery()){new Notice(t('clipboardBusy'));button.setDisabled(false);return;}
            if(!targetKey||this.currentFile()?.path!==targetKey){new Notice(t('pasteTargetChanged'));button.setDisabled(false);return;}
            this.clipboardRecoveryAccess.arm(review,pending.id);
            modal.close();
            new Notice(t('internalClipboardRecoverySaved'));
          } catch {
            new Notice(t('internalClipboardRecoveryPending'));
            button.setDisabled(false);
          }
        }));
      modal.open();
    } catch { this.clipboardRecoveryAccess.dismissReview(review);new Notice(t('internalClipboardStorageFailed')); }
  }

  private saveSettings() {
    const write = this.settingsWrite.then(() => this.saveData({
      alignByDepth: this.alignByDepth, markPalette: this.markPalette, showBlocks: this.showBlocks,
      ...(this.legacyInternalClipboardSetting !== undefined && {internalClipboard: this.legacyInternalClipboardSetting})
    }));
    this.settingsWrite = write.catch(() => {});
    return write;
  }

  /** Where the PDF fonts are downloaded from; tests point it at a local server. */
  fontBaseUrl = '';

  private fontPath(name: string) {
    return normalizePath(`${this.manifest.dir ?? ''}/fonts/${name}.ttf.gz`);
  }

  /** Check the default text font and the current locale’s preferred CJK font before confirming export. */
  async hasPdfFonts() {
    const names = ['NotoSansJP-Regular'];
    if (language === 'zh-Hans') names.push('NotoSansSC-Regular');
    if (language === 'zh-Hant') names.push('NotoSansTC-Regular');
    const present = await Promise.all(names.map(name => this.app.vault.adapter.exists(this.fontPath(name))));
    return present.every(Boolean);
  }

  /**
   * Returns a PDF font from the plugin folder, downloading it from the fonts' GitHub release first when it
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
      const base = this.fontBaseUrl || `${fontRelease}/${TREEPAD_PDF_FONT_RELEASE}/`;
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

  private isMainTab(leaf: WorkspaceLeaf) {
    let found = false;
    this.app.workspace.iterateRootLeaves(candidate => { if (candidate === leaf) found = true; });
    return found;
  }

  private pairNote(leaf: WorkspaceLeaf) {
    const tab = this.isMainTab(leaf) ? leaf : null;
    if (tab === this.noteLeaf) return;
    this.noteLeaf = tab;
    this.app.workspace.requestSaveLayout();
  }

  private pairActiveNote() {
    const note = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (note?.file) this.pairNote(note.leaf);
  }

  /** The tab paired with the tree, or null once it is closed. */
  noteTab() {
    return this.noteLeaf && this.isMainTab(this.noteLeaf) ? this.noteLeaf : null;
  }

  /**
   * Shows the saved note in a tree that Obsidian restored, unless a note is already open in front. Obsidian leaves
   * background tabs unloaded after a restart, so the tree's own note tab is loaded too: the tree edits through it.
   */
  async restoreTree(view: TreepadView, file: TFile, noteTab: string | null) {
    const current = this.currentFile();
    if (!current) this.lastFile = file;
    const {workspace} = this.app;
    const following = view.follow(current ?? file);
    // The other tabs may not exist yet while the layout is being restored.
    workspace.onLayoutReady(() => {
      // Another note may have been opened, or the tree closed, in the meantime.
      if (view.shownFile !== file) return;
      const saved = noteTab === null ? null : workspace.getLeafById(noteTab);
      if (!this.noteTab() && saved && !(saved.view instanceof TreepadView)) this.pairNote(saved);
      const tab = this.noteTab() ?? this.tabShowing(file);
      if (!tab) return;
      // If the tab cannot be loaded, the tree still shows the saved file, read-only; Back to note tries again.
      void this.loadTab(tab).catch((error: unknown) => console.error('Treepad note tab:', error))
        .then(() => view.refreshIfCurrent(file));
    });
    await following;
  }

  private tabShowing(file: TFile) {
    const paired = this.noteTab();
    const tabs = this.app.workspace.getLeavesOfType('markdown').filter(leaf => shownPath(leaf) === file.path);
    return tabs.find(leaf => leaf === paired) ?? tabs[0] ?? null;
  }

  private async loadTab(leaf: WorkspaceLeaf) {
    if (!leaf.isDeferred) return;
    this.loadingLeaf = leaf;
    try {
      await leaf.loadIfDeferred();
    } finally {
      if (this.loadingLeaf === leaf) this.loadingLeaf = null;
    }
  }

  /**
   * On phones, opens a file picked while the tree is in front in the tree's note tab, as Obsidian does on desktops.
   * Obsidian reuses the visible tab of each tab group, but a phone has one group and the tree is its visible tab, so
   * every file would get a new tab (#237). The API has no other way to choose the tab, so this wraps getLeaf and only
   * answers requests for an existing tab; everything else, including a new tab, goes to Obsidian unchanged.
   */
  private reuseNoteTab() {
    const {workspace} = this.app;
    const own = Object.prototype.hasOwnProperty.call(workspace, 'getLeaf');
    // Called with the caller's own `this` below.
    const original = Reflect.get(workspace, 'getLeaf') as (this: unknown, ...args: unknown[]) => WorkspaceLeaf;
    let active = true;
    const reusable = () => {
      try {
        return this.reusableNoteTab();
      } catch (error) {
        // Opening a file must never depend on this: Obsidian chooses the tab.
        console.error('Treepad note tab:', error);
        return null;
      }
    };
    const wrapped = function (this: unknown, ...args: unknown[]) {
      const tab = active && !args[0] ? reusable() : null;
      if (!tab) return original.apply(this, args);
      // Like Obsidian's own choice of an existing tab, this brings it to the front.
      workspace.setActiveLeaf(tab);
      return tab;
    };
    workspace.getLeaf = wrapped;
    this.register(() => {
      active = false;
      // If another plugin has wrapped getLeaf since, its wrapper stays and this one only passes calls on.
      if (Reflect.get(workspace, 'getLeaf') !== wrapped) return;
      if (own) workspace.getLeaf = original;
      else delete (workspace as Partial<typeof workspace>).getLeaf;
    });
  }

  private reusableNoteTab() {
    const {workspace} = this.app;
    // Obsidian uses the active view itself when it can show files. A drawer view such as Search may be active instead,
    // so the tree counts as in front when it is the visible main tab.
    if (!phoneLayout() || workspace.getActiveViewOfType(View)?.navigation) return null;
    const front = workspace.getMostRecentLeaf()?.view;
    if (!(front instanceof TreepadView) || !front.shownFile) return null;
    const tab = this.noteTab();
    // A tab that is still loading would ignore the file.
    return tab && !tab.isDeferred && tab !== this.loadingLeaf && !tab.getViewState().pinned ? tab : null;
  }

  async showNote(file: TFile | null) {
    // A second tap waits for the first: Obsidian ignores a file opened in a tab that is still opening one.
    if (!file || this.showingNote === file) return;
    this.showingNote = file;
    try {
      await this.switchToNote(file);
    } finally {
      if (this.showingNote === file) this.showingNote = null;
    }
  }

  private async switchToNote(file: TFile) {
    const {workspace} = this.app;
    const front = workspace.getMostRecentLeaf();
    const before = new Set<WorkspaceLeaf>();
    workspace.iterateRootLeaves(tab => { before.add(tab); });
    let leaf = this.markdownView(file)?.leaf ?? this.tabShowing(file);
    let previous: {view: ViewState, place: unknown} | null = null;
    // While the note loads, the person may go to another tab, close this one or open another note in it. What they did
    // last stays: the note loads in the background and comes to the front once, and nothing moves after that.
    let expected = front;
    const closed = () => {
      let open = false;
      workspace.iterateAllLeaves(candidate => { if (candidate === leaf) open = true; });
      return !open;
    };
    const otherNote = () => {
      const shown = leaf && shownPath(leaf);
      return Boolean(previous && shown && shown !== file.path && shown !== previous.view.state?.file);
    };
    const movedOn = () => {
      const now = workspace.getMostRecentLeaf();
      return closed() || otherNote() || (now !== expected && now !== leaf);
    };
    try {
      if (!leaf) {
        const paired = this.noteTab();
        leaf = paired && !paired.getViewState().pinned ? paired : workspace.getLeaf('tab');
        // Obsidian brings a new tab to the front at once.
        expected = workspace.getMostRecentLeaf();
      }
      await this.loadTab(leaf);
      if (movedOn()) return;
      if (shownPath(leaf) !== file.path) {
        previous = {view: leaf.getViewState(), place: leaf.getEphemeralState()};
        await leaf.openFile(file, {active: false, state: {mode: 'source'}});
        if (movedOn()) return;
        // Obsidian does not reject when it cannot read the note: it leaves the tab empty.
        if (shownPath(leaf) !== file.path) throw new Error(`${file.path} did not open`);
      }
      workspace.setActiveLeaf(leaf, {focus: false});
      expected = leaf;
      // Opens the drawer if the note is in one.
      await workspace.revealLeaf(leaf);
      if (movedOn()) return;
    } catch (error) {
      console.error('Treepad note tab:', error);
      if (!leaf || closed()) return;
      // The tabs go back to what they showed and the tree stays in front, so Back to note can be tried again.
      new Notice(t('noteOpenFailed'));
      const other = otherNote();
      if (!other && front && this.isMainTab(front) && workspace.getMostRecentLeaf() === expected) workspace.setActiveLeaf(front, {focus: false});
      if (other) return;
      if (!before.has(leaf)) leaf.detach();
      else if (previous) {
        // As for Obsidian's own Back, popstate keeps the failed view out of the tab's history; the API does not type it.
        // Without the saved icon and title, Obsidian loads the view now instead of when the tab is next shown.
        const {type, state} = previous.view;
        const view: ViewState & {popstate: boolean} = {type, state, active: false, popstate: true};
        await leaf.setViewState(view, previous.place)
          .catch((failure: unknown) => console.error('Treepad note tab:', failure));
      }
      return;
    }
    // Scroll after the note's tab is visible so CodeMirror can measure it.
    window.requestAnimationFrame(() => { for (const tree of this.views()) tree.showTreeLine(); });
  }

  private async activateView(file = this.currentFile()) {
    const {workspace} = this.app;
    this.pairActiveNote();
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
    // A tree that Obsidian restored in the background opens with the note it was saved with.
    else await leaf.setViewState({...(leaf.isDeferred ? leaf.getViewState() : {}), type: VIEW_TYPE, active: true});
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof TreepadView) await leaf.view.follow(file ?? this.currentFile());
  }
}

class TreepadSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: TreepadPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: t('showBlocks'),
        desc: t('showBlocksDescription'),
        render: setting => { setting.addToggle(toggle => toggle.setValue(this.plugin.showBlocks).onChange(on => this.plugin.setShowBlocks(on))); },
      },
      {
        name: t('multicolorMarks'),
        desc: t('multicolorMarksDescription'),
        render: setting => { setting.addToggle(toggle => toggle.setValue(this.plugin.markPalette).onChange(on => this.plugin.setMarkPalette(on))); },
      },

    ];
  }
}
