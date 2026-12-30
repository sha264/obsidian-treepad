import {attachTreeExportRasters} from './tree-raster-export.js';
import {carryFolds} from './callout-folds.js';
import {createNearImageLoader,makeTreeThumbnail} from './local-image-preview.js';
import {createImageBudget,createImagePresentation,imageRetryDelay} from './local-image-budget.js';
import {createDraftNode, createTreeRoot, createTreeView, layoutTree, subtreeBounds} from './tree-layout.js';
import {markHidden, openExternalLink, positionTreeElements, renderTreeBlock, renderTreeLabel} from './tree-dom.js';
import {measureTreeForExport} from './tree-export-layout.js';
import {classifyProtectedIosPaste, copySubtree, cutSubtreeToClipboard, getSubtreePaste, readDurableSubtreePaste, readSubtreePaste, subtreeClipboardMessage} from './subtree-clipboard.js';
import {appendControlIcon, clipboardControls, fitNodeInput, makeTaskCheckbox} from './tree-controls.js';
import {attachDesktopTreeInput, attachTouchTreeInput, createTreeViewport} from './tree-viewport.js';
import {createTreeMotion} from './tree-motion.js';
import {createDiagramNavigation, diagramControl} from './diagram-links.js';
import {createLinkPopover} from './tree-link-popover.js';
import {createDrawingMenu, drawingsAt, drawingSvg, drawingSelector, fromKeyboard} from './drawing-svg.js';
import {drawingPng} from './drawing-image.js';
import {imageClipboard, writeTreePngClipboard, writeTreeSvgClipboard} from './tree-image-clipboard.js';
import {createTextEditor} from './tree-text-editor.js';
import {EditError, parseDocument, findNode, addChild, addSibling, appendDocument, assertTreeEditable, clearDocument, copySubtreeText, cutSubtree, deleteNode, editText, nodeWithBlocks, nextSiblingAfterRemoval, renameNode, taskMarker, toggleTask, toggleNodeImportance, setNodeMark, markColors, pasteMarkdownBranch, pasteSubtree, pasteSubtreeAt, moveNode, moveNodeUp, moveNodeDown, previousSwappableSibling, nextSwappableSibling, nodeDropDestination, treeEditKeepsText} from './engine.js';

/**
 * @typedef {object} TreeEditor
 * @property {string} text
 * @property {string} sourceText
 * @property {boolean} readOnly
 * @property {number | null} cursor
 * @property {boolean} treeRemovalActive
 * @property {boolean} treeRemovalEnded
 * @property {(start: number, end: number, focus: boolean) => void} reveal
 * @property {() => void} clearTreeSelection
 * @property {(change: import('./engine.js').TreeEdit, next?: number | null, focus?: boolean, siblingSwap?: boolean) => import('./engine.js').ParsedDocument | null | Promise<import('./engine.js').ParsedDocument | null>} applyTreeChange
 */
/**
 * What a node shows besides or in place of its title where the tree shows blocks (docs/SPEC.md#本文のブロック): the text of
 * a block, the text that goes on from the title of a heading or an item, or the other block an item starts with. null for
 * a title alone.
 * @param {any} node
 */
function nodeBody(node) {
  if (node.type === 'block') return node;
  // A heading of one line in an item is its title.
  return node.body && !node.body.hidden && (node.body.kind !== 'heading' || node.body.raw.includes('\n')) ? node.body : null;
}
/** Whether a node shows its body alone: a block, or an item that starts with one (its title is the block's first line). */
const bodyOnly = node => node.type === 'block' || Boolean(nodeBody(node) && node.body.kind !== 'paragraph');
// A redraw reuses an element only for a node with the same parts.
// The first line of a block and as much as fits beside the pointer.
const blockSummary = raw => raw.split('\n', 1)[0].slice(0, 60) + (raw.length > 60 || raw.includes('\n') ? '…' : '');
const elementKind = node => node.type === 'block' ? `block:${node.kind === 'paragraph' ? 'paragraph' : 'other'}` : node.type;
const markColorName = color => `mark${color[0].toUpperCase()}${color.slice(1)}`;
let markPaletteCount = 0;
/** @param {HTMLElement} element @param {string | undefined} color */
function setMarkColor(element, color) {
  if (color) setData(element, 'mark', color);
  else if ('mark' in element.dataset) delete element.dataset.mark;
}
// A redraw writes only values that differ: writing an attribute, even its own value, invalidates the style of every
// element a selector on that attribute could match, and in a large tree that recalculation dominates each keystroke (#436).
/** @param {Element} element @param {string} name @param {string} value */
function setAttribute(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
/** @param {HTMLElement} element @param {string} key @param {string|number} value */
function setData(element, key, value) {
  const text = String(value);
  if (element.dataset[key] !== text) element.dataset[key] = text;
}
/** @param {HTMLButtonElement | HTMLInputElement} element @param {boolean} disabled */
function setDisabled(element, disabled) {
  if (element.disabled !== disabled) element.disabled = disabled;
}
/** @param {Element} element @param {string} name */
function removeAttribute(element, name) {
  if (element.hasAttribute(name)) element.removeAttribute(name);
}
// Numbers the node editors of every tree in the page, for the id their labels refer to.
let nodeEditorId = 0;

/** @param {HTMLElement} root @param {TreeEditor} editor */
export function createTree(root, editor, {t, getLanguage, toast, compactTouchLayout,
  onEditingChange = (_active) => {}, onUpdate = () => {}, onFinishEditing = (_input) => true,
  onAlignment = (_align) => {}, matchTreeText = null, showAlignmentControl = true, documentKey = () => '', keptText, onUnsavedText = (_unsaved) => {}, allowTouch = true, preserveHeadingOnCut = false, readClipboard = /** @type {(() => Promise<{text: string, html: string}>) | null} */ (null), keepElementIds = false, diagramContext = null,
  readWebNodeClipboard = null, webClipboardWriteGuard = null,
  allowExternalParagraphPaste = false,
  allowTreeLock = false, initiallyTreeLocked = false, onTreeLockChange = (_locked) => true,
  obsidianSyntax = false, obsidianMarkdown = false, calloutIcon = /** @type {((type: string) => Element | null) | null} */ (null), embedImages = false, makeImageThumbnail = makeTreeThumbnail, multicolorMarks = false, showBlocks = false, canResolveLocalImage = (_path) => true, resolveLocalImage = /** @type {((source: string) => Promise<Blob|null|{retryAfter:number}|undefined>) | null} */ (null), math = /** @type {import('./tree-dom.js').MathRenderer | null} */ (null), diagrams = /** @type {import('./tree-dom.js').DiagramRenderer | null} */ (null),
  drawingFormats = ['svg'],
  internalSubtreeClipboard = false,
  mirrorInternalNodeCopy = false,
  protectedIosNodeCut = false,
  holdUnacknowledgedProtectedCut = false,
  requireDurableNodeCut = false,
  blockUnreadableHostNodePaste = false,
  invalidateProtectedCutOnBlur = false,
  clipboardRecoveryAccess = /** @type {{cancel:()=>void,refresh:()=>Promise<void>,ticket:(key:string)=>any,paste:(ticket:any,current:()=>boolean,apply:(entry:any)=>any)=>Promise<boolean>}|null} */ (null),
  readProtectedIosNodeClipboard = /** @type {(() => Promise<{text:string,html:string}>) | null} */ (null),
  durableSubtreeClipboard = /** @type {import('./subtree-clipboard.js').DurableSubtreeClipboard|null} */ (null),
  allowImageClipboard = () => false,
  allowSvgImageClipboard = () => false,
  imageClipboardBinding = () => null,
  exportRasterImages = /** @type {{scope:()=>string|null,read:(target:string)=>Promise<Blob|null|{retryAfter:number}|undefined>,normalize:(source:Blob,displayed:boolean)=>Promise<{width:number,height:number,bytes:Uint8Array}|null>,maxCount?:number,maxBytes?:number,timeout?:number}|null} */ (null),
  allowPointerBranchExport = false,
  exportBranch = /** @type {((capture: () => Promise<ReturnType<typeof measureExport>>) => void) | null} */ (null),
  saveDrawing = /** @type {((svg: string, kind: 'diagram' | 'formula', source?: unknown, format?: string) => void) | null} */ (null),
  showDrawingMenu = /** @type {((event: MouseEvent, items: {label: string, run: () => void}[]) => void) | null} */ (null), openLink = (link) => { if (link.dataset.linkKind === 'external') openExternalLink(link.getAttribute('href')); }}) {
  root.classList.add("treepad-tree");
  // Build the frame with DOM calls; Obsidian's plugin guidelines ask plugins to avoid innerHTML.
  const make = (tag, attributes = {}, children = []) => {
    const element = (tag === 'svg' || tag === 'path') ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value === true ? '' : value);
    element.append(...children);
    return element;
  };
  root.replaceChildren(make('div', {class: 'previewbody', id: 'viewport', 'data-i18n-aria-label': 'treeNavigation'}, [
    make('div', {class: 'previewtools'}, [
      ...(showAlignmentControl?[make('label', {class: 'tree-alignment'}, [
        make('span', {'data-i18n': 'alignTreeByDepth'}),
        make('input', {class: 'treepad-switch tree-alignment-switch', id: 'treeAlignment', type: 'checkbox', role: 'switch'})
      ])]:[]),
      ...(matchTreeText?[make('div',{class:'tree-find'},[
        make('div',{class:'tree-find-field'},[
          make('svg',{viewBox:'0 0 20 20','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':'1.6'},[
            make('path',{d:'M12.9 12.9 17 17m-2.5-8.2a5.7 5.7 0 1 1-11.4 0 5.7 5.7 0 0 1 11.4 0'})
          ]),
          make('input',{id:'treeFindInput',type:'text',role:'searchbox',autocomplete:'off',spellcheck:'false',maxlength:'160',enterkeyhint:'search',
            'data-i18n-aria-label':'treeFindLabel'}),
          make('button',{id:'treeFindClear',class:'tree-find-clear',type:'button',hidden:true,
            'data-i18n-aria-label':'treeFindClear','data-i18n-title':'treeFindClear'},[
            make('svg',{viewBox:'0 0 20 20','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round'},[
              make('path',{d:'m6 6 8 8m0-8-8 8'})
            ])
          ])
        ]),
        make('span',{id:'treeFindCount',class:'tree-find-count','aria-live':'polite'},['0/0']),
        ...[['Previous','M12 5l-5 5 5 5'],['Next','M8 5l5 5-5 5']].map(([direction,d])=>
          make('button',{id:'treeFind'+direction,class:'tree-find-step',type:'button',disabled:true,
            'data-i18n-aria-label':'treeFind'+direction,'data-i18n-title':'treeFind'+direction},[
            make('svg',{viewBox:'0 0 20 20','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':'1.8',
              'stroke-linecap':'round','stroke-linejoin':'round'},[make('path',{d})])
          ]))
      ])]:[]),
      make('span', {class: 'hint node-stats', id: 'nodeCount'}),
      ...(allowTreeLock ? [make('button', {class: 'tree-lock-toggle', id: 'treeLockToggle', type: 'button',
        'aria-pressed': String(initiallyTreeLocked), 'data-i18n-aria-label': 'treeEditLock', 'data-i18n-title': 'treeEditLock'}, [
        make('svg', {viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor',
          'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'}, [
          make('path', {d: 'M5 11h14v10H5z M12 15v2'}),
          make('path', {class: 'tree-lock-open', d: 'M9 11V7a3 3 0 0 1 6 0'}),
          make('path', {class: 'tree-lock-closed', d: 'M9 11V7a3 3 0 0 1 6 0v4'})
        ])
      ])] : []),
      make('button', {class: 'zoomlabel', id: 'zoomLabel', type: 'button'}, ['100%'])
    ]),
    make('div', {class: 'stage', id: 'stage'}, [
      make('svg', {class: 'wires', id: 'wires', 'aria-hidden': 'true'}),
      make('div', {id: 'nodesLayer'})
    ]),
    make('div', {class: 'empty', id: 'empty', role: 'status', hidden: true}),
    make('div', {class: 'touch-node-actions', id: 'touchNodeActions', hidden: true},
      ['touchImportanceAction', 'touchChildAction', 'touchSiblingAction', 'touchClipboard']
        .map(id => make('div', {class: 'touch-control-position', id}))),
    make('div', {class: 'diagram-link-menu', id: 'diagramLinkMenu', role: 'dialog', hidden: true}),
    make('div', {class: 'tree-link-popover', id: 'treeLinkPopover', hidden: true}, [
      // The outline follows the button so that its pressed fill can follow `.tree-link-open:active` (tree.css).
      make('button', {class: 'tree-link-open', type: 'button', 'data-i18n': 'openLink'}),
      make('svg', {class: 'tree-link-shape', 'aria-hidden': 'true'}, [make('path')])
    ]),
    make('div', {class: 'drawing-menu', id: 'drawingMenu', role: 'menu', hidden: true}),
    make('div', {class: 'mark-palette', id: 'markPalette', role: 'group', 'data-i18n-aria-label': 'markColors', hidden: true}, [
      ...markColors.map(color => make('button', {class: 'mark-swatch', type: 'button', 'data-mark': color,
        'aria-pressed': 'false', 'data-i18n-aria-label': markColorName(color), 'data-i18n-title': markColorName(color)}, [
        make('svg', {viewBox: '0 0 16 16', 'aria-hidden': 'true'}, [])
      ])),
      // The last cell: a colorless swatch that removes the mark.
      make('button', {class: 'mark-clear', type: 'button',
        'data-i18n-aria-label': 'clearMarkColor', 'data-i18n-title': 'clearMarkColor'})
    ])
  ]));
  const parts = new Map([...root.querySelectorAll('[id]')].map(element => [element.id, element]));
  if (!keepElementIds) for (const element of parts.values()) element.removeAttribute('id');
  const $ = id => parts.get(id);
  const viewport = $('viewport'), stage = $('stage');
  const nodesLayer = $('nodesLayer'), wires = $('wires');
  const codeCopyStatus=make('span',{class:'tp-code-copy-status',role:'status','aria-atomic':'true'});
  viewport.append(codeCopyStatus);
  const events = new AbortController();
  const {signal} = events;
  const treeAlignment = $('treeAlignment');
  let alignByDepth = false;
  const treeFind=$('treeFindInput'), treeFindCount=$('treeFindCount');
  const findPrevious=$('treeFindPrevious'),findNext=$('treeFindNext'),findClear=$('treeFindClear');
  if(treeFind)root.dataset.webTreeSearch='';
  const zoomLabel = $('zoomLabel');
  let drawnDiagramContext = null;
  const treeLock = $('treeLockToggle');
  let treeLocked = initiallyTreeLocked;
  const treeEditBlocked = () => treeLocked || editor.readOnly;
  const diagramNavigation = createDiagramNavigation(viewport, $('diagramLinkMenu'), openLink, signal);
  // Touch only: a second tap on a link of the selected node offers to open it (#411).
  const linkPopover = createLinkPopover(viewport, $('treeLinkPopover'), {openLink, t, signal});
  const drawingMenu = createDrawingMenu(viewport, $('drawingMenu'), signal, {preferBounded:drawingFormats.length>1});
  // A toolbar that holds the keyboard focus stays shown (tree.css); the class stands for `:has(:focus-visible)`, which the
  // Obsidian store's CSS checks reject. A focused button starts or stops matching `:focus-visible` when it gets the focus
  // and when a key is pressed while it holds it (a button focused after a click becomes keyboard-focused with Enter).
  const markKeyboardFocus=(target,focused)=>{
   const controls=target?.closest?.('.node-controls');
   controls?.classList.toggle('has-focus-visible',focused&&target.matches(':focus-visible'));
  };
  root.addEventListener('focusin',event=>markKeyboardFocus(event.target,true),{signal});
  root.addEventListener('focusout',event=>markKeyboardFocus(event.target,false),{signal});
  root.addEventListener('keydown',event=>markKeyboardFocus(event.target,true),{signal,capture:true});
  // Node image and individual drawing image are deliberately different actions.
  const imageView=root.ownerDocument.defaultView;
  let copyingImage=false;
  function copyImage(produce,svg=false) {
    if(copyingImage)return;
    copyingImage=true;
    const write=svg?writeTreeSvgClipboard:writeTreePngClipboard;
    void write(imageView,produce).then(
      ()=>toast(t('imageCopied')),()=>toast(t('imageCopyFailed'))
    ).finally(()=>{copyingImage=false;});
  }
  function pinImageDocument(){
    const pin={doc,text:editor.text,key:documentKey(),rev:documentRevision,binding:imageClipboardBinding()};
    return ()=>!editing&&doc===pin.doc&&editor.text===pin.text&&documentKey()===pin.key&&documentRevision===pin.rev&&imageClipboardBinding()===pin.binding;
  }
  function copyBranchImage(source,current,svg=false){
    copyImage(async()=>{
      await Promise.all([...loading.values()]);
      if(!current())throw Error('Document changed');
      const snapshot=await capturePhotoExport(source,current);
      if(!snapshot)throw Error('Tree layout is unavailable');
      const {content}=svg
        ? (await import('./tree-svg-export.js')).createTreeSvg(snapshot.layout,snapshot.bounds)
        : await (await import('./png-export.js')).createTreePng(snapshot.layout,snapshot.bounds);
      if(!current())throw Error('Document changed');
      return content;
    },svg);
  }
  viewport.addEventListener('contextmenu', event => {
    if(!saveDrawing&&!allowImageClipboard())return;
    const target=event.target;
    if(editing||drag?.active || !(target instanceof Element) ||
       /** @type {PointerEvent} */ (event).pointerType==='touch')return;
    if(diagramContext && doc?.text!==editor.text)return;
    const keyboard=fromKeyboard(event);
    const node=target.closest('.node');
    if(!node||!nodesLayer.contains(node))return;
    const source=diagramContext?.();
    const current=pinImageDocument();
    const found=drawingsAt(target,keyboard);
    const items=[];
    const permitCopy=allowImageClipboard();
    const canCopy=permitCopy&&imageClipboard(imageView);
    const canCopySvg=permitCopy&&allowSvgImageClipboard()&&imageClipboard(imageView,'image/svg+xml');
    const viewNode=(canCopy||canCopySvg)&&treeView.nodes.find(n=>n.element===node);
    if(viewNode&&viewNode.source!==virtualRoot&&!target.closest('button,input,textarea,[contenteditable="true"]')&&
        (keyboard||!target.closest(drawingSelector))){
      if(canCopy)items.push({label:t('copyBranchImage'),run:()=>copyBranchImage(viewNode.source,current)});
      if(canCopySvg)items.push({label:t('copyBranchSvg'),run:()=>copyBranchImage(viewNode.source,current,true)});
    }
    const counts={diagram:0,formula:0}, diagramsInNode=found.filter(({kind})=>kind==='diagram').length;
    for(const {element,kind} of found){
      const number=++counts[kind];
      const name=kind==='formula'?(element.getAttribute('aria-label')??'').replace(/\s+/g,' ').trim().slice(0,40)
        : t('svgDiagramName')+(diagramsInNode>1?` ${number}`:'');
      if(canCopy && (keyboard||target.closest(drawingSelector))){
        const label=found.length>1?t('copyDrawingImageNamed',{name}):t('copyDrawingImage');
        items.push({label,run:()=>copyImage(async()=>{
          if(!current()||!nodesLayer.contains(element))throw Error('Drawing changed');
          const png=await drawingPng(drawingSvg(element),root.ownerDocument);
          if(!current())throw Error('Drawing changed');
          return png;
        })});
      }
      if(canCopySvg && (keyboard||target.closest(drawingSelector))){
        const label=found.length>1?t('copyDrawingSvgNamed',{name}):t('copyDrawingSvg');
        items.push({label,run:()=>copyImage(()=>{
          if(!current()||!nodesLayer.contains(element))throw Error('Drawing changed');
          return new Blob([drawingSvg(element)],{type:'image/svg+xml'});
        },true)});
      }
      if(!saveDrawing)continue;
      const run=format=>{
        if(!nodesLayer.contains(element))return;
        let svg;
        try{svg=drawingSvg(element);}catch(error){console.error('Treepad drawing export:',error);toast(t('svgFailed'));return;}
        if (diagramContext) saveDrawing(svg,kind,source,format);
        else saveDrawing(svg,kind);
      };
      if(drawingFormats.length<2||showDrawingMenu)
        items.push({label:found.length>1?t('saveSvgNamed',{name}):t('saveSvg'),run:()=>run('svg')});
      else{
        const label=found.length>1?t('saveDrawingNamed',{name}):t('saveDrawing');
        items.push({label,run:()=>{},children:drawingFormats.map(format=>({label:format.toUpperCase(),run:()=>run(format)}))});
      }
    }
    if(!items.length)return;
    event.preventDefault();
    closeMarkPalette();
    diagramNavigation.close();drawingMenu.close();linkPopover.close();
    if(showDrawingMenu)showDrawingMenu(event,items);
    else drawingMenu.open(event,keyboard?node:(found[0]?.element??node),items,node);
  },{signal});
  function activateDiagram(target) {
    if (editing || drag?.active || !nodesLayer.contains(target) || (diagramContext && doc?.text !== editor.text)) return;
    closeMarkPalette();
    diagramNavigation.activate(target, drawnDiagramContext);
  }
  // Only the hovered card and the constant-sized viewport chrome can be
  // visible while the camera starts moving. Don't invalidate every card.
  let controlHover = null, hoverPoint = null, cameraMoving = false;
  let motionRoot = null, rootActions = [], suspendedPaletteOpener;
  function updateControlHover(next) {
    if (controlHover === next) return;
    controlHover?.classList.remove('tree-action-hover');
    controlHover = next;
    controlHover?.classList.add('tree-action-hover');
    syncNodeControls();
  }
  function refreshControlHover(target) {
    const node = target?.closest?.('.node') ?? null;
    updateControlHover(node && nodesLayer.contains(node) ? node : null);
  }
  function rememberHover(event) {
    if (event.pointerType === 'touch') return;
    hoverPoint = {x:event.clientX,y:event.clientY};
    if (!cameraMoving && !viewport.hasPointerCapture(event.pointerId)) refreshControlHover(event.target);
  }
  // A tree waiting for a pause in the typing is drawn for the current text before it is used (queueUpdate). A change
  // while a node is edited is not waiting for a pause: its field carries what was typed into the redrawn tree.
  // The redraw reuses node elements by their position, so the element pressed may then stand for another node (the
  // lines were swapped) or say something else. Such a press is refused before any control of it acts: the pointer or key
  // event and the click it leads to (a button, a checkbox) do not reach the tree.
  // The tree can also be redrawn while the pointer is down, before the release makes the click, or while Space is down
  // on a focused button or checkbox, whose click comes with the release of the key. The node pressed is kept with what
  // it was at the press (pointer, or the key that activates a control), and the click is refused in the same way when
  // its element stands for another node by then: every control of a node acts on the node it showed when pressed, or
  // on none.
  let refusedClick=false, press=null;
  const activationKey=event=>event.key===' '||event.key==='Enter';
  const typedInField=event=>event.target.matches('textarea,input:not([type=checkbox])');
  function pressedNode(target){
   if(!(target instanceof Element))return null;
   const el=target.closest('.node')??(touchNodeActions.contains(target)?touchNode:null);
   return el&&nodesLayer.contains(el)?el:null;
  }
  function refuse(event){
   event.preventDefault();event.stopPropagation();
   toast(t('staleTreeEdit'));
  }
  function flushBeforeInteraction(event){
   if(event.type!=='focusin')refusedClick=false;
   if(event.type==='pointerdown')press=null;
   const el=pressedNode(event.target);
   if(pendingUpdate){
    const before=el&&nodeIdentity(elementNodes.get(el));
    update();
    if(el&&event.type!=='focusin'&&!(el.isConnected&&nodeIdentity(elementNodes.get(el))===before)){
     refusedClick=true;refuse(event);return;
    }
   }
   // A key held down repeats its keydown: the press is the first one, and what the node showed then. A key typed in the
   // text field of a node presses no control, and its keyup is not seen here when Enter closes the field (#559).
   if(el&&(event.type==='pointerdown'||event.type==='keydown'&&activationKey(event)&&!event.repeat&&!typedInField(event)))
    press={el,identity:nodeIdentity(elementNodes.get(el)),key:event.type==='keydown'};
  }
  for(const type of ['pointerdown','keydown','focusin'])viewport.addEventListener(type,flushBeforeInteraction,{capture:true,signal});
  viewport.addEventListener('pointercancel',()=>{press=null},{capture:true,signal});
  // The click of a key comes in the same task as its keyup (Space) or keydown (Enter); a key released without one
  // leaves no press for a later click.
  viewport.addEventListener('keyup',event=>{
   if(!activationKey(event)||!press?.key)return;
   const pressed=press;
   setTimeout(()=>{if(press===pressed)press=null});
  },{capture:true,signal});
  viewport.addEventListener('click',event=>{
   const pressed=press;press=null;
   if(refusedClick){refusedClick=false;event.preventDefault();event.stopPropagation();return}
   // Checked here is the click of a press kept above: a pointer's click has a count (detail), a key's has none. Not
   // checked are a click with no such press (a click() from a script, a key pressed outside the tree), one whose press
   // and release met on no single node (the end of a drag), which acts on no node, and the click that ends a drag,
   // which redrew the tree for its drop.
   if(!pressed||pressed.key===Boolean(event.detail)||suppressDragClick)return;
   if(pendingUpdate)update();
   const el=pressedNode(event.target);
   if(!el||el===pressed.el&&el.isConnected&&nodeIdentity(elementNodes.get(el))===pressed.identity)return;
   refuse(event);
  },{capture:true,signal});
  viewport.addEventListener('pointerover', rememberHover, {signal});
  viewport.addEventListener('pointermove', rememberHover, {signal});
  viewport.addEventListener('pointerleave', () => {
    hoverPoint = null;
    if (!cameraMoving) updateControlHover(null);
  }, {signal});
  viewport.addEventListener('wheel', event => {
    hoverPoint = {x:event.clientX,y:event.clientY};
  }, {capture:true,signal});
  function syncMotionRootActions(element) {
    if (motionRoot === element) return;
    for (const action of rootActions) action.classList.remove('tree-action-suspended');
    motionRoot = element;
    rootActions = Array.from(element?.children ?? []).filter(action =>
      action.matches('.node-add,.node-controls,.root-tap-area'));
    if (cameraMoving) for (const action of rootActions) action.classList.add('tree-action-suspended');
  }
  function refreshControlHoverAtPointer() {
    refreshControlHover(hoverPoint ? document.elementFromPoint(hoverPoint.x,hoverPoint.y) : null);
  }
  function setMotionControlVisibility(moving) {
    cameraMoving = moving;
    touchNodeActions.classList.toggle('tree-action-suspended', moving);
    markPalette.classList.toggle('tree-action-suspended', moving);
    controlHover?.classList.toggle('tree-action-suspended', moving);
    for (const action of rootActions) action.classList.toggle('tree-action-suspended', moving);
    if (moving) {
      suspendedPaletteOpener = palette?.opener;
      suspendedPaletteOpener?.classList.add('tree-action-suspended');
    } else {
      suspendedPaletteOpener?.classList.remove('tree-action-suspended');
      suspendedPaletteOpener = undefined;
      refreshControlHoverAtPointer();
    }
  }
  const treeMotion = createTreeMotion(stage, wires, () => treeViewport.camera);
  const treeViewport = createTreeViewport(viewport, stage, zoomLabel, t, {onManualMotion:setMotionControlVisibility,onTransform() {
    // A pan or zoom by the user (or a fit) ends a swap's motion where it was going.
    treeMotion.cancel();
    closeMarkPalette(markPalette.contains(document.activeElement));
    diagramNavigation.close();drawingMenu.close();linkPopover.close();
    followTouchControls();
    textEditor?.place();
  }});
  const touchNodeActions = $('touchNodeActions');
  const touchChildAction = $('touchChildAction'), touchSiblingAction = $('touchSiblingAction');
  const touchImportanceAction = $('touchImportanceAction');
  const touchClipboard = $('touchClipboard');
  const markPalette = $('markPalette');
  // Each tree has its own palette, so the buttons that open it can name it with aria-controls.
  markPalette.id = `treepadMarkPalette${++markPaletteCount}`;
  for (const svg of markPalette.querySelectorAll('svg')) {
    const check = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    check.setAttribute('d', 'M3.5 8.5 6.5 11.5 12.5 4.5');
    svg.append(check);
  }
  // The open palette: the node it colors, the button that opened it, and the parsed document it was opened on.
  // `armed` is set by a press that starts on the palette, so the press that opened it cannot also choose.
  /** @type {{target: any, opener: HTMLButtonElement, doc: any, armed: boolean} | null} */
  let palette = null;
  const virtualRoot = createTreeRoot();
  let doc, treeView, treeBounds={width:500,height:300};
  let fittedTransform='';
  let initialized=false, treeNeedsLayout=true, fitPending=false, activeNodeStart=null;
  let editing=false, drag=null, renderFrame=0, fitFrame=0, pendingUpdate=0;
  let touchNode=null, touchControls, touchChild, touchSibling, touchImportance, touchControlsOpen=false;
  // Where the touch actions were last placed, to reject taps on buttons that something moved without them.
  let touchPlacement=null, touchFollowQueued=false, touchGesture=false;
  let draftNode=null;
  // `cancelTreeEdit` discards a node edit; `interruptTreeEdit` closes it for a change of the Markdown made elsewhere
  // (another window or device) and returns how to open it again on the redrawn tree with what was typed.
  let cancelTreeEdit=null, interruptTreeEdit=null, resizeTreeEdit=null, composingNodeInput=null;
  // Set when a node edit is confirmed before the tree caught up with a change made elsewhere: it is confirmed on the
  // node found again once the tree is redrawn.
  let commitAfterRedraw=false;
  const treeIsStale=()=>doc?.text!==((editor.sourceReadOnly??editor.readOnly)?editor.sourceText:editor.text);
  const nodeEditTopInset=16;
  /** @type {ReturnType<typeof createTextEditor> | undefined} */
  let textEditor;
  let pendingLinkTimer=0, suppressDragClick=false;
  let documentRevision=0;
  let webPastePending=false, webTargetRevision=0, webSelectedNode=null;
  let iosCut=null, iosCutEpoch=0, iosCutFocusEpoch=0, iosCutInFlight=false, iosPastePending=false;
  function invalidateIosCut(){iosCutEpoch++;iosCut=null;}
  // Another app may change the system clipboard while the window is not focused: a cut known to have failed there is
  // forgotten, and a cut still being written is not recorded. A Paste already under way keeps its note and node,
  // which leaving the window does not change, so it is not refused as a changed destination (#416).
  function forgetIosCutOnBlur(){iosCutFocusEpoch++;iosCut=null;}
  if(protectedIosNodeCut)viewport.ownerDocument.addEventListener('visibilitychange',()=>{
   if(viewport.ownerDocument.hidden)invalidateIosCut();
  },{signal});
  if(invalidateProtectedCutOnBlur)viewport.ownerDocument.defaultView?.addEventListener('blur',forgetIosCutOnBlur,{signal});
  const elementNodes=new WeakMap();
  const toastEditError = error => toast(error instanceof EditError ? t(error.code) : error.message);
  function localizeElement(element){
   if(element.dataset.i18n){
    const text=t(element.dataset.i18n);
    if(element.textContent!==text||element.children.length)element.textContent=text;
   }
   for(const attribute of ['aria-label','title']){
    const key=element.getAttribute(`data-i18n-${attribute}`);
    if(key)setAttribute(element,attribute,t(key));
   }
  }
  function setTreeEditing(active){if(active){closeMarkPalette();diagramNavigation.close();drawingMenu.close();linkPopover.close();treeMotion.cancel()}editing=active;if(treeLock)treeLock.disabled=active;onEditingChange(active);if(!active)queueMicrotask(drawPending)}
  function selectNode(n,{revealEditor=false,focusEditor=true}={}){
   if(!n||(n!==virtualRoot&&!doc.nodes.includes(n)))return;
   if(n===virtualRoot)editor.clearTreeSelection();
   activeNodeStart=n.start;
   setSelected();
   if(n!==virtualRoot&&revealEditor&&editor.text===doc.text)editor.reveal(n.start,n.end,focusEditor);
  }
  function setSelected(){
   if((readWebNodeClipboard||protectedIosNodeCut||clipboardRecoveryAccess)&&webSelectedNode!==activeNodeStart){webSelectedNode=activeNodeStart;webTargetRevision++;}
   const active=doc.nodes.find(n=>n.start===activeNodeStart),descendants=new Set();
   const collect=n=>{for(const child of n.children){descendants.add(child.start);collect(child)}};
   if(active)collect(active);
   nodesLayer.querySelectorAll('.node').forEach(el=>{const start=Number(el.dataset.start);el.classList.toggle('selected',start===activeNodeStart);el.classList.toggle('selected-descendant',descendants.has(start))});
   setAttribute(treeView.root.element,'aria-pressed',String(activeNodeStart===virtualRoot.start));
   syncNodeControls();
   treeViewport.setFitSelection(Boolean(active));
  }
  function selectFromEditor(){
   if(doc?.text!==editor.text)return;
   const n=editor.cursor===null?null:findNode(doc,editor.cursor);
   if(n)selectNode(n);
   else if(editor.cursor===null){activeNodeStart=null;setSelected()}
  }
  let findDoc, findQuery='', findMatches=[], findAt=-1;
  function renderFind(refresh=false,activate=false){
   if(!treeFind||!treeView)return;
   findClear.hidden=!treeFind.value;
   const query=treeFind.value.trim();
   if(!query&&!findQuery&&!findMatches.length)return;
   if(refresh===true||findDoc!==doc||findQuery!==query){
    const keep=findDoc===doc&&findQuery===query?findMatches[findAt]:null;
    findDoc=doc;findQuery=query;
    findMatches=query?doc.nodes.filter(n=>{
     const element=treeView.bySource.get(n)?.element;
     return element&&[...element.querySelectorAll(':scope > .label:not([hidden]), :scope > .node-body:not([hidden])')]
       .some(part=>matchTreeText(part.textContent??'',query));
    }):[];
    const selected=findMatches.findIndex(n=>n.start===activeNodeStart);
    const previous=keep?findMatches.indexOf(keep):-1;
    findAt=previous>=0?previous:selected>=0?selected:findMatches.length?0:-1;
   }
   findPrevious.disabled=findNext.disabled=!findMatches.length;
   if(activate&&findAt>=0&&findMatches[findAt].start!==activeNodeStart)revealFindResult();
   const hit=new Set(findMatches);
   const active=findMatches[findAt];
   for(const n of treeView.nodes){
    n.element.classList.toggle('tree-find-hit',hit.has(n.source));
    n.element.classList.toggle('tree-find-active',n.source===active);
   }
   treeFindCount.textContent=findMatches.length?`${findAt+1}/${findMatches.length}`:'0/0';
   if(query)treeFindCount.setAttribute('aria-label',t('treeFindStatus',{count:findMatches.length}));
   else treeFindCount.removeAttribute('aria-label');
  }
  function revealFindResult(){
   const match=findMatches[findAt], node=treeView.bySource.get(match);
   if(!node)return;
   // Search navigation moves only the viewport. The editing target stays selected.
   treeViewport.reveal({x:node.x,y:node.y,width:node.w,height:node.h});
  }
  function stepFind(backward){
   if(editing||composingNodeInput||findComposing)return;
   renderFind();
   if(!findMatches.length)return;
   findAt=(findAt+(backward?-1:1)+findMatches.length)%findMatches.length;
   revealFindResult();
   renderFind();
  }
  let findComposing=false;
  treeFind?.addEventListener('compositionstart',()=>{findComposing=true;},{signal});
  treeFind?.addEventListener('compositionend',()=>{findComposing=false;renderFind(false,true);},{signal});
  treeFind?.addEventListener('input',event=>{
   findClear.hidden=!treeFind.value;
   if(!findComposing&&!event.isComposing)renderFind(false,true);
  },{signal});
  findPrevious?.addEventListener('click',()=>stepFind(true),{signal});
  findNext?.addEventListener('click',()=>stepFind(false),{signal});
  treeFind?.closest('.tree-find').addEventListener('pointerdown',event=>event.stopPropagation(),{signal});
  function clearFind(){
   treeFind.value='';
   treeFind.focus({preventScroll:true});
   renderFind();
  }
  for(const control of [findClear,findPrevious,findNext])control?.addEventListener('pointerdown',event=>{
   if(treeFind===treeFind.ownerDocument.activeElement)event.preventDefault();
  },{signal});
  findClear?.addEventListener('click',clearFind,{signal});
  treeFind?.addEventListener('keydown',event=>{
   if(findComposing||event.isComposing||event.keyCode===229)return;
   if(event.key==='Enter'||event.key==='ArrowDown'||event.key==='ArrowUp'){
    event.preventDefault();event.stopPropagation();stepFind(event.shiftKey||event.key==='ArrowUp');
   }
   if(event.key==='Escape'&&treeFind.value){event.preventDefault();event.stopPropagation();clearFind();}
  },{signal});
  // The link reference definitions each label was drawn with: a label with references is drawn again when they change.
  const labelDefinitions=new WeakMap();
  // The body each element was drawn with.
  const drawnBodies=new WeakMap();
  // Which callouts were opened (false) or folded (true) in the tree, for each node by their order in it. The Markdown,
  // which stays as it is, has how each one starts.
  let calloutFolds=new Map(), calloutFoldsKey='';
  const drawnBody=(n,body)=>body&&`${body.kind}\n${body.raw}\n${(calloutFolds.get(n)??[]).map(({folded})=>folded??'').join()}`;
  let imageKey,imageBudget,imagePresentation,imageLoader;
  function budgetedImage(target){
   const key=documentKey();
   if(!imageBudget || imageKey!==key){
    imageBudget?.stop();imagePresentation?.stop();imagePresentation=createImagePresentation({limit:24});imageKey=key;
    imageBudget=createImageBudget(async path=>{
      const source=await resolveLocalImage?.(path);
      return imageRetryDelay(source)?source:makeImageThumbnail(source);
    },{maxImages:24,rolling:true,evict:blob=>imagePresentation?.evict(blob)});
   }
   const activeBudget=imageBudget;
   activeBudget.retain(target);
   return {loaded:activeBudget.get(target),release:()=>activeBudget.release(target)};
  }
  function claimImage(blob,placeholder){return imagePresentation?.claim(blob,placeholder)??null}
  function observeLocalImage(target,enter,leave){
   imageLoader??=createNearImageLoader(viewport);
   imageLoader.observe(target,enter,leave);
  }
  function missingImage(){
   const label=document.createElement('span');
   label.dataset.i18n='image';
   localizeElement(label);
   return label;
  }
  // `draw`: for a node, whose formulas are drawn; a copy of a label has them as they are written.
  function renderInlineFragment(source,lines=false,draw=false){
   return renderTreeLabel(document,source,missingImage,true,{obsidianSyntax,embedImages,obsidianMarkdown,calloutIcon,definitions:doc?.definitions,lines,math:draw?math:null,resolveLocalImage:draw&&resolveLocalImage?budgetedImage:null,claimImage,canResolveLocalImage,observeLocalImage,localImageScope:exportRasterImages?.scope});
  }
  function codeCopyButton(text) {
   const button=document.createElement('button');
   button.type='button'; button.className='tp-code-copy';
   labelControl(button,'copyCode'); appendControlIcon(button,'copy');
   button.querySelector('svg').setAttribute('viewBox','3 3 12 12');
   for(const type of ['pointerdown','dblclick'])button.addEventListener(type,event=>event.stopPropagation());
   const mark=button.querySelector('path'), copy=mark.getAttribute('d');
   let pending=false, reset;
   button.addEventListener('click',async event=>{
    event.stopPropagation();
    if(pending||!button.isConnected)return;
    pending=true;
    let copied=false;
    try{
     // Start the host clipboard in the click, before waiting for any other work (including on iOS).
     await button.ownerDocument.defaultView.navigator.clipboard.writeText(text);
     copied=true;
    }catch{}
    finally{pending=false;}
    if(!button.isConnected)return;
    clearTimeout(reset);
    const key=copied?'codeCopied':'codeCopyFailed';
    button.dataset.copyResult=copied?'copied':'failed';
    mark.setAttribute('d',copied?'M4.5 9.5 7.4 12.5 13.5 6':'M9 5v5m0 2.5h.01');
    labelControl(button,key,['title']);
    codeCopyStatus.textContent=t(key);
    reset=setTimeout(()=>{
     delete button.dataset.copyResult;
     labelControl(button,'copyCode',['title']);
     mark.setAttribute('d',copy);
    },1600);
   });
   return button;
  }
  // The button of a callout that can be folded, with Obsidian's classes: beside the title, where Obsidian has its arrow.
  // `finish` shows them as they were left in the tree, once all of the node's callouts are there.
  function calloutFolder(el){
   const callouts=[];
   const add=(callout,startsFolded)=>{
    const title=callout.querySelector(':scope > .callout-title'), content=callout.querySelector(':scope > .callout-content');
    const own={title:callout.dataset.callout+' '+title.textContent.trim(),text:callout.textContent,parent:-1,folded:undefined};
    const path=make('path',{d:'m6 9 6 6 6-6'});
    const button=make('button',{type:'button',class:'callout-fold','aria-label':title.textContent.trim()},
     [make('svg',{viewBox:'0 0 24 24','aria-hidden':'true'},[path])]);
    title.append(button);callout.classList.add('is-collapsible');
    const show=folded=>{
     for(const element of [callout,button])element.classList.toggle('is-collapsed',folded);
     content.hidden=folded;
     button.setAttribute('aria-expanded',String(!folded));
     // An attribute, not CSS: the exports read the matrix of the path.
     if(folded)path.setAttribute('transform','rotate(-90 12 12)');else path.removeAttribute('transform');
    };
    callouts.push({callout,own,show:()=>show(own.folded??startsFolded)});
    for(const type of ['pointerdown','dblclick'])button.addEventListener(type,event=>event.stopPropagation());
    button.addEventListener('click',event=>{
     event.stopPropagation();
     const n=elementNodes.get(el), folded=button.getAttribute('aria-expanded')==='true';
     own.folded=folded;
     calloutFolds.set(n,callouts.map(each=>each.own));
     const before=button.getBoundingClientRect();
     show(folded);
     drawnBodies.set(el,drawnBody(n,nodeBody(n)));
     treeNeedsLayout=true;layoutVisibleTree();
     // The arrow stays under the pointer while the tree makes room for the content.
     const after=button.getBoundingClientRect();
     treeViewport.panBy(before.left-after.left,before.top-after.top);
    });
   };
   const finish=n=>{
    // The renderer gives an outer callout after the ones in it.
    callouts.sort((a,b)=>a.callout.compareDocumentPosition(b.callout)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
    for(const {callout,own} of callouts)own.parent=callouts.findIndex(each=>each.callout===callout.parentElement.closest('.callout.is-collapsible'));
    const list=callouts.map(({own})=>own), before=calloutFolds.get(n);
    if(before)carryFolds(before,list);
    if(list.some(({folded})=>folded!==undefined))calloutFolds.set(n,list);else calloutFolds.delete(n);
    for(const {show} of callouts)show();
   };
   return {add,finish};
  }
  // Draws a node's body into `.node-body`, all of it. Returns the title when it was read together with the body.
  function drawBody(el,n,title){
   let area=el.querySelector('.node-body');
   const body=showBlocks?nodeBody(n):null;
   el.classList.toggle('has-body',Boolean(body));
   if(!body){area?.remove();return null}
   if(!area){
    area=document.createElement('span');area.className='node-body';
    el.querySelector('.label').after(area);
   }
   area.dataset.kind=body.kind;
   // Text that goes on from a title is smaller and paler than it.
   area.classList.toggle('has-title',!bodyOnly(n));
   area.classList.remove('has-diagram');
   if(body.kind!=='paragraph'){
    const folder=calloutFolder(el);
    area.replaceChildren(renderTreeBlock(document,body.raw,missingImage,{obsidianSyntax,embedImages,obsidianMarkdown,calloutIcon,foldCallout:folder.add,definitions:doc?.definitions,math,diagrams,resolveLocalImage:resolveLocalImage?budgetedImage:null,claimImage,canResolveLocalImage,observeLocalImage,localImageScope:exportRasterImages?.scope,font:getComputedStyle(nodesLayer).fontFamily,codeCopyButton}));
    folder.finish(n);
    // A diagram keeps its natural width (tree.css).
    area.classList.toggle('has-diagram',Boolean(area.querySelector('.tp-diagram')));
    return null;
   }
   // Below a heading it is a paragraph of its own.
   if(n.type!=='item'){area.replaceChildren(renderInlineFragment(body.raw,true,true));return null}
   // The title and the further lines are one paragraph, so a link or emphasis can go on from one into the other.
   const lines=document.createElement('span');
   lines.append(renderInlineFragment(`${title}\n${body.raw}`,true,true));
   const walker=document.createTreeWalker(lines,NodeFilter.SHOW_TEXT);
   let text=walker.nextNode();
   while(text&&!text.data.includes('\n'))text=walker.nextNode();
   if(!text){area.replaceChildren(renderInlineFragment(body.raw,true,true));return null}
   const range=document.createRange();
   range.setStart(text,text.data.indexOf('\n'));
   range.setEndAfter(lines.lastChild);
   const rest=range.extractContents();
   const first=document.createTreeWalker(rest,NodeFilter.SHOW_TEXT).nextNode();
   first.data=first.data.slice(1);
   area.replaceChildren(rest);
   const shown=document.createDocumentFragment();
   shown.append(...lines.childNodes);
   if(obsidianMarkdown){markHidden(shown,title);markHidden(area,body.raw)}
   return shown;
  }
  async function writeNodeClipboard(text,operation){
   const settle=webClipboardWriteGuard?.begin(text);
   let result;
   try{result=await operation(()=>settle?.assertCurrent(),settle?.marker);return result;}
   finally{settle?.(result?.exported===true);}
  }
  async function copyNode(target) {
   clipboardRecoveryAccess?.cancel();
   if(protectedIosNodeCut)invalidateIosCut();
   try {
    const root = target === virtualRoot;
    const text=root?editor.sourceText:copySubtreeText(doc,target), source=root?target:nodeWithBlocks(doc,target);
    const result = await writeNodeClipboard(text,(_check,marker)=>copySubtree(source,renderInlineFragment,text,Boolean(readClipboard||readWebNodeClipboard),
     internalSubtreeClipboard,durableSubtreeClipboard,Boolean(readWebNodeClipboard),marker,mirrorInternalNodeCopy));
    toast(subtreeClipboardMessage('copy', result, root, getLanguage(), internalSubtreeClipboard&&!mirrorInternalNodeCopy));
   } catch (error) { toast(error instanceof EditError ? t(error.code) : t('copyFailed')); }
  }
  async function cutNode(target) {
   clipboardRecoveryAccess?.cancel();
   if (editing || drag?.active || treeEditBlocked() || !isCurrent(target)) return;
   if (editor.text !== doc.text) { toast(t('cutSourceChanged')); return; }
   // VS Code cannot substitute the Webview's localStorage for a committed host backup.
   // Copy and Paste keep their independent clipboard paths.
   if(requireDurableNodeCut&&(!protectedIosNodeCut||!internalSubtreeClipboard||!durableSubtreeClipboard)){
    toast(t('internalClipboardStorageFailed'));return;
   }
   if(protectedIosNodeCut && iosCutInFlight)return;
   if(protectedIosNodeCut){invalidateIosCut();iosCutInFlight=true;}
   const iosEpoch=iosCutEpoch, iosFocusEpoch=iosCutFocusEpoch;
   const pressedDoc = doc, pressedKey = documentKey();
   // The note can change, or another one open, while the clipboard is written before the cut.
   const commit = change => {
    if (editing || treeEditBlocked() || doc !== pressedDoc || documentKey() !== pressedKey || editor.text !== doc.text) throw new EditError('cutSourceChanged');
    return target === virtualRoot ? applyText(change,undefined,true,undefined,false,holdUnacknowledgedProtectedCut)
      : applyNodeRemoval(target,change,holdUnacknowledgedProtectedCut);
   };
   try {
    const root = target === virtualRoot;
    const {change, text} = root ? {change:clearDocument(doc), text:editor.sourceText} : cutSubtree(doc, target);
    const removed = doc.text.slice(target.start, target.end);
    const original = root ? text : editor.sourceText.includes('\r\n') ? removed.replaceAll('\n', '\r\n') : removed;
    const result = await writeNodeClipboard(text,(checkLatest,marker)=>cutSubtreeToClipboard(root ? target : nodeWithBlocks(doc, target), renderInlineFragment, text, original,
     () => {
      checkLatest();
      const applied=commit(change);
      // A remote editor can accept an edit and then become unable to acknowledge it.
      // Do not clear the durable backup on a false result in that ambiguous case.
      if(holdUnacknowledgedProtectedCut && applied instanceof Promise)return applied.then(ok=>{
       if(!ok)throw new EditError('internalClipboardRecoveryPending');
       return true;
      });
      return applied;
     },
     preserveHeadingOnCut || viewport.dataset.input === 'touch', Boolean(readClipboard||readWebNodeClipboard), internalSubtreeClipboard, durableSubtreeClipboard, marker, protectedIosNodeCut));
    if(protectedIosNodeCut && result?.cutId && iosEpoch===iosCutEpoch && iosFocusEpoch===iosCutFocusEpoch && documentKey()===pressedKey){
     const known={id:result.cutId,key:pressedKey,body:editor.text,revision:documentRevision,status:'pending'};
     iosCut=known;
     void result.nativeOutcome.then(status=>{if(iosCut===known)known.status=status;});
    }
    if (result) toast(subtreeClipboardMessage('cut', result, root, getLanguage(), internalSubtreeClipboard));
   } catch (error) { toastEditError(error); }
   finally{if(protectedIosNodeCut)iosCutInFlight=false;void clipboardRecoveryAccess?.refresh();}
  }
  function applyNodeRemoval(target,change,protectedClipboardOperation=false){
   return applyText(change,nextSiblingAfterRemoval(doc,target,change),true,undefined,false,protectedClipboardOperation);
  }
  // Swaps the node with the sibling before (up) or after it (down), for a mouse, a finger or the keyboard alike. The
  // node keeps its place on screen and the tree pans around it; the selection, the touch actions and the keyboard focus
  // follow it.
  function moveSibling(target,down,button){
   if(button?.getAttribute('aria-disabled')==='true'||editing||drag?.active||treeEditBlocked()||!isCurrent(target))return;
   if(editor.text!==doc.text){toast(t('staleTreeEdit'));return}
   try{
    const change=(down?moveNodeDown:moveNodeUp)(doc,target);
    const pressedDoc=doc;
    const other=(down?nextSwappableSibling:previousSwappableSibling)(doc,target);
    const showTouchActions=Boolean(touchNode);
    // The node keeps its place on screen and the tree moves around it, so its buttons stay under the pointer or finger.
    const before=treeView.bySource.get(target)?.element.getBoundingClientRect();
    // Only a keyboard focus is kept on the moved node. A pointer press leaves the toolbar to the pointer's hover, which
    // stays on the node as it keeps its place; a focus would hold the toolbar open over other nodes after the pointer
    // left.
    const hadFocus=Boolean(button?.matches(':focus-visible'));
    // A redraw reuses node elements by their order. Just before the redraw of this change, swap the two subtrees'
    // elements as the Markdown swaps, so each element, with the pointer's hover and the keyboard focus, stays with
    // its own node. Only the other sibling's elements move: moving the node's own would drop the focus from its
    // button. Nothing moves if the change fails or the tree was redrawn for another change in the meantime.
    // Where the nodes and the tree are seen just before the redraw, for the motion to them from there (#235).
    let seen=null;
    const reorder=()=>{
     if(doc!==pressedDoc)return;
     seen=treeMotion.capture(treeView);
     const subtree=node=>[node,...node.children.flatMap(subtree)];
     const elements=node=>subtree(node).map(each=>treeView.bySource.get(each)?.element);
     const own=elements(target), moving=elements(other);
     if(![...own,...moving].every(element=>element?.parentNode===nodesLayer))return;
     const fragment=document.createDocumentFragment();
     fragment.append(...moving);
     nodesLayer.insertBefore(fragment,down?own[0]:own.at(-1).nextSibling);
    };
    const follow=moved=>{
     if(!moved)return;
     const after=moved.getBoundingClientRect();
     if(before&&(after.width||after.height))treeViewport.panBy(before.left-after.left,before.top-after.top);
     treeMotion.play(seen,treeView);
     if(showTouchActions)setTouchNode(moved);
     // The focus is lost when the elements were built again (subtrees of different shapes): give it back to the same
     // button. At the top or the end that button stays focused but unavailable, so repeated Enter stops there; the
     // other direction runs only when it is chosen.
     if(hadFocus&&!showTouchActions&&!moved.contains(document.activeElement)){
      ensureNodeControls(moved);
      moved.querySelector(down?'.node-move-down':'.node-move-up')?.focus({preventScroll:true});
     }
    };
    // Two siblings with the same Markdown: the swapped text is the text itself. Nothing is written (no edit, save,
    // sync or undo step), but the move is shown as one. The elements are swapped and drawn again from the same text,
    // so the pressed element, with the pointer's hover and the keyboard focus, becomes the node at the sibling's place;
    // it takes the selection, as when chosen (the editor's selection moves with it, and a later redraw keeps it), and
    // keeps its place on screen.
    if(treeEditKeepsText(doc,change)){
     reorder();
     selectNode(other,{revealEditor:true,focusEditor:false});
     draw();
     follow(treeView.bySource.get(other)?.element);
     return;
    }
    const keepControls=applied=>{
     if(applied)follow(treeView.bySource.get(doc.nodes.find(node=>node.start===activeNodeStart))?.element);
    };
    const result=applyText(change,undefined,false,reorder,true);
    if(result instanceof Promise)void result.then(keepControls);
    else keepControls(result);
   }catch(error){toastEditError(error)}
  }
  function deleteSelectedTreeNode(from,to){
   if(treeEditBlocked())return false;
   const target=doc.nodes.find(node=>node.start===from&&node.end===to);
   if(!target||editing||drag?.active)return;
   try{return applyNodeRemoval(target,deleteNode(doc,target))}
   catch(error){toastEditError(error);return false}
  }
  async function pasteProtectedIosNode(target,trusted){
   if(!trusted||iosPastePending)return;
   if(iosCutInFlight){toast(t('clipboardBusy'));return;}
   if(!durableSubtreeClipboard){toast(t('internalClipboardStorageFailed'));return;}
   const key=documentKey(),pressedDoc=doc,revision=documentRevision,targetRevision=webTargetRevision;
   let known=iosCut;
   if(known && (known.key!==key||known.body!==editor.text||known.revision!==revision)){
    invalidateIosCut();known=null;
   }
   if(known?.status==='pending'){toast(t('clipboardBusy'));return;}
   const epoch=iosCutEpoch;
   const current=()=>!editing&&!treeEditBlocked()&&!drag?.active&&doc===pressedDoc&&documentKey()===key&&
    editor.text===doc.text&&documentRevision===revision&&webTargetRevision===targetRevision&&iosCutEpoch===epoch&&isCurrent(target);
   iosPastePending=true;
   try {
    let entry;
    const useCut=known?.status==='failed';
    if(useCut){
     entry=await readDurableSubtreePaste(durableSubtreeClipboard,true);
     if(iosCut!==known||entry.cutId!==known.id){toast(t('clipboardUncertain'));return;}
    }else{
     if(!readProtectedIosNodeClipboard){toast(t('clipboardReadFailed'));return;}
     let native;
     try { native=await readProtectedIosNodeClipboard(); }
     catch { if(current())toast(t('clipboardReadFailed'));return; }
     if(!current()){toast(t('pasteTargetChanged'));return;}
     // A failed host read is unknown, never an empty clipboard. Do not apply
     // even unmarked native text while a possibly newer protected cut is unreadable.
     const confirmed=await durableSubtreeClipboard.read(true);
     entry=classifyProtectedIosPaste(native,confirmed);
    }
    if(!current()){toast(t('pasteTargetChanged'));return;}
    if(await pasteEntry(target,()=>entry) && iosCut===known && known)invalidateIosCut();
   }catch(error){toastEditError(error)}
   finally{iosPastePending=false;}
  }
  async function pasteNode(target, trusted=false) {
   // A block has no children. Its button does nothing, and the clipboard is not even read (#314).
   if (target.type === 'block' || editing || treeEditBlocked() || !isCurrent(target)) return;
   if (editor.text !== doc.text) { toast(t('pasteTargetChanged')); return; }
   if(blockUnreadableHostNodePaste){toast(t('clipboardReadFailed'));return;}
   let recovery;
   try{recovery=clipboardRecoveryAccess?.ticket(documentKey());}
   catch(error){toastEditError(error);return;}
   if(recovery){
    if(!trusted||iosPastePending)return;
    const pinnedDoc=doc,key=documentKey(),epoch=webTargetRevision;
    const current=()=>!editing&&!drag?.active&&!treeEditBlocked()&&doc===pinnedDoc&&editor.text===doc.text&&
      documentKey()===key&&webTargetRevision===epoch&&isCurrent(target);
    iosPastePending=true;
    try{await clipboardRecoveryAccess.paste(recovery,current,entry=>pasteEntry(target,()=>entry,holdUnacknowledgedProtectedCut));}
    catch(error){toastEditError(error);}
    finally{iosPastePending=false;}
    return;
   }
   if(protectedIosNodeCut){await pasteProtectedIosNode(target,trusted);return;}
   if(readWebNodeClipboard){
    // Ask only in the existing trusted Paste click. Never query permission or retry a rejected
    // read: Safari can require its own confirmation and the clipboard may now hold something else.
    if(!trusted||webPastePending)return;
    const pressedDoc=doc, pressedKey=documentKey(), revision=documentRevision, targetRevision=webTargetRevision;
    webPastePending=true;
    try{
     const clipboardVersion=webClipboardWriteGuard?.snapshot();
     const entry=await readSubtreePaste(readWebNodeClipboard,{preferSystem:true});
     webClipboardWriteGuard?.assertPaste(clipboardVersion,entry);
     if(editing||drag?.active||treeEditBlocked()||doc!==pressedDoc||documentKey()!==pressedKey||
        editor.text!==doc.text||documentRevision!==revision||webTargetRevision!==targetRevision||!isCurrent(target)){
      toast(t('pasteTargetChanged'));return;
     }
     pasteEntry(target,()=>entry);
    }catch(error){toastEditError(error)}
    finally{webPastePending=false;}
    return;
   }
   const durable=internalSubtreeClipboard ? durableSubtreeClipboard : null;
   if (internalSubtreeClipboard && !durable) { pasteEntry(target, () => getSubtreePaste(true)); return; }
   if (!readClipboard && !durable) { pasteEntry(target, getSubtreePaste); return; }
   const pressedDoc = doc, pressedKey = documentKey();
   try {
    const entry = await (durable ? readDurableSubtreePaste(durable) : readSubtreePaste(readClipboard));
    // The note can change, or another one open, while the system asks whether to allow the paste.
    if (editing || treeEditBlocked() || doc !== pressedDoc || documentKey() !== pressedKey || editor.text !== doc.text) { toast(t('pasteTargetChanged')); return; }
    pasteEntry(target, () => entry);
   } catch (error) { toastEditError(error); }
  }
  /** @param {import('./engine.js').MarkdownNode} target @param {() => any} getEntry */
  function pasteEntry(target, getEntry, protectedClipboardOperation=false) {
   try {
    const {text,heading,wholeDocument,block,external}=getEntry();
    const options={asBlocks:block};
    let change;
    if(external)change=pasteMarkdownBranch(doc,target===virtualRoot?null:target,text,{allowParagraphs:allowExternalParagraphPaste});
    else if(target===virtualRoot)change=wholeDocument?appendDocument(doc,text):pasteSubtreeAt(doc,null,text,'child',heading,options);
    else if(preserveHeadingOnCut||viewport.dataset.input==='touch')change=pasteSubtreeAt(doc,target,text,'child',heading,options);
    else change=pasteSubtree(doc,target,text,options);
    return applyText(change,undefined,true,undefined,false,protectedClipboardOperation);
   } catch (error) { toastEditError(error);return false; }
  }
  // Changes a node's mark (`color` undefined toggles the orange flag), keeping the touch actions on the node and,
  // when asked, putting the focus back on its mark button.
  function changeMark(target,color,focusButton=false){
   if(editing || drag?.active || treeEditBlocked() || !isCurrent(target))return;
   try{
    const showTouchActions=Boolean(touchNode);
    const restoreControls = applied => {
     if(!applied)return;
     const element=treeView.bySource.get(doc.nodes.find(node=>node.start===activeNodeStart))?.element;
     if(showTouchActions)setTouchNode(element);
     if(element&&!touchImportance)ensureNodeControls(element);
     if(focusButton)(touchImportance??element?.querySelector('.node-importance'))?.focus({preventScroll:true});
    };
    const change=color===undefined?toggleNodeImportance(doc,target):setNodeMark(doc,target,color);
    if(!change){restoreControls(true);return}
    const result=applyText(change);
    if(result instanceof Promise)void result.then(restoreControls);
    else restoreControls(result);
   }catch(error){toastEditError(error)}
  }
  function openMarkPalette(target,opener){
   if(palette?.opener===opener){closeMarkPalette(true);return}
   closeMarkPalette();
   if(editing || drag?.active || treeEditBlocked() || !isCurrent(target) || !target.raw.trim())return;
   palette={target,opener,doc,armed:false};
   opener.setAttribute('aria-expanded','true');
   for(const swatch of markPalette.querySelectorAll('.mark-swatch'))swatch.setAttribute('aria-pressed',String(swatch.dataset.mark===target.mark));
   // Only a node with a mark comment has one to remove; a retired color shows none but can still be removed.
   markPalette.querySelector('.mark-clear').disabled=!target.importance;
   markPalette.hidden=false;
   placeMarkPalette();
   (markPalette.querySelector('.mark-swatch[aria-pressed=true]')??markPalette.querySelector('.mark-swatch')).focus({preventScroll:true});
  }
  // Beside the button that opened it (left, or right when there is no room), kept inside the tree's view.
  function placeMarkPalette(){
   const bounds=viewport.getBoundingClientRect(), anchor=palette.opener.getBoundingClientRect();
   const width=markPalette.offsetWidth, height=markPalette.offsetHeight, gap=6, margin=8;
   let x=anchor.left-bounds.left-gap-width;
   if(x<margin)x=anchor.right-bounds.left+gap;
   const y=anchor.top-bounds.top+anchor.height/2-height/2;
   const clamp=(value,size,room)=>Math.max(margin,Math.min(value,room-size-margin));
   markPalette.style.transform=`translate(${clamp(x,width,bounds.width)}px,${clamp(y,height,bounds.height)}px)`;
  }
  function closeMarkPalette(returnFocus=false){
   if(!palette)return;
   const {opener}=palette;
   palette=null;
   markPalette.hidden=true;
   opener.setAttribute('aria-expanded','false');
   if(returnFocus&&opener.isConnected)opener.focus({preventScroll:true});
   syncNodeControls();
  }
  function chooseMark(color){
   const chosen=palette;
   if(!chosen)return;
   closeMarkPalette();
   // The node is colored only if the tree and Markdown are still the ones the palette was opened on.
   if(chosen.doc!==doc||!isCurrent(chosen.target)||editor.text!==doc.text){toast(t('staleTreeEdit'));return}
   changeMark(chosen.target,color,true);
  }
  markPalette.addEventListener('pointerdown',event=>{
   event.stopPropagation();
   if(palette)palette.armed=true;
  });
  markPalette.addEventListener('click',event=>{
   event.stopPropagation();
   const button=event.target.closest('button');
   // A mouse or touch click counts only when its press began on the open palette; keyboard clicks have no detail.
   if(!button||!palette||(event.detail>0&&!palette.armed))return;
   chooseMark(button.classList.contains('mark-clear')?null:button.dataset.mark);
  });
  markPalette.addEventListener('keydown',event=>{
   event.stopPropagation();
   if(event.key==='Escape'){event.preventDefault();closeMarkPalette(true)}
  });
  markPalette.addEventListener('focusout',event=>{
   const next=event.relatedTarget;
   if(palette&&next instanceof Node&&!markPalette.contains(next)&&next!==palette.opener)closeMarkPalette();
  });
  document.addEventListener('pointerdown',event=>{
   if(palette&&!markPalette.contains(event.target)&&!palette.opener.contains(event.target))closeMarkPalette();
  },{capture:true,signal});
  function labelControl(element,key,attributes=['aria-label','title']){
   for(const name of attributes)setAttribute(element,`data-i18n-${name}`,key);
   localizeElement(element);
  }
  // A node's controls, including those moved to the touch actions while the node shows them.
  function nodeControls(el,selector){
   return [...el.querySelectorAll(selector),...(touchNode===el?touchNodeActions.querySelectorAll(selector):[])];
  }
  function updateNodeElement(el,n){
   elementNodes.set(el,n);
   setData(el,'type',n.type);setData(el,'kind',elementKind(n));setData(el,'depth',n.depth);setData(el,'start',n.start);
   const body=showBlocks?nodeBody(n):null, title=bodyOnly(n)&&body?'':n.raw;
   if(n.type!=='virtual'||n.raw)setAttribute(el,'aria-label',body&&body!==n?[title,body.raw].filter(Boolean).join('\n'):n.raw);
   el.classList.toggle('has-label',n.type==='virtual'&&Boolean(n.raw));
   const label=el.querySelector('.label');
   const hidden=n.type==='virtual'&&!n.raw||Boolean(body&&bodyOnly(n))||Boolean(el.querySelector('.node-edit-wrap:not([data-in-place]):not([data-new-node])'));
   if(label.hidden!==hidden)label.hidden=hidden;
   const marker=body&&bodyOnly(n)?null:taskMarker(n);
   // A class instead of :has(), which Obsidian's guidelines flag for selector invalidation cost.
   label?.classList.toggle('has-task',Boolean(marker));
   let checkbox=label?.querySelector(':scope > .node-task');
   const definitions=doc?.definitions?.key??doc?.definitions?.source??'';
   if(label&&(el.dataset.raw!==n.raw||Boolean(checkbox)!==Boolean(marker)||labelDefinitions.get(el)!==definitions||(drawnBodies.get(el)??null)!==drawnBody(n,body))){
    const source=marker?n.raw.slice(marker.length):n.raw;
    const content=drawBody(el,n,source)??renderInlineFragment(source,false,!(body&&bodyOnly(n)));
    drawnBodies.set(el,drawnBody(n,body));
    if(marker){
     if(!checkbox){
      checkbox=makeNodeTaskCheckbox(el);
      label.replaceChildren(checkbox,document.createElement('span'));
     }
     setAttribute(checkbox,'aria-label',content.textContent.trim()||t('taskCheckbox'));
     label.lastElementChild.replaceChildren(content);
    }else{
     label.replaceChildren(content);
     checkbox=null;
    }
    el.dataset.raw=n.raw;
    labelDefinitions.set(el,definitions);
    // A formula does not wrap, so its node gets as wide as it is.
    el.classList.toggle('has-math',Boolean(el.querySelector('.tp-math')));
   }
   if(checkbox){
    const checked=/^\[\S/.test(marker);
    if(checkbox.checked!==checked)checkbox.checked=checked;
    setDisabled(checkbox,treeEditBlocked());
   }
   if(el.hasAttribute('data-important')!==Boolean(n.mark))el.toggleAttribute('data-important',Boolean(n.mark));
   setMarkColor(el,n.mark);
   if(controlledNodes.has(el))updateNodeControls(el,n);
  }
  function updateNodeControls(el,n){
   const [importance]=nodeControls(el,'.node-importance');
   if(importance){
    setMarkColor(importance,n.mark);
    // The flag toggles the orange mark; the palette icon opens the colors. Each has the name of what it does.
    const icon=multicolorMarks?'palette':'importance';
    if(importance.dataset.icon!==icon){
     importance.querySelector('svg')?.remove();
     appendControlIcon(importance,icon);
     importance.dataset.icon=icon;
    }
    if(multicolorMarks){
     labelControl(importance,'chooseMarkColor',['aria-label','title']);
     removeAttribute(importance,'aria-pressed');
     setAttribute(importance,'aria-controls',markPalette.id);
     if(palette?.opener!==importance)setAttribute(importance,'aria-expanded','false');
    }else{
     labelControl(importance,'importance',['aria-label']);
     labelControl(importance,n.mark?'unmarkImportant':'markImportant',['title']);
     setAttribute(importance,'aria-pressed',String(Boolean(n.mark)));
     for(const name of ['aria-controls','aria-expanded'])removeAttribute(importance,name);
    }
   }
   const [copy]=nodeControls(el,'.node-copy'),[cut]=nodeControls(el,'.node-cut'),[paste]=nodeControls(el,'.node-paste');
   if(n===virtualRoot){
    const empty = !editor.sourceText.trim();
    setDisabled(copy,empty);
    setDisabled(cut,empty||treeEditBlocked());
   }else{
    setDisabled(cut,treeEditBlocked());
   }
   setDisabled(paste,treeEditBlocked());
   setAttribute(paste,'aria-disabled',String(treeEditBlocked()||n.type==='block'));
   // aria-disabled instead of disabled: a button that becomes unavailable under the keyboard focus (at the top or
   // the end) keeps it, so a repeated Enter stops there instead of reaching the node, whose Enter selects its lines.
   const [moveUp]=nodeControls(el,'.node-move-up'),[moveDown]=nodeControls(el,'.node-move-down');
   if(moveUp)setAttribute(moveUp,'aria-disabled',String(treeEditBlocked()||!previousSwappableSibling(doc,n)));
   if(moveDown)setAttribute(moveDown,'aria-disabled',String(treeEditBlocked()||!nextSwappableSibling(doc,n)));
   for(const control of nodeControls(el,'.node-add,.node-add-sibling,.node-importance'))setDisabled(control,treeEditBlocked());
  }
  function makeNodeTaskCheckbox(el){
   const checkbox=makeTaskCheckbox('node-task',()=>{
    const node=elementNodes.get(el);
    const restore=()=>{checkbox.checked=/^\[\S/.test(taskMarker(elementNodes.get(el))??'')};
    try{
     const change=toggleTask(doc,node);
     if(change){
      const result=applyText(change,undefined,false);
      if(result instanceof Promise){void result.then(applied=>{if(!applied)restore()});return}
      if(result)return;
     }
    }catch(error){toastEditError(error)}
    restore();
   });
   return checkbox;
  }
  function makeNode(n){
   const root=n.type==='virtual', el=document.createElement('div');el.className='node';
   el.tabIndex=0;el.setAttribute('role','button');
   if(root)labelControl(el,'documentRoot',['aria-label']);
   const label=document.createElement('span');label.className='label';el.appendChild(label);
   const current=()=>elementNodes.get(el)??n;
   if(!root){
    el.addEventListener('click',e=>{
     if(allowTouch&&(e.pointerType==='touch'||(viewport.dataset.input==='touch'&&e.detail>0))){e.preventDefault();return}
     if(suppressDragClick){e.preventDefault();return}
     const diagram=e.target.closest(diagramControl), link=e.target.closest('a');
     if(diagram||link){
      e.preventDefault();e.stopPropagation();clearTimeout(pendingLinkTimer);
      if(diagram){if(e.detail<=1)activateDiagram(diagram)}
      else pendingLinkTimer=setTimeout(()=>openLink(link),260);
      return;
     }
     if(editing||drag?.active||e.detail>1)return;
     selectNode(current(),{revealEditor:true});
    });
    // A double click on a button (also one disabled by the first click, such as move up at the top) is not a rename.
    el.addEventListener('dblclick',e=>{if(viewport.dataset.input==='touch'||e.target.closest('button,'+diagramControl))return;e.preventDefault();e.stopPropagation();clearTimeout(pendingLinkTimer);beginEditing(current(),el,false,null,editedPart(e.target))});
    el.addEventListener('keydown',e=>{
      if(!e.isComposing&&e.target.matches('[data-diagram-link-menu]')&&(e.key==='Enter'||e.key===' ')){
       e.preventDefault();e.stopPropagation();if(!e.repeat)activateDiagram(e.target);return;
      }
      if(e.target!==el||editing||e.isComposing)return;
      if(e.key==='F2'){e.preventDefault();beginEditing(current(),el)}
      else if(e.key==='Enter'){e.preventDefault();if(e.metaKey||e.ctrlKey)insertChild(current());else selectNode(current(),{revealEditor:true})}
    });
    el.addEventListener('pointerdown',e=>{
     if(e.target.closest(diagramControl)){if(editing)e.preventDefault();return}
     if(!allowTouch||e.pointerType!=='touch')startDrag(e,current(),el);
    });
   }else{
    const tapArea=document.createElement('span');
    tapArea.className='root-tap-area';
    el.prepend(tapArea);
    const selectRoot=e=>{
     if(editing||drag?.active||suppressDragClick||allowTouch&&e.pointerType==='touch')return;
     selectNode(virtualRoot);
    };
    // Make the larger hit area clickable so touch input can distinguish it from the nearby plus.
    tapArea.addEventListener('click',e=>{
     e.stopPropagation();
     selectRoot(e);
    });
    el.addEventListener('click',selectRoot);
    el.addEventListener('keydown',e=>{
     if(e.target!==el||editing||e.isComposing)return;
     if(e.key==='Enter'){e.preventDefault();insertChild(null)}
     else if(e.key===' '){e.preventDefault();selectNode(virtualRoot)}
    });
   }
   updateNodeElement(el,n);
   // The top keeps its buttons: it is one node, and the only one of an empty tree.
   if(root)ensureNodeControls(el);
   return el;
  }
  // The buttons around a node (add a child, the toolbar, the mark, add a sibling), in the order Tab reaches them.
  function buildNodeControls(el){
   const n=elementNodes.get(el), root=n.type==='virtual', block=n.type==='block', current=()=>elementNodes.get(el)??n;
   const controls=document.createElement('div');controls.className='node-controls';const plus=document.createElement('button');plus.type='button';plus.className='node-add';appendControlIcon(plus,'add');labelControl(plus,root?'addHeading':'addChild');
   plus.addEventListener('pointerdown',e=>e.stopPropagation());plus.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();const target=current();insertChild(target.type==='virtual'?null:target)});// A block has no children.
   if(!block)el.append(plus);
   el.append(controls);
   if(!root){
    if(n.type!=='draft'&&(!block||n.kind==='paragraph')){
     const importance=document.createElement('button');
     importance.type='button';importance.className='node-importance';
     importance.addEventListener('pointerdown',event=>event.stopPropagation());
     importance.addEventListener('dblclick',event=>event.stopPropagation());
     importance.addEventListener('click',event=>{
      event.stopPropagation();
      if(multicolorMarks)openMarkPalette(current(),importance);
      else changeMark(current());
     });
     el.appendChild(importance);
    }
    const sibling=document.createElement('button');sibling.type='button';sibling.className='node-add-sibling';appendControlIcon(sibling,'add');labelControl(sibling,'addSibling');sibling.addEventListener('pointerdown',e=>e.stopPropagation());sibling.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();insertSibling(current())});el.appendChild(sibling);
   }
   for(const [action,handler] of [
    ['copy',copyNode],['cut',cutNode],['paste',pasteNode]
   ]){
    const button=document.createElement('button');
    button.type='button';button.className=`node-${action}`;labelControl(button,clipboardControls[action][root?1:0]);
    appendControlIcon(button,action);
    button.addEventListener('pointerdown',e=>e.stopPropagation());
    button.addEventListener('dblclick',e=>e.stopPropagation());
    button.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();handler(current(),e.isTrusted)});
    controls.append(button);
   }
   // Reordering instead of the clipboard: a thin line sets the pair apart (tree.css). A direction that cannot move is
   // shown disabled, never hidden, so the buttons keep their places.
   if(!root)for(const [action,down] of [['moveUp',false],['moveDown',true]]){
    const button=document.createElement('button');
    button.type='button';button.className=down?'node-move-down':'node-move-up';labelControl(button,action);
    appendControlIcon(button,action);
    button.addEventListener('pointerdown',e=>e.stopPropagation());
    button.addEventListener('dblclick',e=>e.stopPropagation());
    button.addEventListener('click',e=>{
     e.preventDefault();e.stopPropagation();
     moveSibling(current(),down,button);
    });
    controls.append(button);
   }
   if(!root&&exportBranch){
    controls.toggleAttribute('data-branch-export-pointer',allowPointerBranchExport);
    controls.classList.add('has-branch-export');
    const button=document.createElement('button');button.type='button';button.className='node-branch-export';
    appendControlIcon(button,'exportBranch');labelControl(button,'exportBranch');
    button.addEventListener('pointerdown',e=>e.stopPropagation());
    button.addEventListener('dblclick',e=>e.stopPropagation());
    button.addEventListener('click',e=>{
     e.preventDefault();e.stopPropagation();
     const available=allowPointerBranchExport&&viewport.dataset.input!=='touch'?nodesLayer.contains(el):touchNode===el;
     if(!available||editing||!doc.nodes.includes(current()))return;
     const source=current(), valid=pinImageDocument();
     exportBranch(async()=>{
      await Promise.all([...loading.values()]);
      if(!valid())return null;
      return capturePhotoExport(source,valid,true);
     });
    });
    controls.append(button);
   }
  }
  // Only the nodes that can show their buttons have them (#436): the top, the selected node, the hovered one, the one
  // with the keyboard focus and the one before it (Shift+Tab reaches its last button), the one with the touch actions
  // and the one whose mark palette is open. The other nodes are their content alone, so a large tree has not
  // thousands of buttons to style, lay out and paint again at each change. A node keeps its buttons a moment after it
  // loses them, so they fade out as before (tree.css); new ones fade in with @starting-style.
  const controlledNodes=new Set(), controlFade=200;
  let focusedNode=null, controlRelease=0;
  function ensureNodeControls(el){
   if(controlledNodes.has(el))return;
   controlledNodes.add(el);
   buildNodeControls(el);
   updateNodeControls(el,elementNodes.get(el));
  }
  function nodesShowingControls(){
   const candidates=[treeView?.root.element,nodesLayer.querySelector(':scope > .node.selected'),controlHover,touchNode,
    palette?.opener.closest('.node'),focusedNode,focusedNode?.previousElementSibling];
   return new Set(candidates.filter(el=>el?.parentElement===nodesLayer));
  }
  function syncNodeControls(){
   const wanted=nodesShowingControls();
   for(const el of controlledNodes)if(el.parentElement!==nodesLayer)controlledNodes.delete(el);
   for(const el of wanted)ensureNodeControls(el);
   if(controlRelease||[...controlledNodes].every(el=>wanted.has(el)))return;
   controlRelease=setTimeout(()=>{
    controlRelease=0;
    const keep=nodesShowingControls();
    for(const el of [...controlledNodes]){
     if(keep.has(el))continue;
     controlledNodes.delete(el);
     for(const control of el.querySelectorAll(':scope > :is(.node-add,.node-controls,.node-importance,.node-add-sibling)'))control.remove();
    }
   },controlFade);
  }
  nodesLayer.addEventListener('focusin',event=>{focusedNode=event.target.closest('.node');syncNodeControls()},{signal});
  nodesLayer.addEventListener('focusout',event=>{
   const next=event.relatedTarget;
   focusedNode=next instanceof Element&&nodesLayer.contains(next)?next.closest('.node'):null;
   syncNodeControls();
  },{signal});
  function draw(){
   treeMotion.cancel();
   linkPopover.close();
   treeView=createTreeView(doc,virtualRoot,draftNode);
   const {nodes}=treeView,existing=Array.from(nodesLayer.children);
   const reusable=existing.length===nodes.length&&existing.every((el,index)=>el.dataset.kind===elementKind(nodes[index].source));
   if(reusable)nodes.forEach((node,index)=>{node.element=existing[index];updateNodeElement(node.element,node.source)});
   else{const frag=document.createDocumentFragment();for(const node of nodes){node.element=makeNode(node.source);frag.appendChild(node.element)}nodesLayer.replaceChildren(frag)}
   if (controlHover && !nodesLayer.contains(controlHover)) {
    controlHover.classList.remove('tree-action-suspended');
    updateControlHover(null);
   }
   syncMotionRootActions(treeView.root.element);
   drawnDiagramContext = diagramContext?.() ?? null;
   const count=nodes.length-1;
   viewport.toggleAttribute('data-root-only',count===0&&!doc.editBlock);
   $('empty').hidden=!doc.editBlock;
   $('empty').textContent=doc.editBlockCode?t(doc.editBlockCode):'';
   $('nodeCount').textContent=count?t(count===1?'oneNode':'nodeCount',{count}):'';
   setSelected();
   if(palette&&!palette.opener.isConnected)closeMarkPalette();
   treeNeedsLayout=true;
   layoutVisibleTree();
   renderFind(true);
   if (!reusable && !cameraMoving && hoverPoint) refreshControlHoverAtPointer();
   for(const [renderer,pending] of renderers)if(!renderer.ready&&nodesLayer.querySelector(pending))loadRenderer(renderer);
  }
  // What draws formulas and diagrams is loaded the first time a document has one; then the nodes that wait for it are drawn.
  const renderers=/** @type {const} */([[math,'[data-math=pending]'],[diagrams,'[data-diagram=pending]']]).filter(([renderer])=>renderer);
  const loading=new Map();
  function loadRenderer(renderer){
   if(loading.has(renderer))return;
   loading.set(renderer,renderer.load().catch(()=>{}).then(()=>{
    loading.delete(renderer);
    drawPending();
   }));
  }
  // A name being edited keeps its field: the drawings wait until it closes.
  function drawPending(){
   if(!doc||editing||signal.aborted)return;
   const pending=renderers.filter(([renderer])=>renderer.ready).flatMap(([,selector])=>[...nodesLayer.querySelectorAll(selector)]);
   if(!pending.length)return;
   const fitted=isFitted();
   for(const element of pending)element.closest('.node').removeAttribute('data-raw');
   draw();
   // The whole tree stays in view unless it was moved or zoomed in the meantime.
   if(fitted)queueFit();
  }
  function layoutVisibleTree(){
   // A hidden panel gives every node a zero-sized box. Wait until it can be measured.
   if(!treeView||!viewport.clientWidth||!viewport.clientHeight)return;
   // A tree shown with a draw still waiting (queueUpdate) is drawn for the current text first.
   if(pendingUpdate){update();return}
   if(!treeNeedsLayout)return;
   treeMotion.cancel();
   const {root,nodes}=treeView;
   stage.style.width='10000px';
   for(const node of nodes){node.w=node.element.offsetWidth;node.h=node.element.offsetHeight}
   treeBounds=layoutTree(root,nodes,{alignByDepth});
   positionTreeElements(stage,wires,nodes,treeBounds,'#9a9a9a');
   treeNeedsLayout=false;
   treeViewport.render();followTouchControls();linkPopover.place();
  }
  function update(prepared, preserveSelection=false){
   cancelAnimationFrame(renderFrame);renderFrame=0;clearTimeout(pendingUpdate);pendingUpdate=0;viewport.removeAttribute('aria-busy');
   const text=(editor.sourceReadOnly??editor.readOnly)?editor.sourceText:editor.text;
   let resume=null;
   if(doc?.text!==text){
    // A change during IME composition waits until the text is confirmed, so the composition is not cut off.
    if(composingNodeInput)return;
    resume=interruptTreeEdit?.()??null;
    closeMarkPalette();diagramNavigation.close();drawingMenu.close();linkPopover.close();clearDrag();setTouchNode(null);
    const previous=doc;
    doc=prepared?.text===text&&Boolean(prepared.hasBlocks)===showBlocks?prepared:parseDocument(text,{blocks:showBlocks,obsidian:obsidianMarkdown});
    keepCalloutFolds(previous);
   }
   if(!preserveSelection){
    const selected=editor.treeRemovalEnded||editor.cursor===null?null:findNode(doc,editor.cursor);
    activeNodeStart=selected?.start??null;
   }
   draw();
   resume?.(doc);
   onUpdate();
   if(!initialized){initialized=true;queueFit()}
   textEditor.follow();
  }
  // Callouts opened or folded in the tree stay so while the same note changes. When their own text changes, no node comes
  // or goes, and theirs is the one in the same order.
  function keepCalloutFolds(previous){
   const key=documentKey(), folds=calloutFolds;
   calloutFolds=new Map();
   if(previous&&calloutFoldsKey===key)for(const [node,states] of folds){
    const same=previous.nodes.length===doc.nodes.length?doc.nodes[previous.nodes.indexOf(node)]:undefined;
    const found=relocateNode(previous,node,doc)??(same?.type===node.type&&same.depth===node.depth?same:undefined);
    if(found)calloutFolds.set(found,states);
   }
   calloutFoldsKey=key;
  }
  // A node of `from` found again in `to`: at the same place in the tree with the same title, or else the only node
  // with that title, type and depth. null for the top of the tree (no node) stays null.
  function relocateNode(from,node,to){
   if(!node)return null;
   const path=[];
   for(let current=node;current;current=current.parent)path.unshift((current.parent?current.parent.children:from.roots).indexOf(current));
   let list=to.roots, found=null;
   for(const index of path){found=list[index];if(!found)break;list=found.children}
   const same=candidate=>!!candidate&&candidate.type===node.type&&candidate.raw===node.raw&&candidate.depth===node.depth;
   if(same(found))return found;
   const matches=to.nodes.filter(same);
   return matches.length===1?matches[0]:undefined;
  }
  // Watches IME composition in a node editor, and carries what was typed into the editor opened again after a change
  // made elsewhere; when the node is gone, the typed text is shown so it is not lost.
  function keepTyping(input,original,reopen){
   input.addEventListener('compositionstart',()=>{
    if(input.ownerDocument.activeElement===input)composingNodeInput=input;
   });
   input.addEventListener('compositionend',()=>endNodeComposition(input));
   return close=>{
    const value=input.value, selection=[input.selectionStart,input.selectionEnd], commit=commitAfterRedraw;
    close();
    return next=>{
     if(!reopen(next,{value,selection,commit})){
      if(value.trim()&&value!==original)toast(t('staleTreeEditKept',{text:value}));
      else toast(t('staleTreeEdit'));
     }
    };
   };
  }
  // Closing the field also ends its hold on redraws. A removed field may never receive compositionend.
  function endNodeComposition(input){
   if(composingNodeInput!==input)return;
   composingNodeInput=null;
   if(treeIsStale())queueUpdate();
  }
  // Typing in the Markdown does not parse and draw the tree at every key (#436): the tree keeps what it shows while the
  // typing goes on, and is drawn for the text once it pauses, when the tree is used (a press, a key or the focus in it) or
  // shown, or when its document is read (`document`, an export). Until then an edit from the tree is refused as stale or
  // first draws the tree, as for a change from elsewhere. The first draw, and a change while a node is being edited
  // (which carries what was typed into the redrawn tree), are not delayed.
  const typingPause=200;
  function queueUpdate(){
   cancelAnimationFrame(renderFrame);renderFrame=0;
   if(!initialized||editing){renderFrame=requestAnimationFrame(()=>{renderFrame=0;update()});return}
   clearTimeout(pendingUpdate);pendingUpdate=setTimeout(()=>update(),typingPause);
   // Assistive technology hears the tree again once it shows the current text.
   viewport.setAttribute('aria-busy','true');
   onUpdate();
  }
  function refreshTree(prepared){cancelAnimationFrame(renderFrame);renderFrame=0;update(prepared)}
  function flushPendingUpdate(){if(pendingUpdate||renderFrame){cancelAnimationFrame(renderFrame);renderFrame=0;update()}}
  // `beforeRedraw` runs only when the change was applied, just before the tree is drawn for it.
  function applyText(change,nextSiblingStart,focusEditor=true,beforeRedraw=()=>{},siblingSwap=false,protectedClipboardOperation=false){
   if(treeEditBlocked())return false;
   const revision=documentRevision;
   const accept=prepared=>{
    if(!prepared||revision!==documentRevision)return false;
    // An edit applied asynchronously (Obsidian) can be overtaken by another change to the Markdown: then the tree is
    // drawn from that text, and this edit's element order, selection and focus are not applied to it.
    if(prepared.text!==((editor.sourceReadOnly??editor.readOnly)?editor.sourceText:editor.text)){refreshTree();return false}
    beforeRedraw();
    refreshTree(prepared);
    if(editor.treeRemovalActive)return true;
    const focus=prepared.treeFocusOffset??change.focusOffset;
    const target=doc.nodes.find(n=>n.titleStart===focus)??findNode(doc,focus);
    if(target)selectNode(target);
    return true;
   };
   const prepared=editor.applyTreeChange(change,nextSiblingStart,focusEditor,siblingSwap,protectedClipboardOperation);
   return prepared instanceof Promise ? prepared.then(accept,error=>{toastEditError(error);return false}) : accept(prepared);
  }
  function makeNodeEditor(el,label,labelKey,value='',inPlace=false){
   const input=document.createElement('textarea');
   input.className='node-edit';
   input.autocomplete='off';
   input.value=value;
   input.rows=1;
   // Safari offers to fill in a contact when it takes a field for a name or an address, whatever autocomplete says.
   // Without a <label> it guesses from the text of the nodes around, and without an aria-label here it reads that of
   // the node, which is the node's own text.
   labelControl(input,labelKey,['aria-label']);
   input.id=`treepad-node-edit-${++nodeEditorId}`;
   const inputLabel=document.createElement('label');
   inputLabel.className='node-edit-label';
   inputLabel.htmlFor=input.id;
   inputLabel.textContent=input.getAttribute('aria-label');
   const field=document.createElement('span');
   field.className='node-edit-wrap';
   const textMeasure=document.createElement('span');
   textMeasure.className='node-edit-measure';
   textMeasure.setAttribute('aria-hidden','true');
   field.append(inputLabel,input,textMeasure);
   if(viewport.dataset.input==='touch'){
    field.setAttribute('data-touch','');
    // The input uses a 16px font, and the tree viewport accounts for the rendered scale.
    field.style.setProperty('--node-edit-text-scale',String(parseFloat(getComputedStyle(el).fontSize)/16));
   }
   if(inPlace){
    field.setAttribute('data-in-place','');
    label.style.visibility='hidden';
   }else if(field.hasAttribute('data-touch') && el.dataset.type==='draft'){
    field.setAttribute('data-new-node','');
   }else label.hidden=true;
   el.classList.add('editing');
   el.classList.toggle('editing-in-place',inPlace);
   label.after(field);
   resizeNodeEditor(input);
   if(!inPlace){
    const resize=field.hasAttribute('data-touch') ? keepNodeEditorVisible : resizeNodeEditor;
    input.addEventListener('input',()=>resize(input));
   }
   return {input,field};
  }
  function resizeNodeEditor(input){
   const field=input.parentElement;
   const textMeasure=field.querySelector('.node-edit-measure');
   if(textMeasure.textContent!==input.value)textMeasure.textContent=input.value;
   input.style.height='auto';
   if(!field.hasAttribute('data-touch')){
    fitNodeInput(input,field,textMeasure);
    return;
   }
   const ratio=Number(field.style.getPropertyValue('--node-edit-text-scale'));
   const inPlace=field.hasAttribute('data-in-place');
   const displayScale=treeViewport.editScale(ratio,inPlace);
   if(!inPlace)field.style.setProperty('--node-edit-enlargement',String(displayScale/treeViewport.scale));
   const availableWidth=Math.max(1,(viewport.clientWidth-16)/displayScale);
   const controlsHeight=zoomLabel.getBoundingClientRect().bottom-viewport.getBoundingClientRect().top;
   const spaceAbove=controlsHeight+8+(inPlace?nodeEditTopInset:0);
   const bottomInset=nodeEditBottomInset(input,ratio*displayScale,spaceAbove);
   const availableHeight=Math.max(1,(viewport.clientHeight-spaceAbove-bottomInset)/displayScale);
   const draft=field.hasAttribute('data-new-node');
   const naturalWidth=Math.ceil(textMeasure.offsetWidth*ratio)+6;
   const minWidth=input.value ? 0 : draft ? 160 : 24;
   field.style.width=Math.min(230,availableWidth,Math.max(minWidth,naturalWidth))+'px';
   const height=Math.min(availableHeight,input.scrollHeight*ratio);
   field.style.height=height+'px';
   input.style.height=height/ratio+'px';
  }
  // A block has no children, so a node is added after it.
  function insertChild(n){insertNode(n,n?.type==='block')}
  function insertSibling(n){insertNode(n,true)}
  const editedPart=target=>target.closest('.node-body')?'text':'title';
  function finishTreeEditing(input){
   setTreeEditing(false);
   return onFinishEditing(input);
  }
  function insertNode(n,asSibling,typed=null){
   if(editing||treeEditBlocked()||n&&!isCurrent(n))return;
   setTouchNode(null);
   try{assertTreeEditable(doc,n)}catch(error){toastEditError(error);return}
   const parent=asSibling?n.parent:n;
   draftNode=createDraftNode(parent,asSibling?n:null);
   setTreeEditing(true);draw();
   const el=treeView.bySource.get(draftNode).element;
   const {input}=makeNodeEditor(el,el.querySelector('.label'),'newNode',typed?.value??'');
   const from=doc;
   let done=false;
   const finish=(commit,redraw=true)=>{
    if(done)return;
    endNodeComposition(input);
    if(commit&&treeIsStale()){commitAfterRedraw=true;refreshTree();return}
    commitAfterRedraw=false;
    done=true;cancelTreeEdit=interruptTreeEdit=null;
    const raw=input.value.trim(), focusEditor=finishTreeEditing(input);
    draftNode=null;
    if(commit&&raw){
     try{
      const result=applyText(asSibling?addSibling(doc,n,raw):addChild(doc,n,raw),undefined,focusEditor);
      if(result instanceof Promise)void result.then(applied=>{if(!applied&&doc)draw()});
      else if(!result)draw();
     }
     catch(error){toastEditError(error);draw()}
    }else if(redraw)draw();
   };
   cancelTreeEdit=()=>finish(false,false);
   const interrupt=keepTyping(input,'',(next,kept)=>{
    const target=relocateNode(from,n,next);
    if(target===undefined)return false;
    insertNode(target,asSibling,kept);
    return true;
   });
   interruptTreeEdit=()=>interrupt(()=>finish(false,false));
   input.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'&&!e.isComposing){e.preventDefault();finish(true)}else if(e.key==='Escape'){e.preventDefault();finish(false)}});
   input.addEventListener('blur',()=>finish(true));
   focusNodeEditor(input);
   if(typed)input.setSelectionRange(...typed.selection);
   if(typed?.commit)finish(true);
  }
  // Edits the text of a node (tree-text-editor.js): all of a block, or what goes on from a title.
  textEditor=createTextEditor(viewport,{
   t,signal,toast,documentKey,keptText,onUnsaved:onUnsavedText,
   topInset:()=>zoomLabel.getBoundingClientRect().bottom-viewport.getBoundingClientRect().top,
   anchorOf(node){
    const element=treeView?.bySource.get(node)?.element;
    return bodyOnly(node)?element:element?.querySelector('.node-body')??element;
   },
   getDocument:()=>doc,
   refresh(){if(treeIsStale())refreshTree()},
   explain:error=>error instanceof EditError?t(error.code):error.message,
   onOpen(node){
    if(editing||treeEditBlocked()||!showBlocks||!isCurrent(node)||!nodeBody(node))return false;
    setTouchNode(null);setTreeEditing(true);selectNode(node);
    return true;
   },
   onClose:input=>finishTreeEditing(input),
   save(node,text,close){
    const change=editText(doc,node,text);
    return !change||applyText(change,undefined,close());
   }
  });
  /** @param {'title' | 'text'} [part] What was chosen of a node that has both. */
  function beginEditing(n,el,focusOnTouch=false,typed=null,part='title'){
   if(showBlocks&&nodeBody(n)&&(part==='text'||bodyOnly(n))){textEditor.open(n);return}
   if(editing||treeEditBlocked()||!isCurrent(n)||!n.canRename){if(!n.canRename)toast(t('unsupportedHeadingRename'));return}
   setTouchNode(null);setTreeEditing(true);selectNode(n);
   const label=el.querySelector('.label');
   const {input,field}=makeNodeEditor(el,label,'nodeName',typed?.value??n.raw,focusOnTouch);
   const from=doc;
   const focus=focusOnTouch ? treeViewport.focusNode(field,Number(field.style.getPropertyValue('--node-edit-text-scale'))) : null;
   if(focus){
    resizeTreeEdit=()=>{
     resizeNodeEditor(input);
     focus.reveal(zoomLabel.getBoundingClientRect().bottom+nodeEditTopInset);
    };
    resizeTreeEdit();
    input.addEventListener('input',()=>keepNodeEditorVisible(input));
    input.setSelectionRange(...typed?.selection??[input.value.length,input.value.length]);
    input.focus({preventScroll:true});
   }else{
    focusNodeEditor(input);
    input.setSelectionRange(...typed?.selection??[input.value.length,input.value.length]);
   }
   let done=false;
   const finish=(commit,toText=false)=>{if(done)return;
    endNodeComposition(input);
    if(commit&&treeIsStale()){commitAfterRedraw=true;refreshTree();return}
    commitAfterRedraw=false;
    done=true;cancelTreeEdit=interruptTreeEdit=resizeTreeEdit=null;
    const focusEditor=finishTreeEditing(input);
    const raw=input.value;field.remove();label.hidden=false;label.style.removeProperty('visibility');el.classList.remove('editing','editing-in-place');
    /** @type {boolean | Promise<boolean>} */
    let saved=commit&&raw===n.raw;
    if(commit&&!raw.trim()){toast(t('emptyNodeName'));setSelected()}
    else if(commit&&raw!==n.raw){try{saved=applyText(renameNode(doc,n,raw),undefined,focusEditor&&!toText)}catch(e){toastEditError(e);setSelected()}}
    if(toText)void Promise.resolve(saved).then(done=>{
     const node=done&&doc?.nodes.find(node=>node.start===activeNodeStart);
     if(node)textEditor.open(node);
    });
    if(focus){
     focus.restore(()=>{
      if(!editing && !touchNode && el.isConnected && viewport.dataset.input==='touch')setTouchNode(el);
     });
    }
   };
   cancelTreeEdit=()=>finish(false);
   const interrupt=keepTyping(input,n.raw,(next,kept)=>{
    const target=relocateNode(from,n,next);
    const element=target&&treeView?.bySource.get(target)?.element;
    if(!element)return false;
    beginEditing(target,element,focusOnTouch,kept);
    return true;
   });
   interruptTreeEdit=()=>interrupt(()=>finish(false));
   input.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'&&!e.isComposing){e.preventDefault();finish(true,e.shiftKey&&showBlocks&&Boolean(nodeBody(n)))}else if(e.key==='Escape'){e.preventDefault();finish(false)}});
   input.addEventListener('blur',()=>finish(true));
   if(typed?.commit)finish(true);
  }
  function keepNodeEditorVisible(input){
   resizeNodeEditor(input);
   const controlsBottom=zoomLabel.getBoundingClientRect().bottom;
   const scale=input.getBoundingClientRect().height/input.offsetHeight;
   treeViewport.keepEditorVisible(input,controlsBottom,
    nodeEditBottomInset(input,scale,controlsBottom-viewport.getBoundingClientRect().top+8));
  }
  function nodeEditBottomInset(input,scale,spaceAbove){
   const lines=compactTouchLayout.matches?2:0;
   return Math.max(8,Math.min(parseFloat(getComputedStyle(input).lineHeight)*scale*lines,(viewport.clientHeight-spaceAbove)/2));
  }
  function focusNodeEditor(input){
   if(input.parentElement.hasAttribute('data-touch')){
    keepNodeEditorVisible(input);
    input.focus({preventScroll:true});
   }else input.focus();
  }
  function fit(){
   cancelAnimationFrame(fitFrame);fitFrame=0;
   if(viewport.clientWidth<50||viewport.clientHeight<50)return false;
   layoutVisibleTree();
   fitPending=false;
   treeViewport.fit(treeBounds);followTouchControls();
   fittedTransform=stage.style.transform;
   return true;
  }
  // Whether the tree is where it was last fitted: not moved or zoomed since.
  function isFitted(){return stage.style.transform===fittedTransform}
  /** Fits the tree to a viewport of another size, unless it was moved or zoomed: then it stays as it is. */
  function keepFit(){if(isFitted())queueFit()}
  function queueFit(){
   fitPending=true;
   if(!fitFrame)fitFrame=requestAnimationFrame(fit);
  }
  function dragClass(target,mode){
   nodesLayer.querySelectorAll('.drop-child,.drop-before,.drop-after').forEach(el=>el.classList.remove('drop-child','drop-before','drop-after'));
   treeView.bySource.get(target)?.element.classList.add('drop-'+mode);

  }
  function clearDrag(){
   if(!drag)return;
   const previous=drag;drag=null;
   stage.classList.remove('is-node-dragging');previous.ghost?.remove();previous.el.classList.remove('drag-source');dragClass(null,null);
  }
  function startDrag(e,n,el){
   if(e.button!==0||treeEditBlocked()||editing||drag||!isCurrent(n)||e.target.closest('button,input,textarea,'+diagramControl))return false;
   closeMarkPalette();
   treeViewport.stopAnimation();
   drag={node:n,el,id:e.pointerId,startX:e.clientX,startY:e.clientY,active:false,ghost:null};
   return true;
  }
  function dropAtPointer(event,source){
   const hit=document.elementFromPoint(event.clientX,event.clientY)?.closest('.node');
   if(!hit||!nodesLayer.contains(hit))return null;
   const rect=hit.getBoundingClientRect();
   const target=elementNodes.get(hit);
   return target?nodeDropDestination(source,target,(event.clientY-rect.top)/rect.height,virtualRoot):null;
  }
  // What a node is, apart from where its text starts: the chain from the top down to it, each node by its place among its
  // siblings and what it says, and the whole text of its branch (its own state and every descendant). The same text
  // under another heading, or a heading of the same name with other children, is another node.
  function nodeIdentity(node){
   if(!node)return null;
   if(node.type==='virtual')return 'virtual';
   const path=[];
   for(let n=node.parent;n&&n.type!=='virtual';n=n.parent)path.unshift([(n.parent?n.parent.children:doc.roots).indexOf(n),n.type,n.kind,n.sourceRaw??n.raw]);
   return JSON.stringify([path,(node.parent?node.parent.children:doc.roots).indexOf(node),doc.text.slice(node.start,node.end)]);
  }
  function isCurrent(node){return node===virtualRoot||Boolean(doc?.nodes.includes(node))}
  window.addEventListener('pointermove',e=>{
   if(!drag||e.pointerId!==drag.id)return;const d=drag;
   if(!d.active){if(Math.hypot(e.clientX-d.startX,e.clientY-d.startY)<7)return;d.active=true;stage.classList.add('is-node-dragging');d.el.classList.add('drag-source');d.ghost=document.createElement('div');d.ghost.className='drag-ghost';d.ghost.textContent=d.node.type==='block'?blockSummary(d.node.raw):d.node.raw;root.appendChild(d.ghost)}
   d.ghost.style.transform=`translate(${e.clientX+12}px,${e.clientY+12}px)`;
   const destination=dropAtPointer(e,d.node);
   dragClass(destination?.target,destination?.mode);
  },{signal});
  window.addEventListener('pointerup',e=>{
   if(!drag||drag.id!==e.pointerId)return;const d=drag;
   const destination=d.active?dropAtPointer(e,d.node):null;
   clearDrag();
   if(!d.active)return;
   suppressDragClick=true;setTimeout(()=>{suppressDragClick=false},0);
   if(destination){
    const {target,mode}=destination;
    try{applyText(moveNode(doc,d.node,target.type==='virtual'?null:target,mode))}catch(error){toastEditError(error)}
   }
  },{signal});
  window.addEventListener('pointercancel',e=>{if(drag?.id===e.pointerId)clearDrag()},{signal});
  function hideTouchControls() {
   touchNodeActions.hidden = true;
   touchPlacement = null;
  }
  // Camera, layout and viewport changes all land here, so visible actions move with their node before the
  // browser paints the change. Gestures keep the actions hidden until they end.
  function followTouchControls() {
   if (touchFollowQueued || touchGesture || !touchNode || !touchControlsOpen) return;
   touchFollowQueued = true;
   queueMicrotask(() => {
    touchFollowQueued = false;
    if (!touchGesture) positionTouchControls();
   });
  }
  function positionTouchControls() {
   if (!touchNode || !touchControlsOpen || editing) {
    hideTouchControls();
    return;
   }
   const bounds = viewport.getBoundingClientRect(), anchor = touchNode.getBoundingClientRect();
   if (anchor.bottom < bounds.top || anchor.top > bounds.bottom || anchor.right < bounds.left || anchor.left > bounds.right) {
    hideTouchControls();
    return;
   }
   touchNodeActions.hidden = false;

   // The same layout as the mouse's (tree.css, #267): the left and right buttons are joined to the sides of a box centered
   // on the node, as wide as the node but at least the lower button and a pixel each side (on the node's transparent border
   // when the node is the box); the lower button is joined to the node, and the toolbar keeps 4px above the node and the
   // buttons beside it.
   const gap = 4;
   const border = touchNode.clientLeft * anchor.width / (touchNode.offsetWidth || 1);
   const left = anchor.left - bounds.left, top = anchor.top - bounds.top;
   const right = left + anchor.width, bottom = top + anchor.height;
   const centerX = left + anchor.width / 2, centerY = top + anchor.height / 2;
   // The rail may have larger hit targets than the buttons beside the node.
   const size = (touchChild || touchSibling || touchImportance || touchControls.firstElementChild).offsetWidth;
   const reach = size / 2 + 1;
   const {offsetWidth: clipboardWidth, offsetHeight: clipboardHeight} = touchClipboard;
   const childY = centerY - size / 2;
   const positions = [
    {element:touchChildAction, x:Math.max(right - border, centerX + reach), y:childY},
    {element:touchClipboard, x:touchControls.querySelector('.node-branch-export')?Math.max(0,Math.min(centerX-clipboardWidth/2,bounds.width-clipboardWidth)):centerX-clipboardWidth/2, y:Math.min(top + border, childY) - gap - clipboardHeight}
   ];
   if (touchSibling) positions.push({element:touchSiblingAction, x:centerX - size / 2, y:bottom - border});
   if (touchImportance) positions.push({element:touchImportanceAction, x:Math.min(left + border, centerX - reach) - size, y:childY});
   for (const {element,x,y} of positions) {
    element.style.transform = `translate(${x}px,${y}px)`;
   }
   // The buttons sit in the viewport, so only the node's offset within it can leave them behind.
   touchPlacement = [left,top];
  }
  function touchActionsInPlace(button) {
   if (!touchNodeActions.contains(button)) return true;
   if (!touchPlacement || !touchNode) return false;
   const bounds = viewport.getBoundingClientRect(), anchor = touchNode.getBoundingClientRect();
   const [x, y] = touchPlacement;
   if (Math.abs(anchor.left - bounds.left - x) > 1 || Math.abs(anchor.top - bounds.top - y) > 1) {
    // Something moved the tree without the buttons following it, so the finger may not be where the user aimed.
    positionTouchControls();
    return false;
   }
   return true;
  }
  function setTouchNode(element) {
   if (touchNode === element) return;
   closeMarkPalette();
   if (touchNode) {
    touchNode.append(touchControls);
    if (touchChild) touchNode.append(touchChild);
    if (touchSibling) touchNode.append(touchSibling);
    if (touchImportance) touchNode.append(touchImportance);
   }
   touchNode = element;
   touchControlsOpen = Boolean(element);
   hideTouchControls();
   touchControls = touchChild = touchSibling = touchImportance = undefined;
   if (!element) { syncNodeControls(); return; }
   ensureNodeControls(element);
   touchControls = element.querySelector('.node-controls');
   touchChild = viewport.hasAttribute('data-root-only') ? null : element.querySelector('.node-add');
   touchSibling = element.querySelector('.node-add-sibling');
   touchImportance = element.querySelector('.node-importance');
   if (touchChild) touchChildAction.append(touchChild);
   if (touchSibling) touchSiblingAction.append(touchSibling);
   if (touchImportance) touchImportanceAction.append(touchImportance);
   touchClipboard.prepend(touchControls);
   positionTouchControls();
   syncNodeControls();
  }
  const cancelTouches = allowTouch ? attachTouchTreeInput(viewport, treeViewport, {
   signal,
   onMode() {
    hoverPoint=null;
    if (!cameraMoving) updateControlHover(null);
    if (viewport.dataset.input === 'touch') return;
    viewport.dataset.input = 'touch';
    treeViewport.setTouchInput(true);
   },
   onTap(target) {
    const diagram = target.closest(diagramControl);
    if (diagram) { activateDiagram(diagram); return; }
    const element = target.closest('.node');
    if (editing) {
     if (element?.classList.contains('editing')) return;
     document.activeElement?.blur();
     // The text being edited cannot be saved as it is.
     if (textEditor.active) return;
    }
    const link = target.closest('.node a');
    const node = elementNodes.get(element);
    if (element?.isConnected && (node === virtualRoot || doc.nodes.includes(node))) {
     selectNode(node,{revealEditor:true,focusEditor:false});
     if (touchNode !== element) setTouchNode(element);
     else {
      touchControlsOpen = !touchControlsOpen;
      positionTouchControls();
      // The second tap on a link of the selected node trades its actions for 「開く」; the next tap brings them back.
      if (link && !touchControlsOpen && element.contains(link)) linkPopover.open(link);
     }
    } else setTouchNode(null);
   },
   onDoubleTap(element, target) {
    const node = elementNodes.get(element);
    if (!doc.nodes.includes(node)) return;
    beginEditing(node, element, true, null, editedPart(target));
   },
   onGestureStart() {
    closeMarkPalette(markPalette.contains(document.activeElement));
    diagramNavigation.close();drawingMenu.close();linkPopover.close();
    touchGesture = true;
    hideTouchControls();
   },
   onGestureEnd() {
    touchGesture = false;
    positionTouchControls();
   },
   acceptButtonPress: touchActionsInPlace
  }) : () => {};
  attachDesktopTreeInput(viewport, treeViewport, {basicTouch: !allowTouch, signal});
  function switchToMouse(event) {
   if (event.pointerType !== 'mouse' || !viewport.dataset.input) return;
   delete viewport.dataset.input;
   linkPopover.close();
   setTouchNode(null);
   treeViewport.setTouchInput(false);
  }
  viewport.addEventListener('pointerdown', switchToMouse, true);
  viewport.addEventListener('pointermove', switchToMouse);
  function setAlignment(align){
   alignByDepth=Boolean(align);
   if(treeAlignment)treeAlignment.checked=alignByDepth;
   treeNeedsLayout=true;
   layoutVisibleTree();
  }
  treeAlignment?.addEventListener('change',()=>{
   onAlignment(treeAlignment.checked);
   setAlignment(treeAlignment.checked);
  });
  treeLock?.addEventListener('click',()=>{
   if(editing||!onTreeLockChange(!treeLocked))return;
   treeLocked=!treeLocked;
   if(readWebNodeClipboard||protectedIosNodeCut||clipboardRecoveryAccess)webTargetRevision++;
   if(treeLocked)cancelInteraction();
   treeLock.setAttribute('aria-pressed',String(treeLocked));
   if(doc)draw();
  },{signal});
  zoomLabel.addEventListener('click',()=>{
   cancelAnimationFrame(fitFrame);
   fitFrame=0;
   fitPending=false;
   if(touchNode===treeView.root.element)setTouchNode(null);
   layoutVisibleTree();
   const active=doc.nodes.find(node=>node.start===activeNodeStart);
   const selected=treeView.bySource.get(active);
   treeViewport.fit(selected?subtreeBounds(selected):treeBounds,{animate:true});
  });
  function updateTreeForViewport() {
   textEditor.place();
   if(!compactTouchLayout.matches)return;
   const focus = document.activeElement;
   if (resizeTreeEdit) resizeTreeEdit();
   else if (root.contains(focus) && focus?.matches('.node-edit-wrap .node-edit')) keepNodeEditorVisible(focus);
   else followTouchControls();
  }
  const observer=new ResizeObserver(()=>{
      if(viewport.clientWidth)flushPendingUpdate();
      treeViewport.cancelWheelZoom();
      closeMarkPalette();
      layoutVisibleTree();
      followTouchControls();
      textEditor.place();
      if(fitPending&&viewport.clientWidth>=50&&viewport.clientHeight>=50)queueFit();
    });
    observer.observe(viewport);
    function cancelInteraction(){
      treeViewport.cancelWheelZoom();
      treeViewport.finishManualMotion();
      hoverPoint=null;updateControlHover(null);
      // A swap's motion ends at its layout place, and its frame is not left to draw on a tree being reset or destroyed.
      treeMotion.cancel();
      closeMarkPalette();
      diagramNavigation.close();drawingMenu.close();linkPopover.close();
      cancelTreeEdit?.();
      textEditor.leave();
      cancelTouches();
      clearDrag();
      setTouchNode(null);
      treeViewport.stopAnimation();
      clearTimeout(pendingLinkTimer);
    }
    function reset(){
   if(protectedIosNodeCut)invalidateIosCut();
   clipboardRecoveryAccess?.cancel();
   imageBudget?.stop();imagePresentation?.stop();imageBudget=imagePresentation=null;imageLoader?.reset();
      documentRevision++;
      cancelInteraction();
      cancelAnimationFrame(renderFrame);
      clearTimeout(pendingUpdate);pendingUpdate=0;viewport.removeAttribute('aria-busy');
      cancelAnimationFrame(fitFrame);
      fitFrame=0;
      fitPending=false;
      doc=null;
      if(treeFind){
       treeFind.value='';findClear.hidden=true;treeFindCount.textContent='0/0';
       findComposing=false;treeFindCount.removeAttribute('aria-label');
       findPrevious.disabled=findNext.disabled=true;
       for(const node of nodesLayer.querySelectorAll('.tree-find-hit'))node.classList.remove('tree-find-hit','tree-find-active');
      }
      findDoc=undefined;findQuery='';findMatches=[];findAt=-1;
      drawnDiagramContext = null;
      activeNodeStart=null;
      syncMotionRootActions(null);
      virtualRoot.raw='';
    }
    function localize(){
      for(const element of root.querySelectorAll('[data-i18n], [data-i18n-aria-label], [data-i18n-title]'))localizeElement(element);
      treeViewport.localizeZoomLabel();
      if(treeFind){treeFind.placeholder=t('treeFindPlaceholder');renderFind();}
    }
    async function capturePhotoExport(branch=null,valid=pinImageDocument(),contentOnlyWhenSingle=false){
      const snapshot=measureExport(branch,Boolean(exportRasterImages),contentOnlyWhenSingle);
      return exportRasterImages?attachTreeExportRasters(snapshot,{...exportRasterImages,current:valid}):snapshot;
    }
    function measureExport(branch = null,includePhotos=false,contentOnlyWhenSingle=false){
      if(editing)return null;
      // An export during a swap's motion measures the nodes, labels and lines where they end (#235), not mid-way.
      treeMotion.cancel();
      cancelAnimationFrame(renderFrame);
      if(doc?.text!==(editor.readOnly?editor.sourceText:editor.text))update();
      else layoutVisibleTree();
      if(!viewport.clientWidth||!viewport.clientHeight)return null;
      stage.classList.add('is-exporting');
      try{
        if(!branch)return {layout:measureTreeForExport(stage,treeView.nodes,treeViewport.scale,null,includePhotos,exportRasterImages?.scope?.()),bounds:treeBounds};
        const rootNode=treeView.bySource.get(branch);
        if(!rootNode||!rootNode.parent)return null;
        const included=new Set(), remaining=[rootNode];
        while(remaining.length){
          const each=remaining.pop();
          included.add(each);
          for(const child of each.children)remaining.push(child);
        }
        const bounds=subtreeBounds(rootNode),padding=8;
        const layout=measureTreeForExport(stage,treeView.nodes,treeViewport.scale,included,includePhotos,exportRasterImages?.scope?.());
        if(contentOnlyWhenSingle&&included.size===1){
          layout.boxes[0].drawCard=false;
          const [drawing]=drawingsAt(rootNode.element);
          if(drawing){
            // Only a drawing that is the entire content takes this route. Inline formulas stay with the text.
            // Reuse the already bounded, inert SVG snapshot so native markers, clips and gradients are kept.
            const svg=drawingSvg(drawing.element);
            const {documentElement}=new DOMParser().parseFromString(svg,'image/svg+xml');
            const width=Number(documentElement.getAttribute('width')),height=Number(documentElement.getAttribute('height'));
            if(width>0&&height>0&&Number.isFinite(width)&&Number.isFinite(height))
              layout.standaloneDrawing=svg;
          }
        }
        return {layout,bounds:{x:bounds.x-padding,y:bounds.y-padding,width:bounds.width+padding*2,height:bounds.height+padding*2}};
      }finally{
        stage.classList.remove('is-exporting');
      }
    }
    localize();
    return {
      get document(){flushPendingUpdate();return doc},
      get editing(){return editing},
      get unsavedText(){return textEditor.unsaved},
      /** Every change of the Markdown, before the tree is drawn for it: an open text field finds its text by them. */
      trackChange(changes){textEditor.track(changes)},
      update, queueUpdate, refreshTree, selectFromEditor, deleteSelectedTreeNode, renderInlineFragment, draw,
      /** Selects a node of the current document and shows its lines in the editor (a heading link). */
      reveal(node){selectNode(node,{revealEditor:true})},
      layoutVisibleTree, fit, queueFit, keepFit, updateTreeForViewport, localize, measureExport, capturePhotoExport,
      /** Until the formulas and diagrams of the tree are drawn, for an export. A draw still waiting (queueUpdate, or a
       * hidden tree's pause) is done first, so that the formulas of the current text are the ones waited for (#436). */
      async drawn(){
       if(!editing&&(pendingUpdate||treeIsStale())){
        cancelAnimationFrame(renderFrame);renderFrame=0;update();
       }
       while(loading.size)await Promise.all(loading.values());
      }, reset, cancelInteraction,
      setAlignment,
      /** Switches the left button between the orange flag and the palette. Only the controls change, never the Markdown. */
      setMulticolorMarks(on){
       if(multicolorMarks===Boolean(on))return;
       multicolorMarks=Boolean(on);
       closeMarkPalette();
       if(doc)draw();
      },
      /** Whether the tree shows the text between headings and list items too. The Markdown never changes. */
      get showBlocks(){return showBlocks},
      setShowBlocks(on){
       if(showBlocks===Boolean(on))return;
       showBlocks=Boolean(on);
       if(!doc)return;
       cancelInteraction();
       // Read anew, and the callouts start again as the Markdown says (keepCalloutFolds).
       doc=null;
       const selected=activeNodeStart;
       update(undefined,true);
       // A block that is no longer shown leaves the selection to the node it stands in.
       if(selected!==null&&selected!==virtualRoot.start&&!doc.nodes.some(node=>node.start===selected)){
        activeNodeStart=findNode(doc,selected)?.start??null;
        setSelected();
       }
       queueFit();
      },
      /** Looks up and reads the local images again, after files of the host changed. The Markdown stays as it is. */
      refreshImages(){
       // Also without an image in the tree now: one that comes back must not show what was read before.
       imageBudget?.stop();imagePresentation?.stop();imageBudget=imagePresentation=null;
       if(!doc)return;
       const drawn=[...nodesLayer.children].filter(el=>/!\[/.test(el.dataset.raw+(drawnBodies.get(el)??'')));
       if(!drawn.length)return;
       for(const el of drawn)labelDefinitions.delete(el);
       draw();
      },
      setTitle(title){if(virtualRoot.raw!==title){virtualRoot.raw=title;if(doc)draw()}},
      clearTouch(){cancelTouches();setTouchNode(null)},
      repositionTouch:followTouchControls,
      destroy(){reset();imageLoader?.stop();imageLoader=null;observer.disconnect();events.abort();cancelAnimationFrame(fitFrame);root.replaceChildren()}
    };
}
