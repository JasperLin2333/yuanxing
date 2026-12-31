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
// 标题按名称，普通段落按内容指纹定位。外部插行不会让原型错移到别的规则。
export function documentAnchor(line){
  const raw=stripImportantMarkdown(line).trim();
  const title=raw.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)?.[1]||raw.match(/^\*\*([^*]+)\*\*$/)?.[1];
  if(title)return title;
  let hash=2166136261;
  for(let i=0;i<raw.length;i++)hash=Math.imul(hash^raw.charCodeAt(i),16777619);
  return '@p-'+(hash>>>0).toString(36);
}
// 只按当前引用范围检查，标题重名时不能仅凭出现顺序选中一个段落。
export function documentReferenceIssues(model,sources={},{checkImportant=true}={}){
  const byId=new Map(),issues=[],placements=new Map();
  walkDocument(model.document?.blocks,block=>{
    if(block.placement)placements.set(block.id,block.placement);
  });
  const located=new Set([...placements.values()].map(p=>p.source));
  for(const block of documentSourceBlocks(model)){
    const text=sources[documentSourceKey(block)];
    if(typeof text!=='string'){issues.push(block.id+' 缺少正文 '+block.path);continue;}
    if(checkImportant&&block.important?.length){
      const clean=stripImportantMarkdown(text);
      for(const phrase of block.important)if(!clean.includes(stripImportantMarkdown(phrase)))issues.push(block.id+' 重点文字已变化 '+stripImportantMarkdown(phrase).slice(0,40));
    }
    if(!located.has(block.id)&&!block.folded?.length)continue;
    const counts=new Map();
    let fence;
    for(const line of text.split('\n')){
      const marker=line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if(marker){if(!fence)fence=marker[1][0];else if(fence===marker[1][0])fence=null;continue;}
      if(fence||!line.trim())continue;
      const key=documentAnchor(line);
      counts.set(key,(counts.get(key)||0)+1);
    }
    byId.set(block.id,counts);
    for(const title of block.folded||[])if(counts.get(title)!==1)issues.push(block.id+' 折叠位置缺失或重复 '+title);
  }
  for(const [id,p] of placements)if(byId.get(p.source)?.get(p.after)!==1)issues.push(id+' 插图位置缺失或重复 '+p.source+' / '+p.after);
  return issues;
}
export function documentColumnWidths(widths,index,delta){
  const sum=widths.reduce((a,b)=>a+b,0),next=widths.map(v=>100*v/sum);
  // 旧项目还允许相对权重，归一化后过窄的非相邻列不能写成非法列宽。
  if(next.some(v=>v<5)){
    const free=100-5*widths.length;
    for(let i=0;i<next.length;i++)next[i]=5+free*next[i]/100;
  }
  const pair=next[index]+next[index+1],min=Math.min(15,pair/2);
  next[index]=Math.max(min,Math.min(pair-min,next[index]+delta));
  next[index+1]=pair-next[index];
  return next;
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
  const slotsByClean=new Map();
  if(markedEntries.length){
    for(const slot of slots){
      const clean=stripImportantMarkdown(slot.field);
      slot.clean=clean;
      let list=slotsByClean.get(clean);if(!list){list=[];slotsByClean.set(clean,list);}list.push(slot);
    }
  }
  for(const entry of markedEntries){
    const clean=stripImportantMarkdown(entry);
    if(!clean)continue;
    const exact=slotsByClean.get(clean)?.find(slot=>!slot.matched);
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
      if(!spans.some(span=>other.clean.includes(span)))return true;
      if(other.clean===other.marked)return applySourceImportant(other.clean,spans)===other.clean;
      return applySourceImportant(other.clean,spans)===other.marked;
    });
    if(canShorten)result.push(...spans);
    else result.push(item.marked);
  }
  return [...new Set(result)];
}
// 直接编辑只替换实际文字所在行或单元格，保留其余 Markdown、章节及原有空白。
export function patchDocumentSource(text,block,{line,column,before,value,removeLine=false,structure,right}) {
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
  if(structure){
    if(parts||removeLine||/^\s*\|.*\|\s*$/.test(raw))throw new Error('表格只能在单元格内换行');
    const rows=text.split('\n'),cr=rows[globalLine].endsWith('\r')?'\r':'';
    const item=raw.match(/^([ \t]*)([-*]|\d+\.)[ \t]+/);
    const nextIndent=lines[line+1]?.match(/^([ \t]*)(?:[-*]|\d+\.)\s+/)?.[1];
    let delta=0,anchorLine=globalLine,insertAfter=globalLine;
    // 父项的下一条同级内容放在整棵子列表之后，保留子项原有的归属。
    if(item&&nextIndent?.length>item[1].length){
      if(structure!=='split'||!value)throw new Error('请保留带有子项的上级说明');
      for(let i=line+1;i<lines.length;i++){
        const child=lines[i].match(/^([ \t]*)(?:[-*]|\d+\.)\s+/);
        if(!child||child[1].length<=item[1].length)break;
        insertAfter++;
      }
    }
    if(structure==='split'){
      if(typeof right!=='string'||/[\r\n]/.test(right)||right.length>65536)throw new Error('新段落内容不正确');
      if(heading&&!value.trim())throw new Error('请保留标题文字');
      const marker=item?(item[2].endsWith('.')?(parseInt(item[2],10)+1)+'.':item[2]):'';
      const lead=item?item[1]+marker+' ':'';
      const first=prefix+(value||'<br>')+suffix.replace(/\r$/,'');
      const end=rows[insertAfter].endsWith('\r')?'\r':'';
      rows[globalLine]=first+cr;
      if(!end&&text.includes('\r\n'))rows[insertAfter]+='\r';
      rows.splice(insertAfter+1,0,lead+(stripImportantMarkdown(right)||'<br>')+end);
      delta=1;
    }else if(structure==='exit'&&item&&!value){
      rows[globalLine]='<br>'+cr;
    }else if(structure==='join'&&!item&&!heading){
      let prev=line-1;
      while(prev>=0&&!lines[prev].trim())prev--;
      const paragraph=row=>row&&!/^\s*(?:#|\||[-*]\s|\d+\.\s|!\[|~~~|```)/.test(row);
      if(!paragraph(lines[prev])||!paragraph(raw))throw new Error('只能合并相邻正文段落');
      anchorLine=range.firstLine+prev;
      const left=lines[prev].trimEnd();
      rows.splice(anchorLine,line-prev+1,((left==='<br>'?'':left)+value||'<br>')+cr);
      delta=prev-line;
    }else throw new Error('不支持的段落操作');
    return {text:rows.join('\n'),delta,anchorLine,insertAfter,rename:heading&&heading.title!==value?{before:heading.title,after:value}:null};
  }
  if(!parts&&!value.trim()){
    const indent=row=>row?.match(/^(\s*)(?:[-*]|\d+\.)\s+/)?.[1].replace(/\t/g,'    ').length;
    if(indent(lines[line+1])>indent(raw))throw new Error('此项下还有子项，请保留上级说明或先移除子项');
  }
  if(removeLine){
    if(heading&&block.section===heading.title)throw new Error('此标题用于定位引用章节，请先调整章节引用再删除');
    if(value!==''||parts||/^\s*\|.*\|\s*$/.test(raw))throw new Error('只能删除清空的标题、正文段落或列表项');
    const originalLines=text.split('\n');
    originalLines.splice(globalLine,1);
    return {text:originalLines.join('\n'),rename:null,removedLine:globalLine};
  }
  if(parts){parts[column+1]=prefix+value+suffix;lines[line]=parts.join('|');}else lines[line]=prefix+value+suffix;
  if(heading&&!value.trim())throw new Error('请用删除操作移除标题行');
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
export function updateDocumentAnchors(model,source,oldText,newText,line,newLine=line){
  const before=oldText.split('\n'),after=newText.split('\n');
  if(!before[line]||!after[newLine])return;
  const from=documentAnchor(before[line]),to=documentAnchor(after[newLine]);
  if(from===to||before.filter(row=>documentAnchor(row)===from).length!==1)return;
  if(source.folded?.includes(from))source.folded=source.folded.map(name=>name===from?to:name);
  walkDocument(model.document.blocks,item=>{
    if(item.placement?.source===source.id&&item.placement.after===from)item.placement.after=to;
  });
}
// 只移动原型引用。移动到章节内仍和正文同级保存，原文与所有行号保持不变。
export function placeDocumentPrototype(model,id,{container,before,source,after}){
  const item=docLocate(model,id),dest=documentContainer(model,container);
  if(item?.block.type!=='prototype'||!dest)return false;
  if(source&&(!after||!dest.blocks.some(b=>b.id===source&&b.type==='source')))return false;
  const old=item.owner;
  if(!moveDocumentBlock(model,id,container,before))return false;
  if(source)item.block.placement={source,after};
  else delete item.block.placement;
  if(old!==dest)collapseEmptyColumn(model,old);
  return true;
}
function collapseEmptyColumn(model,column){
  if(column.blocks.length)return;
  let group;
  walkDocument(model.document.blocks,b=>{if(b.type==='columns'&&b.columns.includes(column))group=b;});
  if(!group)return;
  group.columns.splice(group.columns.indexOf(column),1);
  if(group.columns.length===1)stackDocumentColumns(model,group.id);
}
export function stackDocumentColumns(model,id){
  const found=docLocate(model,id);
  if(found?.block.type!=='columns')return false;
  found.owner.blocks.splice(found.index,1,...found.block.columns.flatMap(column=>column.blocks));
  return true;
}
export function pairDocumentPrototype(model,id,otherId){
  const page=docLocate(model,id),other=docLocate(model,otherId);
  if(page?.block.type!=='prototype'||page.block.placement||!other||page.owner!==other.owner||Math.abs(page.index-other.index)!==1)return false;
  const blocks=page.owner.blocks;
  if(other.block.placement||blocks.some(b=>b.placement?.source===otherId)||['columns','table'].includes(other.block.type))return false;
  const start=Math.min(page.index,other.index),columns=blocks.slice(start,start+2).map(b=>({id:docId('column'),width:50,blocks:[b]}));
  blocks.splice(start,2,{id:docId('columns'),type:'columns',columns});
  return true;
}
export function removeDocumentBlock(model,id) {
  const found = docLocate(model,id);
  if(found){
    found.owner.blocks.splice(found.index,1);
    if(found.block.type==='prototype')collapseEmptyColumn(model,found.owner);
  }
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
      if(block.placement&&!owner.blocks.some(item=>item.id===block.placement.source))delete block.placement;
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
// 同一段只读探测逻辑用于项目扩展和隔离原型。仅在引用选择器中启用。
export function inspectDocumentComponents(doc,query={}){
  const win=doc.defaultView,escape=win.CSS.escape;
  const modal='dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],[data-ec-component="Modal"],.modal,.dialog,[class*="modal-panel"],[class*="modal__panel"],[class*="dialog-panel"],.ant-modal-content,.el-dialog';
  const landmarks='[data-ec-component],[data-component],[role="menu"],aside,form,nav,table,[role="tablist"],[role="toolbar"],[role="listbox"]';
  const heading='h1,h2,h3,h4,h5,h6,[class*="title"],[role="heading"]';
  const items=[],seen=new Set();
  function pathFor(element){
    let path='';
    for(let el=element;el&&el!==doc.body&&el!==doc.documentElement;el=el.parentElement){
      const trials=[];
      if(el.id)trials.push('#'+escape(el.id));
      for(const name of ['data-component','data-ec-component','data-testid','aria-labelledby','role','name']){
        const value=el.getAttribute(name);
        if(value)trials.push('['+name+'='+escape(value)+']');
      }
      const classes=[...el.classList].filter(v=>!/^((is-|has-)|active$|open$|selected$|visible$)/.test(v));
      for(const name of classes.slice(0,4))trials.push('.'+escape(name));
      for(const part of trials){
        const selector=part+path;
        if(selector.length<=1000&&doc.querySelectorAll(selector).length===1&&doc.querySelector(selector)===element)return selector;
      }
      const index=Array.prototype.indexOf.call(el.parentElement.children,el)+1;
      path=' > '+escape(el.localName)+':nth-child('+index+')'+path;
    }
    const selector='body'+path;
    return path&&selector.length<=1000&&doc.querySelector(selector)===element?selector:null;
  }
  function add(el){
    if(!el||el===doc.body||el===doc.documentElement||el.closest('[hidden],[aria-hidden="true"]'))return;
    const r=el.getBoundingClientRect();
    if(r.width<6||r.height<6||r.bottom<=0||r.right<=0||r.top>=win.innerHeight||r.left>=win.innerWidth)return;
    if(r.width>=win.innerWidth*.98&&r.height>=win.innerHeight*.98)return;
    const style=win.getComputedStyle(el);
    if(style.visibility==='hidden'||style.opacity==='0')return;
    const rect=[r.left,r.top,r.width,r.height],key=rect.map(Math.round).join(',');
    if(seen.has(key))return;
    const selector=pathFor(el);if(!selector)return;
    seen.add(key);
    const isModal=el.matches(modal);
    const type=isModal?'弹窗':({ASIDE:'侧栏',NAV:'导航',FORM:'表单',TABLE:'表格',BUTTON:'按钮',INPUT:'输入框'})[el.tagName]||'组件';
    const label=el.getAttribute('aria-label')||doc.getElementById(el.getAttribute('aria-labelledby')||'')?.textContent||el.querySelector(heading)?.textContent||el.getAttribute('placeholder')||el.textContent||'';
    const title=label.trim().replace(/\s+/g,' ').slice(0,16);
    items.push({selector,rect,modal:isModal,label:title?type+' · '+title:type+' '+Math.round(r.width)+' × '+Math.round(r.height)});
  }
  if(Number.isFinite(query.x)&&Number.isFinite(query.y)){
    for(let el=doc.elementFromPoint(query.x,query.y);el&&items.length<14;el=el.parentElement)add(el);
  }else{
    const dialogs=[...doc.querySelectorAll(modal)];
    for(const el of dialogs){if(items.length>=16)break;add(el);}
    for(const el of doc.querySelectorAll(landmarks)){
      if(items.length>=16)break;
      if(!items.some(item=>item.modal)||el.closest(modal))add(el);
    }
  }
  return items;
}

export function validateDocument(model) {
  if (model.document === undefined) return [];
  const errors = [], ids = new Set(), nodes = new Map(model.nodes.map(n => [n.id,n])), edges = new Set(model.edges.map(e => e.id));
  const claim = item => { if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)) errors.push('文档内容标识重复或为空'); else ids.add(item.id); };
  const children = (owner,depth=0) => {
    if (depth > 12 || !Array.isArray(owner?.blocks)) { errors.push('文档内容或嵌套层级不正确'); return; }
    for (const block of owner.blocks) {
      claim(block); if (!block) continue;
      if(block.placement!==undefined){
        const a=block.placement;
        if(block.type!=='prototype'||!a||typeof a.after!=='string'||!a.after.trim()||!owner.blocks.some(item=>item?.type==='source'&&item.id===a.source)||a.width!==undefined&&(!Number.isFinite(a.width)||a.width<15||a.width>85))errors.push('文档原型段落位置不正确');
      }
      if(block.folded!==undefined&&(block.type!=='source'||!Array.isArray(block.folded)||block.folded.some(v=>typeof v!=='string'||!v.trim())))errors.push('文档折叠标题不正确');
      if (block.type === 'text') {
        if (typeof block.text !== 'string' || block.format !== undefined && !['paragraph','heading1','heading2','heading3','quote'].includes(block.format)) errors.push('文档正文格式不正确');
      } else if (block.type === 'prototype' || block.type === 'description') {
        if(block.type==='prototype'&&block.title!==undefined&&typeof block.title!=='string')errors.push('原型展示名称不正确');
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
    if(current===entry)return;
    current?.control.removeAttribute('aria-current');current=entry;
    entry?.control.setAttribute('aria-current','location');
    if(entry&&nav.clientHeight){const rect=entry.control.getBoundingClientRect(),bounds=nav.getBoundingClientRect();const margin=Math.min(12,nav.clientHeight/8);if(rect.top<bounds.top)nav.scrollTop+=rect.top-bounds.top-margin;else if(rect.bottom>bounds.bottom)nav.scrollTop+=rect.bottom-bounds.bottom+margin;}
  }
  function track() {
    if(disposed||!entries.length)return;
    if(root.scrollTop>0&&root.scrollTop+root.clientHeight>=root.scrollHeight-2){mark(entries.at(-1));return;}
    const line=root.getBoundingClientRect().top+offset()+4;
    let selected=entries[0],nearest=-Infinity;
    for(const entry of entries){
      const top=entry.target.getBoundingClientRect().top;
      if(top<=line){if(top>=nearest){selected=entry;nearest=top;}}
      else if(nearest>-Infinity)break;
    }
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
        const control=document.createElement('button');control.type='button';control.className='doc-outline-link';control.textContent=target.textContent.trim();control.title=control.textContent;control.setAttribute('data-level',String(levels[index]-base));control.style.paddingLeft=(12+Math.min(4,levels[index]-base)*14)+'px';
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
    refresh(){current?.control.removeAttribute('aria-current');current=null;schedule();},
    dispose(){disposed=true;observer?.disconnect();if(pending!==null)cancelAnimationFrame(pending);root.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);}
  };
}

export function exportDocumentMarkdown(model,bundle={},explain=()=>''){
  const issues=documentReferenceIssues(model,bundle.documentSources);
  if(issues.length)throw new Error(issues.join('；'));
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
  if(title&&parts[0]?.split('\n',1)[0].trim()!=='# '+title)parts.unshift('# '+title);
  return parts.length?parts.join('\n\n')+'\n':'';
}

export function createDocumentView(host) {
  const root=host.root,cache=new Map(),bindings=new Set(),drafts=new Map();
  let releaseView,active=false,signature='',outline,sourceTimer,sourceFlight,sourceStructureChanged=false,readingPosition=null,restoreFrame=null,outlineFrame=null;
  let usedPreviews=new Set(),renderNodes=new Map(),renderEdges=new Map(),renderEdgesByFrom=new Map();
  let importantTool,importantRange,importantEditor;
  let outlineOpen=typeof matchMedia!=='function'||!matchMedia('(max-width:700px)').matches;
  const el=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
  let cancelLayout=null,closePicker=null;
  const layoutControls=documentLayoutControls();
  const fieldChanged=callback=>host.changeText(model=>{ensureDocument(model);callback(model);});
  const titleOf=block=>host.model().nodes.find(node=>node.id===block.node)?.title||'原型页面';
  const reportSourceError=error=>host.notice(error.message,[['重试',()=>flushSources().catch(reportSourceError)]],'save');
  const emptyText=editor=>!(editor.textContent||'').replace(/[\s\u200b\ufeff]/g,'')&&!editor.querySelector('img,video,audio,iframe,svg,canvas,hr,[contenteditable="false"]');
  const removeKey=event=>['Backspace','Delete'].includes(event.key)&&!event.isComposing&&event.keyCode!==229&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey;
  // 结构编辑先移动 DOM 和光标，写盘沿用同一条保存队列，连续输入不等待网络。
  function queueStructure(binding,change){
    drafts.delete(binding);
    drafts.set({target:binding},change);
    clearTimeout(sourceTimer);
    flushSources().catch(reportSourceError);
  }
  function setCaret(editor,node=editor,offset=0){
    editor.focus({preventScroll:true});
    const range=document.createRange();range.setStart(node,offset);range.collapse(true);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    editor.scrollIntoView?.({block:'nearest'});
  }
  function insertBreak(editor,range){
    range.deleteContents();
    const br=el('br');br.setAttribute('data-doc-break','');
    range.insertNode(br);
    const tail=document.createRange();tail.selectNodeContents(editor);tail.setStartAfter(br);
    if(!tail.toString()&&!tail.cloneContents().querySelector('br,img'))br.after(el('br'));
    setCaret(editor,br.parentNode,[...br.parentNode.childNodes].indexOf(br)+1);
    editor.oninput();
  }
  function flushSources(){
    clearTimeout(sourceTimer);if(sourceFlight)return sourceFlight;
    sourceFlight=(async()=>{
      while(drafts.size){
        const [entry,change]=drafts.entries().next().value;
        const binding=entry.target||entry,value=entry.target?change.value:change;
        if(entry.target){
          const {structure,right,created,previous}=change;
          const result=await host.saveSource({id:binding.id,key:binding.key,version:binding.version,line:binding.line,before:binding.before,value,structure,right});
          const insertion=result.sourceLineShifts?.[binding.key];
          for(const item of bindings){
            if(item.version!==result.beforeVersions[item.key])continue;
            const shift=result.sourceLineShifts?.[item.key];
            if(shift){
              const moves=item.line>shift.at||(shift.delta<0&&item.line===shift.at);
              item.line+=(moves?shift.delta:0)-shift.offset;
            }
            item.key=result.keyChanges[item.key]||item.key;
            item.version=result.documentSourceVersions[item.key];
          }
          if(created){
            created.line=(insertion?insertion.at-insertion.offset:binding.line)+1;created.key=binding.key;created.version=binding.version;
            bindings.add(created);
          }
          if(previous){
            previous.before=change.merged;
            bindings.delete(binding);
          }else binding.before=value||'<br>';
          for(const item of bindings)item.editor.dataset.sourceLine=String(item.line);
          drafts.delete(entry);
          continue;
        }
        if(value===binding.before){drafts.delete(binding);continue;}
        const removeLine=value===null;
        if(removeLine){await Promise.resolve();binding.editor.contentEditable='false';}
        let result;
        binding.saving=true;
        try{result=await host.saveSource({id:binding.id,key:binding.key,version:binding.version,line:binding.line,column:binding.column,before:binding.before,value:value??'',removeLine});}
        catch(error){if(removeLine)binding.editor.contentEditable='true';throw error;}
        finally{binding.saving=false;}
        for(const item of new Set([...bindings,...[...drafts.keys()].filter(key=>!key.target)])){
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
  const scheduleOutlineUpdate=()=>{
    if(!outline)return;
    if(typeof requestAnimationFrame!=='function'){outline.update();return;}
    if(outlineFrame!==null)return;
    outlineFrame=requestAnimationFrame(()=>{outlineFrame=null;if(active)outline?.update();});
  };
  function editable(editor,oninput,{inline=false}={}){
    if(host.readonly)return;
    editor.contentEditable='true';editor.setAttribute('role','textbox');editor.setAttribute('aria-label','直接编辑文字');editor.setAttribute('aria-multiline',String(!inline));
    const affectsOutline=!inline||(/^H[1-6]$/.test(editor.tagName||'')&&!editor.classList?.contains?.('doc-title'));
    editor.oninput=()=>{oninput();if(affectsOutline)scheduleOutlineUpdate();};editor.onpaste=event=>pasteText(event,editor,inline);
    if(inline){editor.onbeforeinput=event=>{if(['insertParagraph','insertLineBreak'].includes(event.inputType))event.preventDefault();};editor.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();editor.blur();}};}
  }
  function documentLayoutControls(){
    if(host.readonly||!host.changeStructure)return;
    const action=(label,text,run)=>{
      const control=button(label,text,'doc-arrange');
      control.onclick=()=>commit(run);return control;
    };
    const commit=async run=>{
      if(sourceFlight||drafts.size){
        try{await flushSources();}catch(error){reportSourceError(error);return;}
      }
      if(!active)return;
      // 只对当前文档编排做试改，避免无效放置、过深嵌套进入保存队列。
      const current=host.model(),copy={...current,document:docCopy(current.document||defaultDocument(current))};
      if(run(copy)===false||validateDocument(copy).length){host.notice?.('无法应用此布局，请换一个位置。');return;}
      if(JSON.stringify(copy.document)!==JSON.stringify(current.document))host.changeStructure(model=>{model.document=copy.document;});
    };
    function resize(grid,widths,save){
      const cells=[...grid.children];
      for(let i=0;i<cells.length-1;i++){
        const handle=button('调整列宽，方向键微调','','doc-divider');
        cells[i].append(handle);
        const adjust=delta=>documentColumnWidths(widths,i,delta);
        handle.onkeydown=e=>{
          if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
          e.preventDefault();e.stopPropagation();
          commit(model=>save(model,adjust(e.key==='ArrowLeft'?-2:2)));
        };
        handle.onpointerdown=e=>{
          const span=grid.getBoundingClientRect().width;
          if(!span||e.button!==0)return;
          const initial=grid.style.gridTemplateColumns;
          let values;
          gesture(handle,e,event=>{
            values=adjust((event.clientX-e.clientX)*100/span);
            grid.style.gridTemplateColumns=values.map(v=>v+'fr').join(' ');
          },ok=>{
            grid.style.gridTemplateColumns=initial;
            if(ok&&values)commit(model=>save(model,values));
          });
        };
      }
    }
    function gesture(control,e,move,finish){
      if(cancelLayout)return;
      e.preventDefault();e.stopPropagation();
      control.setPointerCapture(e.pointerId);
      root.classList.toggle('doc-arranging',true);
      const escape=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();stop(false);}};
      function stop(ok){
        control.onpointermove=control.onpointerup=control.onpointercancel=control.onlostpointercapture=null;
        window.removeEventListener('keydown',escape,true);window.removeEventListener('blur',cancel);
        if(control.hasPointerCapture(e.pointerId))control.releasePointerCapture(e.pointerId);
        cancelLayout=null;root.classList.toggle('doc-arranging',false);finish(ok);
      }
      const cancel=()=>stop(false);
      cancelLayout=cancel;
      window.addEventListener('keydown',escape,true);window.addEventListener('blur',cancel);
      control.onpointermove=event=>{if(event.pointerId===e.pointerId)move(event);};
      control.onpointerup=event=>{if(event.pointerId===e.pointerId)stop(true);};
      control.onpointercancel=control.onlostpointercapture=cancel;
    }
    function dropAt(x,y,id){
      const hit=document.elementFromPoint(x,y),box=hit?.closest('.doc-block-list');
      if(!box||!root.contains(box))return;
      const container=box.dataset.docContainer,rect=box.getBoundingClientRect();
      let before,top=rect.bottom;
      const drop={container};
      for(const article of box.children){
        const bounds=article.getBoundingClientRect();
        if(article.dataset.docBlock===id){
          if(y>=bounds.top&&y<=bounds.bottom)return;
          continue;
        }
        if(y<bounds.top){top=bounds.top;before=article.dataset.docBlock;break;}
        if(y>bounds.bottom)continue;
        const anchors=article.querySelectorAll(':scope > .doc-source [data-doc-anchor]');
        if(anchors.length&&y<bounds.bottom-5){
          let anchor;
          for(const node of anchors){
            if(node.closest('[hidden]'))continue;
            const r=node.getBoundingClientRect();
            if(y<(r.top+r.bottom)/2)break;
            anchor=node;
          }
          if(anchor){
            drop.source=article.dataset.docBlock;drop.after=anchor.dataset.docAnchor;
            top=anchor.getBoundingClientRect().bottom;
            before=article.nextElementSibling?.dataset.docBlock;
            break;
          }
        }
        const above=y<(bounds.top+bounds.bottom)/2;
        top=above?bounds.top:bounds.bottom;
        before=(above?article:article.nextElementSibling)?.dataset.docBlock;
        break;
      }
      if(before===id)before=[...box.children].find(n=>n.dataset.docBlock===id)?.nextElementSibling?.dataset.docBlock;
      return {drop:{...drop,before},top,left:rect.left,width:rect.width};
    }
    function drag(bar,block){
      const control=button('拖动原型到标题、段落或分栏，方向键上下移动','⠿','doc-arrange doc-move');
      bar.append(control);
      control.onkeydown=e=>{
        if(!['ArrowUp','ArrowDown'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        const container=control.closest('.doc-block-list').dataset.docContainer;
        commit(model=>{
          const {owner,index}=docLocate(model,block.id),up=e.key==='ArrowUp';
          if(!owner.blocks[index+(up?-1:1)])return false;
          return placeDocumentPrototype(model,block.id,{container,before:owner.blocks[index+(up?-1:2)]?.id});
        });
      };
      control.onpointerdown=e=>{
        if(e.button!==0||cancelLayout)return;
        const line=el('div','doc-drop-line');line.hidden=true;document.body.append(line);
        let pointer,frame,target;
        const tick=()=>{
          frame=null;
          const {clientX:x,clientY:y}=pointer,bounds=root.getBoundingClientRect();
          const speed=y<bounds.top+45?-14:y>bounds.bottom-45?14:0;
          if(speed&&y>=bounds.top&&y<=bounds.bottom){root.scrollTop+=speed;frame=requestAnimationFrame(tick);}
          target=dropAt(x,y,block.id);line.hidden=!target;
          if(target)Object.assign(line.style,{left:target.left+'px',top:target.top+'px',width:target.width+'px'});
        };
        gesture(control,e,event=>{
          if(!pointer&&Math.hypot(event.clientX-e.clientX,event.clientY-e.clientY)<4)return;
          pointer=event;if(frame==null)tick();
        },ok=>{
          if(frame!=null)cancelAnimationFrame(frame);
          line.remove();
          if(ok&&target)commit(model=>{
            const {source,after}=target.drop;
            if(source)foldState.set(JSON.stringify([source,after]),true);
            return placeDocumentPrototype(model,block.id,target.drop);
          });
        });
      };
    }
    function pair(article,block,owner){
      const addAction=tools(article,block);
      if(block.placement){
        addAction(action('取消段落定位','取消定位',model=>{delete findDocumentBlock(model,block.id).placement;}));return;
      }

      const index=owner.blocks.indexOf(block);
      for(const direction of [-1,1]){
        const other=owner.blocks[index+direction];
        if(!other||other.placement||['columns','table'].includes(other.type)||other.format?.startsWith('heading')||owner.blocks.some(b=>b.placement?.source===other.id))continue;
        const label=direction<0?'与上方并排':'与下方并排';
        addAction(action(label,label,model=>pairDocumentPrototype(model,block.id,other.id)));
      }
    }
    function inline(article,block,pairable){
      const addAction=tools(article,block);

      if(!pairable&&!block.placement.width)return;
      const label=block.placement.width?'上下排列':'与下文并排';
      addAction(action(label,label,model=>{
        const a=findDocumentBlock(model,block.id).placement;
        if(a.width)delete a.width;else a.width=50;
      }));
    }
    function columns(article,block,grid){
      const stack=action('从左到右改为上下排列','上下排列',model=>stackDocumentColumns(model,block.id));
      stack.classList.toggle('doc-stack',true);article.append(stack);
      resize(grid,block.columns.map(c=>c.width||100/block.columns.length),(model,values)=>{
        findDocumentBlock(model,block.id).columns.forEach((c,i)=>{c.width=values[i];});
      });
    }
    function folding(row,source,title){
      const pinned=source.folded?.includes(title);
      const label=pinned?'取消默认收起':'默认收起';
      const control=action(label,label,model=>{
        const block=findDocumentBlock(model,source.id),titles=new Set(block.folded||[]);
        if(pinned)titles.delete(title);else titles.add(title);
        if(titles.size)block.folded=[...titles];else delete block.folded;
        foldState.delete(JSON.stringify([source.id,title]));
      });
      control.classList.toggle('doc-pin-fold',true);
      row.append(control);
    }
    function pickReference(source,existing,accept){
      closePicker?.();
      const model=host.model(),modules=new Map(model.modules.map(m=>[m.id,m.title]));
      const related=new Set(source?.nodes||[]);
      const pages=model.nodes.filter(n=>n.kind!=='note'&&!isDeletedNode(model,n)&&(!n.overviewAlias||n.id===existing?.node));
      pages.sort((a,b)=>Number(related.has(b.id))-Number(related.has(a.id)));
      if(!pages.length){host.notice?.('当前项目还没有可引用的原型。');return;}
      const dialog=el('dialog','doc-picker'),header=el('header'),cancel=button('关闭','×','doc-picker-close');
      const title=existing?'更换引用范围':'插入原型';
      dialog.setAttribute('aria-label',title);header.append(el('h2','',title),cancel);
      const main=el('div','doc-picker-body'),aside=el('aside'),search=el('input','doc-picker-search'),list=el('div','doc-picker-list');
      search.type='search';search.placeholder='搜索页面或模块';search.setAttribute('aria-label',search.placeholder);
      aside.append(search,list);
      const right=el('div','doc-picker-right'),preview=el('div','doc-picker-preview'),scope=el('div','doc-picker-scopes');
      const hint=el('div','doc-picker-hint'),footer=el('footer'),back=button('取消','取消',''),submit=button(title,existing?'应用':'插入','doc-picker-submit');
      hint.setAttribute('role','status');footer.append(hint,back,submit);
      right.append(preview,scope);main.append(aside,right);dialog.append(header,main,footer);
      let selected,choice,player,candidates=[],request=0,closed=false,highlight,observer;
      const close=()=>{
        if(closed)return;
        closed=true;closePicker=null;observer?.disconnect();player?.dispose?.();
        dialog.close();dialog.remove();
      };
      closePicker=close;cancel.onclick=back.onclick=close;
      dialog.oncancel=e=>{e.preventDefault();close();};
      dialog.onkeydown=e=>e.stopPropagation();
      dialog.onclick=e=>{
        if(e.target!==dialog)return;
        const r=dialog.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
      };
      submit.onclick=()=>{if(selected){close();accept(selected,choice?.selector);}};
      const usable=item=>item&&typeof item.selector==='string'&&item.selector.trim()&&item.selector.length<=1000&&
        Array.isArray(item.rect)&&item.rect.length===4&&item.rect.every(Number.isFinite)&&item.rect[2]>0&&item.rect[3]>0;
      function mark(item){
        const frame=preview.querySelector('.doc-prototype-stage')?.firstElementChild;
        highlight.hidden=!frame||!item?.rect;
        if(highlight.hidden)return;
        const r=frame.getBoundingClientRect(),box=preview.getBoundingClientRect(),[x,y,w,h]=item.rect;
        const sx=r.width/selected.width,sy=r.height/selected.height;
        Object.assign(highlight.style,{left:r.left-box.left+x*sx+'px',top:r.top-box.top+y*sy+'px',width:w*sx+'px',height:h*sy+'px'});
      }
      function showChoices(){
        scope.replaceChildren();
        const choices=[null,...candidates];
        if(choice&&!candidates.some(item=>item.selector===choice.selector))choices.push(choice);
        for(const item of choices){
          const label=item?String(item.label||'当前组件').slice(0,30):'整页';
          const chip=button(label,label,'doc-picker-chip');
          chip.setAttribute('aria-pressed',String(item?.selector===choice?.selector));
          chip.onmouseenter=chip.onfocus=()=>mark(item);
          chip.onmouseleave=chip.onblur=()=>mark(choice);
          chip.onclick=()=>{
            choice=item;
            for(const other of scope.children)other.setAttribute('aria-pressed',String(other===chip));
            mark(choice);describe();
          };
          scope.append(chip);
        }
        mark(choice);describe();
      }
      function describe(){
        hint.textContent=selected.kind==='image'?'图片仅支持整页引用':choice?'仅引用选中范围，可在预览中重新点选':'点击预览中的弹窗或控件，只引用该组件';
      }
      function select(node){
        player?.dispose?.();observer?.disconnect();
        selected=node;request=0;candidates=[];
        choice=node.id===existing?.node&&existing.selector?{selector:existing.selector,label:'当前组件'}:null;
        for(const item of list.children)item.setAttribute('aria-pressed',String(item.dataset.node===node.id));
        const viewport=el('div','doc-prototype-viewport');
        highlight=el('div','doc-picker-highlight');highlight.hidden=true;
        preview.replaceChildren(viewport,highlight);
        const onComponents=(items,q={})=>{
          if(closed||selected!==node||(q.id||0)!==request)return;
          const valid=items.slice(0,24).filter(usable);
          if(q.id&&!valid.length){hint.textContent='这里没有可选组件，请点选其他位置。';return;}
          candidates=valid;
          if(q.id)choice=valid.find(item=>item.modal)||valid[0];
          else if(choice)choice=valid.find(item=>item.selector===choice.selector)||choice;
          showChoices();
        };
        player=host.mountPrototype(node,viewport,{},{
          lazy:false,inspect:inspectDocumentComponents,onComponents
        });
        if(typeof ResizeObserver!=='undefined'){
          observer=new ResizeObserver(()=>mark(choice));observer.observe(preview);observer.observe(viewport);
        }
        preview.onclick=e=>{
          const frame=viewport.querySelector('.doc-prototype-stage')?.firstElementChild;
          if(!frame||node.kind!=='html')return;
          const r=frame.getBoundingClientRect();
          if(!r.width||!r.height||e.clientX<r.left||e.clientY<r.top||e.clientX>r.right||e.clientY>r.bottom)return;
          player.probe({id:++request,x:(e.clientX-r.left)*node.width/r.width,y:(e.clientY-r.top)*node.height/r.height});
        };
        showChoices();
      }
      function filter(auto=false){
        const term=search.value.trim().toLowerCase();
        list.replaceChildren();
        let first=null,visible=false;
        for(const page of pages){
          const group=modules.get(page.module)||'';
          if(term&&!(group+' '+page.title).toLowerCase().includes(term))continue;
          first??=page;
          if(page===selected)visible=true;
          const entry=button(page.title,'','doc-picker-item');
          entry.dataset.node=page.id;entry.setAttribute('aria-pressed',String(page===selected));
          entry.append(el('strong','',page.title),el('small','',related.has(page.id)?'本节关联 · '+group:group));
          entry.onclick=()=>select(page);list.append(entry);
        }
        submit.disabled=!first;
        if(!first){
          list.append(el('p','','没有匹配的页面'));
          player?.dispose?.();observer?.disconnect();player=null;selected=null;
          preview.replaceChildren();scope.replaceChildren();hint.textContent='更换关键词试试';
        }else if(!visible&&auto)select(first);
      }
      search.oninput=()=>filter(true);
      search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();list.children[0]?.onclick?.();}};
      document.body.append(dialog);dialog.showModal();search.value='';filter();
      select(pages.find(n=>n.id===existing?.node)||pages[0]);
      list.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({block:'nearest'});
      search.focus();
    }
    function insert(row,source,after){
      const add=button('引用整页或局部组件','＋ 原型','doc-insert');
      add.onclick=()=>pickReference(source,null,(node,selector)=>commit(model=>{
        const found=docLocate(model,source.id);if(!found)return false;
        const page=newDocumentBlock('prototype',node.id);
        page.placement={source:source.id,after};
        if(selector)page.selector=selector;
        let index=found.index+1;
        while(found.owner.blocks[index]?.placement?.source===source.id)index++;
        found.owner.blocks.splice(index,0,page);
        foldState.set(JSON.stringify([source.id,after]),true);
      }));
      row.append(add);
    }
    function tools(article,block){
      const bar=article.children[0],label=renderNodes.get(block.node)?.kind==='image'?'更换页面':'选择页面或组件';
      const edit=button(label,label,'doc-arrange doc-scope');
      const source=block.placement&&findDocumentBlock(host.model(),block.placement.source);
      edit.onclick=()=>pickReference(source,block,(node,selector)=>commit(model=>{
        const page=findDocumentBlock(model,block.id);if(!page)return false;
        if(page.node!==node.id)delete page.title;
        page.node=node.id;
        if(selector)page.selector=selector;else delete page.selector;
      }));
      const menu=el('div','doc-ref-menu'),more=button('画布操作','•••','doc-arrange doc-ref-more');
      menu.setAttribute('popover','auto');more.setAttribute('aria-expanded','false');
      more.popoverTargetElement=menu;
      more.onclick=event=>{
        event?.preventDefault();
        if(menu.matches(':popover-open')){menu.hidePopover();return;}
        menu.showPopover();
        edit.focus({preventScroll:true});
        const r=more.getBoundingClientRect();
        menu.style.left=Math.max(8,r.right-menu.offsetWidth)+'px';
        menu.style.top=(r.bottom+menu.offsetHeight+8>window.innerHeight?Math.max(8,r.top-menu.offsetHeight-4):r.bottom+4)+'px';
      };
      menu.ontoggle=e=>{
        more.setAttribute('aria-expanded',String(e.newState==='open'));
        if(e.newState==='open')root.addEventListener('scroll',dismiss,{once:true});
        else root.removeEventListener('scroll',dismiss);
      };
      const dismiss=()=>{if(menu.isConnected&&menu.matches(':popover-open'))menu.hidePopover();};
      menu.onclick=dismiss;
      const remove=action('仅移除此处引用，保留源页面','移除引用',model=>removeDocumentBlock(model,block.id));
      remove.classList.toggle('doc-remove',true);
      menu.append(edit,remove);bar.append(more,menu);
      return control=>menu.insertBefore(control,remove);
    }
    return {drag,resize,pair,inline,columns,insert,folding};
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
      const alias=image.getAttribute('data-asset-path'),path=host.bundle().documentImagePaths?.[key]?.[alias]||alias,config=block.imageFrames?.[path],node=config&&renderNodes.get(config.node),paragraph=image.parentElement;
      if(!node||paragraph?.tagName!=='P'||paragraph.children.length!==1||paragraph.textContent.trim())continue;
      const occurrence=occurrences.get(path)||0;occurrences.set(path,occurrence+1);
      const id=JSON.stringify([block.id,path,occurrence]);paragraph.dataset.docImageFrame='true';paragraph.contentEditable='false';
      paragraph.replaceChildren(prototypeViewport(id,node,config,value=>fieldChanged(model=>{const target=findDocumentBlock(model,block.id)?.imageFrames?.[path];if(target)target.frameScale=value;})));
    }
    const readClean=editor=>stripImportantMarkdown(host.read(editor)).replace(/\n/g,'<br>');
    let hadImportant=!!(block.important?.length||body.querySelector?.('[data-yuanxing-important="true"]'));
    const syncImportant=editor=>{
      const hasMarkedNow=!!editor?.querySelector?.('[data-yuanxing-important="true"]');
      if(!hadImportant&&!hasMarkedNow)return;
      const current=findDocumentBlock(host.model(),block.id)?.important||[],nextImportant=collectSourceImportant(body,host.read);
      hadImportant=nextImportant.length>0||!!body.querySelector?.('[data-yuanxing-important="true"]');
      if(JSON.stringify(current)===JSON.stringify(nextImportant))return;
      fieldChanged(model=>{
        const target=findDocumentBlock(model,block.id);
        if(!target)return;
        if(nextImportant.length)target.important=nextImportant;
        else delete target.important;
      });
    };
    const local=new Map();
    function bind(editor,initial){
      if(editor.dataset.docImageFrame)return;
      const line=Number(editor.dataset.sourceLine),column=editor.dataset.sourceColumn===undefined?undefined:Number(editor.dataset.sourceColumn);
      const rawLine=rawLines[line]||'',rawField=column===undefined?rawLine:rawLine.split('|')[column+1]||'';
      const hasLegacyImportant=rawField.includes(IMPORTANT_OPEN);
      const binding=initial||{id:block.id,key,version:host.bundle().documentSourceVersions?.[key],line,column,before:hasLegacyImportant?host.read(editor):readClean(editor),editor};
      if(!initial)bindings.add(binding);
      local.set(editor,binding);
      const canRemove=editor.matches('p,li,h1,h2,h3,h4,h5,h6');
      if(binding.before==='<br>')editor.querySelector('br')?.removeAttribute('data-doc-break');
      editable(editor,()=>{
        syncImportant(editor);
        const value=canRemove&&emptyText(editor)&&!editor.querySelector('br[data-doc-break]')?null:readClean(editor);
        if(!binding.saving&&value===binding.before){
          drafts.delete(binding);
          if(!drafts.size)clearTimeout(sourceTimer);
          return;
        }
        drafts.set(binding,value);clearTimeout(sourceTimer);
        if(value!==null)sourceTimer=setTimeout(()=>flushSources().catch(reportSourceError),550);
      },{inline:true});
      editor.setAttribute('aria-multiline','true');
      const empty=field=>emptyText(field)&&!field.querySelector('br[data-doc-break]');
      function editLine(event,join=false){
        const sel=getSelection();
        if(!sel?.rangeCount)return;
        const range=sel.getRangeAt(0);
        if(!editor.contains(range.startContainer)||!editor.contains(range.endContainer))return;
        const parentItem=editor.tagName==='SPAN'&&editor.parentElement?.tagName==='LI';
        const list=parentItem||editor.tagName==='LI',heading=/^H[1-6]$/.test(editor.tagName);
        if(join){
          if(editor.tagName!=='P'||!range.collapsed)return;
          const front=range.cloneRange();front.selectNodeContents(editor);front.setEnd(range.startContainer,range.startOffset);
          if(front.toString()||front.cloneContents().querySelector('img,br[data-doc-break]'))return;
          let prev=editor.previousElementSibling;
          while(prev?.tagName==='BR')prev=prev.previousElementSibling;
          const previous=local.get(prev);
          if(!previous||prev.tagName!=='P'||prev.querySelector('img')||editor.querySelector('img'))return;
          event.preventDefault();event.stopPropagation();
          const value=empty(editor)?'':readClean(editor);
          if(empty(prev))prev.replaceChildren();
          const offset=prev.childNodes.length;
          if(value)prev.append(...editor.childNodes);
          while(editor.previousElementSibling?.tagName==='BR')editor.previousElementSibling.remove();
          editor.onblur=null;editor.remove();local.delete(editor);
          if(!prev.childNodes.length)prev.append(el('br'));
          syncImportant(prev);
          queueStructure(binding,{structure:'join',previous,value,merged:readClean(prev)||'<br>'});
          setCaret(prev,prev,offset);
          return;
        }
        event.preventDefault();event.stopPropagation();
        if(event.shiftKey||event.inputType==='insertLineBreak'||column!==undefined){
          insertBreak(editor,range);return;
        }
        if(parentItem){
          const prefix=range.cloneRange();prefix.selectNodeContents(editor);prefix.setEnd(range.startContainer,range.startOffset);
          if(!prefix.toString().trim())return;
        }
        if(list&&empty(editor)){
          const parent=editor.parentNode,tail=parent.cloneNode(false),paragraph=el('p');
          while(editor.nextSibling)tail.append(editor.nextSibling);
          paragraph.dataset.sourceLine=String(binding.line);paragraph.append(el('br'));
          let container=parent;
          while(container.parentElement?.tagName==='LI')container=container.parentElement.parentElement;
          container.after(paragraph);if(tail.children.length)paragraph.after(tail);
          editor.onblur=null;editor.remove();local.delete(editor);
          if(!parent.children.length)parent.remove();
          binding.editor=paragraph;bind(paragraph,binding);
          queueStructure(binding,{structure:'exit',value:''});
          setCaret(paragraph);return;
        }
        if(heading&&empty(editor))return;
        const next=el(list?'li':'p');
        if(!heading){
          range.deleteContents();
          range.setEnd(editor,editor.childNodes.length);
          next.append(range.extractContents());
          for(const field of [editor,next]){
            for(const child of field.querySelectorAll('strong,em,span,code'))if(!child.textContent&&!child.querySelector('img,br'))child.remove();
          }
        }
        const value=empty(editor)?'':readClean(editor),right=empty(next)?'':readClean(next);
        if(!value)editor.replaceChildren(el('br'));
        if(!right)next.replaceChildren(el('br'));
        next.dataset.sourceLine=String(binding.line+1);
        if(heading&&editor.parentElement.classList.contains('doc-topic')){
          const details=editor.parentElement.nextElementSibling;
          if(details?.classList.contains('doc-rules')){
            if(details.hidden)editor.parentElement.querySelector('.doc-fold')?.click();
            details.prepend(next);
          }else editor.parentElement.after(next);
        }else if(parentItem)editor.parentElement.after(next);
        else editor.after(next);
        const created={id:block.id,key:binding.key,version:binding.version,line:binding.line+1,before:right||'<br>',editor:next};
        bind(next,created);syncImportant(editor);
        queueStructure(binding,{structure:'split',value,right,created});
        setCaret(next);
      }
      editor.onkeydown=event=>{
        if(event.isComposing||event.keyCode===229)return;
        if(event.key==='Enter'){editLine(event);return;}
        if(!removeKey(event))return;
        if(event.key==='Backspace')editLine(event,true);
        if(event.defaultPrevented||!canRemove||!empty(editor))return;
        event.preventDefault();event.stopPropagation();
        syncImportant(editor);drafts.set(binding,null);flushSources().catch(reportSourceError);
      };
      editor.onbeforeinput=event=>{
        if(event.isComposing)return;
        if(event.inputType==='insertParagraph'||event.inputType==='insertLineBreak')editLine(event);
      };
      editor.onblur=()=>{if(drafts.has(binding))flushSources().catch(reportSourceError);};
    }
    if(!host.readonly&&host.saveSource)for(const editor of body.querySelectorAll('[data-source-line]'))bind(editor);
    return body;
  }
  function prototypeViewport(id,node,block,resizeFrame){
    usedPreviews.add(id);
    const resource=host.bundle().resources?.[node?.id];
    const key=JSON.stringify([host.readonly,node?.id,node?.width,node?.height,block.selector,block.height,host.bundle().sourcesSignature,renderEdgesByFrom.get(node?.id)||[]]);
    let cached=cache.get(id);
    if(!cached||cached.key!==key||cached.resource!==resource){cached?.dispose?.();const viewport=el('div','doc-prototype-viewport');cached={key,resource,viewport,...(node?host.mountPrototype(node,viewport,block,{resizeFrame:host.readonly?undefined:resizeFrame}):{})};cache.set(id,cached);}
    cached.updateBlock?.(block);cached.refresh?.();return cached.viewport;
  }
  const foldState=new Map();
  function button(label,text,className){
    const control=el('button',className,text);
    control.type='button';control.title=label;control.setAttribute('aria-label',label);
    return control;
  }
  function sourceLayout(body,source,previews,placed){
    const lines=(host.bundle().documentSources?.[documentSourceKey(source)]||'').split('\n');
    const chunks=[],counts=new Map();
    for(const node of [...body.children]){
      if(node.tagName==='BR'&&chunks.length){chunks.at(-1).nodes.push(node);continue;}
      const field=node.dataset.sourceLine!==undefined?node:node.querySelector('[data-source-line]');
      const raw=lines[field?.dataset.sourceLine],key=raw?documentAnchor(raw):null;
      const title=key&&(/^(?:#{1,6}\s+|\*\*[^*]+\*\*$)/.test(raw.trim()));
      chunks.push({key,title,nodes:[node]});
      if(key)counts.set(key,(counts.get(key)||0)+1);
    }
    if(!chunks.length)return;
    // 同名或缺失的目标不猜位置，原型留在正常块序中，正文始终可读。
    for(const part of chunks){
      if(!part.key||counts.get(part.key)!==1)continue;
      part.nodes[0].dataset.docAnchor=part.key;
      part.pages=previews.filter(b=>b.placement.after===part.key);
    }
    let parent=body;
    for(let i=0;i<chunks.length;i++){
      const part=chunks[i],next=chunks[i+1];
      if(part.title)parent=body;
      if(part.title&&part.pages){
        const row=el('div','doc-topic'),detail=el('div','doc-rules');
        const toggle=button('展开或收起规则','›','doc-fold');
        const key=JSON.stringify([source.id,part.key]);
        const show=open=>{
          detail.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
          toggle.title=(open?'收起':'展开')+part.key;toggle.setAttribute('aria-label',toggle.title);
          foldState.set(key,open);outline?.refresh();
        };
        const initial=foldState.get(key)??!source.folded?.includes(part.key);
        toggle.title=(initial?'收起':'展开')+part.key;toggle.setAttribute('aria-label',toggle.title);
        detail.hidden=!initial;toggle.setAttribute('aria-expanded',String(initial));
        toggle.onclick=()=>show(detail.hidden);
        if(next&&!next.title||part.pages.length){
          row.append(toggle);layoutControls?.folding(row,source,part.key);
        }
        row.append(part.nodes[0]);layoutControls?.insert(row,source,part.key);body.append(row,detail);
        parent=detail;parent.append(...part.nodes.slice(1));
      }else parent.append(...part.nodes);
      let pairedCell;
      for(const page of part.pages||[]){
        placed.add(page.id);
        const article=renderBlock(page);
        let end=i+1;
        while(end<chunks.length&&!chunks[end].title&&!chunks[end].pages?.length)end++;
        const pairable=end>i+1&&page===part.pages.at(-1);
        const width=page.placement.width;
        const following=part.pages[part.pages.indexOf(page)+1];
        if(pairedCell){
          pairedCell.append(article);pairedCell=null;
        }else if(following&&page.placement.pairNext===following.id&&!width&&!following.placement.width){
          const grid=el('div','doc-grid doc-inline-grid'),left=el('div','doc-cell');
          pairedCell=el('div','doc-cell');
          grid.style.gridTemplateColumns='1fr 1fr';
          left.append(article);grid.append(left,pairedCell);parent.append(grid);
        }else if(pairable&&width){
          const grid=el('div','doc-grid doc-inline-grid'),left=el('div','doc-cell'),right=el('div','doc-cell');
          grid.style.gridTemplateColumns=width+'fr '+(100-width)+'fr';
          left.append(article);
          while(i+1<end)right.append(...chunks[++i].nodes);
          grid.append(left,right);parent.append(grid);
          layoutControls?.resize(grid,[width,100-width],(model,values)=>{findDocumentBlock(model,page.id).placement.width=values[0];});
        }else parent.append(article);
        layoutControls?.inline(article,page,pairable);
      }
    }
  }
  function list(owner,containerId){
    const box=el('div','doc-block-list'),placed=new Set(),articles=new Map();
    box.dataset.docContainer=containerId;
    for(const block of owner.blocks)if(block.type==='source'){
      const article=renderBlock(block),previews=owner.blocks.filter(b=>b.placement?.source===block.id);
      sourceLayout(article.children[0],block,previews,placed);articles.set(block.id,article);
    }
    for(const block of owner.blocks){
      if(placed.has(block.id))continue;
      const article=articles.get(block.id)||renderBlock(block);
      if(block.placement)article.querySelector('.doc-prototype-bar').append(el('span','doc-anchor-warning','未定位到对应段落'));
      box.append(article);
      if(block.type==='prototype')layoutControls?.pair(article,block,owner);
    }
    return box;
  }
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
      else{const target=block.edge?renderEdges.get(block.edge):renderNodes.get(block.node);if(target)article.append(textEditor(host.explanation(target),value=>fieldChanged(model=>{const owner=block.edge?model.edges.find(edge=>edge.id===block.edge):model.nodes.find(node=>node.id===block.node);if(owner)host.writeExplanation(owner,value);})));}
    }else if(block.type==='source')article.append(sourceBody(block));
    else if(block.type==='image'){const image=el('img','doc-image');image.alt=block.alt||'';image.src=host.bundle().images?.[block.path]||'';article.append(image);}
    else if(block.type==='prototype'){
      const bar=el('div','doc-prototype-bar');const title=el('span','',block.title||titleOf(block));
      title.title=title.textContent;bar.append(title);
      editable(title,()=>fieldChanged(model=>{
        const target=findDocumentBlock(model,block.id);
        if(!target)return;
        if(title.textContent.trim())target.title=title.textContent;
        else delete target.title;
      }),{inline:true});
      if(!host.readonly)title.onblur=()=>{
        if(!title.textContent.trim())title.textContent=titleOf(block);
        title.title=title.textContent;
      };
      if(block.selector)bar.append(el('small','doc-scope-label','局部'));
      layoutControls?.drag(bar,block);article.append(bar);
      const rawNode=renderNodes.get(block.node),node=rawNode&&!isDeletedNode(host.model(),rawNode)?rawNode:undefined;
      article.append(prototypeViewport(block.id,node,block,value=>fieldChanged(model=>{const target=findDocumentBlock(model,block.id);if(target)target.frameScale=value;})));
    }else if(block.type==='columns'){
      const grid=rowGrid(block.columns,block.columns.map(column=>column.width||100/block.columns.length));
      article.append(grid);layoutControls?.columns(article,block,grid);
    }
    else if(block.type==='table'){const table=el('div','doc-table-grid');table.setAttribute('role','table');for(const row of block.rows){const line=rowGrid(row.cells,block.widths||row.cells.map(()=>100/row.cells.length));line.setAttribute('role','row');table.append(line);}article.append(table);}
    return article;
  }
  function render(){
    if(!active||drafts.size||sourceFlight)return;
    const model=host.model(),doc=model.document||defaultDocument(model),next=JSON.stringify([host.readonly,doc.title||model.title,doc,model.nodes.map(node=>[node.id,node.title,node.description,node.rule]),model.rules,model.edges,host.bundle().sourcesSignature,host.bundle().documentSourceVersions]);
    if(signature===next)return;signature=next;
    renderNodes=new Map(model.nodes.map(n=>[n.id,n]));
    renderEdges=new Map(model.edges.map(e=>[e.id,e]));
    renderEdgesByFrom=new Map();
    for(const e of model.edges){let bucket=renderEdgesByFrom.get(e.from);if(!bucket){bucket=[];renderEdgesByFrom.set(e.from,bucket);}bucket.push(e);}
    readingPosition=outline?.capture()||readingPosition;
    const scroll=root.scrollTop,outlineScroll=root.querySelector('.doc-outline-list')?.scrollTop||0;usedPreviews=new Set();
    cancelLayout?.();hideImportantTool();outline?.dispose();bindings.clear();root.replaceChildren();
    const sidebar=el('aside','doc-outline'),nav=el('nav','doc-outline-list');sidebar.id='yuanxing-document-outline';sidebar.setAttribute('aria-label','需求文档目录');nav.setAttribute('aria-label','章节定位');sidebar.append(el('div','doc-outline-title','目录'),nav);sidebar.hidden=!outlineOpen;root.classList.toggle('doc-outline-collapsed',!outlineOpen);
    const main=el('div','doc-main'),paper=el('article','doc-paper'),heading=el('h1','doc-title',doc.title||model.title);
    editable(heading,()=>fieldChanged(model=>{
      if(heading.textContent.trim())model.document.title=heading.textContent;
      else delete model.document.title;
    }),{inline:true});
    if(!host.readonly)heading.onblur=()=>{if(!heading.textContent.trim())heading.textContent=host.model().title;};
    paper.append(heading,list(doc,'@document'));main.append(paper);root.append(sidebar,main);root.scrollTop=scroll;
    for(const [id,entry] of cache)if(!usedPreviews.has(id)){entry.dispose?.();cache.delete(id);}
    outline=createDocumentOutline({root,paper,nav});outline.update();nav.scrollTop=outlineScroll;
    if(readingPosition){const position=readingPosition;if(restoreFrame!==null)cancelAnimationFrame(restoreFrame);restoreFrame=requestAnimationFrame(()=>{restoreFrame=null;if(active)outline?.restore(position);});}
  }
  function clearView(){if(outlineFrame!==null){cancelAnimationFrame(outlineFrame);outlineFrame=null;}outline?.dispose();outline=null;bindings.clear();for(const entry of cache.values())entry.dispose?.();cache.clear();root.replaceChildren();signature='';}
  return {render,invalidateSource(){signature='';},flush:flushSources,hasPendingChanges:()=>!!drafts.size||!!sourceFlight,isOutlineOpen:()=>outlineOpen,
    capturePosition(){return active&&outline?{...outline.capture(),outlineOpen}:readingPosition;},
    restorePosition(position){if(!position||typeof position!=='object')return;readingPosition=position;if(typeof position.outlineOpen==='boolean')outlineOpen=position.outlineOpen;if(active)outline?.restore(position);},
    toggleOutline(){outlineOpen=!outlineOpen;root.classList.toggle('doc-outline-collapsed',!outlineOpen);const sidebar=root.querySelector('.doc-outline');if(sidebar)sidebar.hidden=!outlineOpen;outline?.refresh();},
    enter(){
      clearTimeout(releaseView);active=true;
      if(!importantTool)startImportantTool();
      if(drafts.size||sourceFlight){outline?.refresh();return;}
      const previous=outline;render();if(previous===outline)outline?.refresh();
    },
    leave(retainMs=0){closePicker?.();cancelLayout?.();readingPosition=outline?{...outline.capture(),outlineOpen}:readingPosition;active=false;stopImportantTool();if(restoreFrame!==null)cancelAnimationFrame(restoreFrame);restoreFrame=null;if(outlineFrame!==null)cancelAnimationFrame(outlineFrame);outlineFrame=null;clearTimeout(sourceTimer);if(drafts.size||sourceFlight){flushSources().catch(reportSourceError);return;}
      clearTimeout(releaseView);
      if(retainMs&&cache.size)releaseView=setTimeout(()=>{if(!active)clearView();},retainMs);
      else clearView();
    },
    isBusy(){if(!active)return !!drafts.size||!!sourceFlight;return !!closePicker||!!cancelLayout||!!drafts.size||!!sourceFlight||root.contains(document.activeElement)&&document.activeElement?.matches('[contenteditable],input,select')||[...cache.values()].some(entry=>entry.isBusy?.());}
  };
}
