// 分享文件仅保留查看能力。对编辑器源码做显式裁剪；源码结构变化时停止导出，避免悄悄带入编辑功能。
function replaceExact(source,from,to='',expected=1){
  const count=source.split(from).length-1;
  if(count!==expected)throw new Error(`离线代码裁剪失配（预期 ${expected} 处，实际 ${count} 处）：${from.slice(0,90)}`);
  return source.split(from).join(to);
}
function removeSection(source,begin,end){
  const start=source.indexOf(begin),stop=source.indexOf(end,start+begin.length);
  if(start<0||stop<0||source.indexOf(begin,start+1)>=0)throw new Error('离线代码裁剪区间失配：'+begin);
  return source.slice(0,start)+source.slice(stop);
}
function replaceSection(source,begin,end,replacement){
  const start=source.indexOf(begin),stop=source.indexOf(end,start+begin.length);
  if(start<0||stop<0||source.indexOf(begin,start+1)>=0)throw new Error('离线代码裁剪区间失配：'+begin);
  return source.slice(0,start)+replacement+source.slice(stop);
}
function removeTail(source,begin){
  const start=source.indexOf(begin);
  if(start<0||source.indexOf(begin,start+1)>=0)throw new Error('离线代码尾部裁剪失配：'+begin);
  return source.slice(0,start);
}
function apply(source,changes){for(const change of changes)source=replaceExact(source,...change);return source;}
export function offlineRouting(source){
  source=removeSection(source,'// 飞书 mB：单侧节点移动时尽量保持用户已调的中间折点不动','const routingRouteClear=');
  return assertNoEditorCode(source,'routing');
}
export function offlineDocument(source){
  source=removeSection(source,'const docCopy =','export function walkDocument(');
  source=removeSection(source,'// 按完整标题定位，','const IMPORTANT_OPEN=');
  source=removeSection(source,'export function collectSourceImportant(','// 从已渲染正文建立目录');
  source=replaceExact(source,'const layoutControls=documentLayoutControls();','const layoutControls=null;');
  source=replaceSection(source,'  const fieldChanged=','  function textEditor(','  const titleOf=block=>host.model().nodes.find(node=>node.id===block.node)?.title||\'原型页面\';const flushSources=async()=>{},hideImportantTool=()=>{},startImportantTool=()=>{},stopImportantTool=()=>{},editable=()=>{};\n');
  source=removeSection(source,'    const readClean=editor=>','    return body;\n  }\n  function prototypeViewport(');
  source=removeSection(source,'      if(!host.readonly&&host.changeStructure)editor.onkeydown=','      article.append(editor);');
  source=replaceExact(source,'fieldChanged(model=>{const target=findDocumentBlock(model,block.id)?.imageFrames?.[path];if(target)target.frameScale=value;})','undefined');
  source=replaceExact(source,'fieldChanged(model=>{const target=findDocumentBlock(model,block.id);if(target)target.frameScale=value;})','undefined');
  source=replaceExact(source,'value=>fieldChanged(model=>{const target=findDocumentBlock(model,block.id);if(target)target.text=value;})','()=>{}');
  source=replaceExact(source,'value=>fieldChanged(model=>model.rules[block.rule]=value)','()=>{}');
  source=replaceExact(source,'value=>fieldChanged(model=>{const owner=block.edge?model.edges.find(edge=>edge.id===block.edge):model.nodes.find(node=>node.id===block.node);if(owner)host.writeExplanation(owner,value);})','()=>{}');
  source=removeSection(source,'    editable(heading,','    paper.append(heading,');
  source=removeSection(source,'      editable(title,','      if(block.selector)bar.append(');
  return assertNoEditorCode(source,'document');
}
export function offlineCore(source){
  source=removeSection(source,'export function imagePasteTarget(','export const connectionLineTypes=');
  source=removeSection(source,'// 飞书三层吸附：','function polylineCornerRadius(');
  source=removeSection(source,'// 建线只改变关系；','export function canvasPreviewContent(');
  source=removeSection(source,'export function cutCanvasSelection(','export function orderedModuleNodes(');
  source=removeSection(source,'export function connectionSegmentSnap(','export function thumbnailLayout(');
  source=removeSection(source,'export function writeCanvasExplanation(','const imagePattern =');
  source=removeSection(source,'export function validate(model) {','export function overviewEdges(model) {');
  source=removeSection(source,'function dropConnections(model,ids) {','export function moduleNodes(');
  source=removeSection(source,'export function recycleNodes(model){','const markdownCache=new Map();');
  source=removeTail(source,'// 说明编辑区只序列化文字、基础格式与已上传图片，不保留外部粘贴的 HTML。');
  return assertNoEditorCode(source,'core');
}
export function offlineLibrary(source){
  source=removeSection(source,'    if(!readonly&&removeModule){','    group.append(row,pages);');
  source=removeSection(source,'    if(!readonly&&moveModule){\n      const handle=','    const title=libraryButton(');
  source=apply(source,[
    [',getRecycleOpen,openRecycle,',','],
    [',lastRecycleCount=-1,lastRecycleActive=null',''],
    [';lastRecycleCount=-1;lastRecycleActive=null',''],
    ["    if(!readonly&&addModule)commands.append(libraryIconButton('plus','新增模块',()=>{sidebarQuery='';addModule();}));\n",''],
    ["    let endDrop=null;\n    if(!readonly&&moveModule){endDrop=libraryElement('div','library-end-drop','移到最后');endDrop.ondragover=event=>{if(dragging){event.preventDefault();event.dataTransfer.dropEffect='move';}};endDrop.ondrop=event=>{event.preventDefault();if(dragging){const id=dragging;dragging=null;moveModule(id,null);}nav.classList.remove('library-dragging');};}\n",''],
    ["    let recycleBtn=null,recycleCountEl=null;\n    if(openRecycle){const footer=libraryElement('div','library-sidebar-footer');recycleBtn=libraryButton(undefined,openRecycle,'library-recycle');recycleCountEl=libraryElement('span','library-recycle-count','0');recycleBtn.title='回收站：查看已删除的内容';recycleBtn.append(libraryIcon('delete'),libraryElement('span','','回收站'),recycleCountEl);footer.append(recycleBtn);nav.append(footer);}\n",''],
    ['shell={nav,search,results,modules,endDrop,recycleBtn,recycleCountEl};','shell={nav,search,results,modules};'],
    ["    let recycledCount=0;\n",''],
    ['if(isDeletedNode(m,n)){if(libraryIsPage(n)&&moduleIds.has(n.module))recycledCount++;continue;}','if(isDeletedNode(m,n))continue;'],
    ["    const inRecycle=!!getRecycleOpen?.();\n",''],
    ['&&!inRecycle',''],
    ['      if(shell.endDrop)shell.modules.append(shell.endDrop);\n',''],
    ["    if(shell.recycleBtn){\n      if(lastRecycleActive!==inRecycle){lastRecycleActive=inRecycle;toggleClass(shell.recycleBtn,'active',inRecycle);}\n      if(lastRecycleCount!==recycledCount){lastRecycleCount=recycledCount;shell.recycleCountEl.textContent=String(recycledCount);}\n    }\n",'']
  ]);
  source=source.replace(/^.*(?:library-recycle|library-module-handle|library-module-delete|library-end-drop|library-dragging).*\n/gm,'');
  return assertNoEditorCode(source,'library');
}
export function offlineApp(source){
  source=removeSection(source,'function deleteSelectedNodes(','function viewKey(){');
  source=removeSection(source,'function deleteSelectedConnection(){','function closeNotice(){');
  source=replaceSection(source,"function renameTitle(table,id,anchor){","function runtimeUpdateBlocked(){","$('#project-select').hidden=true;\n");
  source=replaceExact(source,'rename:(...args)=>renameTitle(...args),','');
  source=replaceExact(source,'  if(!originalReadonly)syncProjectTitle();','');
  source=removeSection(source,'let fadeStatus,','function sidebar(){');
  source=removeSection(source,'function openRecycle(){','function fitSelection(');
  source=removeSection(source,'const contextIcons={','function selectModule(');
  source=removeSection(source,'    // 分叉点只在尚未使用的方向放连接点','    return card;\n  });');
  source=removeSection(source,"    if(!readonly&&selected?.type==='edge'&&selected.id===e.id){",'  }\n  for(const [key,view] of views)');
  source=removeSection(source,'function edgeGeometryGesture(','// 把手保持小而稳定：');
  source=removeSection(source,'function canvasPoint(event){','function renderImagePreview(){');
  source=replaceSection(source,'function updateAnnotationButton(){','function travel(edge){','function updateAnnotationButton(){}\n');
  source=removeSection(source,'function capturePoint(event){','function explanationText(owner){');
  source=removeSection(source,'function writeExplanation(owner,text){','function renderInspector(){');
  source=removeSection(source,"  else{\n    const input=document.createElement('textarea');",'  document.body.append(annotationEditor);');
  source=removeSection(source,"    if(!readonly){\n      if(Array.isArray(e.waypoints)){", "    if(readonly)pane.insertAdjacentHTML('beforeend',");
  source=removeSection(source,'function deleteAnnotation(id){','function pointExplanations(pane,nodeId,edgeId){');
  source=removeSection(source,"const imageTypes=['image/png'",'function closeMenus(){');
  source=removeSection(source,'function imageMenu(id,event,trigger){','function exportMenu(open=true){');
  source=removeSection(source,"$('#node-image-menu').addEventListener('keydown'","$('#canvas-viewport').onpointerdown=event=>{");
  source=removeSection(source,'function runtimeUpdateBlocked(){','try{if(boot.bundle){');
  source=apply(source,[
    ['const editorImages=boot.readonly?null:createEditorImageCache();','const editorImages=null;'],
    ['const history=new History();','const history={past:[]};'],
    ["  if(mode){const cover=document.createElement('div');cover.className='capture';cover.onpointerdown=capturePoint;stage.append(cover);}\n",''],
    ["  if(!pan){box=document.createElementNS('http://www.w3.org/2000/svg','rect');box.classList.add('selection-box');$('#alignment-guides').append(box);}\n",''],
    ["    if(pan){pauseCanvasHeavyWork();camera.x=start.cx+e.clientX-start.x;camera.y=start.cy+e.clientY-start.y;transform();return;}\n    const point=[(e.clientX-rect.left-camera.x)/camera.scale,(e.clientY-rect.top-camera.y)/camera.scale];\n    for(const [key,value] of Object.entries({x:Math.min(origin[0],point[0]),y:Math.min(origin[1],point[1]),width:Math.abs(origin[0]-point[0]),height:Math.abs(origin[1]-point[1])}))box.setAttribute(key,value);\n    selectNodes([...base,...nodesInRect(nodes,origin,point)]);\n","    pauseCanvasHeavyWork();camera.x=start.cx+e.clientX-start.x;camera.y=start.cy+e.clientY-start.y;transform();\n"],
    ['nodeOpenAfter=0,recycleOpen=false,sourceRefreshFlight=false','nodeOpenAfter=0,sourceRefreshFlight=false'],
    [',getRecycleOpen:()=>recycleOpen,openRecycle,readonly,locateNode,selectModule,addModule,removeModule,moveModule',',readonly,locateNode,selectModule'],
    ['changeText:fn=>editField(fn),changeStructure:fn=>{inputGroup=null;edit(fn);},markdown:richText,sourceMarkdown:text=>markdown(text,bundle?.images||{},{sourceLines:true}),read:readDescription,explanation:explanationText,writeExplanation,notice,saveSource:saveDocumentText,','changeText:()=>{},changeStructure:()=>{},markdown:richText,sourceMarkdown:text=>markdown(text,bundle?.images||{},{sourceLines:true}),read:()=>\'\',explanation:explanationText,writeExplanation:()=>{},notice,saveSource:null,'],
    ["const recycleCameraKey='@recycle';\n",''],
    ['recycleOpen?recycleCanvasNodes(model):moduleNodes(model,moduleId)','moduleNodes(model,moduleId)'],
    ['recycleOpen?recycleCameraKey:moduleId','moduleId'],
    ["function moveActiveNodes(m,positions){return recycleOpen?moveRecycleNodes(m,positions):moveCanvasNodes(m,moduleId,positions);}\n",''],
    ['dragNode(event,n,card);',''],
    ['current:recycleOpen?null:current,camera:recycleOpen?cameras[moduleId]||{x:30,y:30,scale:.8}:camera','current,camera'],
    ['  if(removeNew&&model.annotations.some(a=>a.id===id)){edit(m=>{m.annotations=m.annotations.filter(a=>a.id!==id);selected=current?{type:\'node\',id:current}:null;},false);renderInspector();renderOverlays();}\n',''],
    ["validLayers.add('@recycle');",''],
    [",modTitles=recycleOpen?new Map(model.modules.map(m=>[m.id,m.title||''])):null",''],
    ["${recycleOpen?' node-recycled':''}",''],
    ["const refText=recycleOpen?(modTitles.get(n.module)||''):n.reference?'关联页面':'',","const refText=n.reference?'关联页面':'',"],
    ['recycleOpen?[]:canvasSections(model,moduleId)','canvasSections(model,moduleId)',2],
    ["if(recycleOpen){if(svg.childNodes.length)svg.replaceChildren();lastLinesSignature=null;return;}",''],
    ['    path.ondblclick=hit.ondblclick=event=>editConnectionLabel(e.id,event);hit.onkeydown=event=>{if(event.key===\'Enter\'){event.preventDefault();select();editConnectionLabel(e.id,event);}};\n',''],
    ['group.ondblclick=event=>editConnectionLabel(e.id,event);if(!readonly)group.onpointerdown=event=>dragEdgeLabel(event,e.id);',''],
    ['moduleId,recycleOpen,current,pageScale','moduleId,current,pageScale'],
    ['recycleOpen=experienceReturn.recycleOpen;',''],
    ['if(recycleOpen)selectModule(node(id).module);',''],
    ['&&recycleOpen===false',''],
    ["  if(selected?.type==='nodes'){h.textContent=`已选 ${selected.ids.length} 个节点`;selectionControls(pane);if(!readonly)heading.append(nodeDeleteButton());return;}\n","  if(selected?.type==='nodes'){h.textContent=`已选 ${selected.ids.length} 个节点`;return;}\n"],
    ["  if(!selected&&recycleOpen){h.textContent='回收站';pane.insertAdjacentHTML('beforeend','<p class=\"hint\">选中内容后可复制或剪切，再到模块画布粘贴。</p>');return;}\n",''],
    ["  if(!selected){h.textContent='模块设置';const m=model.modules.find(m=>m.id===moduleId);if(m&&!readonly){const read=model=>{const owner=model.modules.find(item=>item.id===m.id);return owner?owner.title||'':undefined;},write=(model,value)=>{const owner=model.modules.find(item=>item.id===m.id);if(owner)owner.title=value;};pane.append(field('模块名称',m.title,(value,previous)=>{editInspectedValue(read,write,`modules/${m.id}/title`,value,previous);sidebar();}));}return;}\n","  if(!selected){h.textContent='模块设置';return;}\n"],
    ["    if(readonly)pane.insertAdjacentHTML('beforeend',`<p>${esc(e.condition||e.label)}</p><div class=\"markdown\">${richText(canvasText(e))}</div>`);\n    else{const branch=node(e.to),branchId=isBranch(branch)?branch.id:null,nameRead=model=>{if(branchId){const owner=model.nodes.find(item=>item.id===branchId);return owner?owner.title||'':undefined;}const owner=model.edges.find(item=>item.id===edgeId);return owner?owner.condition||owner.label||'':undefined;},nameWrite=(model,value)=>{if(branchId){const owner=model.nodes.find(item=>item.id===branchId);if(owner)owner.title=value;}else{const owner=model.edges.find(item=>item.id===edgeId);if(owner){owner.label=value;if(owner.condition!==undefined)owner.condition=value;}}},textRead=model=>{const owner=model.edges.find(item=>item.id===edgeId);return owner?canvasExplanation(model,owner):undefined;},textWrite=(model,value)=>{const owner=model.edges.find(item=>item.id===edgeId);if(owner)writeCanvasExplanation(owner,value);};\n      pane.append(field('操作名称',branchId?branch.title:e.condition||e.label,(value,previous)=>{editInspectedValue(nameRead,nameWrite,branchId?`nodes/${branchId}/title`:`edges/${edgeId}/label`,value,previous);drawLines();}));pane.append(field('说明正文',canvasText(e),(value,previous)=>editInspectedValue(textRead,textWrite,`edges/${edgeId}/summary`,value,previous),true,(event,input)=>pasteTextAreaImages(event,'edge',edgeId,input)));\n      heading.append(deleteIconButton('删除连线及其标记',deleteSelectedConnection));\n    }\n","    pane.insertAdjacentHTML('beforeend',`<p>${esc(e.condition||e.label)}</p><div class=\"markdown\">${richText(canvasText(e))}</div>`);\n"],
    ["  if(!readonly){if(selected.type==='node')selectionControls(pane);if(!isBranch(n))pane.append(nodeTypeField(n));const nameRead=model=>{const owner=model.nodes.find(item=>item.id===n.id);return owner?owner.title||'':undefined;},nameWrite=(model,value)=>{const owner=model.nodes.find(item=>item.id===n.id);if(owner)owner.title=value;},textRead=model=>{const owner=model.nodes.find(item=>item.id===n.id);return owner?canvasExplanation(model,owner):undefined;},textWrite=(model,value)=>{const owner=model.nodes.find(item=>item.id===n.id);if(owner)writeCanvasExplanation(owner,value);};pane.append(field(isBranch(n)?'分支名称':'页面名称',n.title,(value,previous)=>{editInspectedValue(nameRead,nameWrite,`nodes/${n.id}/title`,value,previous);sidebar();const card=typeof activeCardMap!=='undefined'?activeCardMap.get(n.id):document.querySelector(`.node[data-id=\"${n.id}\"]`);const title=card?.querySelector('.node-header span');if(title){title.textContent=value;if(card._yxHeaderSig!==undefined)card._yxHeaderSig=null;}if(current===n.id)$('#viewer-title').textContent=value;if(isBranch(n))drawLines();}));pane.append(isBranch(n)?field('说明正文',canvasText(n),(value,previous)=>editInspectedValue(textRead,textWrite,`nodes/${n.id}/description`,value,previous),true,(event,input)=>pasteTextAreaImages(event,'node',n.id,input)):descriptionField(n));\n    heading.append(nodeDeleteButton([n.id]));\n  }else pane.insertAdjacentHTML('beforeend',`<strong>${esc(n.title)}</strong><div class=\"markdown\">${richText(canvasText(n))}</div>`);\n","  pane.insertAdjacentHTML('beforeend',`<strong>${esc(n.title)}</strong><div class=\"markdown\">${richText(canvasText(n))}</div>`);\n"],
    ["  if(missing.size&&!readonly){const outIds=new Set(outgoing(n.id).map(e=>e.id));const lost=[...missing].some(id=>outIds.has(id)||model.annotations.some(a=>a.node===n.id&&a.id===id));if(lost)pane.insertAdjacentHTML('beforeend','<p class=\"missing\">页面已变化，部分标记或绑定需重新核对。</p>');}\n",''],
    ["    if(!readonly)row.append(deleteIconButton(`删除标记 ${i+1}`,()=>deleteAnnotation(a.id)));",''],
    ["$('#recycle-empty').hidden=true;",''],
    ["$('#recycle-empty').hidden=!recycleOpen||!!current||!!recycleNodes(model).length;",''],
    ["$('#viewer-image-trigger').hidden=readonly||node(current)?.kind!=='image';",''],
    ["recycleOpen?'回收站画布':'模块概览画布'","'模块概览画布'"],
    ["recycleOpen?'← 返回回收站':'← 返回概览'","'← 返回概览'"],
    ["    if(!originalReadonly){\n      await documentView.flush();if(pendingImages.size)await Promise.all([...pendingImages]);if(saveFlight)await saveFlight;await save();\n      if(dirty||conflict){if($('#message').hidden)notice('修改尚未保存，请重试。',[['重试',save]],'save');return;}\n    }\n",''],
    ["$('#node-image-menu').hidden=true;document.querySelectorAll('[aria-controls=\"node-image-menu\"]').forEach(button=>button.setAttribute('aria-expanded','false'));",''],
    ["case 'replace-image':chooseImageReplacement($('#node-image-menu').dataset.node);break;case 'replace-current-image':chooseImageReplacement(current);break;case 'confirm-image-replacement':{const pending=pendingImageReplacement;if(readonly||!pending)break;$('#image-replace-dialog').close();pendingImageReplacement=null;if(node(pending.id)?.path!==pending.path){notice('当前图片已改变，请重新粘贴后替换。');break;}await upload(pending.files,{replacement:pending.id,expectedPath:pending.path});break;}case 'cancel-image-replacement':$('#image-replace-dialog').close();pendingImageReplacement=null;break;",''],
    ["    case 'redo':\n    case 'undo':if(!readonly&&(name==='undo'?history.past:history.future).length){inputGroup=null;model=history[name](model);bundle.model=model;dirty=true;selected=null;updateHistoryButtons();scheduleSave();renderAll();}break;\n",''],
    ['updateHistoryButtons();','',2],
    ["    case 'annotate':startAnnotation();break;\n",''],
    ["if(event.defaultPrevented||$('#image-replace-dialog').open)return;",'if(event.defaultPrevented)return;'],
    ["  if(!readonly&&!current&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){event.preventDefault();selectNodes(activeCanvasNodes().filter(n=>!linesHidden||!isBranch(n)).map(n=>n.id));return;}\n",''],
    ["  if(!readonly&&!current&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='d'){event.preventDefault();duplicateSelection();return;}\n",''],
    ["  if(!readonly&&!current&&selectedNodeIds().length&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();const amount=event.shiftKey?10:1,delta={ArrowLeft:[-amount,0],ArrowRight:[amount,0],ArrowUp:[0,-amount],ArrowDown:[0,amount]}[event.key];edit(m=>{if(recycleOpen)moveRecycleNodes(m,activeCanvasNodes().filter(n=>selectedNodeIds().includes(n.id)).map(n=>({id:n.id,x:n.x+delta[0],y:n.y+delta[1]})));else nudgeCanvasNodes(m,moduleId,selectedNodeIds(),...delta);},true,`nudge:${activeCameraKey()}:${selectedNodeIds().join(',')}`);return;}\n",''],
    ["  if(!edgeEditingBlocked()&&selected?.type==='edge'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){\n    if(event.key==='Enter'||event.key==='F2'){event.preventDefault();editConnectionLabel(selected.id,event,{anchorAtPath:false});return;}\n    if(event.key.length===1&&event.key!==' '){event.preventDefault();editConnectionLabel(selected.id,event,{anchorAtPath:false,initialInput:event.key});return;}\n    if(event.key==='Process'||event.keyCode===229){editConnectionLabel(selected.id,event,{anchorAtPath:false,initialInput:''});return;}\n  }\n",''],
    ["  if(!readonly&&!current&&selectedNodeIds().length&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&['Delete','Backspace'].includes(event.key)){event.preventDefault();deleteSelectedNodes();return;}\n",''],
    ["  if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&event.key.toLowerCase()==='z'&&!readonly){event.preventDefault();activeCanvasGesture?.();action('undo');return;}if(!readonly&&!current&&!linesHidden&&selected?.type==='edge'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&['Delete','Backspace'].includes(event.key)){event.preventDefault();deleteSelectedConnection();}",''],
    ['restoreRuntimeView();',''],
    ["if(!originalReadonly)startSourceSync();",''],
    ["  if(!originalReadonly)startSourceSync.onExit?.();\n",''],
    ['else await reload(false);',''],
    ['if(!recycleOpen)camera=','camera='],
    ['!recycleOpen&&',''],
    ['if(!n||isDeletedNode(model,n)&&!recycleOpen)return;','if(!n||isDeletedNode(model,n))return;'],
    ['||recycleOpen','',3],
    ['recycleOpen=false;','',4]
  ]);
  return assertNoEditorCode(source,'app');
}
export function offlineStyles(source){
  source=removeSection(source,'\n.node-port{','\n.node.branch{');
  source=removeSection(source,'\n.node.branch .node-port{','\n.node.branch::before');
  source=removeSection(source,'\n#lines .label-projection{','\n#lines .dimmed{');
  source=removeSection(source,'\n#edge-label-editor{','\n/* 浮动工具条、缩放与菜单。 */');
  source=apply(source,[["/* 回收站复用模块画布。 */\n",''],["#recycle-empty{position:absolute;top:45%;left:0;right:0;margin:0;color:var(--muted);text-align:center;pointer-events:none}\n",''],[".node-recycled .ref-label{max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n",'']]);
  return assertNoEditorCode(source,'style');
}
export function offlineIndex(source){
  source=removeSection(source,'<button id="rename-project"','</div><div id="view-switch"');
  source=removeSection(source,'<div id="edit-tools">','<div id="experience-tools"');
  source=apply(source,[
    ['<p id="recycle-empty" hidden>暂无已删除的内容</p>',''],
    ['<div id="node-image-menu" class="dropdown-menu editor-only" role="menu" aria-label="图片操作" hidden><button role="menuitem" data-action="replace-image"><span>替换图片</span></button></div>',''],
    ['<button id="viewer-image-trigger" class="editor-only" data-action="replace-current-image" title="替换图片（也可粘贴新图）" hidden>替换图片</button>',''],
    ['<input type="file" id="image-input" accept="image/png,image/jpeg,image/webp" multiple hidden>\n',''],
    ['<dialog id="image-replace-dialog" aria-labelledby="image-replace-title" aria-describedby="image-replace-description"><h2 id="image-replace-title">替换当前图片？</h2><p id="image-replace-description"></p><footer><button data-action="cancel-image-replacement" autofocus>取消</button><button class="primary" data-action="confirm-image-replacement">替换图片</button></footer></dialog>\n','']
  ]);
  return assertNoEditorCode(source,'index');
}
export function offlinePlayer(source){return assertNoEditorCode(replaceExact(source,'// 缩略预览分帧挂载，取消离屏任务，不让回收站同时创建大量 iframe。','// 缩略预览分帧挂载，并取消离屏任务。'),'player');}
function assertNoEditorCode(source,name){if(/recycl|回收站/i.test(source))throw new Error('离线代码仍包含回收站实现：'+name);return source;}

export function minifyCSS(css){
  let out='',i=0,n=css.length,quote='';
  while(i<n){
    const c=css[i];
    if(quote){
      out+=c;
      if(c==='\\'&&i+1<n){out+=css[++i];}
      else if(c===quote)quote='';
      i++;continue;
    }
    if(c==='"'||c==="'"){quote=c;out+=c;i++;continue;}
    if(c==='/'&&css[i+1]==='*'){
      i+=2;while(i<n&&!(css[i]==='*'&&css[i+1]==='/'))i++;i+=2;continue;
    }
    if(c==='\r'||c==='\n'||c==='\t'||c===' '){
      while(i<n&&(css[i]==='\r'||css[i]==='\n'||css[i]==='\t'||css[i]===' '))i++;
      const prev=out[out.length-1],next=css[i];
      if(prev&&next&&!/[{}:;,>~+(!]/.test(prev)&&!/[{}:;,>~+)]/.test(next))out+=' ';
      continue;
    }
    if(c===';'&&css[i+1]==='}'){i++;continue;}
    out+=c;i++;
  }
  return out.trim();
}

const regexPrevKeywords=new Set(['return','case','throw','in','of','typeof','void','delete','new','yield','await','else','do','export','default']);
export function minifyJS(source){
  const n=source.length;
  let out='',i=0,lastTok='',lastWord='',tplBraces=[];
  const isId=ch=>ch!==undefined&&(/[A-Za-z0-9_$\u0080-\uffff]/.test(ch));
  const expectsRegex=()=>lastTok===''||lastTok==='op'||(lastTok==='id'&&regexPrevKeywords.has(lastWord));
  while(i<n){
    const c=source[i];
    // Template literal continuation after closing '}' of ${...}
    if(c==='}'&&tplBraces.length&&tplBraces[tplBraces.length-1]===0){
      tplBraces.pop();
      out+='}';i++;
      while(i<n){
        const ch=source[i];
        if(ch==='\\'){out+=ch+(source[i+1]??'');i+=2;continue;}
        if(ch==='`'){out+='`';i++;lastTok='lit';break;}
        if(ch==='$'&&source[i+1]==='{'){out+='${';i+=2;tplBraces.push(0);lastTok='op';break;}
        out+=ch;i++;
      }
      continue;
    }
    if(c==='"'||c==="'"){
      const q=c;out+=q;i++;
      while(i<n){
        const ch=source[i];
        if(ch==='\\'){out+=ch+(source[i+1]??'');i+=2;continue;}
        out+=ch;i++;if(ch===q)break;
      }
      lastTok='lit';continue;
    }
    if(c==='`'){
      out+='`';i++;
      while(i<n){
        const ch=source[i];
        if(ch==='\\'){out+=ch+(source[i+1]??'');i+=2;continue;}
        if(ch==='`'){out+='`';i++;lastTok='lit';break;}
        if(ch==='$'&&source[i+1]==='{'){out+='${';i+=2;tplBraces.push(0);lastTok='op';break;}
        out+=ch;i++;
      }
      continue;
    }
    if(c==='/'&&source[i+1]==='/'){
      i+=2;while(i<n&&source[i]!=='\n')i++;continue;
    }
    if(c==='/'&&source[i+1]==='*'){
      i+=2;while(i<n&&!(source[i]==='*'&&source[i+1]==='/'))i++;i+=2;
      const prev=out[out.length-1],next=source[i];
      if(isId(prev)&&isId(next))out+=' ';
      continue;
    }
    if(c==='/'&&expectsRegex()){
      out+='/';i++;let inClass=false;
      while(i<n){
        const ch=source[i];
        if(ch==='\\'){out+=ch+(source[i+1]??'');i+=2;continue;}
        if(ch==='[')inClass=true;
        else if(ch===']')inClass=false;
        out+=ch;i++;
        if(ch==='/'&&!inClass)break;
      }
      while(i<n&&/[a-z]/i.test(source[i])){out+=source[i++];}
      lastTok='lit';continue;
    }
    if(c==='\r'||c==='\n'){
      while(i<n&&(source[i]==='\r'||source[i]==='\n'||source[i]===' '||source[i]==='\t'))i++;
      if(out.length&&out[out.length-1]!=='\n')out+='\n';
      continue;
    }
    if(c===' '||c==='\t'){
      while(i<n&&(source[i]===' '||source[i]==='\t'))i++;
      const prev=out[out.length-1],next=source[i];
      if(!prev||prev==='\n'||!next||next==='\n'||next==='\r')continue;
      if((isId(prev)&&isId(next))||(prev==='+'&&next==='+')||(prev==='-'&&next==='-')||(prev==='/'&&next==='*')||(prev==='/'&&next==='/')||(prev==='!'&&next==='='))out+=' ';
      else if(prev==='}'||prev===')'||prev===']'||prev===';'||prev===','||prev==='{'||prev==='('||prev==='['||prev===':'||prev==='='||prev==='?'||prev==='&'||prev==='|'||prev==='<'||prev==='>'||prev==='!'||prev==='~'||prev==='*'||prev==='%'||prev==='^')continue;
      else if(next==='{'||next==='}'||next==='('||next===')'||next==='['||next===']'||next===';'||next===','||next===':'||next==='?'||next==='='||next==='&'||next==='|'||next==='<'||next==='>'||next==='*'||next==='%'||next==='^')continue;
      else out+=' ';
      continue;
    }
    if(c==='{'&&tplBraces.length)tplBraces[tplBraces.length-1]++;
    if(c==='}'&&tplBraces.length)tplBraces[tplBraces.length-1]--;
    if(isId(c)){
      let start=i;while(i<n&&isId(source[i]))i++;
      const word=source.slice(start,i);
      out+=word;lastTok='id';lastWord=word;continue;
    }
    out+=c;i++;
    if(c===')'||c===']'||c==='}')lastTok='close';
    else lastTok='op';
  }
  return out.trim();
}
