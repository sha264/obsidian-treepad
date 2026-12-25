import {taskShapes} from './tree-export-layout.js';

const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[c]);
const n=value=>Number.isFinite(value)?Number(value.toFixed(4)):0;
const paint=value=>/^(?:#[\da-f]+|[a-z]+|(?:rgba?|hsla?|color(?:-mix)?|lab|lch|oklab|oklch)\([^<>&"'\\;]*\))$/i.test(value??'')&&!/url\s*\(|(?:https?|data|javascript)\s*:|@/i.test(value)?value:'none';
const attrs=obj=>Object.entries(obj).map(([key,value])=>` ${key}="${escape(value)}"`).join('');
const ellipse=(x,y,width,height,fill,rx=0)=>`<rect${attrs({x:n(x),y:n(y),width:n(width),height:n(height),rx:n(rx),fill:paint(fill)})}/>`;
const path=(d,extra)=>`<path${attrs({d,...extra})}/>`;

// The same measured geometry as tree PNG/PDF, serialized as inert SVG geometry and selectable text.
// No HTML, external references or font downloads; only normalized, in-memory raster photos may be embedded.
/** @param {{wires: any[], boxes: any[], standaloneDrawing?: string}} layout */
export function createTreeSvg({wires,boxes,standaloneDrawing},{x=0,y=0,width,height}){
  if(standaloneDrawing)return {content:new Blob([standaloneDrawing],{type:'image/svg+xml'})};
  if(!(Number.isFinite(width)&&Number.isFinite(height)&&width>0&&height>0))throw Error('Tree has no size');
  let mask=0;
  const defs=[],parts=[];
  for(const wire of wires)parts.push(path(wire.path,{fill:'none',stroke:paint(wire.color),'stroke-width':n(wire.width)}));
  for(const box of boxes){
    if(box.drawCard!==false)parts.push(ellipse(box.x,box.y,box.w,box.h,box.color,box.radius));
    for(const shape of box.shapes)parts.push(ellipse(shape.x,shape.y,shape.w,shape.h,shape.color));
    for(const task of box.tasks){
      const {square,fill,border,check}=taskShapes(task);
      parts.push(`<g transform="translate(${n(task.x)} ${n(task.y)})">${path(square,{fill:paint(fill),stroke:paint(border)})}${
        check?path(check.path,{fill:'none',stroke:paint(check.color),'stroke-width':n(check.width),'stroke-linecap':'round','stroke-linejoin':'round'}):''}</g>`);
    }
    for(const {d,matrix,fill,fillOpacity,stroke,strokeOpacity,width:line,dash,round,clip} of box.paths){
      const item=path(d,{transform:`matrix(${matrix.map(n).join(' ')})`,fill:paint(fill),'fill-opacity':n(fillOpacity),
        stroke:paint(stroke),'stroke-opacity':n(strokeOpacity),'stroke-width':n(line),'stroke-dasharray':dash.length?dash.map(n).join(' '):'none',
        'stroke-linecap':round?'round':'butt'});
      if(!clip){parts.push(item);continue;}
      const id='clip'+ ++mask;
      defs.push(`<clipPath id="${id}">${ellipse(clip.x,clip.y,clip.w,clip.h,'black')}</clipPath>`);
      parts.push(`<g clip-path="url(#${id})">${item}</g>`);
    }
    for(const photo of box.photos??[])
      parts.push(`<image${attrs({x:n(photo.x),y:n(photo.y),width:n(photo.w),height:n(photo.h),
        href:'data:image/png;base64,'+photo.base64})}/>`);
    for(const line of box.lines){
      const w=line.right-line.left;
      if(w<=0)continue;
      const color=paint(line.color);
      const family=line.font?.match(/\d+(?:\.\d+)?px\s+(.+)$/)?.[1]??'sans-serif';
      const text=`<text${attrs({x:n(line.left),y:n(line.baseline),fill:color,'font-family':family,'font-size':n(line.size),
        'font-style':line.italic?'italic':'normal','font-weight':line.bold?'700':'400',textLength:n(w),lengthAdjust:'spacingAndGlyphs','xml:space':'preserve'})}>${
        escape(line.segments.map(s=>s.text).join(''))}</text>`;
      const content=(line.background?ellipse(line.left,line.top,w,line.height,line.background):'')+
        text+(line.underline?ellipse(line.left,line.baseline+2,w,1,color):'')+
        (line.strike?ellipse(line.left,line.baseline-line.size*.3,w,1,color):'');
      parts.push(line.turn?`<g transform="translate(${n(line.turn.x)} ${n(line.turn.y)}) rotate(${n(line.turn.angle*180/Math.PI)})">${content}</g>`:content);
    }
  }
  const svg=`<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"${attrs({width:n(width),height:n(height),viewBox:`${n(x)} ${n(y)} ${n(width)} ${n(height)}`})}>${
    defs.length?`<defs>${defs.join('')}</defs>`:''}${ellipse(x,y,width,height,'white')}${parts.join('')}</svg>\n`;
  return {content:new Blob([svg],{type:'image/svg+xml'})};
}
