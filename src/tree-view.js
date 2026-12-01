import {createDraftNode, createTreeRoot, createTreeView, layoutTree, subtreeBounds} from './tree-layout.js';
import {positionTreeElements, renderTreeLabel} from './tree-dom.js';
import {measureTreeForExport} from './tree-export-layout.js';
import {copySubtree, cutSubtreeToClipboard, getSubtreePaste, subtreeClipboardMessage} from './subtree-clipboard.js';
import {appendControlIcon, clipboardControls, fitNodeInput, makeTaskCheckbox} from './tree-controls.js';
import {attachDesktopTreeInput, attachTouchTreeInput, createTreeViewport} from './tree-viewport.js';
import {EditError, parseDocument, findNode, addChild, addSibling, appendDocument, assertTreeEditable, clearDocument, cutSubtree, deleteNode, nextSiblingAfterRemoval, renameNode, taskMarker, toggleTask, toggleNodeImportance, pasteSubtree, pasteSubtreeAt, moveNode, nodeDropDestination} from './engine.js';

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
 * @property {(change: import('./engine.js').TreeEdit, next?: number | null, focus?: boolean) => import('./engine.js').ParsedDocument | null | Promise<import('./engine.js').ParsedDocument | null>} applyTreeChange
 */
/** @param {HTMLElement} root @param {TreeEditor} editor */
export function createTree(root, editor, {t, getLanguage, toast, compactTouchLayout,
  onEditingChange = (_active) => {}, onUpdate = () => {}, onFinishEditing = (_input) => true,
  onAlignment = (_align) => {}, allowTouch = true, preserveHeadingOnCut = false, keepElementIds = false,
  obsidianSyntax = false, openLink = (link) => { window.open(link.href, '_blank', 'noopener,noreferrer'); }}) {
  root.classList.add("treepad-tree");
  // Build the frame with DOM calls; Obsidian's plugin guidelines ask plugins to avoid innerHTML.
  const make = (tag, attributes = {}, children = []) => {
    const element = tag === 'svg' ? document.createElementNS('http://www.w3.org/2000/svg', 'svg') : document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value === true ? '' : value);
    element.append(...children);
    return element;
  };
  root.replaceChildren(make('div', {class: 'previewbody', id: 'viewport', 'data-i18n-aria-label': 'treeNavigation'}, [
    make('div', {class: 'previewtools'}, [
      make('label', {class: 'tree-alignment'}, [
        make('span', {'data-i18n': 'alignTreeByDepth'}),
        make('input', {class: 'tree-alignment-switch', id: 'treeAlignment', type: 'checkbox', role: 'switch'})
      ]),
      make('span', {class: 'hint node-stats', id: 'nodeCount'}),
      make('button', {class: 'zoomlabel', id: 'zoomLabel', type: 'button'}, ['100%'])
    ]),
    make('div', {class: 'stage', id: 'stage'}, [
      make('svg', {class: 'wires', id: 'wires', 'aria-hidden': 'true'}),
      make('div', {id: 'nodesLayer'})
    ]),
    make('div', {class: 'empty', id: 'empty', role: 'status', hidden: true}),
    make('div', {class: 'touch-node-actions', id: 'touchNodeActions', hidden: true},
      ['touchImportanceAction', 'touchChildAction', 'touchSiblingAction', 'touchClipboard']
        .map(id => make('div', {class: 'touch-control-position', id})))
  ]));
  const parts = new Map([...root.querySelectorAll('[id]')].map(element => [element.id, element]));
  if (!keepElementIds) for (const element of parts.values()) element.removeAttribute('id');
  const $ = id => parts.get(id);
  const viewport = $('viewport'), stage = $('stage');
  const nodesLayer = $('nodesLayer'), wires = $('wires');
  const events = new AbortController();
  const {signal} = events;
  const treeAlignment = $('treeAlignment');
  const zoomLabel = $('zoomLabel');
  const treeViewport = createTreeViewport(viewport, stage, zoomLabel, t);
  const touchNodeActions = $('touchNodeActions');
  const touchChildAction = $('touchChildAction'), touchSiblingAction = $('touchSiblingAction');
  const touchImportanceAction = $('touchImportanceAction');
  const touchClipboard = $('touchClipboard');
  const virtualRoot = createTreeRoot();
  let doc, treeView, treeBounds={width:500,height:300};
  let initialized=false, treeNeedsLayout=true, fitPending=false, activeNodeStart=null;
  let editing=false, drag=null, renderFrame=0, fitFrame=0;
  let touchNode=null, touchControls, touchChild, touchSibling, touchImportance, touchControlsOpen=false;
  let draftNode=null;
  let cancelTreeEdit=null, resizeTreeEdit=null;
  const nodeEditTopInset=16;
  let pendingLinkTimer=0, suppressDragClick=false;
  let documentRevision=0;
  const elementNodes=new WeakMap();
  const toastEditError = error => toast(error instanceof EditError ? t(error.code) : error.message);
  function localizeElement(element){
   if(element.dataset.i18n)element.textContent=t(element.dataset.i18n);
   for(const attribute of ['aria-label','title']){
    const key=element.getAttribute(`data-i18n-${attribute}`);
    if(key)element.setAttribute(attribute,t(key));
   }
  }
  function setTreeEditing(active){editing=active;onEditingChange(active)}
  function selectNode(n,{revealEditor=false,focusEditor=true}={}){
   if(!n||(n!==virtualRoot&&!doc.nodes.includes(n)))return;
   if(n===virtualRoot)editor.clearTreeSelection();
   activeNodeStart=n.start;
   setSelected();
   if(n!==virtualRoot&&revealEditor&&editor.text===doc.text)editor.reveal(n.start,n.end,focusEditor);
  }
  function setSelected(){
   const active=doc.nodes.find(n=>n.start===activeNodeStart),descendants=new Set();
   const collect=n=>{for(const child of n.children){descendants.add(child.start);collect(child)}};
   if(active)collect(active);
   nodesLayer.querySelectorAll('.node').forEach(el=>{const start=Number(el.dataset.start);el.classList.toggle('selected',start===activeNodeStart);el.classList.toggle('selected-descendant',descendants.has(start))});
   treeView.root.element.setAttribute('aria-pressed',String(activeNodeStart===virtualRoot.start));
   treeViewport.setFitSelection(Boolean(active));
  }
  function selectFromEditor(){
   if(doc?.text!==editor.text)return;
   const n=editor.cursor===null?null:findNode(doc,editor.cursor);
   if(n)selectNode(n);
   else if(editor.cursor===null){activeNodeStart=null;setSelected()}
  }
  function renderInlineFragment(source){
   return renderTreeLabel(document,source,()=>{
    const label=document.createElement('span');
    label.dataset.i18n='image';
    localizeElement(label);
    return label;
   },true,{obsidianSyntax});
  }
  async function copyNode(target) {
   try {
    const root = target === virtualRoot;
    const result = await copySubtree(target, renderInlineFragment, root ? editor.sourceText : undefined);
    toast(subtreeClipboardMessage('copy', result, root, getLanguage()));
   } catch { toast(t('copyFailed')); }
  }
  async function cutNode(target) {
   if (editing || drag?.active || editor.readOnly || !isCurrent(target)) return;
   if (editor.text !== doc.text) { toast(t('cutSourceChanged')); return; }
   try {
    const root = target === virtualRoot;
    const {change, text} = root ? {change:clearDocument(doc), text:editor.sourceText} : cutSubtree(doc, target);
    const removed = doc.text.slice(target.start, target.end);
    const original = root ? text : editor.sourceText.includes('\r\n') ? removed.replaceAll('\n', '\r\n') : removed;
    const result = await cutSubtreeToClipboard(target, renderInlineFragment, text, original,
     () => root ? applyText(change) : applyNodeRemoval(target,change),
     preserveHeadingOnCut || viewport.dataset.input === 'touch');
    if (result) toast(subtreeClipboardMessage('cut', result, root, getLanguage()));
   } catch (error) { toastEditError(error); }
  }
  function applyNodeRemoval(target,change){
   return applyText(change,nextSiblingAfterRemoval(doc,target));
  }
  function deleteSelectedTreeNode(from,to){
   const target=doc.nodes.find(node=>node.start===from&&node.end===to);
   if(!target||editing||drag?.active)return;
   try{return applyNodeRemoval(target,deleteNode(doc,target))}
   catch(error){toastEditError(error);return false}
  }
  function pasteNode(target) {
   if (editing || editor.readOnly || !isCurrent(target)) return;
   if (editor.text !== doc.text) { toast(t('pasteTargetChanged')); return; }
   try {
    const {text,heading,wholeDocument}=getSubtreePaste();
    let change;
    if(target===virtualRoot)change=wholeDocument?appendDocument(doc,text):pasteSubtreeAt(doc,null,text,'child',heading);
    else if(preserveHeadingOnCut||viewport.dataset.input==='touch')change=pasteSubtreeAt(doc,target,text,'child',heading);
    else change=pasteSubtree(doc,target,text);
    applyText(change);
   } catch (error) { toastEditError(error); }
  }
  function toggleImportance(target){
   if(editing || drag?.active || editor.readOnly || !isCurrent(target))return;
   try{
    const showTouchActions=Boolean(touchNode);
    const restoreControls = applied => {
     if(!applied || !showTouchActions)return;
     const selected=doc.nodes.find(node=>node.start===activeNodeStart);
     setTouchNode(treeView.bySource.get(selected)?.element,false);
    };
    const result=applyText(toggleNodeImportance(doc,target));
    if(result instanceof Promise)void result.then(restoreControls);
    else restoreControls(result);
   }catch(error){toastEditError(error)}
  }
  function labelControl(element,key,attributes=['aria-label','title']){
   for(const name of attributes)element.setAttribute(`data-i18n-${name}`,key);
   localizeElement(element);
  }
  function updateNodeElement(el,n){
   elementNodes.set(el,n);
   el.dataset.type=n.type;el.dataset.depth=n.depth;el.dataset.start=n.start;
   if(n.type!=='virtual'||n.raw)el.setAttribute('aria-label',n.raw);
   el.classList.toggle('has-label',n.type==='virtual'&&Boolean(n.raw));
   const label=el.querySelector('.label');
   label.hidden=n.type==='virtual'&&!n.raw||Boolean(el.querySelector('.node-edit-wrap:not([data-in-place]):not([data-new-node])'));
   const marker=taskMarker(n);
   // A class instead of :has(), which Obsidian's guidelines flag for selector invalidation cost.
   label?.classList.toggle('has-task',Boolean(marker));
   let checkbox=label?.querySelector('.node-task');
   if(label&&(el.dataset.raw!==n.raw||Boolean(checkbox)!==Boolean(marker))){
    const content=renderInlineFragment(marker?n.raw.slice(marker.length):n.raw);
    if(marker){
     if(!checkbox){
      checkbox=makeNodeTaskCheckbox(el);
      label.replaceChildren(checkbox,document.createElement('span'));
     }
     checkbox.setAttribute('aria-label',content.textContent.trim()||t('taskCheckbox'));
     label.lastElementChild.replaceChildren(content);
    }else{
     label.replaceChildren(content);
     checkbox=null;
    }
    el.dataset.raw=n.raw;
   }
   if(checkbox){
    checkbox.checked=/[xX]/.test(marker);
    checkbox.disabled=editor.readOnly;
   }
   el.toggleAttribute('data-important',Boolean(n.importance));
   const importance=el.querySelector('.node-importance');
   if(importance){
    labelControl(importance,n.importance?'unmarkImportant':'markImportant',['title']);
    importance.setAttribute('aria-pressed',String(Boolean(n.importance)));
   }
   const copy=el.querySelector('.node-copy'),cut=el.querySelector('.node-cut'),paste=el.querySelector('.node-paste');
   if(n===virtualRoot){
    const empty = !editor.sourceText.trim();
    copy.disabled=empty;
    cut.disabled=empty||editor.readOnly;
   }else{
    cut.disabled=editor.readOnly;
   }
   paste.disabled=editor.readOnly;
   for(const control of el.querySelectorAll('.node-add,.node-add-sibling,.node-importance'))control.disabled=editor.readOnly;
  }
  function makeNodeTaskCheckbox(el){
   const checkbox=makeTaskCheckbox('node-task',()=>{
    const node=elementNodes.get(el);
    const restore=()=>{checkbox.checked=/[xX]/.test(taskMarker(elementNodes.get(el))??'')};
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
   const controls=document.createElement('div');controls.className='node-controls';const plus=document.createElement('button');plus.type='button';plus.className='node-add';appendControlIcon(plus,'add');labelControl(plus,root?'addHeading':'addChild');
   plus.addEventListener('pointerdown',e=>e.stopPropagation());plus.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();const target=current();insertChild(target.type==='virtual'?null:target)});el.append(plus,controls);
   if(!root){
    if(n.type!=='draft'){
     const importance=document.createElement('button');
     importance.type='button';importance.className='node-importance';
     labelControl(importance,'importance',['aria-label']);
     appendControlIcon(importance,'importance');
     importance.addEventListener('pointerdown',event=>event.stopPropagation());
     importance.addEventListener('dblclick',event=>event.stopPropagation());
     importance.addEventListener('click',event=>{event.stopPropagation();toggleImportance(current())});
     el.appendChild(importance);
    }
    labelControl(el,'nodeActions',['title']);
    el.addEventListener('click',e=>{if(allowTouch&&(e.pointerType==='touch'||(viewport.dataset.input==='touch'&&e.detail>0))){e.preventDefault();return}if(suppressDragClick){e.preventDefault();return}const link=e.target.closest('a');if(link){e.preventDefault();e.stopPropagation();clearTimeout(pendingLinkTimer);pendingLinkTimer=setTimeout(()=>openLink(link),260);return}if(editing||drag?.active||e.detail>1)return;selectNode(current(),{revealEditor:true})});
    el.addEventListener('dblclick',e=>{if(viewport.dataset.input==='touch')return;e.preventDefault();e.stopPropagation();clearTimeout(pendingLinkTimer);beginEditing(current(),el)});
    el.addEventListener('keydown',e=>{if(e.target!==el||editing||e.isComposing)return;
      if(e.key==='F2'){e.preventDefault();beginEditing(current(),el)}
      else if(e.key==='Enter'){e.preventDefault();if(e.metaKey||e.ctrlKey)insertChild(current());else selectNode(current(),{revealEditor:true})}
    });
    el.addEventListener('pointerdown',e=>{if(!allowTouch||e.pointerType!=='touch')startDrag(e,current(),el)});
    const sibling=document.createElement('button');sibling.type='button';sibling.className='node-add-sibling';appendControlIcon(sibling,'add');labelControl(sibling,'addSibling');sibling.addEventListener('pointerdown',e=>e.stopPropagation());sibling.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();insertSibling(current())});el.appendChild(sibling);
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
   for(const [action,handler] of [
    ['copy',copyNode],['cut',cutNode],['paste',pasteNode]
   ]){
    const button=document.createElement('button');
    button.type='button';button.className=`node-${action}`;labelControl(button,clipboardControls[action][root?1:0]);
    appendControlIcon(button,action);
    button.addEventListener('pointerdown',e=>e.stopPropagation());
    button.addEventListener('dblclick',e=>e.stopPropagation());
    button.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();handler(current())});
    controls.append(button);
   }
   updateNodeElement(el,n);return el;
  }
  function draw(){
   treeView=createTreeView(doc,virtualRoot,draftNode);
   const {nodes}=treeView,existing=Array.from(nodesLayer.children);
   const reusable=existing.length===nodes.length&&existing.every((el,index)=>el.dataset.type===nodes[index].source.type);
   if(reusable)nodes.forEach((node,index)=>{node.element=existing[index];updateNodeElement(node.element,node.source)});
   else{const frag=document.createDocumentFragment();for(const node of nodes){node.element=makeNode(node.source);frag.appendChild(node.element)}nodesLayer.replaceChildren(frag)}
   const count=nodes.length-1;
   viewport.toggleAttribute('data-root-only',count===0&&!doc.editBlock);
   $('empty').hidden=!doc.editBlock;
   $('empty').textContent=doc.editBlockCode?t(doc.editBlockCode):'';
   $('nodeCount').textContent=count?t(count===1?'oneNode':'nodeCount',{count}):'';
   setSelected();
   treeNeedsLayout=true;
   layoutVisibleTree();
  }
  function layoutVisibleTree(){
   // A hidden panel gives every node a zero-sized box. Wait until it can be measured.
   if(!treeView||!treeNeedsLayout||!viewport.clientWidth||!viewport.clientHeight)return;
   const {root,nodes}=treeView;
   stage.style.width='10000px';
   for(const node of nodes){node.w=node.element.offsetWidth;node.h=node.element.offsetHeight}
   treeBounds=layoutTree(root,nodes,{alignByDepth:treeAlignment.checked});
   positionTreeElements(stage,wires,nodes,treeBounds,'#9a9a9a');
   treeNeedsLayout=false;
   treeViewport.render();positionTouchControls();
  }
  function update(prepared, preserveSelection=false){
   const text=editor.readOnly?editor.sourceText:editor.text;
   if(doc?.text!==text){
    if(cancelTreeEdit){cancelTreeEdit();toast(t('staleTreeEdit'))}
    clearDrag();setTouchNode(null);doc=prepared?.text===text?prepared:parseDocument(text);
   }
   if(!preserveSelection){
    const selected=editor.treeRemovalEnded||editor.cursor===null?null:findNode(doc,editor.cursor);
    activeNodeStart=selected?.start??null;
   }
   draw();
   onUpdate();
   if(!initialized){initialized=true;queueFit()}
  }
  function queueUpdate(){cancelAnimationFrame(renderFrame);renderFrame=requestAnimationFrame(()=>update())}
  function refreshTree(prepared){cancelAnimationFrame(renderFrame);update(prepared)}
  function applyText(change,nextSiblingStart,focusEditor=true){
   const revision=documentRevision;
   const accept=prepared=>{
    if(!prepared||revision!==documentRevision)return false;
    refreshTree(prepared);
    if(editor.treeRemovalActive)return true;
    const target=doc.nodes.find(n=>n.titleStart===change.focusOffset)??findNode(doc,change.focusOffset);
    if(target)selectNode(target);
    return true;
   };
   const prepared=editor.applyTreeChange(change,nextSiblingStart,focusEditor);
   return prepared instanceof Promise ? prepared.then(accept,error=>{toastEditError(error);return false}) : accept(prepared);
  }
  function makeNodeEditor(el,label,ariaLabel,value='',inPlace=false){
   const input=document.createElement('textarea');
   input.className='node-edit';
   input.value=value;
   input.rows=1;
   labelControl(input,ariaLabel,['aria-label']);
   const field=document.createElement('span');
   field.className='node-edit-wrap';
   const textMeasure=document.createElement('span');
   textMeasure.className='node-edit-measure';
   textMeasure.setAttribute('aria-hidden','true');
   field.append(input,textMeasure);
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
   el.insertBefore(field,el.querySelector('.node-controls'));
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
  function insertChild(n){insertNode(n,false)}
  function insertSibling(n){insertNode(n,true)}
  function finishTreeEditing(input){
   setTreeEditing(false);
   return onFinishEditing(input);
  }
  function insertNode(n,asSibling){
   if(editing||editor.readOnly||n&&!isCurrent(n))return;
   setTouchNode(null);
   try{assertTreeEditable(doc,n)}catch(error){toastEditError(error);return}
   const parent=asSibling?n.parent:n;
   draftNode=createDraftNode(parent,asSibling?n:null);
   setTreeEditing(true);draw();
   const el=treeView.bySource.get(draftNode).element;
   const {input}=makeNodeEditor(el,el.querySelector('.label'),'newNode');
   let done=false;
   const finish=(commit,redraw=true)=>{
    if(done)return;
    done=true;cancelTreeEdit=null;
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
   input.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'&&!e.isComposing){e.preventDefault();finish(true)}else if(e.key==='Escape'){e.preventDefault();finish(false)}});
   input.addEventListener('blur',()=>finish(true));
   focusNodeEditor(input);
  }
  function beginEditing(n,el,focusOnTouch=false){if(editing||editor.readOnly||!isCurrent(n)||!n.canRename){if(!n.canRename)toast(t('unsupportedHeadingRename'));return}
   setTouchNode(null);setTreeEditing(true);selectNode(n);
   const label=el.querySelector('.label');
   const {input,field}=makeNodeEditor(el,label,'nodeName',n.raw,focusOnTouch);
   const focus=focusOnTouch ? treeViewport.focusNode(field,Number(field.style.getPropertyValue('--node-edit-text-scale'))) : null;
   if(focus){
    resizeTreeEdit=()=>{
     resizeNodeEditor(input);
     focus.reveal(zoomLabel.getBoundingClientRect().bottom+nodeEditTopInset);
    };
    resizeTreeEdit();
    input.addEventListener('input',()=>keepNodeEditorVisible(input));
    input.setSelectionRange(input.value.length,input.value.length);
    input.focus({preventScroll:true});
   }else{
    focusNodeEditor(input);
    input.setSelectionRange(input.value.length,input.value.length);
   }
   let done=false;
   const finish=commit=>{if(done)return;done=true;cancelTreeEdit=resizeTreeEdit=null;
    const focusEditor=finishTreeEditing(input);
    const raw=input.value;field.remove();label.hidden=false;label.style.removeProperty('visibility');el.classList.remove('editing','editing-in-place');
    if(commit&&!raw.trim()){toast(t('emptyNodeName'));setSelected()}
    else if(commit&&raw!==n.raw){try{applyText(renameNode(doc,n,raw),undefined,focusEditor)}catch(e){toastEditError(e);setSelected()}}
    if(focus){
     focus.restore(()=>{
      if(!editing && !touchNode && el.isConnected && viewport.dataset.input==='touch')setTouchNode(el,false);
     });
    }
   };
   cancelTreeEdit=()=>finish(false);
   input.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'&&!e.isComposing){e.preventDefault();finish(true)}else if(e.key==='Escape'){e.preventDefault();finish(false)}});
   input.addEventListener('blur',()=>finish(true));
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
   treeViewport.fit(treeBounds);positionTouchControls();
   return true;
  }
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
   if(e.button!==0||editor.readOnly||editing||drag||!isCurrent(n)||e.target.closest('button,input,textarea'))return false;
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
  function isCurrent(node){return node===virtualRoot||Boolean(doc?.nodes.includes(node))}
  window.addEventListener('pointermove',e=>{
   if(!drag||e.pointerId!==drag.id)return;const d=drag;
   if(!d.active){if(Math.hypot(e.clientX-d.startX,e.clientY-d.startY)<7)return;d.active=true;stage.classList.add('is-node-dragging');d.el.classList.add('drag-source');d.ghost=document.createElement('div');d.ghost.className='drag-ghost';d.ghost.textContent=d.node.raw;root.appendChild(d.ghost)}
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
  function positionTouchControls(reveal=false) {
   if (!touchNode || !touchControlsOpen || editing) {
    touchNodeActions.hidden = true;
    return;
   }
   const bounds = viewport.getBoundingClientRect(), anchor = touchNode.getBoundingClientRect();
   if (anchor.bottom < bounds.top || anchor.top > bounds.bottom || anchor.right < bounds.left || anchor.left > bounds.right) {
    touchNodeActions.hidden = true;
    return;
   }
   touchNodeActions.hidden = false;

   const edge = 4, gap = 6;
   const minY = zoomLabel.getBoundingClientRect().bottom - bounds.top + edge;
   const maxX = bounds.width - edge, maxY = bounds.height - edge;
   const left = anchor.left - bounds.left, top = anchor.top - bounds.top;
   const right = left + anchor.width, bottom = top + anchor.height;
   const centerX = left + anchor.width / 2, centerY = top + anchor.height / 2;
   const size = touchControls.firstElementChild.offsetWidth;
   const {offsetWidth: clipboardWidth, offsetHeight: clipboardHeight} = touchClipboard;
   const childY = centerY - size / 2;
   const clipboard = {element:touchClipboard, x:centerX - clipboardWidth / 2,
    y:Math.min(top,childY) - gap - clipboardHeight, width:clipboardWidth, height:clipboardHeight};
   const positions = [
    {element:touchChildAction, x:right + gap, y:childY, width:size, height:size},
    clipboard
   ];
   if (touchSibling) positions.push({element:touchSiblingAction, x:centerX - size / 2, y:bottom + gap, width:size, height:size});
   if (touchImportance) positions.push({element:touchImportanceAction, x:left - gap - size, y:childY, width:size, height:size});

   const shiftIntoView = (start, end, min, max) => end - start > max - min ? 0 :
    start < min ? min - start : end > max ? max - end : 0;
   const dx = reveal ? shiftIntoView(Math.min(...positions.map(p=>p.x)), Math.max(...positions.map(p=>p.x + p.width)), edge, maxX) : 0;
   const dy = reveal ? shiftIntoView(Math.min(...positions.map(p=>p.y)), Math.max(...positions.map(p=>p.y + p.height)), minY, maxY) : 0;
   const clamp = (value,min,max) => Math.max(min, Math.min(max,value));
   if (touchNode === treeView.root.element) {
    // After a gesture, the add button may be clamped to the viewport edge.
    const addTop = clamp(childY + dy,minY,maxY - size);
    const clipboardTop = Math.min(top + dy,addTop) - gap - clipboardHeight;
    if (clipboardTop < minY) {setTouchNode(null);return}
    clipboard.y = clipboardTop - dy;
   }
   if (dx || dy) treeViewport.panBy(dx,dy);
   for (const position of positions) {
    const x = clamp(position.x + dx,edge,maxX - position.width);
    const y = clamp(position.y + dy,minY,maxY - position.height);
    position.element.style.transform = `translate(${x}px,${y}px)`;
   }
  }
  function setTouchNode(element,reveal=true) {
   if (touchNode === element) return;
   if (touchNode) {
    touchNode.append(touchControls);
    if (touchChild) touchNode.append(touchChild);
    if (touchSibling) touchNode.append(touchSibling);
    if (touchImportance) touchNode.append(touchImportance);
   }
   touchNode = element;
   touchControlsOpen = Boolean(element);
   touchNodeActions.hidden = true;
   touchControls = touchChild = touchSibling = touchImportance = undefined;
   if (!element) return;
   touchControls = element.querySelector('.node-controls');
   touchChild = viewport.hasAttribute('data-root-only') ? null : element.querySelector('.node-add');
   touchSibling = element.querySelector('.node-add-sibling');
   touchImportance = element.querySelector('.node-importance');
   if (touchChild) touchChildAction.append(touchChild);
   if (touchSibling) touchSiblingAction.append(touchSibling);
   if (touchImportance) touchImportanceAction.append(touchImportance);
   touchClipboard.prepend(touchControls);
   positionTouchControls(reveal);
  }
  const cancelTouches = allowTouch ? attachTouchTreeInput(viewport, treeViewport, {
   signal,
   onMode() {
    if (viewport.dataset.input === 'touch') return;
    viewport.dataset.input = 'touch';
    treeViewport.setTouchInput(true);
   },
   onTap(target,held) {
    const element = target.closest('.node');
    if (editing) {
     if (element?.classList.contains('editing')) return;
     document.activeElement?.blur();
    }
    const link = target.closest('.node a');
    if (link && held) { openLink(link); return; }
    const node = elementNodes.get(element);
    if (element?.isConnected && (node === virtualRoot || doc.nodes.includes(node))) {
     selectNode(node,{revealEditor:true,focusEditor:false});
     if (touchNode !== element) setTouchNode(element);
     else {
      touchControlsOpen = !touchControlsOpen;
      positionTouchControls(touchControlsOpen);
     }
    } else setTouchNode(null);
   },
   onDoubleTap(element) {
    const node = elementNodes.get(element);
    if (!doc.nodes.includes(node)) return;
    beginEditing(node, element, true);
   },
   onGestureStart() { touchNodeActions.hidden = true; },
   onGestureEnd: positionTouchControls
  }) : () => {};
  attachDesktopTreeInput(viewport, treeViewport, {basicTouch: !allowTouch, signal});
  function switchToMouse(event) {
   if (event.pointerType !== 'mouse' || !viewport.dataset.input) return;
   delete viewport.dataset.input;
   setTouchNode(null);
   treeViewport.setTouchInput(false);
  }
  viewport.addEventListener('pointerdown', switchToMouse, true);
  viewport.addEventListener('pointermove', switchToMouse);
  treeAlignment.addEventListener('change',()=>{
   onAlignment(treeAlignment.checked);
   treeNeedsLayout=true;
   layoutVisibleTree();
  });
  zoomLabel.addEventListener('click',()=>{
   cancelAnimationFrame(fitFrame);
   fitFrame=0;
   fitPending=false;
   if(touchNode===treeView.root.element)setTouchNode(null);
   layoutVisibleTree();
   const active=doc.nodes.find(node=>node.start===activeNodeStart);
   const selected=treeView.bySource.get(active);
   treeViewport.fit(selected?subtreeBounds(selected):treeBounds,{animate:true,onFrame:positionTouchControls});
  });
  function updateTreeForViewport() {
   if(!compactTouchLayout.matches)return;
   const focus = document.activeElement;
   if (resizeTreeEdit) resizeTreeEdit();
   else if (root.contains(focus) && focus?.matches('.node-edit-wrap .node-edit')) keepNodeEditorVisible(focus);
   else positionTouchControls();
  }
  const observer=new ResizeObserver(()=>{
      layoutVisibleTree();
      if(fitPending&&viewport.clientWidth>=50&&viewport.clientHeight>=50)queueFit();
    });
    observer.observe(viewport);
    function cancelInteraction(){
      cancelTreeEdit?.();
      cancelTouches();
      clearDrag();
      setTouchNode(null);
      treeViewport.stopAnimation();
      clearTimeout(pendingLinkTimer);
    }
    function reset(){
      documentRevision++;
      cancelInteraction();
      cancelAnimationFrame(renderFrame);
      cancelAnimationFrame(fitFrame);
      fitFrame=0;
      fitPending=false;
      doc=null;
      activeNodeStart=null;
      virtualRoot.raw='';
    }
    function localize(){
      for(const element of root.querySelectorAll('[data-i18n], [data-i18n-aria-label], [data-i18n-title]'))localizeElement(element);
      treeViewport.localizeZoomLabel();
    }
    function measureExport(){
      if(editing)return null;
      cancelAnimationFrame(renderFrame);
      if(doc?.text!==(editor.readOnly?editor.sourceText:editor.text))update();
      else layoutVisibleTree();
      if(!viewport.clientWidth||!viewport.clientHeight)return null;
      stage.classList.add('is-exporting');
      try{
        return {layout:measureTreeForExport(stage,treeView.nodes,treeViewport.scale),bounds:treeBounds};
      }finally{
        stage.classList.remove('is-exporting');
      }
    }
    localize();
    return {
      get document(){return doc},
      get editing(){return editing},
      update, queueUpdate, refreshTree, selectFromEditor, deleteSelectedTreeNode, renderInlineFragment, draw,
      layoutVisibleTree, fit, queueFit, updateTreeForViewport, localize, measureExport, reset, cancelInteraction,
      setAlignment(align){treeAlignment.checked=align;treeNeedsLayout=true;layoutVisibleTree()},
      setTitle(title){if(virtualRoot.raw!==title){virtualRoot.raw=title;if(doc)draw()}},
      clearTouch(){cancelTouches();setTouchNode(null)},
      repositionTouch(){if(touchNode)requestAnimationFrame(()=>positionTouchControls())},
      destroy(){reset();observer.disconnect();events.abort();cancelAnimationFrame(fitFrame);root.replaceChildren()}
    };
}
