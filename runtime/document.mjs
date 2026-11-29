import {isDeletedNode} from './node-state.mjs';
// 需求文档保存编排，页面、详细说明和已有 Markdown 正文保持各自唯一来源。
const docCopy = value => JSON.parse(JSON.stringify(value));
const docId = prefix => `${prefix}-${globalThis.crypto.randomUUID()}`;
export function walkDocument(blocks, visit) {
  if (!Array.isArray(blocks)) return;
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    visit(block);
    if (block.type === 'columns' && Array.isArray(block.columns)) for (const column of block.columns) walkDocument(column?.blocks, visit);
    if (block.type === 'table' && Array.isArray(block.rows)) for (const row of block.rows) if (Array.isArray(row?.cells)) for (const cell of row.cells) walkDocument(cell?.blocks, visit);
  }
}
export function defaultDocument(model) {
  const blocks = [];
  for (const module of model.modules) {
    const nodes = model.nodes.filter(n => n.module === module.id && !isDeletedNode(model,n) && n.overview !== false && n.canvas !== false && n.presentation !== 'branch');
    if (!nodes.length) continue;
    if (model.modules.length > 1) blocks.push({id:`doc-heading:${module.id}`,type:'text',format:'heading1',text:module.title});
    for (const node of nodes) {
      blocks.push({id:`doc-title:${node.id}`,type:'text',format:'heading2',text:node.title});
      if (node.kind !== 'note') blocks.push({id:`doc-page:${node.id}`,type:'prototype',node:node.id});
      blocks.push({id:`doc-detail:${node.id}`,type:'description',node:node.id});
    }
  }
  return {version:1,blocks};
}
export function documentSourceBlocks(model) {
  const blocks=[];walkDocument(model.document?.blocks,block=>{if(block.type==='source')blocks.push(block);});return blocks;
}
export const documentSourceKey = block => JSON.stringify([block.path,block.section||'',!!block.omitHeading]);
// 按完整标题定位，包含子章节；代码块中的 # 不参与分节。
export function documentSourceRange(text,section,omitHeading=false) {
  const lines=text.split('\n'),headings=[];let fence;
  for(let i=0;i<lines.length;i++){
    const marker=lines[i].match(/^\s{0,3}(`{3,}|~{3,})/);
    if(marker){if(!fence)fence=marker[1][0];else if(fence===marker[1][0])fence=null;continue;}
    const heading=!fence&&lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if(heading)headings.push({line:i,level:heading[1].length,title:heading[2]});
  }
  if(!section)return {start:0,end:text.length,text,headings,firstLine:0};
  const matches=headings.filter(h=>h.title===section);
  if(matches.length!==1)throw new Error(matches.length?'需求正文标题重复：'+section:'需求正文标题不存在：'+section);
  const start=matches[0],end=headings.find(h=>h.line>start.line&&h.level<=start.level)?.line??lines.length;
  const first=start.line+(omitHeading?1:0),raw=lines.slice(first,end).join('\n'),selected=raw.trim();
  const offset=lines.slice(0,first).reduce((length,line)=>length+line.length+1,0)+raw.length-raw.trimStart().length;
  const firstLine=first+raw.slice(0,raw.length-raw.trimStart().length).split('\n').length-1;
  return {start:offset,end:offset+selected.length,text:selected,headings,firstLine};
}
export const extractDocumentSource=(text,section,omitHeading=false)=>documentSourceRange(text,section,omitHeading).text;

// 只标记用户选中的文字，保留同一段落内的粗体、斜体和其他内容。
function documentTextNodes(root){
  const nodes=[];const visit=node=>{if(node.nodeType===3)nodes.push(node);else for(const child of node.childNodes||[])visit(child);};visit(root);return nodes;
}
function documentImportantAncestor(node,editor){
  for(let parent=node.parentNode;parent&&parent!==editor;parent=parent.parentNode)if(parent.getAttribute?.('data-yuanxing-important')==='true')return parent;
  return null;
}
export function documentImportantSelection(editor,range){
  if(!range||range.collapsed||!editor.contains(range.startContainer)||!editor.contains(range.endContainer))return {parts:[],marked:false};
  const parts=[];
  for(const node of documentTextNodes(editor)){
    if(!range.intersectsNode(node))continue;
    const start=node===range.startContainer?range.startOffset:0,end=node===range.endContainer?range.endOffset:node.data.length;
    if(start<end)parts.push({node,start,end});
  }
  return {parts,marked:parts.length>0&&parts.every(({node})=>!!documentImportantAncestor(node,editor))};
}
export function toggleDocumentImportant(editor,range){
  const {parts,marked}=documentImportantSelection(editor,range);if(!parts.length)return null;
  const doc=editor.ownerDocument,all=documentTextNodes(editor),markedNodes=new Set(all.filter(node=>documentImportantAncestor(node,editor))),markers=[];
  const visit=node=>{if(node.nodeType===1&&node.getAttribute?.('data-yuanxing-important')==='true')markers.push(node);for(const child of node.childNodes||[])visit(child);};visit(editor);
  for(const marker of markers.reverse()){while(marker.firstChild)marker.parentNode.insertBefore(marker.firstChild,marker);marker.remove();}
  const makeMarker=()=>{const marker=doc.createElement('span');marker.className='yx-important';marker.setAttribute('data-yuanxing-important','true');return marker;};
  for(const node of markedNodes){const marker=makeMarker();node.parentNode.insertBefore(marker,node);marker.append(node);}
  for(const part of [...parts].reverse()){
    let target=part.node;if(part.end<target.data.length)target.splitText(part.end);if(part.start>0)target=target.splitText(part.start);part.target=target;
    const existing=documentImportantAncestor(target,editor);
    if(marked&&existing){
      if(target.nextSibling){const after=makeMarker();while(target.nextSibling)after.append(target.nextSibling);existing.parentNode.insertBefore(after,existing.nextSibling);}
      existing.parentNode.insertBefore(target,existing.nextSibling);if(!existing.firstChild)existing.remove();
    }else if(!marked&&!existing){const marker=makeMarker();target.parentNode.insertBefore(marker,target);marker.append(target);}
  }
  const selected=doc.createRange();selected.setStart(parts[0].target,0);const last=parts.at(-1).target;selected.setEnd(last,last.data.length);return selected;
}
const IMPORTANT_OPEN='<span style="color:#d92d20">';
const IMPORTANT_CLOSE='</span>';
const IMPORTANT_PROTECTED=/<span style="color:#d92d20">[\s\S]*?<\/span>|!\[[^\]\n]*\]\([^)\n]+\)/g;
function countSubstring(text,token){
  let count=0,index=0;
  while((index=text.indexOf(token,index))>=0){count++;index+=token.length;}
  return count;
}
function replaceUnprotectedPhrase(field,target,replacement,checkInline){
  if(!target||!field.includes(target))return field;
  if(checkInline&&(countSubstring(target,'`')%2!==0||countSubstring(target,'**')%2!==0))return field;
  let out='',last=0;
  const replaceSegment=(segment,baseOffset)=>{
    let part='',pos=0;
    while(pos<segment.length){
      const idx=segment.indexOf(target,pos);
      if(idx<0){part+=segment.slice(pos);break;}
      if(!checkInline||countSubstring(field.slice(0,baseOffset+idx),'`')%2===0){
        part+=segment.slice(pos,idx)+replacement;
        pos=idx+target.length;
      }else{
        part+=segment.slice(pos,idx+1);
        pos=idx+1;
      }
    }
    return part;
  };
  for(const match of field.matchAll(IMPORTANT_PROTECTED)){
    out+=replaceSegment(field.slice(last,match.index),last)+match[0];
    last=match.index+match[0].length;
  }
  return out+replaceSegment(field.slice(last),last);
}
export function stripImportantMarkdown(text){
  let out=String(text??'')
    .replace(/`((?:<span style="color:#d92d20">|<\/span>)+)`/g,'$1')
    .replace(/<span style="color:#d92d20">([\s\S]*?)<\/span>/g,'$1');
  while(/(\*\*[^*\n]+)\*\*\*\*([^*\n]+\*\*)/.test(out))out=out.replace(/(\*\*[^*\n]+)\*\*\*\*([^*\n]+\*\*)/g,'$1$2');
  return out;
}
export function applySourceImportant(text,important){
  const source=String(text??'');
  if(!Array.isArray(important)||!important.length)return source;
  const lines=source.split('\n'),rows=[],slots=[];
  let fence=null;
  for(const line of lines){
    const cr=line.endsWith('\r')?'\r':'',raw=cr?line.slice(0,-1):line;
    const marker=raw.match(/^\s{0,3}(`{3,}|~{3,})/);
    if(marker){if(!fence)fence=marker[1][0];else if(fence===marker[1][0])fence=null;rows.push({type:'raw',raw,cr});continue;}
    if(fence||/^#{1,6}\s+/.test(raw)){rows.push({type:'raw',raw,cr});continue;}
    if(/^\s*\|.*\|\s*$/.test(raw)){
      if(/^\s*\|[\s:|\-]+\|\s*$/.test(raw)){rows.push({type:'raw',raw,cr});continue;}
      const parts=raw.split('|'),cells=[];
      for(let col=1;col<parts.length-1;col++){
        const match=parts[col].match(/^(\s*)(.*?)(\s*)$/);
        const slot={prefix:match[1],field:match[2],suffix:match[3],matched:false};
        cells.push(slot);if(slot.field)slots.push(slot);
      }
      rows.push({type:'table',parts,cells,cr});continue;
    }
    const match=raw.match(/^(\s*(?:(?:[-*]|\d+\.)\s+)?)(.*?)(\s*)$/);
    if(!match[2]){rows.push({type:'raw',raw,cr});continue;}
    const slot={prefix:match[1],field:match[2],suffix:match[3],matched:false};
    slots.push(slot);rows.push({type:'line',slot,cr});
  }
  const entries=important.filter(item=>typeof item==='string'&&item.trim());
  const markedEntries=entries.filter(item=>item.includes(IMPORTANT_OPEN));
  const plainEntries=[...new Set(entries.filter(item=>!item.includes(IMPORTANT_OPEN)))].sort((a,b)=>b.length-a.length);
  for(const entry of markedEntries){
    const clean=stripImportantMarkdown(entry);
    if(!clean)continue;
    const exact=slots.find(slot=>!slot.matched&&stripImportantMarkdown(slot.field)===clean);
    if(exact){exact.field=entry;exact.matched=true;continue;}
    for(const slot of slots){
      if(slot.matched)continue;
      const updated=replaceUnprotectedPhrase(slot.field,clean,entry,false);
      if(updated!==slot.field){slot.field=updated;slot.matched=true;}
    }
  }
  for(const phrase of plainEntries){
    for(const slot of slots)slot.field=replaceUnprotectedPhrase(slot.field,phrase,`${IMPORTANT_OPEN}${phrase}${IMPORTANT_CLOSE}`,true);
  }
  return rows.map(row=>{
    if(row.type==='raw')return row.raw+row.cr;
    if(row.type==='line')return row.slot.prefix+row.slot.field+row.slot.suffix+row.cr;
    const nextParts=[...row.parts];
    row.cells.forEach((cell,index)=>{nextParts[index+1]=cell.prefix+cell.field+cell.suffix;});
    return nextParts.join('|')+row.cr;
  }).join('\n');
}
export function collectSourceImportant(body,read=el=>el.textContent){
  if(!body?.querySelectorAll)return [];
  const items=[];
  for(const editor of body.querySelectorAll('[data-source-line]')){
    if(editor.dataset?.docImageFrame||(editor.matches?editor.matches('h1,h2,h3,h4,h5,h6'):/^H[1-6]$/.test(editor.tagName||'')))continue;
    const marked=String(read(editor)??''),clean=stripImportantMarkdown(marked);
    items.push({marked,clean});
  }
  const result=[];
  for(const item of items){
    if(item.marked===item.clean)continue;
    const spans=[...new Set([...item.marked.matchAll(/<span style="color:#d92d20">(.+?)<\/span>/g)].map(m=>m[1]).filter(Boolean))];
    const canShorten=spans.length>0&&applySourceImportant(item.clean,spans)===item.marked&&items.every(other=>{
      if(other===item)return true;
      if(other.clean===other.marked)return applySourceImportant(other.clean,spans)===other.clean;
      return applySourceImportant(other.clean,spans)===other.marked||!spans.some(span=>other.clean.includes(span));
    });
    if(canShorten)result.push(...spans);
    else result.push(item.marked);
  }
  return [...new Set(result)];
}
// 直接编辑只替换实际文字所在行或单元格，保留其余 Markdown、章节及原有空白。
export function patchDocumentSource(text,block,{line,column,before,value,removeLine=false}) {
  const range=documentSourceRange(text,block.section,block.omitHeading),lines=range.text.split('\n');
  if(!Number.isInteger(line)||line<0||line>=lines.length||typeof before!=='string'||typeof value!=='string'||/[\r\n]/.test(value)||value.length>65536)throw new Error('文字修改位置或内容不正确');
  value=stripImportantMarkdown(value);
  const raw=lines[line],parts=column===undefined?null:raw.split('|');let field,prefix,suffix;
  if(parts){if(!Number.isInteger(column)||column<0||column>=parts.length-2||value.includes('|'))throw new Error('表格文字修改不正确');field=parts[column+1];}
  else field=raw;
  const match=parts?field.match(/^(\s*)(.*?)(\s*)$/):field.match(/^(#{1,6}\s+)(.+?)(\s*#*\s*)$/)||field.match(/^(\s*(?:(?:[-*]|\d+\.)\s+)?)(.*?)(\s*)$/);
  [,prefix,field,suffix]=match;
  if(stripImportantMarkdown(field).replace(/\u00a0/g,' ').trim()!==stripImportantMarkdown(before).replace(/\u00a0/g,' ').trim()){const error=new Error('这段文字已在别处修改，当前输入已保留，请让 AI 合并。');error.status=409;throw error;}
  const globalLine=range.firstLine+line,heading=range.headings.find(item=>item.line===globalLine);
  if(removeLine){
    if(value!==''||parts||heading||/^\s*\|.*\|\s*$/.test(raw))throw new Error('只能删除清空的正文段落或列表项');
    const originalLines=text.split('\n');
    originalLines.splice(globalLine,1);
    return {text:originalLines.join('\n'),rename:null,removedLine:globalLine};
  }
  if(parts){parts[column+1]=prefix+value+suffix;lines[line]=parts.join('|');}else lines[line]=prefix+value+suffix;
  if(heading&&!value.trim())throw new Error('章节标题不能为空');
  return {text:text.slice(0,range.start)+lines.join('\n')+text.slice(range.end),rename:heading&&heading.title!==value?{before:heading.title,after:value}:null};
}
export function ensureDocument(model) { return model.document ||= defaultDocument(model); }
export function findDocumentBlock(model, id) {
  let found;
  walkDocument(model.document?.blocks, block => { if (block.id === id) found = block; });
  return found;
}
export function documentContainer(model, id = '@document') {
  if (id === '@document') return ensureDocument(model);
  let found;
  walkDocument(model.document?.blocks, block => {
    if (block.type === 'columns') found ||= block.columns.find(column => column.id === id);
    if (block.type === 'table') for (const row of block.rows) found ||= row.cells.find(cell => cell.id === id);
  });
  return found;
}
function docLocate(model, id) {
  let found;
  const scan = owner => {
    const index = owner.blocks.findIndex(block => block.id === id);
    if (index >= 0) found = {owner,index,block:owner.blocks[index]};
    for (const block of owner.blocks) {
      if (block.type === 'columns') block.columns.forEach(scan);
      if (block.type === 'table') block.rows.forEach(row => row.cells.forEach(scan));
    }
  };
  scan(ensureDocument(model));
  return found;
}
export function moveDocumentBlock(model, id, containerId, beforeId) {
  const source = docLocate(model,id), target = documentContainer(model,containerId);
  if (!source || !target || beforeId === id) return false;
  const descendants = new Set();
  walkDocument([source.block], block => {
    if (block.type === 'columns') block.columns.forEach(column => descendants.add(column.id));
    if (block.type === 'table') block.rows.forEach(row => row.cells.forEach(cell => descendants.add(cell.id)));
  });
  if (descendants.has(containerId)) return false;
  if (beforeId && !target.blocks.some(block => block.id === beforeId)) return false;
  source.owner.blocks.splice(source.index,1);
  const index = beforeId ? target.blocks.findIndex(block => block.id === beforeId) : target.blocks.length;
  target.blocks.splice(index,0,source.block);
  return true;
}
export function removeDocumentBlock(model,id) {
  const found = docLocate(model,id);
  if (found) found.owner.blocks.splice(found.index,1);
}
export function newDocumentBlock(type, node) {
  const text = () => ({id:docId('text'),type:'text',text:''});
  if (type === 'columns') return {id:docId('columns'),type,columns:[{id:docId('column'),width:50,blocks:[text()]},{id:docId('column'),width:50,blocks:[text()]}]};
  if (type === 'table') return {id:docId('table'),type,widths:[50,50],rows:Array.from({length:2},() => ({id:docId('row'),cells:Array.from({length:2},() => ({id:docId('cell'),blocks:[text()]}))}))};
  if (type === 'prototype') return {id:docId('prototype'),type:'prototype',...(node ? {node} : {})};
  return {id:docId('text'),type:'text',text:'',...(type === 'heading' ? {format:'heading1'} : {})};
}
export function pruneDocument(model) {
  if (!model.document) return;
  const nodes = new Set(model.nodes.map(n => n.id)), edges = new Set(model.edges.map(e => e.id));
  const prune = owner => {
    owner.blocks = owner.blocks.filter(block => (!block.nodes?.length||block.nodes.some(id=>nodes.has(id)))&&(!['prototype','description'].includes(block.type) || (block.rule ? typeof model.rules?.[block.rule]==='string' : block.edge ? edges.has(block.edge) : nodes.has(block.node))));
    for (const block of owner.blocks) {
      if(block.nodes)block.nodes=block.nodes.filter(id=>nodes.has(id));
      if(block.imageFrames)for(const [path,frame] of Object.entries(block.imageFrames))if(!nodes.has(frame?.node))delete block.imageFrames[path];
      if (block.type === 'columns') block.columns.forEach(prune);
      if (block.type === 'table') block.rows.forEach(row => row.cells.forEach(prune));
    }
  };
  prune(model.document);
}
export function documentAssetPaths(model) {
  const paths = [];
  walkDocument(model.document?.blocks, block => {
    if (block.type === 'image') paths.push(block.path);
    if (block.type === 'text') for (const match of String(block.text || '').matchAll(/`[^`]*`|!\[[^\]\n]*\]\(([^)\n]+)\)/g)) if (match[1]) paths.push(match[1]);
  });
  return paths;
}
export function validateDocument(model) {
  if (model.document === undefined) return [];
  const errors = [], ids = new Set(), nodes = new Map(model.nodes.map(n => [n.id,n])), edges = new Set(model.edges.map(e => e.id));
  const claim = item => { if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)) errors.push('文档内容标识重复或为空'); else ids.add(item.id); };
  const children = (owner,depth=0) => {
    if (depth > 12 || !Array.isArray(owner?.blocks)) { errors.push('文档内容或嵌套层级不正确'); return; }
    for (const block of owner.blocks) {
      claim(block); if (!block) continue;
      if (block.type === 'text') {
        if (typeof block.text !== 'string' || block.format !== undefined && !['paragraph','heading1','heading2','heading3','quote'].includes(block.format)) errors.push('文档正文格式不正确');
      } else if (block.type === 'prototype' || block.type === 'description') {
        if (block.type === 'prototype' ? !nodes.has(block.node) || nodes.get(block.node).kind === 'note' : block.rule ? typeof model.rules?.[block.rule]!=='string' : block.edge ? !edges.has(block.edge) : !nodes.has(block.node)) errors.push('文档引用的页面或操作不存在');
        if (block.selector !== undefined && (typeof block.selector !== 'string' || !block.selector.trim() || block.selector.length > 1000)) errors.push('文档组件选择器不正确');
        if (block.height !== undefined && (!Number.isFinite(block.height) || block.height < 120 || block.height > 20000)) errors.push('文档原型高度不正确');
        if (block.frameScale !== undefined && (!Number.isFinite(block.frameScale) || block.frameScale < .2 || block.frameScale > 2)) errors.push('文档原型外框比例不正确');
      } else if (block.type === 'source') {
        if(typeof block.path!=='string'||! /^(?!\/|\w+:)[^\\\u0000-\u001f]+\.md$/i.test(block.path)||block.path.split('/').some(v=>!v||v==='.'||v==='..'))errors.push('需求正文路径不正确');
        if(block.section!==undefined&&(typeof block.section!=='string'||!block.section.trim()))errors.push('需求正文标题不正确');
        if(block.omitHeading!==undefined&&typeof block.omitHeading!=='boolean')errors.push('需求正文标题设置不正确');
        if(block.important!==undefined&&(!Array.isArray(block.important)||block.important.some(item=>typeof item!=='string'||!item.trim()||/[\r\n]/.test(item)||item.length>65536)))errors.push('需求正文重点说明配置不正确');
        if(block.imageFrames!==undefined){
          if(!block.imageFrames||typeof block.imageFrames!=='object'||Array.isArray(block.imageFrames))errors.push('需求正文图片画布配置不正确');
          else for(const [path,frame] of Object.entries(block.imageFrames)){
            if(!/^(?!\/|\w+:)[^?#\\\u0000-\u001f]+\.(png|jpe?g|webp)$/i.test(path)||!frame||typeof frame!=='object'||!nodes.has(frame.node)||nodes.get(frame.node).kind==='note')errors.push('需求正文图片画布引用不正确');
            if(frame?.frameScale!==undefined&&(!Number.isFinite(frame.frameScale)||frame.frameScale<.2||frame.frameScale>2))errors.push('需求正文图片画布外框比例不正确');
          }
        }
      } else if (block.type === 'image') {
        if (typeof block.path !== 'string' || !/^assets\/[^?#\\\u0000-\u001f]+\.(png|jpe?g|webp)$/i.test(block.path) || block.path.split('/').some(v => !v || v === '.' || v === '..')) errors.push('文档图片路径不正确');
      } else if (block.type === 'columns') {
        if (!Array.isArray(block.columns) || block.columns.length < 2 || block.columns.length > 4) errors.push('文档分栏格式不正确');
        else for (const column of block.columns) { claim(column); if (!column) continue; if (column.width !== undefined && (!Number.isFinite(column.width) || column.width < 5 || column.width > 95)) errors.push('文档列宽不正确'); children(column,depth+1); }
      } else if (block.type === 'table') {
        if (!Array.isArray(block.rows) || !block.rows.length || !Array.isArray(block.rows[0]?.cells) || !block.rows[0].cells.length) { errors.push('文档表格格式不正确'); continue; }
        const count = block.rows[0].cells.length;
        if (block.widths !== undefined && (!Array.isArray(block.widths) || block.widths.length !== count || block.widths.some(v => !Number.isFinite(v) || v <= 0))) errors.push('文档表格列宽不正确');
        for (const row of block.rows) { claim(row); if (!Array.isArray(row?.cells) || row.cells.length !== count) { errors.push('文档表格列数不一致'); continue; } for (const cell of row.cells) { claim(cell); children(cell,depth+1); } }
      } else errors.push('文档内容类型不正确');
      if(block.nodes!==undefined&&(!Array.isArray(block.nodes)||block.nodes.some(id=>!nodes.has(id))))errors.push('需求正文关联页面不存在');
    }
  };
  if (model.document?.version !== 1) return ['文档数据版本不正确'];
  if (model.document.title !== undefined && typeof model.document.title !== 'string') errors.push('文档标题不正确');
  children(model.document);
  return errors;
}

// 从已渲染正文建立目录，包含引用 PRD 中的标题；原型 iframe 的内部标题不参与。
export function createDocumentOutline({root,paper,nav,toolbar}) {
  let entries=[],current=null,pending=null,disposed=false;
  const offset=()=> (toolbar?.offsetHeight||0)+20;
  function mark(entry) {
    if(current===entry)return;current=entry;
    for(const item of entries){if(item===entry)item.control.setAttribute('aria-current','location');else item.control.removeAttribute('aria-current');}
    if(entry&&nav.clientHeight){const rect=entry.control.getBoundingClientRect(),bounds=nav.getBoundingClientRect();if(rect.top<bounds.top)nav.scrollTop+=rect.top-bounds.top;else if(rect.bottom>bounds.bottom)nav.scrollTop+=rect.bottom-bounds.bottom;}
  }
  function track() {
    if(disposed||!entries.length)return;
    const line=root.getBoundingClientRect().top+offset()+4;
    let selected=entries[0],nearest=-Infinity;
    for(const entry of entries){const top=entry.target.getBoundingClientRect().top;if(top<=line&&top>=nearest){selected=entry;nearest=top;}}
    if(root.scrollTop>0&&root.scrollTop+root.clientHeight>=root.scrollHeight-2)selected=entries.at(-1);
    mark(selected);
  }
  const schedule=()=>{if(disposed||pending!==null)return;pending=requestAnimationFrame(()=>{pending=null;track();});};
  const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(schedule):null;
  root.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule);observer?.observe(paper);
  return {
    update(){
      if(disposed)return;
      const scroll=nav.scrollTop;
      const headings=[...paper.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(heading=>!heading.classList.contains('doc-title')&&heading.textContent.trim());
      // 自建标题与引用正文统一按实际 H1～H6 层级计算，避免两套起算值混用。
      const levels=headings.map(heading=>Number(heading.tagName.slice(1))),base=Math.min(...levels);
      nav.replaceChildren();current=null;
      entries=headings.map((target,index)=>{
        const control=document.createElement('button');control.type='button';control.className='doc-outline-link';control.textContent=target.textContent.trim();control.title=control.textContent;control.style.paddingLeft=(12+Math.min(4,levels[index]-base)*14)+'px';
        target.id='yuanxing-document-heading-'+index;control.setAttribute('aria-controls',target.id);
        const entry={target,control};
        control.onclick=()=>{const top=target.getBoundingClientRect().top-root.getBoundingClientRect().top+root.scrollTop-offset();root.scrollTo({top:Math.max(0,top),behavior:'instant'});mark(entry);};
        nav.append(control);return entry;
      });
      if(!entries.length){const empty=document.createElement('p');empty.className='doc-outline-empty';empty.textContent='暂无章节标题';nav.append(empty);}
      track();nav.scrollTop=scroll;
    },
    capture(){
      track();const title=current?.target.textContent.trim(),same=entries.filter(entry=>entry.target.textContent.trim()===title);
      return {heading:title,occurrence:same.indexOf(current),offset:current?current.target.getBoundingClientRect().top-root.getBoundingClientRect().top:0,scrollTop:root.scrollTop,outlineScroll:nav.scrollTop};
    },
    restore(position){
      if(!position||disposed)return;
      const title=text=>String(text||'').replace(/^\d+(?:\.\d+)*\s+/,''),exact=entries.filter(entry=>entry.target.textContent.trim()===position.heading),matches=exact.length?exact:entries.filter(entry=>title(entry.target.textContent.trim())===title(position.heading)),entry=matches[Math.max(0,position.occurrence||0)]||matches[0];
      const top=entry&&Number.isFinite(position.offset)?entry.target.getBoundingClientRect().top-root.getBoundingClientRect().top+root.scrollTop-position.offset:position.scrollTop;
      if(Number.isFinite(top))root.scrollTo({top:Math.max(0,top),behavior:'instant'});
      track();if(Number.isFinite(position.outlineScroll))nav.scrollTop=Math.max(0,position.outlineScroll);
    },
    refresh(){current=null;schedule();},
    dispose(){disposed=true;observer?.disconnect();if(pending!==null)cancelAnimationFrame(pending);root.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);}
  };
}

export function exportDocumentMarkdown(model,bundle={},explain=()=>''){
  const doc=model?.document||defaultDocument(model);
  const headingPrefix={heading1:'## ',heading2:'### ',heading3:'#### '};
  const restoreSourceImages=(text,key)=>{
    const paths=bundle?.documentImagePaths?.[key]||{};
    if(!Object.keys(paths).length)return text;
    return text.replace(/`[^`]*`|!\[([^\]\n]*)\]\(([^)\n]+)\)/g,(all,alt,url)=>url&&paths[url]?`![${alt}](${paths[url]})`:all);
  };
  const renderBlocks=blocks=>{
    const out=[];
    for(const block of blocks||[]){
      if(!block||typeof block!=='object')continue;
      if(block.type==='text'){
        const text=stripImportantMarkdown(block.text||'').trim();if(!text)continue;
        if(block.format==='quote')out.push(text.split('\n').map(line=>'> '+line).join('\n'));
        else out.push((headingPrefix[block.format]||'')+text);
      }else if(block.type==='source'){
        const key=documentSourceKey(block),raw=restoreSourceImages(bundle?.documentSources?.[key]||'',key);
        const text=stripImportantMarkdown(raw).trim();if(text)out.push(text);
      }else if(block.type==='description'){
        let raw='';
        if(block.rule)raw=model?.rules?.[block.rule]||'';
        else{const target=block.edge?model?.edges?.find(e=>e.id===block.edge):model?.nodes?.find(n=>n.id===block.node);if(target)raw=explain(target)||'';}
        const text=stripImportantMarkdown(raw).trim();if(text)out.push(text);
      }else if(block.type==='image'){
        if(block.path)out.push(`![${block.alt||''}](${block.path})`);
      }else if(block.type==='columns'){
        for(const column of block.columns||[])out.push(...renderBlocks(column?.blocks));
      }else if(block.type==='table'){
        const rows=(block.rows||[]).map(row=>(row.cells||[]).map(cell=>renderBlocks(cell?.blocks).join(' ').replace(/\r?\n+/g,'<br>').replace(/\|/g,'\\|').trim()));
        if(!rows.length)continue;
        out.push([`| ${rows[0].join(' | ')} |`,`| ${rows[0].map(()=>'---').join(' | ')} |`,...rows.slice(1).map(r=>`| ${r.join(' | ')} |`)].join('\n'));
      }
    }
    return out;
  };
  const parts=renderBlocks(doc?.blocks);
  const title=String(doc?.title||model?.title||'需求文档').trim();
  if(title&&(!parts.length||!/^#\s+/.test(parts[0])))parts.unshift('# '+title);
  return parts.length?parts.join('\n\n')+'\n':'';
}

export function createDocumentView(host) {
  const root=host.root,cache=new Map(),bindings=new Set(),drafts=new Map();
  let active=false,signature='',outline,sourceTimer,sourceFlight,sourceStructureChanged=false,readingPosition=null,restoreFrame=null;
  let usedPreviews=new Set();
  let importantTool,importantRange,importantEditor;
  let outlineOpen=typeof matchMedia!=='function'||!matchMedia('(max-width:700px)').matches;
  const el=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
  const fieldChanged=callback=>host.changeText(model=>{ensureDocument(model);callback(model);});
  const titleOf=block=>host.model().nodes.find(node=>node.id===block.node)?.title||'原型页面';
  const reportSourceError=error=>host.notice(error.message,[['重试',()=>flushSources().catch(reportSourceError)]],'save');
  const emptyText=editor=>!(editor.textContent||'').replace(/[\s\u200b\ufeff]/g,'')&&!editor.querySelector('img,video,audio,iframe,svg,canvas,hr,[contenteditable="false"]');
  const removeKey=event=>['Backspace','Delete'].includes(event.key)&&!event.isComposing&&event.keyCode!==229&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey;
  function flushSources(){
    clearTimeout(sourceTimer);if(sourceFlight)return sourceFlight;
    sourceFlight=(async()=>{
      while(drafts.size){
        const [binding,value]=drafts.entries().next().value;
        if(value===binding.before){drafts.delete(binding);continue;}
        const removeLine=value===null;
        if(removeLine){await Promise.resolve();binding.editor.contentEditable='false';}
        let result;
        try{result=await host.saveSource({id:binding.id,key:binding.key,version:binding.version,line:binding.line,column:binding.column,before:binding.before,value:value??'',removeLine});}
        catch(error){if(removeLine)binding.editor.contentEditable='true';throw error;}
        for(const item of new Set([...bindings,...drafts.keys()])){
          if(item.version!==result.beforeVersions[item.key])continue;
          const shift=result.sourceLineShifts?.[item.key];
          if(shift&&item.line===shift.removed)continue;
          if(shift)item.line-=shift.offset+Number(item.line>shift.removed);
          item.key=result.keyChanges[item.key]||item.key;item.version=result.documentSourceVersions[item.key];
        }
        if(removeLine){bindings.delete(binding);sourceStructureChanged=true;}
        else binding.before=value;
        if(drafts.get(binding)===value)drafts.delete(binding);
      }
    })().finally(()=>{
      sourceFlight=null;
      if(drafts.size)return;
      if(!active)clearView();else if(sourceStructureChanged)render();
      sourceStructureChanged=false;
    });return sourceFlight;
  }
  function hideImportantTool(){if(importantTool)importantTool.hidden=true;importantRange=null;importantEditor=null;}
  function updateImportantTool(){
    if(!active||!importantTool)return;
    const selection=document.getSelection();if(!selection?.rangeCount||selection.isCollapsed){if(document.activeElement!==importantTool)hideImportantTool();return;}
    const range=selection.getRangeAt(0),start=range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
    const editor=start?.closest?.('[contenteditable="true"]');
    if(!editor||!root.contains(editor)||editor.matches('h1,h2,h3,h4,h5,h6')||!editor.contains(range.endContainer)){hideImportantTool();return;}
    const selected=documentImportantSelection(editor,range);if(!selected.parts.length){hideImportantTool();return;}
    importantRange=range.cloneRange();importantEditor=editor;importantTool.textContent=selected.marked?'取消重点':'重点说明';importantTool.setAttribute('aria-pressed',String(selected.marked));
    const rect=range.getBoundingClientRect();importantTool.hidden=false;
    const width=importantTool.offsetWidth||76;importantTool.style.left=Math.max(8,Math.min(window.innerWidth-width-8,rect.left+(rect.width-width)/2))+'px';importantTool.style.top=Math.max(8,rect.top-40)+'px';
  }
  function startImportantTool(){
    if(host.readonly||!document.body||!document.addEventListener)return;
    importantTool=el('button','doc-important-tool');importantTool.type='button';importantTool.hidden=true;importantTool.setAttribute('aria-label','切换重点说明');
    importantTool.onpointerdown=event=>event.preventDefault();
    importantTool.onclick=()=>{
      if(!importantEditor?.isConnected||!importantRange)return;
      const editor=importantEditor,selection=document.getSelection(),next=toggleDocumentImportant(editor,importantRange);if(!next)return;
      editor.focus({preventScroll:true});selection.removeAllRanges();selection.addRange(next);editor.oninput?.();updateImportantTool();
    };
    document.body.append(importantTool);document.addEventListener('selectionchange',updateImportantTool);root.addEventListener('scroll',hideImportantTool);window.addEventListener('resize',hideImportantTool);
  }
  function stopImportantTool(){
    if(!importantTool)return;document.removeEventListener('selectionchange',updateImportantTool);root.removeEventListener('scroll',hideImportantTool);window.removeEventListener('resize',hideImportantTool);importantTool.remove();importantTool=null;importantRange=null;importantEditor=null;
  }
  function pasteText(event,editor,inline=false){
    event.preventDefault();let value=event.clipboardData?.getData('text/plain')||'';if(inline)value=value.replace(/[\r\n]+/g,' ');
    const selection=getSelection(),range=selection.rangeCount?selection.getRangeAt(0):document.createRange();
    if(!selection.rangeCount){range.selectNodeContents(editor);range.collapse(false);}
    range.deleteContents();const text=document.createTextNode(value);range.insertNode(text);range.setStartAfter(text);range.collapse(true);selection.removeAllRanges();selection.addRange(range);editor.oninput();
  }
  function editable(editor,oninput,{inline=false}={}){
    if(host.readonly)return;
    editor.contentEditable='true';editor.setAttribute('role','textbox');editor.setAttribute('aria-label','直接编辑文字');editor.setAttribute('aria-multiline',String(!inline));
    editor.oninput=()=>{oninput();outline?.update();};editor.onpaste=event=>pasteText(event,editor,inline);
    if(inline){editor.onbeforeinput=event=>{if(['insertParagraph','insertLineBreak'].includes(event.inputType))event.preventDefault();};editor.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();editor.blur();}};}
  }
  function textEditor(value,onchange,format='paragraph'){
    const editor=el(format.startsWith('heading')?'h'+(Number(format.at(-1))+1):format==='quote'?'blockquote':'div','doc-text markdown');editor.innerHTML=host.markdown(value);
    if(format.startsWith('heading'))editor.dataset.docHeadingLevel=format.at(-1);
    editable(editor,()=>onchange(host.read(editor)));return editor;
  }
  function sourceBody(block){
    const body=el('div','doc-text markdown doc-source'),key=documentSourceKey(block),rawSource=host.bundle().documentSources?.[key]||'',rawLines=rawSource.split('\n');
    body.innerHTML=(host.sourceMarkdown||host.markdown)(applySourceImportant(rawSource,block.important));
    const occurrences=new Map();
    for(const image of body.querySelectorAll('img[data-asset-path]')){
      const alias=image.getAttribute('data-asset-path'),path=host.bundle().documentImagePaths?.[key]?.[alias]||alias,config=block.imageFrames?.[path],node=config&&host.model().nodes.find(node=>node.id===config.node),paragraph=image.parentElement;
      if(!node||paragraph?.tagName!=='P'||paragraph.children.length!==1||paragraph.textContent.trim())continue;
      const occurrence=occurrences.get(path)||0;occurrences.set(path,occurrence+1);
      const id=JSON.stringify([block.id,path,occurrence]);paragraph.dataset.docImageFrame='true';paragraph.contentEditable='false';
      paragraph.replaceChildren(prototypeViewport(id,node,config,value=>fieldChanged(model=>{const target=findDocumentBlock(model,block.id)?.imageFrames?.[path];if(target)target.frameScale=value;})));
    }
    const readClean=editor=>stripImportantMarkdown(host.read(editor));
    const syncImportant=()=>{
      const current=findDocumentBlock(host.model(),block.id)?.important||[],nextImportant=collectSourceImportant(body,host.read);
      if(JSON.stringify(current)===JSON.stringify(nextImportant))return;
      fieldChanged(model=>{
        const target=findDocumentBlock(model,block.id);
        if(!target)return;
        if(nextImportant.length)target.important=nextImportant;
        else delete target.important;
      });
    };
    if(!host.readonly&&host.saveSource)for(const editor of body.querySelectorAll('[data-source-line]')){
      if(editor.dataset.docImageFrame)continue;
      const line=Number(editor.dataset.sourceLine),column=editor.dataset.sourceColumn===undefined?undefined:Number(editor.dataset.sourceColumn);
      const rawLine=rawLines[line]||'',rawField=column===undefined?rawLine:rawLine.split('|')[column+1]||'';
      const hasLegacyImportant=rawField.includes(IMPORTANT_OPEN);
      const binding={id:block.id,key,version:host.bundle().documentSourceVersions?.[key],line,column,before:hasLegacyImportant?host.read(editor):readClean(editor),editor};bindings.add(binding);
      const canRemove=editor.matches('p,li');
      editable(editor,()=>{
        syncImportant();
        const value=canRemove&&emptyText(editor)?null:readClean(editor);
        if(value===binding.before){
          drafts.delete(binding);
          if(!drafts.size)clearTimeout(sourceTimer);
          return;
        }
        drafts.set(binding,value);clearTimeout(sourceTimer);
        if(value!==null)sourceTimer=setTimeout(()=>flushSources().catch(reportSourceError),550);
      },{inline:true});
      if(canRemove){
        const keydown=editor.onkeydown;
        editor.onkeydown=event=>{
          if(!removeKey(event)||!emptyText(editor)){keydown(event);return;}
          event.preventDefault();event.stopPropagation();
          syncImportant();
          drafts.set(binding,null);flushSources().catch(reportSourceError);
        };
      }
      editor.onblur=()=>{if(drafts.has(binding))flushSources().catch(reportSourceError);};
    }
    return body;
  }
  function prototypeViewport(id,node,block,resizeFrame){
    usedPreviews.add(id);
    const resource=host.bundle().resources?.[node?.id];
    const key=JSON.stringify([node?.id,node?.width,node?.height,block.selector,block.height,host.bundle().sourcesSignature,host.model().edges.filter(edge=>edge.from===node?.id)]);
    let cached=cache.get(id);
    if(!cached||cached.key!==key||cached.resource!==resource){cached?.dispose?.();const viewport=el('div','doc-prototype-viewport');cached={key,resource,viewport,...(node?host.mountPrototype(node,viewport,block,{resizeFrame:host.readonly?undefined:resizeFrame}):{})};cache.set(id,cached);}
    cached.updateBlock?.(block);cached.refresh?.();return cached.viewport;
  }
  function list(owner,containerId){const box=el('div','doc-block-list');box.dataset.docContainer=containerId;for(const block of owner.blocks)box.append(renderBlock(block));return box;}
  function rowGrid(owners,widths){const grid=el('div','doc-grid');grid.style.gridTemplateColumns=widths.map(width=>width+'fr').join(' ');for(const owner of owners){const cell=el('div','doc-cell');cell.append(list(owner,owner.id));grid.append(cell);}return grid;}
  function renderBlock(block){
    const article=el('section','doc-block doc-'+block.type);article.dataset.docBlock=block.id;
    if(block.type==='text'){
      const editor=textEditor(block.text,value=>fieldChanged(model=>{const target=findDocumentBlock(model,block.id);if(target)target.text=value;}),block.format);
      if(!host.readonly&&host.changeStructure)editor.onkeydown=event=>{
        if(!removeKey(event)||!emptyText(editor))return;
        const adjacent=[article.previousElementSibling?.dataset.docBlock,article.nextElementSibling?.dataset.docBlock].filter(Boolean);
        event.preventDefault();event.stopPropagation();
        host.changeStructure(model=>removeDocumentBlock(model,block.id));
        const blocks=[...root.querySelectorAll('[data-doc-block]')];
        for(const id of adjacent){const next=blocks.find(item=>item.dataset.docBlock===id)?.querySelector('[contenteditable="true"]');if(next){next.focus({preventScroll:true});break;}}
      };
      article.append(editor);
    }
    else if(block.type==='description'){
      if(block.rule)article.append(textEditor(host.model().rules[block.rule],value=>fieldChanged(model=>model.rules[block.rule]=value)));
      else{const target=block.edge?host.model().edges.find(edge=>edge.id===block.edge):host.model().nodes.find(node=>node.id===block.node);if(target)article.append(textEditor(host.explanation(target),value=>fieldChanged(model=>{const owner=block.edge?model.edges.find(edge=>edge.id===block.edge):model.nodes.find(node=>node.id===block.node);if(owner)host.writeExplanation(owner,value);})));}
    }else if(block.type==='source')article.append(sourceBody(block));
    else if(block.type==='image'){const image=el('img','doc-image');image.alt=block.alt||'';image.src=host.bundle().images?.[block.path]||'';article.append(image);}
    else if(block.type==='prototype'){
      const bar=el('div','doc-prototype-bar');bar.append(el('span','',block.title||titleOf(block)));article.append(bar);
      const node=host.model().nodes.find(node=>node.id===block.node&&!isDeletedNode(host.model(),node));
      article.append(prototypeViewport(block.id,node,block,value=>fieldChanged(model=>{const target=findDocumentBlock(model,block.id);if(target)target.frameScale=value;})));
    }else if(block.type==='columns')article.append(rowGrid(block.columns,block.columns.map(column=>column.width||100/block.columns.length)));
    else if(block.type==='table'){const table=el('div','doc-table-grid');table.setAttribute('role','table');for(const row of block.rows){const line=rowGrid(row.cells,block.widths||row.cells.map(()=>100/row.cells.length));line.setAttribute('role','row');table.append(line);}article.append(table);}
    return article;
  }
  function render(){
    if(!active||drafts.size||sourceFlight)return;
    const model=host.model(),doc=model.document||defaultDocument(model),next=JSON.stringify([doc,model.nodes.map(node=>[node.id,node.title,node.description,node.rule]),model.rules,model.edges,host.bundle().sourcesSignature,host.bundle().documentSourceVersions]);
    if(signature===next)return;signature=next;
    readingPosition=outline?.capture()||readingPosition;
    const scroll=root.scrollTop,outlineScroll=root.querySelector('.doc-outline-list')?.scrollTop||0;usedPreviews=new Set();
    hideImportantTool();outline?.dispose();bindings.clear();root.replaceChildren();
    const sidebar=el('aside','doc-outline'),nav=el('nav','doc-outline-list');sidebar.id='yuanxing-document-outline';sidebar.setAttribute('aria-label','需求文档目录');nav.setAttribute('aria-label','章节定位');sidebar.append(el('div','doc-outline-title','目录'),nav);sidebar.hidden=!outlineOpen;root.classList.toggle('doc-outline-collapsed',!outlineOpen);
    const main=el('div','doc-main'),paper=el('article','doc-paper'),heading=el('h1','doc-title',doc.title||model.title);
    editable(heading,()=>fieldChanged(model=>model.document.title=heading.textContent),{inline:true});
    paper.append(heading,list(doc,'@document'));main.append(paper);root.append(sidebar,main);root.scrollTop=scroll;
    for(const [id,entry] of cache)if(!usedPreviews.has(id)){entry.dispose?.();cache.delete(id);}
    outline=createDocumentOutline({root,paper,nav});outline.update();nav.scrollTop=outlineScroll;
    if(readingPosition){const position=readingPosition;if(restoreFrame!==null)cancelAnimationFrame(restoreFrame);restoreFrame=requestAnimationFrame(()=>{restoreFrame=null;if(active)outline?.restore(position);});}
  }
  function clearView(){outline?.dispose();outline=null;bindings.clear();for(const entry of cache.values())entry.dispose?.();cache.clear();root.replaceChildren();signature='';}
  return {render,flush:flushSources,hasPendingChanges:()=>!!drafts.size||!!sourceFlight,isOutlineOpen:()=>outlineOpen,
    capturePosition(){return active&&outline?{...outline.capture(),outlineOpen}:readingPosition;},
    restorePosition(position){if(!position||typeof position!=='object')return;readingPosition=position;if(typeof position.outlineOpen==='boolean')outlineOpen=position.outlineOpen;if(active)outline?.restore(position);},
    toggleOutline(){outlineOpen=!outlineOpen;root.classList.toggle('doc-outline-collapsed',!outlineOpen);const sidebar=root.querySelector('.doc-outline');if(sidebar)sidebar.hidden=!outlineOpen;outline?.refresh();},
    enter(){active=true;if(!importantTool)startImportantTool();if(drafts.size||sourceFlight){outline?.refresh();return;}signature='';render();},leave(){readingPosition=outline?{...outline.capture(),outlineOpen}:readingPosition;active=false;stopImportantTool();if(restoreFrame!==null)cancelAnimationFrame(restoreFrame);restoreFrame=null;clearTimeout(sourceTimer);if(drafts.size||sourceFlight){flushSources().catch(reportSourceError);return;}clearView();},
    isBusy(){return !!drafts.size||!!sourceFlight||root.contains(document.activeElement)&&document.activeElement?.matches('[contenteditable],input,select')||[...cache.values()].some(entry=>entry.isBusy?.());}
  };
}
