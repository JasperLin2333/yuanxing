import {createEditorImageCache} from './editor-transfer.mjs';
import {handoffAncestors,handoffClean,collectHandoff,handoffDocument,handoffPrompt,createDOMPicker} from './handoff.mjs';
import {clone,migrateNodeState,isDeletedNode,offlineExportHTML,uid,escapeHTML as esc,validate,moduleNodes,orderedModuleNodes,canvasSections,overviewEdges,connectionKey,removeConnections,removeNodes,removeCanvasNodes,reconnectEdge,createLineBranch,connectNodes,nodesInRect,canvasSelection,snapNodeGroup,moveCanvasNodes,routeConnections,placeConnectionLabels,isBranch,History,markdown,expandHTML,readDescription,eligibleEdges,nextContext,initialNodeContext,connectionSides,connectionPoint,connectionPath,connectionDirections,adjustConnectionSegment,adjustConnectionCurvePoint,simplifyConnectionWaypoints,connectionSegmentSnap,canvasNodeWidth,canvasNodeHeight,canvasNodeType,thumbnailLayout,wheelZoomFactor,zoomCamera,restoreView,mergeProject,recycleNodes,recycleCanvasNodes,moveRecycleNodes,cutCanvasSelection,imagePasteTarget,replaceCanvasImage,canvasClipboardAssets,canvasPreviewSignature,canvasPreviewContent} from './core.mjs';
import {looseConnectionSide,requirementText,canvasExplanation,writeCanvasExplanation,connectionTarget,previewConnection,connectionDisplayPath,connectionPathSamples,connectionPathPointAt,connectionPathProject,connectionCrossArcs,alignCanvasNodes,distributeCanvasNodes,nudgeCanvasNodes,copyCanvasSelection,pasteCanvasSelection} from './core.mjs';
import {createLibrary,libraryStyles,reconcileCanvasCards,initializeCanvasThumbnail} from './library.mjs';
import {prototypeDocument,thumbnailHTML,flowEntries,cleanContext,createPreviewQueue,bindNativeDocument} from './player.mjs';
import {createProjectExtension} from './extension.mjs';
import {createUpdates} from './updates.mjs';
import {createDocumentView,exportDocumentMarkdown} from './document.mjs';
import {createSelect,closeSelects} from './select.mjs';
import {mountDocumentPrototype} from './document-player.mjs';
const $=s=>document.querySelector(s), boot=globalThis.YUANXING_BOOT||{};
const apiBase=boot.basePath||'';
const editorImages=boot.readonly?null:createEditorImageCache();
let baseModel,conflictData=null,pendingRuntimeVersion=null,loadedRuntimeVersion=boot.runtimeVersion;
let bundle,model,revision,token=boot.token,readonly=!!boot.readonly,dirty=false,saving=false,conflict=false,timer,saveFlight=null;
let moduleId,selected=null,current=null,mode=null,replaceImage=null,pendingImageReplacement=null;
let insertPoint=null,cancelConnection=null,exporting=false,exportCloseTimer,noticeTimer=null;
let flowContext={},spacePressed=false,activeCanvasGesture=null;
let flowClipboard=null,pasteCount=0,lineFrame=null,lastLinesSignature=null,lastSectionsSignature=null,lineTextContext=null,draggingLabelEdge=null;
let nodeOpenAfter=0,recycleOpen=false,sourceRefreshFlight=false;
const canvasPreviews=new WeakMap(),liveThumbCards=new Set(),visibleThumbCards=new Set(),MAX_LIVE_THUMBS=28;
const canvasLayers=new Map();
let previewObserver=null,gestureIdleTimer=null,viewportRectCache=null,activeNodesLayer=null,activeCardMap=new Map(),highlightedCards=new Set(),pendingCanvasFit=null,inspectorDirty=false,canvasReleaseTimer=null;
const previewQueue=createPreviewQueue({request:callback=>requestAnimationFrame(callback),cancel:id=>cancelAnimationFrame(id)});
function getNodesLayer(key){
  const root=$('#nodes');
  let layer=canvasLayers.get(key);
  if(!layer||layer.parentNode!==root){
    layer=document.createElement('div');layer.className='canvas-layer';layer.dataset.layer=key;layer.hidden=true;
    root.append(layer);canvasLayers.set(key,layer);
  }
  return layer;
}
function activeNodesHost(){return activeNodesLayer&&activeNodesLayer.isConnected?activeNodesLayer:$('#nodes');}
function evictAllThumbs(){
  for(const card of [...liveThumbCards]){
    if(card.isConnected){card.querySelector('.node-thumb')?.remove();canvasPreviews.delete(card);}
    liveThumbCards.delete(card);
  }
}
function pauseCanvasHeavyWork(){
  previewQueue.pause();
  $('#canvas-world')?.classList.add('canvas-gesturing');
  clearTimeout(gestureIdleTimer);
  gestureIdleTimer=setTimeout(()=>{gestureIdleTimer=null;viewportRectCache=null;$('#canvas-world')?.classList.remove('canvas-gesturing');previewQueue.resume();},140);
}
function evictOffscreenThumbs(){
  if(liveThumbCards.size<=MAX_LIVE_THUMBS)return;
  for(const old of liveThumbCards){
    if(liveThumbCards.size<=MAX_LIVE_THUMBS)break;
    if(visibleThumbCards.has(old))continue;
    if(old.isConnected){old.querySelector('.node-thumb')?.remove();canvasPreviews.delete(old);}
    liveThumbCards.delete(old);
  }
}
function stopPreviews(){previewObserver?.disconnect();previewObserver=null;previewQueue.clear();visibleThumbCards.clear();for(const card of [...liveThumbCards])if(!card.isConnected)liveThumbCards.delete(card);}
function updatePreview(card,n,pregrouped=null){
  if(!card.isConnected||current)return false;
  const annotations=pregrouped??model.annotations.filter(a=>a.node===n.id);
  const content=canvasPreviewContent(n,bundle),previous=canvasPreviews.get(card);
  const signature=JSON.stringify([n.kind,n.path,n.presentation,n.width,n.height,canvasNodeWidth(n),canvasNodeHeight(n),annotations,n.kind==='html'?initialNodeContext(model.contextDefaults||{},n):null]);
  if(previous?.content!==content||previous?.signature!==signature){card.querySelector('.node-thumb')?.remove();if(!isBranch(n)){const thumb=document.createElement('div');thumb.className='node-thumb';card.append(thumb);const drawPins=()=>{if(!thumb.isConnected)return;thumb.querySelectorAll('.canvas-pin').forEach(pin=>pin.remove());const layout=thumbnailLayout(n.width,n.height,canvasNodeWidth(n)-2,canvasNodeHeight(n)-43);annotations.forEach((a,i)=>{if(a.imagePath&&a.imagePath!==n.path)return;const point=positions[n.id]?.[a.id]||a.point;if(!point)return;const pin=document.createElement('button');pin.type='button';pin.className='canvas-pin';pin.textContent=i+1;pin.title=`查看标记 ${i+1}`+(a.selector&&positions[n.id]&&!positions[n.id][a.id]?'（关联元素未找到，显示原位置）':'');pin.setAttribute('aria-label',pin.title);pin.style.left=(layout.left+point[0]*n.width*layout.scale)+'px';pin.style.top=(layout.top+point[1]*n.height*layout.scale)+'px';pin.onclick=event=>{event.stopPropagation();selectAnnotation(a.id);};thumb.append(pin);});};frameFor(n,thumb,400/n.width,drawPins,{previewContent:content});drawPins();}canvasPreviews.set(card,{signature,content});return !isBranch(n)&&n.kind==='html';}
  else{const frame=card.querySelector('iframe'),image=card.querySelector('.node-thumb>img');if(frame&&frame.title!==n.title)frame.title=n.title;if(image&&image.alt!==n.title)image.alt=n.title;return false;}
}
function observePreviews(nodes,host=activeNodesHost()){
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const annByNode=new Map();
  for(const a of model.annotations)if(a.node){let list=annByNode.get(a.node);if(!list){list=[];annByNode.set(a.node,list);}list.push(a);}
  const getAnns=id=>annByNode.get(id)||[];
  if(typeof IntersectionObserver==='undefined'){for(const card of host.children)previewQueue.add(card,()=>updatePreview(card,byId.get(card.dataset.id),getAnns(card.dataset.id)));return;}
  previewObserver=new IntersectionObserver(entries=>{for(const entry of entries){const card=entry.target,n=byId.get(card.dataset.id);if(!n)continue;if(entry.isIntersecting){visibleThumbCards.add(card);const thumb=card.querySelector('.node-thumb');if(thumb){thumb.style.visibility='';liveThumbCards.delete(card);liveThumbCards.add(card);}previewQueue.add(card,()=>{const heavy=updatePreview(card,n,getAnns(n.id));if(card.querySelector('.node-thumb')){liveThumbCards.delete(card);liveThumbCards.add(card);evictOffscreenThumbs();}return heavy;});}else{visibleThumbCards.delete(card);previewQueue.remove(card);const thumb=card.querySelector('.node-thumb');if(thumb){thumb.style.visibility='hidden';liveThumbCards.delete(card);liveThumbCards.add(card);evictOffscreenThumbs();}}}},{root:$('#canvas-viewport'),rootMargin:'240px'});
  for(const card of host.children)previewObserver.observe(card);
}
let devMode=false,devPicker=null,devElement=null,devSnapshot=null,devOriginal=null;
let annotationEditor=null,annotationEditorId=null,annotationEditorNew=false;
let connectionLabelEditor=null,pendingModelRender=false;
let linesHidden=false,viewReady=false,viewTimer;
let zoomSensitivity=3.5;try{const saved=Number(localStorage.getItem('yuanxing-zoom-sensitivity'));if(saved>=.5&&saved<=6)zoomSensitivity=Math.round(saved*10)/10;}catch{}
let camera={x:30,y:30,scale:0.8},pageScale=1,noteFit=true,cameras={},positions={},frames={},missing=new Set(),inputGroup=null;
const history=new History();
let experience=boot.view==='prototype',activeFlow=null,experienceReturn=null;
let documentMode=boot.view==='document';
let imagePreviewStack=[];
const originalReadonly=readonly;
const offlineArtifactEl=originalReadonly?document.getElementById('yuanxing-artifact'):null;
const offlineSource=null;
let offlineShell=null;
if(originalReadonly){
  const raw=offlineArtifactEl?.textContent||'';
  if(offlineArtifactEl)offlineArtifactEl.textContent='__YX_ARTIFACT__';
  offlineShell='<!doctype html>'+document.documentElement.outerHTML;
  if(offlineArtifactEl)offlineArtifactEl.textContent=raw;
}
const zoomSelect=createSelect({label:'缩放比例',variant:'yx-select-zoom',placement:'top',options:[10,25,50,75,100,125,150,200,250].map(value=>({value,label:value+'%'})),value:'100',onChange:value=>{const percent=Number(value);if(percent>0)zoom(percent/100/(current?pageScale:camera.scale));}});$('#zoom-select').append(zoomSelect.element);
const experienceSelect=createSelect({label:'选择产品或平台',variant:'yx-select-experience',onChange:id=>{if(id!==activeFlow)startExperience(id);}});$('#experience-tools').append(experienceSelect.element);
document.body.classList.toggle('offline-share',originalReadonly);
const extensionHost={getState:()=>({model,frames,current,mode,pageScale,experience,n:node(current)}),node,openNode,measure,visibleRect,renderOverlays,renderInspector,download,exitExperience};
const projectExtension=createProjectExtension(extensionHost);
const updatesView=createUpdates({getModel:()=>model});
document.body.classList.toggle('declarative-pages',!!projectExtension?.declarative);
const library=createLibrary({rename:(...args)=>renameTitle(...args),openPage:id=>{if(recycleOpen)selectModule(node(id).module);openNode(id);},getModel:()=>model,getModule:()=>moduleId,getCurrent:()=>current,getSelected:()=>selected,getRecycleOpen:()=>recycleOpen,openRecycle,readonly,locateNode,selectModule,addModule,removeModule,moveModule});
const libraryStyle=document.createElement('style');libraryStyle.textContent=libraryStyles+(projectExtension?.styles||'');document.head.append(libraryStyle);
installControlTooltips();
installPanelHandles();
const pendingImages=new Set(),pendingDescriptionNodes=new Set(),richText=text=>markdown(text,bundle?.images||{});
const documentView=createDocumentView({root:$('#document-view'),model:()=>model,bundle:()=>bundle,readonly:originalReadonly,changeText:fn=>editField(fn),changeStructure:fn=>{inputGroup=null;edit(fn);},markdown:richText,sourceMarkdown:text=>markdown(text,bundle?.images||{},{sourceLines:true}),read:readDescription,explanation:explanationText,writeExplanation,notice,saveSource:saveDocumentText,
  mountPrototype:(n,viewport,block,options)=>mountDocumentPrototype({model:()=>model,bundle:()=>bundle,createExtension:overrides=>createProjectExtension({...extensionHost,...overrides}),...options},n,viewport,block)
});
let detailPosition=null;
function openDocument(){if(documentMode)return;if(experience)exitExperience();detailPosition=current?{id:current,scale:pageScale,x:$('#page-viewport').scrollLeft,y:$('#page-viewport').scrollTop}:null;if(devMode)toggleDeveloperMode(false);closeAnnotationEditor();cancelConnection?.();saveCanvasCamera();stopPreviews();clearTimeout(canvasReleaseTimer);canvasReleaseTimer=setTimeout(()=>{canvasReleaseTimer=null;if(documentMode)evictAllThumbs();},30000);$('#page-stage').replaceChildren();frames={};documentMode=true;$('#document-view').hidden=false;documentView.enter();renderAll();}
let panels={sidebar:true,inspector:!matchMedia('(max-width:720px)').matches};
try{const saved=JSON.parse(localStorage.getItem('yuanxing-panels')||'null');if(saved)for(const key of Object.keys(panels))if(typeof saved[key]==='boolean')panels[key]=saved[key];}catch{/* 文件分享页可能禁用本地偏好存储。 */}
function renderPanels(){
  const layout=$('.layout');for(const [key,open] of Object.entries(panels)){layout.classList.toggle(`${key}-collapsed`,!open);$('#'+key).hidden=!open;const isOutline=documentMode&&key==='sidebar',visible=isOutline?documentView.isOutlineOpen():open,button=document.querySelector(`[data-action="panel-${key}"]`),label=(visible?'收起':'展开')+(key==='sidebar'?(isOutline?'文档目录':'模块目录'):'页面说明');button.setAttribute('aria-expanded',String(visible));button.setAttribute('aria-controls',isOutline?'yuanxing-document-outline':key);button.setAttribute('aria-label',label);button.title=label;}
}
function togglePanel(key){if(documentMode&&key==='sidebar'){documentView.toggleOutline();renderPanels();return;}if(panels[key]&&$('#'+key).contains(document.activeElement))document.querySelector(`[data-action="panel-${key}"]`).focus();panels[key]=!panels[key];renderPanels();if(key==='sidebar'&&panels[key])library.syncSelection(true);if(key==='inspector'&&panels[key]&&typeof inspectorDirty!=='undefined'&&inspectorDirty)renderInspector();try{localStorage.setItem('yuanxing-panels',JSON.stringify(panels));}catch{}resizePage();}
function installPanelHandles(){
  const layout=$('.layout'),storage='yuanxing-panel-widths';
  let widths={};
  try{const stored=JSON.parse(localStorage.getItem(storage));if(stored&&typeof stored==='object')widths=stored;}catch{}
  const save=()=>{try{localStorage.setItem(storage,JSON.stringify(widths));}catch{}};
  for(const side of ['sidebar','inspector']){
    const left=side==='sidebar',min=left?176:224,max=left?440:540,sign=left?1:-1;
    const handle=document.createElement('div'),panel=$('#'+side);
    handle.className='panel-handle '+side+'-handle';handle.tabIndex=0;
    handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');
    handle.setAttribute('aria-controls',side);handle.setAttribute('aria-label',left?'调整目录宽度':'调整说明宽度');
    handle.setAttribute('aria-valuemin',min);handle.setAttribute('aria-valuemax',max);
    layout.append(handle);
    const apply=value=>{
      const width=Math.round(Math.min(max,Math.max(min,value)));
      widths[side]=width;layout.style.setProperty('--preferred-'+side,width+'px');
      handle.setAttribute('aria-valuenow',width);
    };
    if(Number.isFinite(widths[side]))apply(widths[side]);
    else handle.setAttribute('aria-valuenow',left?232:288);
    let drag;
    handle.onpointerdown=e=>{
      if(e.button!==0||drag)return;
      e.preventDefault();handle.setPointerCapture(e.pointerId);
      drag={x:e.clientX,width:panel.offsetWidth,id:e.pointerId};
      layout.classList.add('resizing-panels');
    };
    handle.onpointermove=e=>{
      if(drag?.id===e.pointerId)apply(drag.width+sign*(e.clientX-drag.x));
    };
    handle.onlostpointercapture=()=>{
      if(!drag)return;
      drag=null;layout.classList.remove('resizing-panels');save();resizePage();
    };
    handle.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      apply(e.key==='Home'?min:e.key==='End'?max:panel.offsetWidth+sign*(e.key==='ArrowRight'?12:-12));
      save();resizePage();
    };
    handle.ondblclick=()=>{
      delete widths[side];layout.style.removeProperty('--preferred-'+side);
      handle.setAttribute('aria-valuenow',panel.offsetWidth);save();resizePage();
    };
  }
}
function installControlTooltips(){
  const tip=document.createElement('div');tip.id='control-tooltip';tip.className='control-tooltip';tip.setAttribute('role','tooltip');tip.hidden=true;document.body.append(tip);let target=null,timer=null,nativeTitle=null;
  const hide=()=>{clearTimeout(timer);tip.hidden=true;if(target){if(nativeTitle!==null&&!target.hasAttribute('title'))target.setAttribute('title',nativeTitle);const refs=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id&&id!==tip.id);if(refs.length)target.setAttribute('aria-describedby',refs.join(' '));else target.removeAttribute('aria-describedby');}target=null;nativeTitle=null;};
  document.addEventListener('pointerover',event=>{const button=event.target.closest('button,summary,select');if(button===target)return;hide();if(!button)return;const label=(button.getAttribute('title')||button.getAttribute('aria-label')||button.querySelector('span')?.textContent||button.textContent||'').replace(/\s+/g,' ').trim();if(!label)return;
    target=button;nativeTitle=button.getAttribute('title');if(nativeTitle!==null)button.removeAttribute('title');timer=setTimeout(()=>{if(!target?.isConnected){hide();return;}const visible=target.textContent.trim(),caption=target.querySelector('.library-module-title')||target;if(visible&&visible===label&&caption.scrollWidth<=caption.clientWidth+1){if(nativeTitle===label)nativeTitle=null;hide();return;}const layer=target.closest('dialog[open]')||document.body;if(tip.parentNode!==layer)layer.append(tip);tip.textContent=label;tip.hidden=false;const r=target.getBoundingClientRect(),width=tip.offsetWidth,height=tip.offsetHeight;tip.style.left=Math.max(8,Math.min(innerWidth-width-8,r.left+(r.width-width)/2))+'px';tip.style.top=Math.max(8,r.bottom+height+12<innerHeight?r.bottom+8:r.top-height-8)+'px';const refs=new Set((target.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean));refs.add(tip.id);target.setAttribute('aria-describedby',[...refs].join(' '));},280);},true);
  document.addEventListener('pointerout',event=>{if(target&&!target.contains(event.relatedTarget))hide();},true);
  document.addEventListener('pointerdown',hide,true);document.addEventListener('keydown',hide,true);document.addEventListener('scroll',hide,true);window.addEventListener('blur',hide);
}
let _nodeMapArr=null,_nodeMapLen=-1,_nodeMap=null;
function node(id){if(!id||!model?.nodes)return undefined;if(_nodeMapArr!==model.nodes||_nodeMapLen!==model.nodes.length){_nodeMapArr=model.nodes;_nodeMapLen=model.nodes.length;_nodeMap=new Map(model.nodes.map(n=>[n.id,n]));}const hit=_nodeMap.get(id);if(hit&&hit.id===id)return hit;return model.nodes.find(n=>n.id===id);} function outgoing(id){const edges=model.edges.filter(e=>e.from===id&&!e.diagram&&!isDeletedNode(model,node(e.from))&&!isDeletedNode(model,node(e.to))),doc=current===id&&frames[id]?.isConnected?frames[id].contentDocument:null;return doc&&projectExtension?.outgoing?projectExtension.outgoing(edges,doc,id):edges;}
function nodeResource(n){return n.kind==='image'?bundle.images?.[n.path]||bundle.resources[n.id]:bundle.resources[n.id];}
const recycleCameraKey='@recycle';
function activeCanvasNodes(){return recycleOpen?recycleCanvasNodes(model):moduleNodes(model,moduleId);}
function activeCameraKey(){return recycleOpen?recycleCameraKey:moduleId;}
function saveCanvasCamera(){cameras[activeCameraKey()]=clone(camera);}
function moveActiveNodes(m,positions){return recycleOpen?moveRecycleNodes(m,positions):moveCanvasNodes(m,moduleId,positions);}
function selectedNodeIds(){return selected?.type==='nodes'?selected.ids:selected?.type==='node'?[selected.id]:[];}
function selectNodes(ids){
  const visible=new Set(activeCanvasNodes().map(n=>n.id));ids=[...new Set(ids)].filter(id=>visible.has(id));
  const before=selectedNodeIds();if((selected?.type==='node'||selected?.type==='nodes'||!selected)&&before.length===ids.length&&before.every((id,i)=>id===ids[i]))return;
  selected=ids.length>1?{type:'nodes',ids}:ids.length?{type:'node',id:ids[0]}:null;
  library.syncSelection();renderInspector();highlightCards();drawLines();
}
function selectCanvasNode(event,n,card){
  if(spacePressed||event.button===1)return;if(event.button!==0)return;$('#canvas-viewport').focus({preventScroll:true});
  const ids=[n.id];
  if(event.shiftKey&&!readonly){event.preventDefault();event.stopPropagation();const before=selectedNodeIds(),remove=ids.every(id=>before.includes(id));selectNodes(remove?before.filter(id=>!ids.includes(id)):[...before,...ids]);return;}
  if(!selectedNodeIds().includes(n.id))selectNodes(ids);dragNode(event,n,card);
}
function deleteSelectedNodes(ids=selectedNodeIds()){
  if(readonly||!ids.length)return;activeCanvasGesture?.();closeAnnotationEditor();
  edit(m=>{moveRecycleNodes(m,[]);if(recycleOpen)removeNodes(m,ids);else removeCanvasNodes(m,moduleId,ids);selected=null;current=null;});$('#canvas-viewport').focus({preventScroll:true});
}
function deleteIconButton(label,onclick){const button=document.createElement('button');button.className='tool-icon danger';button.title=label;button.setAttribute('aria-label',label);button.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>';button.onclick=onclick;return button;}
function nodeDeleteButton(ids=selectedNodeIds()){const refs=recycleOpen?[]:ids.filter(id=>node(id)?.module!==moduleId),branches=ids.length&&ids.every(id=>isBranch(node(id)));return deleteIconButton(refs.length===ids.length?'移除当前画布引用':branches?'移除分叉点并接回连线':ids.length>1?'删除选中节点及其标记':'删除节点及其标记',()=>deleteSelectedNodes(ids));}
function viewKey(){return `yuanxing-view:${originalReadonly?'share':'edit'}:${location.pathname}:${model.title}`;}
function saveView(){if(!viewReady||!model||!moduleId)return;try{localStorage.setItem(viewKey(),JSON.stringify({moduleId,current:recycleOpen?null:current,camera:recycleOpen?cameras[moduleId]||{x:30,y:30,scale:.8}:camera,cameras:{...cameras,[activeCameraKey()]:camera},flowContext,linesHidden,view:documentMode?'document':experience?'prototype':'review',activeFlow,documentPosition:documentView.capturePosition()}));}catch{/* 存储不可用时仍可查看和编辑。 */}}
function rememberView(){if(!viewReady)return;clearTimeout(viewTimer);viewTimer=setTimeout(saveView,350);}
function renderLineVisibility(){const button=document.querySelector('[data-action="toggle-lines"]'),label=linesHidden?'显示连线':'隐藏连线';button.setAttribute('aria-label',label);button.title=label;button.setAttribute('aria-pressed',String(linesHidden));$('#lines').toggleAttribute('hidden',linesHidden);$('#canvas-world').classList.toggle('lines-hidden',linesHidden);button.hidden=!!current||recycleOpen;selectionTools();if(!linesHidden&&!current)drawLines();}
function edgeEditingBlocked(){return readonly||!!current||recycleOpen||linesHidden;}
function selectionTools(){$('#canvas-world').classList.toggle('multi-selecting',selectedNodeIds().length>1);updateAnnotationButton();}
function deleteSelectedConnection(){
  const id=selected?.type==='edge'?selected.id:selected?.type==='annotation'?model.annotations.find(a=>a.id===selected.id)?.edge:null;if(readonly||!id)return;
  if(!model.edges.some(e=>e.id===id))return;
  edit(m=>{removeConnections(m,[id]);selected=null;});
  if(!current)$('#canvas-viewport').focus({preventScroll:true});
}
function closeNotice(){clearTimeout(noticeTimer);noticeTimer=null;$('#message').hidden=true;}
function notice(text,actions=[],kind='info'){
  closeNotice();const message=$('#message');message.dataset.kind=kind;message.hidden=false;message.replaceChildren(document.createTextNode(text));
  for(const [label,fn] of actions){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;message.append(b);}
  const close=document.createElement('button');close.type='button';close.className='message-close';close.textContent='×';close.title='关闭提示';close.setAttribute('aria-label','关闭提示');close.onclick=closeNotice;message.append(close);
  if(kind!=='restore'&&kind!=='save'&&kind!=='source'&&kind!=='prototype-update')noticeTimer=setTimeout(closeNotice,5000);
}
let fadeStatus,sourceWrites=0;
function saveStatus(failed=false){
  const el=$('#save-state');if(!el||originalReadonly)return;
  clearTimeout(fadeStatus);el.classList.remove('faded');
  el.textContent=conflict?'有冲突':failed?'未保存':saving||sourceWrites?'保存中…':dirty?'待保存':'已保存';
  if(el.textContent==='已保存')fadeStatus=setTimeout(()=>el.classList.add('faded'),1800);
}
function updateHistoryButtons(){
  document.querySelector('[data-action="undo"]').disabled=!history.past.length&&!documentView.hasPendingChanges();
  document.querySelector('[data-action="redo"]').disabled=!history.future.length;
}
function edit(fn,render=true,group=null,{background=false}={}){if(readonly&&(!background||originalReadonly))return;history.push(model,{group});fn(model);if(!recycleOpen&&group?.startsWith('nudge:'))history.compactMove(model);dirty=true;updateHistoryButtons();scheduleSave();if(render)renderAll();}
function editField(fn){if(readonly)return;if(inputGroup!==document.activeElement){history.push(model);inputGroup=document.activeElement;}fn(model);dirty=true;updateHistoryButtons();scheduleSave();}
function editInspectedValue(read,write,path,value,previous){
  const current=read(model);
  if(current===undefined){conflict=true;notice('当前内容已被删除，输入尚未保存。',[['导出我的输入',()=>download(value,'未保存的输入.txt','text/plain')],['放弃输入',()=>{conflict=false;renderAll();if(dirty)scheduleSave();}]],'save');return;}
  if(!conflict&&current!==previous&&current!==value){const remote=clone(model),baseline=clone(model),persisted=clone(baseModel);write(baseline,previous);history.push(model);write(model,value);dirty=true;updateHistoryButtons();showCollaborationConflict({model:remote,revision,conflicts:[path],persisted,field:{read,write}},model,baseline);return;}
  editField(m=>write(m,value));
}
function scheduleSave(){saveStatus();clearTimeout(timer);timer=setTimeout(save,600);}
function showCollaborationConflict(data,snapshot,baseline){
  conflict=true;conflictData={base:clone(baseline),local:clone(snapshot),remote:clone(data.model),revision:data.revision,conflicts:data.conflicts,...(data.persisted?{persisted:clone(data.persisted)}:{}),...(data.field?{field:data.field}:{})};
  const backup=()=>download(JSON.stringify({...conflictData,local:model},null,2),'工作台双方修改.json','application/json');
  notice('同一内容被同时修改：'+data.conflicts.slice(0,3).join('、')+'。请选择冲突内容，其他独立修改会一起保留。',[
    ['保留我的冲突项',()=>resolveCollaborationConflict('local')],['采用外部冲突项',()=>resolveCollaborationConflict('remote')],['导出双方修改',backup]
  ],'save');
}
function resolveCollaborationConflict(prefer){
  if(!conflictData)return;const data=conflictData,chosen=mergeProject(data.base,model,data.remote,{prefer});
  if(data.field)data.field.write(chosen.model,data.field.read(prefer==='local'?model:data.remote));
  const errors=validate(chosen.model);if(errors.length){notice('合并后存在关联冲突：'+errors.join('；'),[['导出双方修改',()=>download(JSON.stringify({...data,local:model},null,2),'工作台双方修改.json','application/json')]],'save');return;}
  history.push(model);model=chosen.model;baseModel=clone(data.persisted||data.remote);revision=data.revision;conflict=false;conflictData=null;dirty=true;renderAll();scheduleSave();
}
async function save(){
  if(saveFlight)return saveFlight;
  if(originalReadonly||!dirty||conflict)return;
  const errors=validate(model);if(errors.length){updateHistoryButtons();saveStatus(true);notice(errors.join('；'),[],'save');return;}
  let failed=false;saving=true;saveStatus();const snapshot=clone(model),baseline=clone(baseModel);saveFlight=(async()=>{
  try{const r=await fetch(apiBase+'/api/project',{method:'PUT',headers:{'Content-Type':'application/json','Authorization':`Bearer ${token}`},body:JSON.stringify({revision,model:snapshot,baseModel:baseline})});const data=await r.json();
    while(connectionLabelEditor)await connectionLabelEditor.done;
    if(r.status===409&&data.model&&data.conflicts){showCollaborationConflict(data,snapshot,baseline);return;}
    if(r.status===409){conflict=true;throw new Error('项目已被外部修改，当前编辑内容仍保留。');}if(!r.ok)throw new Error(data.error||'保存失败');
    const saved=data.model||snapshot,combined=mergeProject(snapshot,model,saved);revision=data.revision;baseModel=clone(saved);
    if(combined.conflicts.length){showCollaborationConflict({model:saved,revision,conflicts:combined.conflicts},model,snapshot);return;}
    const changed=JSON.stringify(model)!==JSON.stringify(combined.model);if(changed)history.rebase(snapshot,saved);model=combined.model;dirty=JSON.stringify(model)!==JSON.stringify(saved);updateHistoryButtons();if(changed)pendingModelRender=true;if($('#message').dataset.kind==='save')$('#message').hidden=true;if(dirty)scheduleSave();
  }
  catch(error){failed=true;updateHistoryButtons();const backup=['导出我的修改',()=>download(JSON.stringify(model,null,2),'工作台未保存修改.json','application/json')];notice(error.message,conflict?[backup,['重新载入',()=>{if(confirm('重新载入会替换当前编辑内容。请先导出需要保留的修改。'))reload();}]]:[['重试',save],backup],'save');}
  finally{saving=false;saveStatus(failed);saveFlight=null;flushModelRender();}
  })();return saveFlight;
}
async function reload(render=true){
  const transfer=editorImages.request(),initial=boot.initialProject;
  delete boot.initialProject;
  const r=await (initial||fetch(apiBase+'/api/project',{headers:transfer.headers,signal:globalThis.AbortSignal?.timeout?.(60000)}));
  if(!r.ok)throw new Error(await r.text());
  bundle=transfer.decode(await r.json());
  model=bundle.model;baseModel=clone(model);flowContext=clone(model.contextDefaults||{});revision=bundle.revision;dirty=conflict=false;conflictData=null;history.clear();updateHistoryButtons();$('#message').hidden=true;moduleId=model.modules.some(m=>m.id===moduleId)?moduleId:model.entryModule||model.modules[0]?.id;if(render)renderAll();}
async function saveDocumentText(change){
  sourceWrites++;saveStatus();let failed=true;
  try{
    const result=await writeDocumentText(change);
    if(result.inverse&&!change.historyToken){
      inputGroup=null;
      history.push({sourceStep:result.inverse});
      updateHistoryButtons();
    }
    failed=false;
    if(result.restoreToken&&!conflict){
      const {id,key}=change,version=result.documentSourceVersions[key];
      notice('已删除正文行',[['恢复',async()=>{
        try{
          await documentView.flush();
          await saveDocumentText({id,key,version,restoreToken:result.restoreToken});
          documentView.invalidateSource();documentView.render();notice('已恢复正文行');
        }catch(error){notice('恢复失败，原文可能已更新。'+error.message,[],'source');}
      }]],'restore');
    }
    return result;
  }finally{sourceWrites--;saveStatus(failed);}
}
async function writeDocumentText(change){
  if(originalReadonly)throw new Error('请在本地工作台修改需求正文。');
  if(saveFlight)await saveFlight;await save();if(dirty||conflict)throw new Error('工作台修改尚未保存，请先处理保存提示。');
  const baseline=clone(model),response=await fetch(apiBase+'/api/document/source',{method:change.removeLine?'DELETE':'PUT',headers:{'Content-Type':'application/json','Authorization':`Bearer ${token}`},body:JSON.stringify(change)}),data=await response.json();
  while(connectionLabelEditor)await connectionLabelEditor.done;
  if(!response.ok)throw new Error(data.error||'文字未保存');
  Object.assign(bundle.documentSources,data.documentSources);Object.assign(bundle.documentSourceVersions,data.documentSourceVersions);
  Object.assign(bundle.documentImagePaths||={},data.documentImagePaths);
  for(const [before,after] of Object.entries(data.keyChanges))if(before!==after){delete bundle.documentSources[before];delete bundle.documentSourceVersions[before];delete bundle.documentImagePaths[before];}
  const combined=mergeProject(baseline,model,data.model),changed=JSON.stringify(model)!==JSON.stringify(combined.model);baseModel=clone(data.model);revision=data.revision;
  if(combined.conflicts.length)showCollaborationConflict({model:data.model,revision,conflicts:combined.conflicts},model,baseline);
  else{if(JSON.stringify(baseline)!==JSON.stringify(data.model))history.rebase(baseline,data.model,!!change.historyToken);model=combined.model;bundle.model=model;dirty=JSON.stringify(model)!==JSON.stringify(baseModel);if(changed)pendingModelRender=true;if(dirty)scheduleSave();}
  updateHistoryButtons();if(!conflict&&$('#message').dataset.kind==='save')$('#message').hidden=true;flushModelRender();return data;
}
// 正文与画布共用时间顺序。反向写回成功之前不移动历史游标。
let historyQueue=Promise.resolve();
function queueHistory(name){
  historyQueue=historyQueue.then(async()=>{
    if(readonly)return;
    if(documentView.hasPendingChanges())await documentView.flush();
    const stack=name==='undo'?history.past:history.future,entry=stack.at(-1);
    if(!entry)return;
    inputGroup=null;
    if(entry.sourceStep){
      const root=$('#document-view');
      root.inert=true;
      try{
        const result=await saveDocumentText(entry.sourceStep);
        history.completeSource(name,entry,result.inverse);
        documentView.invalidateSource();
        if($('#message').dataset.kind==='restore')closeNotice();
      }finally{root.inert=false;}
    }else{
      model=history[name](model);bundle.model=model;dirty=true;selected=null;scheduleSave();
    }
    updateHistoryButtons();renderAll();
  }).catch(error=>notice((name==='undo'?'撤销':'重做')+'失败：'+error.message,[],'source'));
  return historyQueue;
}
function sourceHistoryEvent(event){
  if(readonly||!documentMode||event.defaultPrevented||event.isComposing||!event.target.closest('[data-source-line]'))return;
  let name;
  if(event.type==='keydown'&&(event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==='z')name=event.shiftKey?'redo':'undo';
  if(event.inputType==='historyUndo')name='undo';
  if(event.inputType==='historyRedo')name='redo';
  if(name){event.preventDefault();queueHistory(name);}
}
function installSourceHistory(){
  document.addEventListener('keydown',sourceHistoryEvent,true);
  document.addEventListener('beforeinput',sourceHistoryEvent,true);
  document.addEventListener('input',event=>{
    if(event.target.closest('[data-source-line]'))updateHistoryButtons();
  });
}
function sidebar(){
  $('#project-title').textContent=model.title;
  if(!originalReadonly)syncProjectTitle();
  library.renderSidebar($('#sidebar'));
}
function openRecycle(){activeCanvasGesture?.();cancelConnection?.();closeAnnotationEditor();saveCanvasCamera();current=null;selected=null;mode=null;recycleOpen=true;camera=clone(cameras[recycleCameraKey]||{x:30,y:30,scale:.55});renderAll();$('#canvas-viewport').focus({preventScroll:true});}
function moveModule(id,beforeId){if(readonly||id===beforeId)return;edit(m=>{const from=m.modules.findIndex(v=>v.id===id);if(from<0)return;const [item]=m.modules.splice(from,1),at=beforeId?m.modules.findIndex(v=>v.id===beforeId):-1;m.modules.splice(at<0?m.modules.length:at,0,item);});}
function removeModule(id){
  if(readonly||!model.modules.some(m=>m.id===id))return;activeCanvasGesture?.();cancelConnection?.();closeAnnotationEditor();
  edit(m=>{
    const removed=new Set(m.nodes.filter(n=>n.module===id).map(n=>n.id));removeNodes(m,[...removed]);
    m.modules=m.modules.filter(v=>v.id!==id);if(m.groups)m.groups=m.groups.filter(g=>g.module!==id);
    delete m.referencePositions?.[id];
    if(!m.modules.length)m.modules.push({id:uid('module'),title:'新模块'});
    if(m.entryModule===id)m.entryModule=m.modules[0].id;
    if(current&&removed.has(current)){current=null;mode=null;}
    if(selected?.type==='node'&&removed.has(selected.id)||selected?.type==='edge'&&!m.edges.some(e=>e.id===selected.id)||selected?.type==='annotation'&&!m.annotations.some(a=>a.id===selected.id))selected=null;
    if(selected?.type==='nodes'){const ids=selected.ids.filter(value=>!removed.has(value));selected=ids.length>1?{type:'nodes',ids}:ids.length?{type:'node',id:ids[0]}:null;}
  });
}
function fitSelection(ids=selectedNodeIds(),nodes=null){if(current||!ids.length)return;const ns=(nodes||activeCanvasNodes()).filter(n=>ids.includes(n.id));if(!ns.length)return;const v=$('#canvas-viewport'),left=Math.min(...ns.map(n=>n.x)),top=Math.min(...ns.map(n=>n.y)),width=Math.max(...ns.map(n=>n.x+canvasNodeWidth(n)))-left,height=Math.max(...ns.map(n=>n.y+canvasNodeHeight(n)))-top,headroom=0;camera.scale=Math.max(.08,Math.min(1.2,(v.clientWidth-96)/width,(v.clientHeight-headroom-120)/height));camera.x=(v.clientWidth-width*camera.scale)/2-left*camera.scale;camera.y=headroom+(v.clientHeight-headroom-height*camera.scale)/2-top*camera.scale;transform();}
function locateNode(id){let n=node(id);if(n?.overview===false)n=node(n.overviewAlias);if(!n||isDeletedNode(model,n)||n.overview===false||isBranch(n))return;closeAnnotationEditor();if(moduleId!==n.module||current||recycleOpen){saveCanvasCamera();recycleOpen=false;moduleId=n.module;current=null;selected={type:'node',id:n.id};mode=null;flowContext=clone(model.contextDefaults||{});camera=clone(cameras[n.module]||{x:30,y:30,scale:.8});pendingCanvasFit=[n.id];renderAll();return;}selectNodes([n.id]);fitSelection([n.id]);}
function selectAnnotation(id){if(annotationEditorId!==id)annotationEditor?.commit?.();const a=model.annotations.find(v=>v.id===id);if(!a)return;const target=a.node||model.edges.find(e=>e.id===a.edge)?.from;if(target){const n=node(target);if(n&&moduleId!==n.module)selectModule(n.module);if(current!==target)openNode(target);}selected={type:'annotation',id};if(!panels.inspector)togglePanel('inspector');renderInspector();renderOverlays();openAnnotationEditor(id);}
function closeAnnotationEditor(){
  const id=annotationEditorId,removeNew=annotationEditorNew;annotationEditor?.remove();annotationEditor=null;annotationEditorId=null;annotationEditorNew=false;inputGroup=null;
  if(removeNew&&model.annotations.some(a=>a.id===id)){edit(m=>{m.annotations=m.annotations.filter(a=>a.id!==id);selected=current?{type:'node',id:current}:null;},false);renderInspector();renderOverlays();}
}
function positionAnnotationEditor(){if(!annotationEditor)return;const a=model.annotations.find(v=>v.id===annotationEditorId);if(!a||a.node&&a.node!==current){closeAnnotationEditor();return;}const pin=$('#page-stage').querySelector(`[data-pin="${annotationEditorId}"]`);if(!pin){annotationEditor.hidden=true;return;}const point=pin.getBoundingClientRect(),viewport=$('#page-viewport').getBoundingClientRect();if(point.bottom<viewport.top||point.top>viewport.bottom||point.right<viewport.left||point.left>viewport.right){annotationEditor.hidden=true;return;}annotationEditor.hidden=false;const width=Math.max(160,Math.min(340,viewport.width-24));annotationEditor.style.width=width+'px';let left=point.right+12;if(left+width>viewport.right-12)left=point.left-width-12;annotationEditor.style.left=Math.max(viewport.left+12,Math.min(left,viewport.right-width-12))+'px';const height=annotationEditor.offsetHeight;annotationEditor.style.top=Math.max(viewport.top+12,Math.min(point.top,viewport.bottom-height-12))+'px';}
function openAnnotationEditor(id,{isNew=false}={}){
  const a=model.annotations.find(v=>v.id===id);if(!a)return;if(annotationEditorId===id&&annotationEditor){positionAnnotationEditor();annotationEditor.querySelector('textarea')?.focus();return;}
  closeAnnotationEditor();annotationEditorId=id;annotationEditorNew=isNew;annotationEditor=document.createElement('div');annotationEditor.className='annotation-editor';annotationEditor.setAttribute('role','dialog');annotationEditor.setAttribute('aria-label','标记说明');
  if(readonly){const text=document.createElement('div');text.className='markdown';text.innerHTML=richText(a.text);annotationEditor.append(text);const close=document.createElement('button');close.textContent='关闭';close.onclick=closeAnnotationEditor;annotationEditor.append(close);}
  else{
    const input=document.createElement('textarea');input.rows=3;input.placeholder='输入说明';input.setAttribute('aria-label','标记说明');input.value=a.text||'';annotationEditor.append(input);
    const footer=document.createElement('footer'),remove=deleteIconButton('删除标记',()=>{annotationEditorNew=false;deleteAnnotation(id);}),spacer=document.createElement('span'),cancel=document.createElement('button'),save=document.createElement('button');spacer.className='spacer';cancel.className='annotation-editor-cancel';cancel.textContent='取消';cancel.onclick=closeAnnotationEditor;save.className='annotation-editor-save';save.textContent='保存';
    const commit=()=>{if(!input.value.trim()){closeAnnotationEditor();return;}const owner=model.annotations.find(v=>v.id===id);if(owner&&owner.text!==input.value)edit(m=>{m.annotations.find(v=>v.id===id).text=input.value;},false);annotationEditorNew=false;closeAnnotationEditor();renderInspector();renderOverlays();};
    annotationEditor.commit=()=>{if(input.value.trim()&&input.value!==a.text)commit();else closeAnnotationEditor();};
    const dialog=annotationEditor;
    input.onblur=()=>queueMicrotask(()=>{
      if(dialog===annotationEditor&&document.activeElement?.tagName==='IFRAME')dialog.commit();
    });
    save.onclick=commit;
    input.onkeydown=event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Escape'||event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();event.stopPropagation();if(event.key==='Escape')closeAnnotationEditor();else commit();}};footer.append(remove,spacer,cancel,save);annotationEditor.append(footer);
  }
  document.body.append(annotationEditor);positionAnnotationEditor();if(!readonly)requestAnimationFrame(()=>annotationEditor?.querySelector('textarea')?.focus());
}
const contextIcons={left:'M4 4v16M8 7h12M8 17h8',centerX:'M12 3v18M4 7h16M7 17h10',right:'M20 4v16M4 7h12M8 17h8',top:'M4 4h16M7 8v12M17 8v8',centerY:'M3 12h18M7 4v16M17 7v10',bottom:'M4 20h16M7 4v12M17 8v8',spaceX:'M3 4v16M21 4v16M9 7v10M15 7v10M3 12h18',spaceY:'M4 3h16M4 21h16M7 9h10M7 15h10M12 3v18',focus:'M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5',open:'M14 3h7v7M21 3 10 14M21 14v7H3V3h7'};
function contextButton(icon,label,fn){const button=document.createElement('button');button.className='tool-icon';button.title=label;button.setAttribute('aria-label',label);button.innerHTML=`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${contextIcons[icon]||contextIcons.focus}"/></svg>`;button.onclick=fn;return button;}
function copySelection(){const ids=selectedNodeIds();if(!ids.length||readonly)return null;flowClipboard=copyCanvasSelection(model,moduleId,ids,{recycle:recycleOpen});Object.assign(flowClipboard,canvasClipboardAssets(flowClipboard,bundle),{projectKey:boot.projectKey||bundle?.projectKey,sourceExtension:!!projectExtension});pasteCount=0;return flowClipboard;}
function writeCanvasClipboard(event,clipboard){
  if(!event.clipboardData||!clipboard?.nodes?.length)return false;
  try{event.clipboardData.setData('text/plain','YUANXING_SELECTION\n'+JSON.stringify(clipboard));event.preventDefault();return true;}catch{notice('未能写入剪贴板，请重试。');return false;}
}
function importClipboardSelection(clipboard,point,target){
  const job=(async()=>{try{const response=await fetch(apiBase+'/api/clipboard/import',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${token}`},body:JSON.stringify(clipboard)}),data=await response.json();if(!response.ok)throw new Error(data.error||'资源导入失败');pasteSelection(data,point,target);}
  catch(error){notice('无法跨项目粘贴：'+error.message+' 如果之前使用了剪切，请回到来源项目粘贴找回所选内容并核对连线。',[],'save');}})();pendingImages.add(job);job.finally(()=>pendingImages.delete(job));return job;
}
function pasteSelection(clipboard=flowClipboard,point=null,target={module:moduleId,bin:recycleOpen}){
  if(originalReadonly||!clipboard?.nodes?.length)return;if(!model.modules.some(m=>m.id===target.module)){notice('目标模块已删除，无法粘贴。');return;}
  const errors=validate({version:1,nodeStateVersion:clipboard.nodeStateVersion,title:'复制内容',modules:[{id:'clipboard',title:'复制内容'}],nodes:clipboard.nodes.map(n=>{const value={...n,module:'clipboard'};delete value.section;return value;}),edges:clipboard.edges||[],annotations:clipboard.annotations||[],rules:clipboard.rules||{}});if(errors.length){notice('无法粘贴流程：'+errors.join('；'));return;}
  if(!clipboard.projectKey||clipboard.projectKey!==(boot.projectKey||bundle?.projectKey))return importClipboardSelection(clipboard,point||defaultInsertPoint(),target);
  pasteCount++;let position=point||defaultInsertPoint();const size=[Math.max(...clipboard.nodes.map(n=>n.x+canvasNodeWidth(n))),Math.max(...clipboard.nodes.map(n=>n.y+canvasNodeHeight(n)))],existing=target.bin?recycleCanvasNodes(model):moduleNodes(model,target.module),active=!readonly&&!documentMode&&!current&&moduleId===target.module&&recycleOpen===target.bin;
  position=[position[0]+(pasteCount-1)*24,position[1]+(pasteCount-1)*24];if(existing.some(n=>position[0]<n.x+canvasNodeWidth(n)+24&&position[0]+size[0]+24>n.x&&position[1]<n.y+canvasNodeHeight(n)+24&&position[1]+size[1]+24>n.y))position=[position[0],Math.max(...existing.map(n=>n.y+canvasNodeHeight(n)+64))];
  edit(m=>{const ids=pasteCanvasSelection(m,target.module,clipboard,position,{recycle:target.bin});ids.forEach((id,i)=>{const source=clipboard.nodes[i];if(source&&clipboard.resources?.[source.id])bundle.resources[id]=clipboard.resources[source.id];});Object.assign(bundle.images,clipboard.images||{});Object.assign(bundle.fragments,clipboard.fragments||{});if(active){const visible=ids.filter(id=>target.bin||m.nodes.find(n=>n.id===id)?.overview!==false);selected=visible.length>1?{type:'nodes',ids:visible}:visible.length?{type:'node',id:visible[0]}:null;current=null;}},active,null,{background:true});
  if(active)fitSelection();else{pendingModelRender=true;notice('内容已粘贴到原目标模块。');}
}
function duplicateSelection(){const ns=activeCanvasNodes().filter(n=>selectedNodeIds().includes(n.id));if(!ns.length)return;const copy=copySelection();pasteSelection(copy,[Math.max(...ns.map(n=>n.x+canvasNodeWidth(n)))+64,Math.min(...ns.map(n=>n.y))]);}
function selectionControls(pane){
  const ids=selectedNodeIds();if(readonly||!ids.length||current||recycleOpen)return;
  const toolGroup=(label,className)=>{const section=document.createElement('section');section.className='context-tool-group';const heading=document.createElement('span');heading.className='context-tool-label';heading.textContent=label;const row=document.createElement('div');row.className=`context-tools ${className}`;row.setAttribute('role','group');row.setAttribute('aria-label',label);section.append(heading,row);pane.append(section);return row;};
  if(ids.length>1){
    const align=toolGroup('对齐','align-tools');for(const [mode,icon,label] of [['left','left','左对齐'],['center-x','centerX','水平居中对齐'],['right','right','右对齐'],['top','top','顶部对齐'],['center-y','centerY','垂直居中对齐'],['bottom','bottom','底部对齐']])align.append(contextButton(icon,label,()=>edit(m=>alignCanvasNodes(m,moduleId,ids,mode))));
    const distribute=toolGroup('等间距','distribute-tools');for(const [axis,icon,label] of [['x','spaceX','横向等间距'],['y','spaceY','纵向等间距']]){const button=contextButton(icon,label,()=>edit(m=>distributeCanvasNodes(m,moduleId,ids,axis)));button.disabled=ids.length<3;distribute.append(button);}
  }
}
function addModule(){
  if(readonly)return;activeCanvasGesture?.();cancelConnection?.();saveCanvasCamera();recycleOpen=false;inputGroup=null;
  const id=uid('module');let title='新模块',number=2;while(model.modules.some(m=>m.title===title))title=`新模块 ${number++}`;
  edit(m=>{m.modules.push({id,title});moduleId=id;current=null;selected=null;mode=null;insertPoint=null;flowContext=clone(m.contextDefaults||{});camera={x:30,y:30,scale:.8};});
  if(!panels.inspector)togglePanel('inspector');const input=$('#inspector input');input?.focus();input?.select();
}
function selectModule(id){if(id===moduleId&&!current&&recycleOpen===false)return;closeAnnotationEditor();saveCanvasCamera();recycleOpen=false;moduleId=id;current=null;selected=null;mode=null;flowContext=clone(model.contextDefaults||{});camera=clone(cameras[id]||{x:30,y:30,scale:.8});pendingCanvasFit=cameras[id]?null:'all';renderAll();}
let canvasControlScale=null,lastZoomPercent=null;
function transform(){
  const world=$('#canvas-world');
  world.style.transform=`translate3d(${camera.x}px,${camera.y}px,0) scale(${camera.scale})`;
  if(camera.scale!==canvasControlScale){
    canvasControlScale=camera.scale;
    world.style.setProperty('--port-scale',handleUnit());
    const linesEl=$('#lines'),layers=linesEl?.yuanxingLayers;
    if(layers){
      if(layers.markers)for(const marker of layers.markers)positionArrow(marker);
      else linesEl.querySelectorAll('marker').forEach(positionArrow);
      const controls=layers.controls;
      if(controls&&controls.childNodes.length){
        controls.querySelectorAll('.edge-endpoint-control').forEach(positionEndpoint);
        controls.querySelectorAll('.edge-bend').forEach(positionBend);
      }
    }
  }
  const percent=Math.round((current?pageScale:camera.scale)*100);
  if(percent!==lastZoomPercent){lastZoomPercent=percent;zoomSelect.setValue(String(percent),percent+'%');}
  rememberView();if(annotationEditor)positionAnnotationEditor();
}
function visibleRect(frame,el){
  const doc=frame.contentDocument,win=frame.contentWindow;
  let r=el.getBoundingClientRect(),left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(win.innerWidth,r.right),bottom=Math.min(win.innerHeight,r.bottom);
  for(let parent=el;parent;parent=parent.parentElement){const style=win.getComputedStyle(parent);if(style.visibility==='hidden'||style.display==='none'||Number(style.opacity)===0)return null;if(parent!==el){const clip=parent.getBoundingClientRect();if(/hidden|auto|scroll|clip/.test(style.overflowX)){left=Math.max(left,clip.left);right=Math.min(right,clip.right);}if(/hidden|auto|scroll|clip/.test(style.overflowY)){top=Math.max(top,clip.top);bottom=Math.min(bottom,clip.bottom);}}}
  if(right<=left||bottom<=top)return null;
  const hit=doc.elementFromPoint((left+right)/2,(top+bottom)/2);if(!hit||!el.contains(hit))return null;
  return {x:left,y:top,width:right-left,height:bottom-top};
}
function measure(frame,n){const doc=frame.contentDocument;if(!doc)return;
  const map={};
  for(const e of outgoing(n.id))if(e.selector){

    try{const el=doc.querySelector(e.selector);if(el){if(projectExtension?.skipMeasurement?.(el)){missing.delete(e.id);continue;}const r=visibleRect(frame,el);if(r){map[e.id]=[r.x/n.width,r.y/n.height,r.width/n.width,r.height/n.height];missing.delete(e.id);}else if(!e.prototypeAction&&!el.getBoundingClientRect().width)missing.add(e.id);}else if(!e.prototypeAction)missing.add(e.id);}catch{if(!e.prototypeAction)missing.add(e.id);}
  }
  for(const a of model.annotations.filter(a=>a.node===n.id&&a.selector)){try{const el=doc.querySelector(a.selector);if(el){const r=el.getBoundingClientRect(),off=a.offset||[.5,.5];if(r.width&&r.height){map[a.id]=[(r.x+r.width*off[0])/n.width,(r.y+r.height*off[1])/n.height];missing.delete(a.id);}else missing.add(a.id);}else missing.add(a.id);}catch{missing.add(a.id);}}
  positions[n.id]=map;
}
function fitNoteThumbnail(box,n){
  box.style.width=n.width+'px';box.style.maxHeight='none';const fit=()=>{const layout=thumbnailLayout(n.width,Math.max(n.height,box.scrollHeight),canvasNodeWidth(n)-2,canvasNodeHeight(n)-43);Object.assign(box.style,{position:'absolute',left:layout.left+'px',top:layout.top+'px',transform:`scale(${layout.scale})`,transformOrigin:'0 0'});};fit();requestAnimationFrame(()=>{if(box.isConnected)fit();});for(const img of box.querySelectorAll('img'))if(!img.complete)img.addEventListener('load',fit,{once:true});
}
function frameFor(n,container,scale,onload,{staged=false,previewContent}={}){
  const thumbnail=container.classList.contains('node-thumb'),layout=thumbnail?thumbnailLayout(n.width,n.height,canvasNodeWidth(n)-2,canvasNodeHeight(n)-43):null;if(layout)scale=layout.scale;
  if(n.kind==='note'){const box=document.createElement('div');box.className='note-preview markdown';box.innerHTML=previewContent??richText(n.description);container.append(box);if(thumbnail)fitNoteThumbnail(box,n);else if(container.id==='page-stage')prepareNote(box,n);onload?.();return;}
  if(n.kind==='image'){const img=document.createElement('img');img.alt=n.title;img.src=nodeResource(n)||'';container.append(img);onload?.();return;}
  const frame=document.createElement('iframe');frame.title=n.title;frame.className='page-frame';frame.tabIndex=thumbnail?-1:0;if(staged){frame.style.opacity='0';frame.style.pointerEvents='none';}
  frame.style.width=n.width+'px';frame.style.height=n.height+'px';frame.style.transform=`scale(${scale})`;if(layout){frame.style.left=layout.left+'px';frame.style.top=layout.top+'px';}
  const html=previewContent??expandHTML(bundle.resources[n.id]||'<p>页面资源不存在</p>',bundle.fragments||{});
  if(thumbnail||projectExtension?.declarative||devMode){frame.setAttribute('sandbox','allow-same-origin');frame.tabIndex=thumbnail||(!experience&&!(projectExtension?.nativeInteraction&&projectExtension?.nodeNativeInteraction))?-1:0;frame.srcdoc=thumbnailHTML(devMode&&devSnapshot?.id===n.id?devSnapshot.html:html);if(!thumbnail)frames[n.id]=frame;}
  else{
    frame.setAttribute('sandbox','allow-scripts');frame.dataset.bridge=uid('frame');frames[n.id]=frame;
    frame.srcdoc=prototypeDocument(html,{token:frame.dataset.bridge,trackEditing:!originalReadonly&&!experience,width:n.width,height:n.height,context:flowContext,edges:outgoing(n.id).map(({id,selector,when})=>({id,selector,when})),annotations:model.annotations.filter(a=>a.node===n.id&&a.selector).map(({id,selector,offset})=>({id,selector,offset}))});
  }
  if(staged){frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');}
  frame.onload=()=>{if(!frame.isConnected)return;frame.dataset.yxReady='true';if(projectExtension?.declarative&&!devMode)projectExtension.layout?.(frame.contentDocument,n);if(thumbnail)initializeCanvasThumbnail(frame.contentDocument,initialNodeContext(model.contextDefaults||{},n));if(projectExtension?.declarative||(thumbnail&&model.annotations?.some(a=>a.node===n.id&&a.selector)))measure(frame,n);onload?.(frame);};container.append(frame);
}
function canvas(){
  devPicker?.destroy();devPicker=null;devElement=null;devOriginal=null;renderHandoffTools();
  clearTimeout(canvasReleaseTimer);canvasReleaseTimer=null;
  stopPreviews();const ns=activeCanvasNodes(),layerKey=activeCameraKey(),host=getNodesLayer(layerKey);
  if(activeNodesLayer&&activeNodesLayer!==host)activeNodesLayer.hidden=true;
  const validLayers=new Set(model.modules.map(m=>m.id));validLayers.add('@recycle');
  for(const [k,el] of canvasLayers)if(!validLayers.has(k)){el.remove();canvasLayers.delete(k);}
  host.hidden=false;activeNodesLayer=host;
  missing.clear();frames={};$('#page-stage').replaceChildren();
  const selSet=new Set(selectedNodeIds()),modTitles=recycleOpen?new Map(model.modules.map(m=>[m.id,m.title||''])):null;
  reconcileCanvasCards(host,ns,(n,existing)=>{
    const card=existing||document.createElement('article'),branch=isBranch(n),type=canvasNodeType(n),w=canvasNodeWidth(n)+'px',h=canvasNodeHeight(n)+'px',l=n.x+'px',t=n.y+'px';
    card._yxNode=n;
    const nextClass=`node ${branch?'branch':''} ${n.reference?'reference':''} ${selSet.has(n.id)?'selected':''}${type==='mobile'?' node-mobile':''}${recycleOpen?' node-recycled':''}`;
    if(card.className!==nextClass)card.className=nextClass;
    if(card.dataset.id!==n.id)card.dataset.id=n.id;
    if(card.style.width!==w)card.style.width=w;
    if(card.style.height!==h)card.style.height=h;
    if(card.style.left!==l)card.style.left=l;
    if(card.style.top!==t)card.style.top=t;
    if(!existing){
      card.onclick=event=>event.stopPropagation();card.ondragstart=event=>event.preventDefault();
      card.onpointerdown=event=>{if(!event.target.closest('button'))selectCanvasNode(event,card._yxNode,card);};
      card.ondblclick=event=>{event.stopPropagation();
        if(event.button!==0||spacePressed||event.shiftKey||event.target.closest('button')||performance.now()<nodeOpenAfter)return;event.preventDefault();activeCanvasGesture?.();openNode(card._yxNode.id);};
    }
    const refText=recycleOpen?(modTitles.get(n.module)||''):n.reference?'关联页面':'',headerSig=n.title+'\0'+refText;
    let header=card._yxHeader||card.querySelector('.node-header');
    if(!header){header=document.createElement('div');header.className='node-header';card.prepend(header);card._yxHeader=header;}
    if(card._yxHeaderSig!==headerSig){card._yxHeaderSig=headerSig;header.title=n.title;header.innerHTML=`<span>${esc(n.title)}</span>${refText?`<span class="ref-label">${esc(refText)}</span>`:''}`;}
    // 分叉点只在尚未使用的方向放连接点，避免四个点围着一个点。
    const usedSides=branch?new Set(model.edges.filter(e=>e.from===n.id||e.to===n.id).map(e=>e.from===n.id?e.fromSide:e.toSide).filter(Boolean)):new Set(),portSides=usedSides.size<4?connectionSides.filter(side=>!usedSides.has(side)):connectionSides;
    const portSig=readonly||recycleOpen?'':portSides.join(',')+':'+n.title;
    if(card._yxPortSig!==portSig){
      card._yxPortSig=portSig;
      card.querySelectorAll('.node-port').forEach(port=>port.remove());
      if(!readonly&&!recycleOpen)for(const side of portSides){const port=document.createElement('button');port.className='node-port';port.dataset.side=side;port.setAttribute('aria-label',`从「${n.title}」${{top:'上',right:'右',bottom:'下',left:'左'}[side]}侧拖动连线`);port.title='拖到目标页面，或点一下再选目标。Esc 取消';port.onpointerdown=event=>dragConnection(event,card._yxNode,side);port.onclick=event=>event.stopPropagation();card.append(port);}
    }
    return card;
  });
  activeCardMap=new Map();highlightedCards=new Set();
  for(const card of host.children){activeCardMap.set(card.dataset.id,card);if(card.classList.contains('selected'))highlightedCards.add(card);}
  const fitRequest=pendingCanvasFit;pendingCanvasFit=null;
  if(fitRequest==='all')fit(ns);
  else if(Array.isArray(fitRequest))fitSelection(fitRequest,ns);
  else transform();
  observePreviews(ns,host);drawLines();
}
function renderSections(){const sections=recycleOpen?[]:canvasSections(model,moduleId),signature=JSON.stringify(sections);if(signature===lastSectionsSignature)return;lastSectionsSignature=signature;const host=$('#canvas-sections');host.replaceChildren();for(const section of sections){const box=document.createElement('div');box.className='canvas-section';Object.assign(box.style,{left:section.x+'px',top:section.y+'px',width:section.width+'px',height:section.height+'px'});const title=document.createElement('strong');title.textContent=section.title;box.append(title);host.append(box);}}
function highlightCards(){
  const ids=new Set(selectedNodeIds());
  for(const card of highlightedCards)if(!ids.has(card.dataset.id)||!card.isConnected){card.classList.remove('selected');highlightedCards.delete(card);}
  for(const id of ids){const card=activeCardMap.get(id);if(card&&!highlightedCards.has(card)){card.classList.add('selected');highlightedCards.add(card);}}
}
function drawLines(){
  if(lineFrame!==null)return;lineFrame=requestAnimationFrame(()=>{lineFrame=null;paintLines();});
}
function paintLines(){
  if(cancelConnection||current)return;
  renderSections();const svg=$('#lines');if(recycleOpen){if(svg.childNodes.length)svg.replaceChildren();lastLinesSignature=null;return;}if(linesHidden)return;
  const ns=activeCanvasNodes(),visible=new Set(ns.map(n=>n.id));
  const edges=overviewEdges(model).filter(e=>visible.has(e.from)&&visible.has(e.to));
  const annotationEdge=model.annotations.find(a=>a.id===selected?.id)?.edge;
  const focused=selected?.type==='edge'?selected.id:annotationEdge;
  const grouped=new Map();
  for(const e of edges){
    const key=connectionKey(e);
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key).push(e);
  }
  const primary=group=>group.find(e=>e.id===focused)||group[0];
  const representatives=[...grouped.values()].map(primary);
  const geometryKey=JSON.stringify([moduleId,representatives.map(e=>e.id),ns.map(n=>[n.id,n.x,n.y,canvasNodeWidth(n),canvasNodeHeight(n),n.title,n.presentation,!!n.reference]),edges.map(e=>[e.id,e.from,e.to,e.fromSide,e.toSide,e.fromAnchor,e.toAnchor,e.waypoints,e.label,e.condition,e.labelT,e.labelPosition,e.lineType,e.lineStyle,e.arrow])]);
  const selectionKey=JSON.stringify([selected,readonly,annotationEdge,typeof draggingLabelEdge==='undefined'?null:draggingLabelEdge]);
  if(lastLinesSignature?.geometryKey===geometryKey&&lastLinesSignature.selectionKey===selectionKey)return;
  if(!svg.yuanxingLayers||!svg.childNodes.length){
    const markers=[['arrow','var(--wire-color)','end'],['arrow-active','var(--green)','end'],['arrow-start','var(--wire-color)','start'],['arrow-start-active','var(--green)','start']].map(([id,color,dir])=>`<marker id="${id}" viewBox="0 0 10 10" refX="${dir==='end'?8.5:1.5}" refY="5" markerWidth="${9/camera.scale}" markerHeight="${9/camera.scale}" markerUnits="userSpaceOnUse" orient="auto"><path d="${dir==='end'?'M2 1.8L8.2 5L2 8.2':'M8 1.8L1.8 5L8 8.2'}" fill="none" stroke="${color}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></marker>`).join('');
    svg.innerHTML=`<defs>${markers}</defs>`;
    const layers=Array.from({length:3},()=>document.createElementNS('http://www.w3.org/2000/svg','g'));svg.append(...layers);svg.yuanxingLayers={paths:layers[0],labels:layers[1],controls:layers[2],markers:svg.querySelectorAll?[...svg.querySelectorAll('marker')]:null,views:new Map(),fontFamily:null,textWidths:new Map()};
  }
  const {paths:pathsLayer,labels:labelLayer,controls:controlsLayer,views}=svg.yuanxingLayers,kept=new Set();controlsLayer.replaceChildren();
  let geometry=svg.yuanxingLayers.geometry;
  if(geometry?.key!==geometryKey){
    const lines=routeConnections(ns,representatives,{scope:moduleId});
    const routes=new Map(lines.map(line=>[connectionKey(line.edge),line]));
    const textContext=lineTextContext??=document.createElement('canvas').getContext('2d');
    const fontFamily=svg.yuanxingLayers.fontFamily??=(getComputedStyle(svg).fontFamily||'sans-serif');
    textContext.font=`12px ${fontFamily}`;
    const textWidths=svg.yuanxingLayers.textWidths??=new Map();
    const measureText=text=>{let w=textWidths.get(text);if(w===undefined){w=textContext.measureText(text).width;if(textWidths.size>=1000)textWidths.clear();textWidths.set(text,w);}return w;};
    const labels=placeConnectionLabels(lines,ns,measureText);
    const crossings=typeof connectionCrossArcs==='function'?connectionCrossArcs(lines,ns,labels):null;
    const displayPaths=new Map();
    for(const line of lines){
      const cross=crossings?.get(line.edge.id)||null;
      displayPaths.set(line.edge.id,cross?connectionDisplayPath(line.route.points,8,ns,line.route.lineType,cross):connectionDisplayPath(line.route.points,8,ns,line.route.lineType));
    }
    geometry={key:geometryKey,routes,labels,crossings,displayPaths};
    svg.yuanxingLayers.geometry=geometry;
  }
  const {routes,labels,displayPaths}=geometry;
  // 只沿分叉点延伸至相邻页面，选中节点时不重算线路，也不淡化孤立节点所在的整张画布。
  const related=new Set();
  if(selected?.type==='node'){
    const pending=new Set([selected.id]);
    for(const id of pending)for(const [key,line] of routes){
      if(line.from.id!==id&&line.to.id!==id)continue;
      related.add(key);
      const other=line.from.id===id?line.to:line.from;
      if(isBranch(other))pending.add(other.id);
    }
  }
  for(const edges of grouped.values()){const e=primary(edges),line=routes.get(connectionKey(e));if(!line)continue;
    const {from,to,fromSide,toSide,start,end,route}=line;
    const select=()=>{selected={type:'edge',id:e.id};$('#canvas-viewport').focus({preventScroll:true});highlightCards();renderInspector();drawLines();};
    const key=edges[0].id;kept.add(key);let view=views.get(key);
    if(!view){view={path:document.createElementNS('http://www.w3.org/2000/svg','path'),hit:document.createElementNS('http://www.w3.org/2000/svg','path')};view.path.classList.add('flow');view.hit.classList.add('flow-hit');view.hit.setAttribute('tabindex','0');view.hit.setAttribute('role','button');pathsLayer.append(view.hit,view.path);views.set(key,view);}
    const adjacent=related.has(connectionKey(e)),muted=related.size>0&&!adjacent;
    const {path,hit}=view,active=adjacent||edges.some(e=>focused===e.id);
    const display=displayPaths.get(line.edge.id);
    const pointsTo=id=>edges.some(v=>v.arrow==='both'||v.arrow!=='none'&&v.to===id);
    const showEnd=!isBranch(to)&&pointsTo(e.to),showStart=!isBranch(from)&&pointsTo(e.from);
    const setMarkers=on=>{path.setAttribute('marker-end',showEnd?`url(#${on?'arrow-active':'arrow'})`:'none');path.setAttribute('marker-start',showStart?`url(#${on?'arrow-start-active':'arrow-start'})`:'none');};
    const markerKey=`${showEnd?1:0}:${showStart?1:0}:${active?1:0}`,ariaLabel=(from.title||'分叉点')+' → '+(to.title||'分叉点')+'，'+(e.condition||e.label||'连线')+(readonly?'':'，双击编辑名称'),dashed=e.lineStyle==='dashed';
    if(path.dataset.edge!==e.id){path.dataset.edge=hit.dataset.edge=e.id;}
    if(view.lastActive!==active){view.lastActive=active;path.classList.toggle('selected',active);}
    if(view.lastMuted!==muted){view.lastMuted=muted;path.classList.toggle('muted',muted);}
    if(view.lastDashed!==dashed){view.lastDashed=dashed;path.classList.toggle('dashed',dashed);}
    if(view.lastDisplay!==display){view.lastDisplay=display;path.classList.remove('blocked');path.setAttribute('d',display);hit.setAttribute('d',display);}
    if(view.lastMarkerKey!==markerKey){view.lastMarkerKey=markerKey;setMarkers(active);}
    if(view.lastAriaLabel!==ariaLabel){view.lastAriaLabel=ariaLabel;hit.setAttribute('aria-label',ariaLabel);}
    path.onclick=hit.onclick=select;path.onpointermove=hit.onpointermove=null;
    path.onpointerenter=hit.onpointerenter=()=>{path.classList.add('hovered');setMarkers(true);};path.onpointerleave=hit.onpointerleave=()=>{path.classList.remove('hovered');setMarkers(active);};
    path.ondblclick=hit.ondblclick=event=>editConnectionLabel(e.id,event);hit.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();select();editConnectionLabel(e.id,event);}};
    const placement=labels.get(line.edge.id);let labelProj=null;
    if(placement){const {box,rows,leader}=placement;
      if(!view.labelGroup){const group=document.createElementNS('http://www.w3.org/2000/svg','g'),background=document.createElementNS('http://www.w3.org/2000/svg','rect'),label=document.createElementNS('http://www.w3.org/2000/svg','text');group.classList.add('edge-label');label.classList.add('label');label.setAttribute('text-anchor','middle');group.append(background,label);labelLayer.append(group);Object.assign(view,{labelGroup:group,background,label,lastLabelSig:null});}
      const {labelGroup:group,background,label}=view;if(group.dataset.edge!==e.id)group.dataset.edge=e.id;if(view.lastLabelActive!==active){view.lastLabelActive=active;group.classList.toggle('selected',active);}if(view.lastLabelMuted!==muted){view.lastLabelMuted=muted;group.classList.toggle('muted',muted);}group.onclick=select;group.ondblclick=event=>editConnectionLabel(e.id,event);if(!readonly)group.onpointerdown=event=>dragEdgeLabel(event,e.id);
      if(leader){if(!view.leader){view.leader=document.createElementNS('http://www.w3.org/2000/svg','path');view.leader.classList.add('label-leader');labelLayer.append(view.leader);}if(view.lastLeader!==leader){view.lastLeader=leader;view.leader.setAttribute('d',leader);}}else if(view.leader){view.leader.remove();view.leader=null;view.lastLeader=null;}
      const labelSig=`${box.x},${box.y},${box.width},${box.height}|${rows.join('\n')}`;
      if(view.lastLabelSig!==labelSig){
        view.lastLabelSig=labelSig;
        for(const key of ['x','y','width','height'])background.setAttribute(key,box[key]);label.dataset.edge=e.id;
        const previous=[...label.childNodes];rows.forEach((text,i)=>{const row=previous[i]||document.createElementNS('http://www.w3.org/2000/svg','tspan');row.setAttribute('x',box.x+box.width/2);row.setAttribute('y',box.y+17+i*18);if(row.textContent!==text)row.textContent=text;if(!previous[i])label.append(row);});for(const row of previous.slice(rows.length))row.remove();
      }else if(label.dataset.edge!==e.id)label.dataset.edge=e.id;
      group.onpointerenter=()=>{labelProj?.classList.add('active');};group.onpointerleave=()=>{if(typeof draggingLabelEdge==='undefined'||draggingLabelEdge!==e.id)labelProj?.classList.remove('active');};
    }else if(view.labelGroup){view.labelGroup.remove();view.labelGroup=null;view.lastLabelSig=null;view.leader?.remove();view.leader=null;view.lastLeader=null;}
    if(!readonly&&selected?.type==='edge'&&selected.id===e.id){
      const geometry=document.createElementNS('http://www.w3.org/2000/svg','g');geometry.classList.add('edge-geometry-controls');
      if(placement?.anchor){
        labelProj=document.createElementNS('http://www.w3.org/2000/svg','circle');labelProj.classList.add('label-projection');labelProj.dataset.edge=e.id;
        if(typeof draggingLabelEdge!=='undefined'&&draggingLabelEdge===e.id)labelProj.classList.add('active');
        const unit=typeof handleUnit==='function'?handleUnit():1/camera.scale;
        labelProj.setAttribute('cx',placement.anchor[0]);labelProj.setAttribute('cy',placement.anchor[1]);labelProj.setAttribute('r',3.5*unit);
        geometry.append(labelProj);
      }
      if(route.lineType==='curve'){
        const turnPts=Array.isArray(e.waypoints)?e.waypoints:[];
        turnPts.forEach((pt,idx)=>{
          const g=document.createElementNS('http://www.w3.org/2000/svg','g');g.classList.add('edge-curve-control');
          const hitC=document.createElementNS('http://www.w3.org/2000/svg','circle'),dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
          hitC.classList.add('edge-curve-hit');dot.classList.add('edge-curve-handle');
          Object.assign(g.dataset,{x:pt[0],y:pt[1]});positionCurveHandle(hitC,pt,12);positionCurveHandle(dot,pt,5);
          const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent='拖动调整曲线拐点；双击移除拐点';
          g.append(title,hitC,dot);g.onpointerdown=event=>dragEdgeCurvePoint(event,e.id,idx,false);g.onclick=event=>event.stopPropagation();g.ondblclick=event=>{event.stopPropagation();removeEdgeCurvePoint(e.id,idx);};geometry.append(g);
        });
        (route.spanMidpoints||[]).forEach((pt,idx)=>{
          const g=document.createElementNS('http://www.w3.org/2000/svg','g');g.classList.add('edge-curve-mid-control');
          const hitC=document.createElementNS('http://www.w3.org/2000/svg','circle'),dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
          hitC.classList.add('edge-curve-hit');dot.classList.add('edge-curve-mid');
          positionCurveHandle(hitC,pt,11);positionCurveHandle(dot,pt,4);
          const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent='拖动添加并调整曲线拐点';
          g.append(title,hitC,dot);g.onpointerdown=event=>dragEdgeCurvePoint(event,e.id,idx,true);g.onclick=event=>event.stopPropagation();geometry.append(g);
        });
      }else if(!e.lineType||e.lineType==='polyline'){
        for(let i=0;i<route.points.length-1;i++){
          const a=route.points[i],b=route.points[i+1],segLen=Math.hypot(b[0]-a[0],b[1]-a[1]),isEnd=i===0||i===route.points.length-2;
          if(segLen<(route.points.length===2?32:isEnd?40:16))continue;
          const horiz=a[1]===b[1];let bx=(a[0]+b[0])/2,by=(a[1]+b[1])/2,placePill=true;
          if(placement?.box){
            const box=placement.box,u=handleUnit(),pad=6*u;
            if(horiz&&by>=box.y-pad&&by<=box.y+box.height+pad&&bx+10*u>box.x&&bx-10*u<box.x+box.width){
              const lo=Math.min(a[0],b[0]),hi=Math.max(a[0],b[0]),lSpan=Math.min(hi,box.x-pad)-lo,rSpan=hi-Math.max(lo,box.x+box.width+pad);
              if(Math.max(lSpan,rSpan)>=18*u)bx=lSpan>=rSpan?(lo+box.x-pad)/2:(box.x+box.width+pad+hi)/2;else placePill=false;
            }else if(!horiz&&bx>=box.x-pad&&bx<=box.x+box.width+pad&&by+10*u>box.y&&by-10*u<box.y+box.height){
              const lo=Math.min(a[1],b[1]),hi=Math.max(a[1],b[1]),tSpan=Math.min(hi,box.y-pad)-lo,bSpan=hi-Math.max(lo,box.y+box.height+pad);
              if(Math.max(tSpan,bSpan)>=18*u)by=tSpan>=bSpan?(lo+box.y-pad)/2:(box.y+box.height+pad+hi)/2;else placePill=false;
            }
          }
          const segment=document.createElementNS('http://www.w3.org/2000/svg','g'),area=document.createElementNS('http://www.w3.org/2000/svg','path'),control=document.createElementNS('http://www.w3.org/2000/svg','rect');
          segment.classList.add('edge-segment-control');area.classList.add('edge-segment-hit');area.setAttribute('d',`M${a.join(',')} L${b.join(',')}`);
          segment.style.cursor=horiz?'row-resize':'col-resize';
          const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent='拖动调整折线（按住 Alt 取消对齐；双击手柄恢复自动路径）';segment.append(title,area);
          if(placePill){control.classList.add('edge-bend');Object.assign(control.dataset,{x:bx,y:by,horizontal:String(horiz)});positionBend(control);control.ondblclick=event=>{event.stopPropagation();clearEdgeWaypoints(e.id);};segment.append(control);}
          segment.onpointerdown=event=>dragEdgeSegment(event,e.id,route.points,i,fromSide,toSide);segment.onclick=event=>event.stopPropagation();area.ondblclick=event=>editConnectionLabel(e.id,event);geometry.append(segment);
        }
      }
      controlsLayer.append(geometry);
      for(const endpoint of ['from','to']){
        const source=endpoint==='from',point=source?start:end,side=source?fromSide:toSide,fixedAnchor=source?(e.toAnchor||null):(e.fromAnchor||null),handle=document.createElementNS('http://www.w3.org/2000/svg','g'),label=source?'拖动起点，可贴靠页面边框任意位置或换节点':'拖动终点，可贴靠页面边框任意位置或换节点';
        handle.classList.add('edge-endpoint-control');Object.assign(handle.dataset,{edge:e.id,endpoint,x:point[0],y:point[1],side,branch:String(isBranch(source?from:to))});handle.setAttribute('role','button');handle.setAttribute('tabindex','0');handle.setAttribute('aria-label',label);
        for(const className of ['edge-endpoint-hit','edge-endpoint']){const circle=document.createElementNS('http://www.w3.org/2000/svg','circle');circle.classList.add(className);handle.append(circle);}positionEndpoint(handle);
        const begin=event=>{handle.classList.add('active');dragConnection(event,source?to:from,source?toSide:fromSide,e,endpoint,null,fixedAnchor);};handle.onpointerdown=begin;handle.onclick=event=>event.stopPropagation();handle.onkeydown=event=>{if(['Enter',' '].includes(event.key))begin(event);};
        const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent=label;handle.append(title);controlsLayer.append(handle);
      }
    }
  }
  for(const [key,view] of views)if(!kept.has(key)){view.path.remove();view.hit.remove();view.labelGroup?.remove();view.leader?.remove();views.delete(key);}lastLinesSignature={geometryKey,selectionKey};
}
function edgeGeometryGesture(event,id,update,onFinish){
  if(readonly||event.button!==0||spacePressed)return;event.preventDefault();event.stopPropagation();activeCanvasGesture?.();
  const start=canvasPoint(event),related=new Set([id]);
  let moved=false,frame=null,pending=null,undoSnapshot=null;
  const originals=new Map();
  function applyPoint(e){
    const point=canvasPoint(e);
    if(!moved&&Math.hypot(point[0]-start[0],point[1]-start[1])*camera.scale<3)return false;
    const owners=model.edges.filter(v=>related.has(v.id)),next=owners.map(owner=>clone(owner));
    for(const owner of next)if(update(owner,point,start,e)===false)return false;
    if(next.every((owner,i)=>JSON.stringify(owner)===JSON.stringify(owners[i])))return false;
    if(!moved){
      for(const owner of owners)originals.set(owner.id,clone(owner));
      history.push(model);undoSnapshot=history.past.at(-1);moved=true;
    }
    next.forEach((owner,i)=>{for(const k of Object.keys(owners[i]))if(!(k in owner))delete owners[i][k];Object.assign(owners[i],owner);});
    selected={type:'edge',id};return true;
  }
  const move=e=>{
    if(e.pointerId!==event.pointerId)return;
    pending=e;
    if(frame===null)frame=requestAnimationFrame(()=>{
      frame=null;
      if(applyPoint(pending))paintLines();
      pending=null;
    });
  };
  const cleanup=()=>{
    if(frame!==null)cancelAnimationFrame(frame);
    document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',end);document.removeEventListener('pointercancel',cancel);
    activeCanvasGesture=null;draggingLabelEdge=null;drawAlignmentGuides();
  };
  const end=e=>{
    if(e.pointerId!==event.pointerId)return;
    cleanup();applyPoint(e);drawAlignmentGuides();
    if(!moved)return;
    if(onFinish)for(const owner of model.edges)if(related.has(owner.id))onFinish(owner);
    dirty=true;updateHistoryButtons();scheduleSave();drawLines();renderInspector();
  };
  const cancel=e=>{
    if(e&&e.pointerId!==event.pointerId)return;
    cleanup();
    if(!moved)return;
    for(const owner of model.edges){
      const original=originals.get(owner.id);if(!original)continue;
      for(const field of ['waypoints','labelT','labelPosition']){
        if(Object.hasOwn(original,field))owner[field]=original[field];else delete owner[field];
      }
    }
    if(undoSnapshot&&history.past.at(-1)===undoSnapshot)history.past.pop();
    updateHistoryButtons();drawLines();renderInspector();
  };
  activeCanvasGesture=cancel;document.addEventListener('pointermove',move);document.addEventListener('pointerup',end);document.addEventListener('pointercancel',cancel);
}
function dragEdgeLabel(event,id){
  const visible=overviewEdges(model),edge=visible.find(v=>v.id===id);if(!edge)return;
  const ns=activeCanvasNodes(),line=(typeof $==='function'&&$('#lines')?.yuanxingLayers?.geometry?.routes.get(connectionKey(edge)))||routeConnections(ns,[edge],{scope:'drag-label'})[0];if(!line?.route?.points)return;
  const samples=connectionPathSamples(line.route.points,8,ns,line.route.lineType||'polyline');if(samples.length<2)return;
  if(typeof draggingLabelEdge!=='undefined')draggingLabelEdge=id;
  edgeGeometryGesture(event,id,(owner,p,_start,e)=>{
    const proj=connectionPathProject(samples,p);if(!proj)return false;
    const padT=proj.total>40?Math.min(.18,18/proj.total):.15;
    let t=Math.max(padT,Math.min(1-padT,proj.t));
    if(!e?.altKey&&proj.total>0&&Math.abs(t-.5)*proj.total<=10/camera.scale)t=.5;
    owner.labelT=Math.round(t*10000)/10000;delete owner.labelPosition;
  });
}
function dragEdgeSegment(event,id,points,index,fromSide,toSide){
  const axis=points[index][1]===points[index+1][1]?1:0;
  edgeGeometryGesture(event,id,(edge,p,start,e)=>{
    const display=overviewEdges(model).find(item=>item.id===id);
    if(!display)return false;
    // 手调从当前可见路径开始，记住自动避让时实际使用的端口。
    if(fromSide&&toSide){edge.fromSide=fromSide;edge.toSide=toSide;}
    const snap=connectionSegmentSnap(points,index,p[axis]-start[axis],e?.altKey?0:5/camera.scale);
    drawAlignmentGuides(snap.guide?[snap.guide]:[]);
    const waypoints=adjustConnectionSegment(activeCanvasNodes(),{...display,fromSide:edge.fromSide,toSide:edge.toSide},points,index,snap.delta);if(!waypoints)return false;edge.waypoints=waypoints;
  },owner=>{
    const display=overviewEdges(model).find(item=>item.id===id)||owner,line=routeConnections(activeCanvasNodes(),[display],{scope:'simplify-segment'})[0];
    if(line?.route?.points){const simplified=simplifyConnectionWaypoints(activeCanvasNodes(),display,line.route.points);if(simplified)owner.waypoints=simplified;if(!owner.waypoints?.length)delete owner.waypoints;}
  });
}
function dragEdgeCurvePoint(event,id,index,insert){
  let inserted=false;
  edgeGeometryGesture(event,id,(edge,p)=>{
    const next=adjustConnectionCurvePoint(edge.waypoints,index,p,insert&&!inserted);
    if(!next)return false;edge.waypoints=next;inserted=true;
  });
}
function removeEdgeCurvePoint(id,index){
  if(readonly)return;
  const related=new Set([id]);
  edit(m=>{for(const owner of m.edges)if(related.has(owner.id)&&Array.isArray(owner.waypoints)){owner.waypoints.splice(index,1);if(!owner.waypoints.length)delete owner.waypoints;}});
}
function clearEdgeWaypoints(id){
  if(readonly)return;
  const related=new Set([id]);
  if(!model.edges.some(owner=>related.has(owner.id)&&Array.isArray(owner.waypoints)))return;
  edit(m=>{for(const owner of m.edges)if(related.has(owner.id))delete owner.waypoints;});
}
// 把手保持小而稳定：放大时保持屏幕大小，缩小时最多收到 60%，不会随画布缩小而显得巨大。
function handleUnit(){return Math.max(.6,Math.min(1,Math.sqrt(camera.scale)))/camera.scale;}
function positionArrow(marker){marker.setAttribute('markerWidth',9/camera.scale);marker.setAttribute('markerHeight',9/camera.scale);}
function positionEndpoint(handle){
  const vector={top:[0,-1],right:[1,0],bottom:[0,1],left:[-1,0]}[handle.dataset.side],offset=(handle.dataset.branch==='true'?12:0)*handleUnit(),x=Number(handle.dataset.x)+vector[0]*offset,y=Number(handle.dataset.y)+vector[1]*offset;
  for(const [selector,radius] of [['.edge-endpoint-hit',14],['.edge-endpoint',5]]){const circle=handle.querySelector(selector);circle.setAttribute('cx',x);circle.setAttribute('cy',y);circle.setAttribute('r',radius*handleUnit());}
}
function positionCurveHandle(circle,point,baseRadius){circle.setAttribute('cx',point[0]);circle.setAttribute('cy',point[1]);circle.setAttribute('r',baseRadius*handleUnit());}
function positionBend(handle){const long=14*handleUnit(),short=5*handleUnit(),horizontal=handle.dataset.horizontal==='true',width=horizontal?long:short,height=horizontal?short:long;handle.setAttribute('x',Number(handle.dataset.x)-width/2);handle.setAttribute('y',Number(handle.dataset.y)-height/2);handle.setAttribute('width',width);handle.setAttribute('height',height);handle.setAttribute('rx',2.5*handleUnit());}
function canvasPoint(event){const r=$('#canvas-viewport').getBoundingClientRect();return [(event.clientX-r.left-camera.x)/camera.scale,(event.clientY-r.top-camera.y)/camera.scale];}
function dragConnection(event,fixed,fixedSide,edge=null,endpoint='to',fork=null,fixedAnchor=null){
  if(spacePressed||readonly||event.button!==undefined&&event.button!==0)return;
  event.preventDefault();event.stopPropagation();closeMenus();cancelConnection?.();activeCanvasGesture?.();
  const svg=$('#lines'),preview=document.createElementNS('http://www.w3.org/2000/svg','path'),snapDot=document.createElementNS('http://www.w3.org/2000/svg','circle'),startDot=document.createElementNS('http://www.w3.org/2000/svg','circle');
  const unit=typeof handleUnit==='function'?handleUnit():1/camera.scale,originPt=connectionPoint(fixed,fixedSide,fixedAnchor),arrowMode=edge?.arrow||'end';
  preview.classList.add('connection-preview');preview.classList.toggle('dashed',edge?.lineStyle==='dashed');
  preview.setAttribute('marker-end',arrowMode==='none'?'none':'url(#arrow-active)');
  if(arrowMode==='both')preview.setAttribute('marker-start','url(#arrow-start-active)');
  snapDot.classList.add('connection-snap-dot');snapDot.style.display='none';
  startDot.classList.add('connection-snap-dot');startDot.setAttribute('cx',originPt[0]);startDot.setAttribute('cy',originPt[1]);startDot.setAttribute('r',4.5*unit);
  svg.append(preview,startDot,snapDot);$('#canvas-world').classList.add('connecting');
  const ns=activeCanvasNodes(),viewport=$('#canvas-viewport'),routes=svg.yuanxingLayers?.geometry?.routes;
  const existing=[];
  let afterCurrent=false;
  for(const line of routes?.values()||[]){
    if(line.edge.id===edge?.id){afterCurrent=true;continue;}
    if(!afterCurrent||line.route.manual||line.route.points.length===2||['curve','straight'].includes(line.edge.lineType))existing.push(line);
  }
  let marked=null,lastPreview=null,choosing=false,lastPan=0;
  const unmark=()=>{if(marked){marked.classList.remove('connection-target');delete marked.dataset.connectionSide;marked=null;}};
  const pointerId=event.pointerId,start=Number.isFinite(event.clientX)?[event.clientX,event.clientY]:null;let dragged=false,destination=null,destinationSnap=null,candidate=null,frame=null,lastEvent=null,looseSide=null;
  const accepts=e=>choosing||pointerId===undefined||e.pointerId===undefined||e.pointerId===pointerId;
  const sameAnchor=(a,b)=>(!a?.length&&!b?.length)||(Array.isArray(a)&&Array.isArray(b)&&Math.abs(a[0]-b[0])<1e-3&&Math.abs(a[1]-b[1])<1e-3);
  const paint=e=>{
    if(!accepts(e))return;
    if(start&&Math.hypot(e.clientX-start[0],e.clientY-start[1])>4)dragged=true;
    const el=document.elementFromPoint(e.clientX,e.clientY),card=el?.closest('.node'),port=el?.closest('.node-port');
    let point=canvasPoint(e);
    if(e.shiftKey&&!port){
      const origin=connectionPoint(fixed,fixedSide,fixedAnchor);
      const dx=point[0]-origin[0],dy=point[1]-origin[1],dist=Math.hypot(dx,dy);
      if(dist>1e-3){const angle=Math.round(Math.atan2(dy,dx)/(Math.PI/4))*(Math.PI/4);point=[origin[0]+Math.cos(angle)*dist,origin[1]+Math.sin(angle)*dist];}
    }
    const target=connectionTarget(ns,point,{exclude:[fixed.id],tolerance:(e.altKey?0:14)/camera.scale,contourTolerance:18/camera.scale,
      side:port&&card&&!e.altKey?port.dataset.side:null,toward:fixed,previous:destinationSnap,
      origin:originPt,axisTolerance:e.altKey||edge?.lineType&&edge.lineType!=='polyline'?0:9/camera.scale});
    if(destination!==target?.node)unmark();
    destination=target?.node||null;destinationSnap=target||null;
    if(target){
      marked??=(typeof activeCardMap!=='undefined'?activeCardMap.get(target.node.id):null)||((typeof activeNodesHost==='function'?activeNodesHost():document).querySelector('.node[data-id="'+target.node.id+'"]'));
      if(marked){marked.classList.add('connection-target');if(target.snapped==='contour')delete marked.dataset.connectionSide;else marked.dataset.connectionSide=target.side;}
    }else if(!e.shiftKey&&!e.altKey){
      for(let axis=0;axis<2;axis++)if(Math.abs(point[axis]-originPt[axis])*camera.scale<7)point[axis]=originPt[axis];
    }
    const signature=target?JSON.stringify([target.node.id,target.side,target.anchor,target.snapped,camera.scale]):null;
    if(signature&&lastPreview===signature)return;
    lastPreview=signature;
    const dotUnit=typeof handleUnit==='function'?handleUnit():1/camera.scale;
    if(target?.snapped==='contour'){snapDot.setAttribute('cx',target.point[0]);snapDot.setAttribute('cy',target.point[1]);snapDot.setAttribute('r',6*dotUnit);snapDot.style.display='';}
    else snapDot.style.display='none';
    const loose={id:'draft-pointer',kind:'note',presentation:'branch',x:point[0]-8,y:point[1]-8};
    looseSide=target?null:looseConnectionSide(fixed,point,looseSide);const targetSide=target?.side||looseSide;
    candidate=previewConnection(ns,fixed,fixedSide,target?.node||loose,targetSide,{endpoint,branch:!!fork,fixedAnchor,targetAnchor:target?.anchor||null,lineType:edge?.lineType||'polyline',existing:target?existing:[]});
    const duplicate=target&&candidate&&!fork&&(!edge||edge[endpoint]!==destination.id)&&routes?.get(connectionKey(candidate.edge));
    const route=duplicate?.route||candidate?.route;
    preview.classList.toggle('existing',!!duplicate);
    preview.setAttribute('d',connectionDisplayPath(route?.points||[],8,ns,route?.lineType));
    preview.setAttribute('marker-end',duplicate||arrowMode==='none'?'none':'url(#arrow-active)');
    if(arrowMode==='both')preview.setAttribute('marker-start',duplicate?'none':'url(#arrow-start-active)');
    if(duplicate)snapDot.style.display='none';
  };
  // 持续按住拖到视口边缘时平移。点选模式和离开视口都停止，松手重算最终落点。
  const tick=time=>{
    frame=null;
    const e=lastEvent,r=viewport.getBoundingClientRect?.();
    if(dragged&&!choosing&&r&&e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom){
      const speed=(p,lo,hi)=>Math.max(0,1-(p-lo)/36)**2-Math.max(0,1-(hi-p)/36)**2;
      const x=speed(e.clientX,r.left,r.right),y=speed(e.clientY,r.top,r.bottom);
      if(x||y){
        const step=Math.min(32,lastPan?time-lastPan:16)*.75;lastPan=time;
        camera.x+=x*step;camera.y+=y*step;pauseCanvasHeavyWork();transform();
        frame=requestAnimationFrame(tick);
      }
    }
    if(frame===null)lastPan=0;
    paint(e);
  };
  const move=e=>{if(!accepts(e))return;if(start&&Math.hypot(e.clientX-start[0],e.clientY-start[1])>4)dragged=true;lastEvent=e;if(frame===null)frame=requestAnimationFrame(tick);};
  const cleanup=()=>{if(frame!==null)cancelAnimationFrame(frame);document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',release);document.removeEventListener('pointerdown',pick,true);document.removeEventListener('pointercancel',cancel);preview.remove();startDot.remove();snapDot.remove();document.querySelectorAll('.edge-endpoint-control.active').forEach(handle=>handle.classList.remove('active'));$('#canvas-world').classList.remove('connecting');unmark();cancelConnection=null;};
  const cancel=e=>{if(e&&!accepts(e))return;cleanup();drawLines();};
  const finish=e=>{
    if(!accepts(e))return;paint(e);const chosen=destination,snap=destinationSnap,line=candidate,inCanvas=!!e.target.closest('#canvas-viewport'),intended=dragged||!!fork;cleanup();
    if(!inCanvas){drawLines();return;}
    if(!chosen||!line){drawLines();if(intended&&!choosing)notice('请拖到目标页面或连接点，已取消本次连线。');return;}
    const fAnchor=line.edge.fromAnchor||null,tAnchor=line.edge.toAnchor||null,chosenAnchor=snap?.anchor||null;
    const duplicate=!fork&&(!edge||edge[endpoint]!==chosen.id)&&overviewEdges(model).find(v=>v.id!==edge?.id&&connectionKey(v)===connectionKey(line.edge));
    if(duplicate){
      selected={type:'edge',id:duplicate.id};
      $('#canvas-viewport').focus({preventScroll:true});highlightCards();renderInspector();drawLines();
      notice(edge?'这两个节点已有连线，原连线保持不变。':'这两个节点已有连线，已选中。');
      return;
    }
    if(edge&&edge[endpoint]===chosen.id&&edge[endpoint+'Side']===(endpoint==='from'?line.fromSide:line.toSide)&&sameAnchor(edge[endpoint+'Anchor'],chosenAnchor)){drawLines();return;}
    const next=clone(model),owner=edge&&model.edges.find(v=>v.id===edge.id),bound=endpoint==='from'&&!!(owner?.selector||owner?.rect);let changedId;
    if(fork){const result=createLineBranch(next,fork.edgeId,chosen.id,fork.point,line.toSide,{...fork.route,branchSide:line.fromSide});changedId=result?.edgeId;}
    else if(edge){if(reconnectEdge(next,edge.id,endpoint,chosen.id,endpoint==='from'?line.fromSide:line.toSide,fixedSide,chosenAnchor))changedId=edge.id;}
    else changedId=connectNodes(next,line.edge.from,line.edge.to,line.fromSide,line.toSide,{fromAnchor:fAnchor,toAnchor:tAnchor});
    if(!changedId){drawLines();return;}
    edit(()=>{model=next;selected={type:'edge',id:changedId};});$('#canvas-viewport').focus({preventScroll:true});
    if(bound){const after=model.edges.find(v=>v.id===changedId);if(after&&!after.selector&&!after.rect)notice('已改接来源，原来的按钮触发绑定已清除；可撤销恢复。');}
  };
  const release=e=>{
    if(choosing||!accepts(e))return;
    if(start&&!dragged&&Math.hypot(e.clientX-start[0],e.clientY-start[1])<=4){
      if(edge){cancel();return;}
      choosing=true;document.addEventListener('pointerdown',pick,true);return;
    }
    finish(e);
  };
  const pick=e=>{if(e.button!==0||!e.target.closest('#canvas-viewport')){cancel();return;}if(!accepts(e))return;e.preventDefault();e.stopImmediatePropagation();finish(e);};
  cancelConnection=cancel;document.addEventListener('pointermove',move);document.addEventListener('pointerup',release);if(!start){choosing=true;document.addEventListener('pointerdown',pick,true);}document.addEventListener('pointercancel',cancel);if(start)paint(event);
}
function editConnectionLabel(id,event,{anchorAtPath=true,initialInput=undefined}={}){
  if(readonly)return;event.preventDefault();event.stopPropagation();const edge=model.edges.find(e=>e.id===id);if(!edge)return;
  document.querySelector('#edge-label-editor')?.blur();const branch=node(edge.to),input=document.createElement('input'),rect=event.currentTarget?.getBoundingClientRect?.();
  const initial=isBranch(branch)?branch.title:edge.condition||(['继续'].includes(edge.label)?'':edge.label||'');
  input.id='edge-label-editor';input.setAttribute('aria-label','连线名称');input.placeholder='输入连线说明...';input.value=initialInput!==undefined?initialInput:initial;
  const rawScale=typeof camera==='object'&&Number.isFinite(camera?.scale)?camera.scale:1,scale=Math.max(.7,Math.min(2.5,rawScale));
  const editorFontSize=Math.round(12*scale*100)/100,editorHeight=Math.round(26*scale*100)/100,padX=Math.round(8*scale*100)/100,radius=Math.round(6*scale*100)/100;
  const safeId=typeof CSS!=='undefined'&&CSS.escape?CSS.escape(id):id;
  const editingGroup=document.querySelector?.(`#lines .edge-label[data-edge="${safeId}"]`)||null,labelRect=editingGroup?.querySelector?.('rect')?.getBoundingClientRect?.();
  let centerX=Number.isFinite(event.clientX)?event.clientX:(rect?rect.left+rect.width/2:98),centerY=Number.isFinite(event.clientY)?event.clientY:(rect?rect.top+rect.height/2:24),pickedT=null;
  if(labelRect&&labelRect.width>0&&labelRect.height>0){
    centerX=labelRect.left+labelRect.width/2;centerY=labelRect.top+labelRect.height/2;
  }else if(typeof routeConnections==='function'&&typeof activeCanvasNodes==='function'&&typeof placeConnectionLabels==='function'&&typeof connectionPathSamples==='function'){
    const vp=$('#canvas-viewport'),vr=vp?.getBoundingClientRect?.();
    if(vr){
      const ns=activeCanvasNodes(),line=(typeof $==='function'&&$('#lines')?.yuanxingLayers?.geometry?.routes.get(connectionKey(edge)))||routeConnections(ns,[edge],{scope:'edit-label'})[0];
      if(line?.route?.points){
        const samples=connectionPathSamples(line.route.points,8,ns,line.route.lineType||'polyline'),hasText=!!initial;let pt=null;
        if(anchorAtPath&&!hasText&&Number.isFinite(event.clientX)&&typeof canvasPoint==='function'){
          const proj=connectionPathProject(samples,canvasPoint(event));
          if(proj){const padT=proj.total>40?Math.min(.18,18/proj.total):.15;let t=Math.max(padT,Math.min(1-padT,proj.t));if(proj.total>0&&Math.abs(t-.5)*proj.total<=18/rawScale)t=.5;pickedT=Math.round(t*10000)/10000;pt=connectionPathPointAt(samples,pickedT)?.point;}
        }else{
          const placed=placeConnectionLabels([line],ns).get(edge.id);pt=placed?.anchor||connectionPathPointAt(samples,Number.isFinite(edge.labelT)?edge.labelT:.5)?.point;
        }
        if(pt){centerX=vr.left+camera.x+pt[0]*rawScale;centerY=vr.top+camera.y+pt[1]*rawScale;}
      }
    }
  }
  const linesEl=typeof $==='function'?$('#lines'):null,fontFamily=typeof getComputedStyle==='function'&&linesEl?getComputedStyle(linesEl).fontFamily:'sans-serif';
  const measureCtx=(typeof lineTextContext!=='undefined'&&lineTextContext)||document.createElement('canvas')?.getContext?.('2d');
  const syncSize=()=>{
    const text=input.value||input.placeholder||'';
    let textW=Array.from(text).reduce((w,ch)=>w+(/[^\x00-\xff]/.test(ch)?editorFontSize:editorFontSize*.58),0);
    if(measureCtx){measureCtx.font=`400 ${editorFontSize}px ${fontFamily}`;textW=measureCtx.measureText(text).width;}
    const keepPill=initialInput===undefined&&labelRect&&input.value===initial?labelRect.width:0;
    const maxW=Math.max(120,(innerWidth||1000)-32),w=Math.min(maxW,Math.max(Math.ceil(36*scale),Math.ceil(keepPill),Math.ceil(textW+padX*2+6)));
    const left=Math.max(8,Math.min((innerWidth||1000)-w-8,centerX-w/2)),top=Math.max(8,Math.min((innerHeight||800)-editorHeight-8,centerY-editorHeight/2));
    Object.assign(input.style,{left:Math.round(left)+'px',top:Math.round(top)+'px',width:w+'px',height:editorHeight+'px',padding:`0 ${padX}px`,borderRadius:radius+'px',fontSize:editorFontSize+'px',lineHeight:Math.max(12,editorHeight-2)+'px'});
  };
  syncSize();editingGroup?.classList?.add('editing');
  let closed=false,finish;const done=new Promise(resolve=>finish=resolve);connectionLabelEditor={input,initial,done};
  const close=save=>{if(closed)return;closed=true;const value=input.value.trim(),current=model.edges.find(e=>e.id===id),target=current&&node(current.to),old=isBranch(target)?target.title:current?.condition||(['继续'].includes(current?.label)?'':current?.label||'');input.remove();editingGroup?.classList?.remove('editing');connectionLabelEditor=null;
    try{if(save&&current&&value!==old)edit(m=>{const owner=m.edges.find(e=>e.id===id),destination=owner&&m.nodes.find(n=>n.id===owner.to);if(isBranch(destination))destination.title=value;else if(owner){owner.label=value;if(owner.condition!==undefined)owner.condition=value;if(pickedT!==null&&owner.labelT===undefined){owner.labelT=pickedT;delete owner.labelPosition;}}});}finally{finish();}
  };
  input.oninput=syncSize;input.onblur=()=>close(true);input.onpointerdown=e=>e.stopPropagation();input.onkeydown=e=>{e.stopPropagation();if(e.isComposing||e.keyCode===229)return;if(e.key==='Escape'||e.key==='Enter'){e.preventDefault();close(e.key==='Enter');$('#canvas-viewport').focus({preventScroll:true});}};document.body.append(input);input.focus();if(initialInput!==undefined)input.setSelectionRange?.(input.value.length,input.value.length);else input.select();
}
function drawAlignmentGuides(guides=[]){
  const host=$('#alignment-guides');host.replaceChildren();
  for(const guide of guides){const line=document.createElementNS('http://www.w3.org/2000/svg','line');line.classList.add('alignment-guide');const vertical=guide.axis==='x';line.setAttribute('x1',vertical?guide.position:guide.start);line.setAttribute('y1',vertical?guide.start:guide.position);line.setAttribute('x2',vertical?guide.position:guide.end);line.setAttribute('y2',vertical?guide.end:guide.position);host.append(line);}
}
function dragNode(event,n,card){
  if(readonly||event.button!==0)return;event.stopPropagation();activeCanvasGesture?.();
  const start={x:event.clientX,y:event.clientY},nodes=activeCanvasNodes().map(item=>({...item})),ids=selectedNodeIds().includes(n.id)?selectedNodeIds():[n.id],cards=new Map(typeof activeCardMap!=='undefined'&&activeCardMap.size?activeCardMap:[...(typeof activeNodesHost==='function'?activeNodesHost().children:document.querySelectorAll('.node'))].map(el=>[el.dataset.id,el]));
  let moved=false,frame=null,pending=null;
  function applyPosition(e){
    const delta=[(e.clientX-start.x)/camera.scale,(e.clientY-start.y)/camera.scale];
    const snapped=snapNodeGroup(nodes,ids,delta,e.altKey?0:8/camera.scale);
    const changed=moveActiveNodes(model,snapped.positions);
    if(!changed.length)return null;
    const actual=new Map(activeCanvasNodes().map(item=>[item.id,item]));
    // 主干带动的分叉点也要与连线在同一帧更新。
    for(const id of changed){
      const el=cards.get(id),item=actual.get(id);
      if(el&&item){el.style.left=item.x+'px';el.style.top=item.y+'px';}
    }
    const accepted=snapped.positions.every(p=>actual.get(p.id)?.x===p.x&&actual.get(p.id)?.y===p.y);
    return accepted?snapped.guides:[];
  }
  const record=e=>{
    if(pending&&pending.clientX===e.clientX&&pending.clientY===e.clientY&&pending.altKey===e.altKey)return;
    if(e.pointerId!==event.pointerId||!moved&&Math.hypot(e.clientX-start.x,e.clientY-start.y)<3)return;
    e.preventDefault();
    if(!moved){history.push(model);moved=true;card.classList?.add('moving');if(e.type==='pointermove')card.setPointerCapture(event.pointerId);}
    pending=e;
  };
  const move=e=>{
    record(e);
    if(!pending||frame!==null)return;
    frame=requestAnimationFrame(()=>{
      frame=null;
      const guides=applyPosition(pending);pending=null;
      if(guides)paintLines();drawAlignmentGuides(guides||[]);
    });
  };
  const end=e=>{
    if(e&&e.pointerId!==event.pointerId)return;
    if(e?.type==='pointerup')record(e);
    if(frame!==null)cancelAnimationFrame(frame);
    if(pending)applyPosition(pending);
    document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',end);document.removeEventListener('pointercancel',end);
    drawAlignmentGuides();activeCanvasGesture=null;
    if(card.hasPointerCapture(event.pointerId))card.releasePointerCapture(event.pointerId);
    if(moved){card.classList?.remove('moving');if(!recycleOpen)history.compactMove(model);nodeOpenAfter=performance.now()+300;dirty=true;scheduleSave();updateHistoryButtons();drawLines();}
  };
  activeCanvasGesture=()=>end();document.addEventListener('pointermove',move);document.addEventListener('pointerup',end);document.addEventListener('pointercancel',end);
}
function renderImagePreview(){
  const entry=imagePreviewStack.at(-1),n=node(entry?.id);if(!n)return;
  const stage=$('#image-preview-stage'),viewport=$('#image-preview-viewport');stage.replaceChildren();stage.style.width=n.width+'px';$('#image-preview-title').textContent=n.title;
  const image=document.createElement('img');image.src=nodeResource(n);image.alt=n.title;image.width=n.width;image.height=n.height;image.draggable=false;stage.append(image);
  const groups=new Map();
  for(const edge of eligibleEdges(outgoing(n.id),flowContext)){
    if(!edge.rect||edge.imagePath&&edge.imagePath!==n.path)continue;
    const key=edge.rect.join(',');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(edge);
  }
  for(const edges of groups.values()){
    const [x,y,width,height]=edges[0].rect,button=document.createElement('button');button.className='hotspot';button.type='button';button.setAttribute('aria-label',edges.map(edge=>edge.label||node(edge.to)?.title||'继续').join(' / '));
    Object.assign(button.style,{left:x*100+'%',top:y*100+'%',width:width*100+'%',height:height*100+'%'});button.onclick=()=>follow(edges);stage.append(button);
  }
  viewport.scrollTop=entry.scrollTop;viewport.scrollLeft=entry.scrollLeft;
}
function openImagePreview(n,returnContext=flowContext){
  const previous=imagePreviewStack.at(-1),viewport=$('#image-preview-viewport');
  if(previous){previous.scrollTop=viewport.scrollTop;previous.scrollLeft=viewport.scrollLeft;}
  imagePreviewStack.push({id:n.id,returnContext:clone(returnContext),scrollTop:0,scrollLeft:0});
  renderImagePreview();const dialog=$('#image-preview-dialog');if(!dialog.open)dialog.showModal();
}
function dismissImagePreview(){
  imagePreviewStack=[];const dialog=$('#image-preview-dialog');if(dialog.open)dialog.close();$('#image-preview-stage').replaceChildren();
}
function backFromImagePreview(){
  const entry=imagePreviewStack.pop();if(!entry)return;flowContext=entry.returnContext;
  if(imagePreviewStack.length)renderImagePreview();else dismissImagePreview();
}
function openNode(id,fromFlow=false,{asPage=false,returnContext=flowContext,restore=false}={}){
  const n=node(id);if(!n||isDeletedNode(model,n)&&!recycleOpen)return;
  if(experience&&n.kind==='image'&&current&&!asPage){flowContext=initialNodeContext(fromFlow?flowContext:clone(model.contextDefaults||{}),n);openImagePreview(n,returnContext);return;}
  if(imagePreviewStack.length){dismissImagePreview();if(id===current)return;}
  if(id!==current)closeAnnotationEditor();
  if(!recycleOpen&&n.module!==moduleId&&!activeCanvasNodes().some(v=>v.id===id)){saveCanvasCamera();moduleId=n.module;camera=clone(cameras[moduleId]||{x:30,y:30,scale:.8});}
  if(isBranch(n)){selected={type:'node',id};renderInspector();highlightCards();return;}
  if(!fromFlow)flowContext=clone(model.contextDefaults||{});if(!restore)flowContext=initialNodeContext(flowContext,n);current=id;selected={type:'node',id};mode=null;renderAll();
}
function annotationTarget(){return current||(selected?.type==='node'?selected.id:null);}
function updateAnnotationButton(){const trigger=$('#annotate-trigger'),target=node(current),active=mode==='annotate',label=active?'取消打点':'打点说明';trigger.hidden=readonly||!current;trigger.disabled=readonly||!target||isBranch(target);trigger.setAttribute('aria-pressed',String(active));trigger.setAttribute('aria-label',label);trigger.title=label;}
function startAnnotation(id=annotationTarget()){
  if(readonly||!node(id)||isBranch(node(id)))return;
  if(current!==id)openNode(id);
  const active=mode==='annotate';mode=active?null:'annotate';renderOverlays();
}
function travel(edge){if(projectExtension?.travel?.(edge))return;const returnContext=clone(flowContext);flowContext=nextContext(flowContext,edge);openNode(edge.to,true,{returnContext});}
function follow(edges){const edge=eligibleEdges(edges,flowContext)[0];if(!edge){notice('请从对应流程入口进入后再继续。');return;}travel(edge);}
function prepareNote(box,n){
  box.style.width=n.width+'px';box.style.minHeight=n.height+'px';
  for(const img of box.querySelectorAll('img'))if(!img.complete)img.addEventListener('load',()=>{if(box.isConnected&&current===n.id)sizeNote();},{once:true});
  sizeNote();
}
function sizeNote(){
  const n=node(current),stage=$('#page-stage'),box=stage.querySelector('.note-preview');if(n?.kind!=='note'||!box)return;
  const height=Math.max(n.height,box.scrollHeight),viewport=$('#page-viewport');
  if(noteFit)pageScale=Math.max(.03,Math.min(1,(viewport.clientWidth-48)/n.width,(viewport.clientHeight-99)/height));
  stage.style.width=n.width*pageScale+'px';stage.style.height=height*pageScale+'px';box.style.transform=`scale(${pageScale})`;renderOverlays();transform();
}
function resizePage(){
  viewportRectCache=null;
  if(documentMode)return;
  if(!current){transform();return;}const n=node(current);if(n.kind==='note'){sizeNote();return;}
  const stage=$('#page-stage');pageScale=Math.min(1,Math.max(.2,($('#page-viewport').clientWidth-48)/n.width));stage.style.width=n.width*pageScale+'px';stage.style.height=n.height*pageScale+'px';const frame=frames[current]||stage.querySelector('iframe');if(frame)frame.style.transform=`scale(${pageScale})`;renderOverlays();transform();
}
function viewer(){
  devPicker?.destroy();devPicker=null;devElement=null;devOriginal=null;renderHandoffTools();
  stopPreviews();const n=node(current);$('#viewer-title').textContent=n.title;const stage=$('#page-stage'),previous=experience&&n.kind==='html'&&!devMode?stage.querySelector(':scope > .page-frame[data-yx-ready="true"]'):null;
  if(previous){for(const child of [...stage.children])if(child!==previous)child.remove();previous.style.pointerEvents='none';previous.inert=true;}else stage.replaceChildren();frames={};positions={};
  stage.tabIndex=n.kind==='note'?0:-1;stage.classList.toggle('note-stage',n.kind==='note');stage.classList.toggle('mobile-page',canvasNodeType(n)==='mobile');stage.classList.toggle('native-prototype',!!(projectExtension?.declarative&&projectExtension?.nativeInteraction&&(experience||projectExtension?.nodeNativeInteraction)&&n.kind==='html'));noteFit=true;
  const avail=$('#page-viewport').clientWidth-48;pageScale=Math.min(1,Math.max(.2,avail/n.width));stage.style.width=n.width*pageScale+'px';stage.style.height=n.height*pageScale+'px';
  frameFor(n,stage,pageScale,frame=>{if(frame&&projectExtension?.declarative&&!devMode){const interactive=!!(projectExtension.nativeInteraction&&(experience||projectExtension.nodeNativeInteraction));projectExtension.mount?.(frame.contentDocument,n,{interactive,surface:experience?'prototype':'node',context:cleanContext(flowContext)});if(!frame.isConnected||frames[current]!==frame)return;if(interactive)bindNativeDocument(frame.contentDocument,{getEdges:()=>eligibleEdges(outgoing(n.id),flowContext),follow,onInput:(event,type)=>projectExtension.nativeInput?.(event,type),onKeyDown:event=>projectExtension.nativeKeyDown?.(event)});measure(frame,n);}if(frame&&devMode&&frames[current]===frame){devPicker=createDOMPicker(frame.contentDocument,{onSelect:element=>{devElement=element;renderHandoffTools();},onExit:()=>toggleDeveloperMode(false)});renderHandoffTools();}if(previous&&frame){previous.remove();frame.style.opacity='';frame.style.pointerEvents='';frame.tabIndex=0;frame.removeAttribute('aria-hidden');}renderOverlays();if(!$('#inspector').contains(document.activeElement))renderInspector();},{staged:!!previous});
  stage.onwheel=null;stage.onpointerdown=null;if(experience||!(projectExtension?.declarative&&projectExtension?.nativeInteraction&&projectExtension?.nodeNativeInteraction&&n.kind==='html'))projectExtension?.bindStage?.({stage});
}
window.addEventListener('message',event=>{
  if(devMode&&devOriginal?.id===current&&event.source===devOriginal.frame.contentWindow&&event.data?.yuanxing===devOriginal.frame.dataset.bridge&&event.data?.type==='handoff-snapshot'&&typeof event.data.html==='string'){
    devSnapshot={id:current,html:event.data.html};mountHandoffPreview();return;
  }
  const frame=frames[current],message=event.data;
  if(!frame||event.source!==frame.contentWindow||message?.yuanxing!==frame.dataset.bridge)return;
  if(message.type==='editing'&&frame.dataset.bridge){
    frame.dataset.editing=message.busy===false?'idle':'busy';
  }else if(message.type==='measure'){
    const expected=new Set(model.annotations.filter(a=>a.node===current).map(a=>a.id));
    positions[current]=Object.fromEntries(Object.entries(message.positions||{}).filter(([id,point])=>expected.has(id)&&Array.isArray(point)&&point.length===2&&point.every(Number.isFinite)));renderOverlays();
  }else if(message.type==='context')flowContext={...flowContext,...cleanContext(message.context)};
  else if(message.type==='follow'&&Array.isArray(message.ids)){
    flowContext={...flowContext,...cleanContext(message.context)};const edges=outgoing(current).filter(edge=>message.ids.includes(edge.id));if(edges.length)follow(edges);
  }
});
function renderOverlays(){
  updateAnnotationButton();if(!current)return;
  const n=node(current),stage=$('#page-stage');if(devMode){stage.querySelectorAll('.hotspot,.pin,.capture,.prototype-text-input,.prototype-artifact-resizer').forEach(el=>el.remove());return;}
  if(projectExtension?.declarative&&projectExtension?.nativeInteraction&&(experience||projectExtension?.nodeNativeInteraction)&&n.kind==='html')stage.querySelectorAll('.hotspot,.pin,.capture,.prototype-text-input,.prototype-artifact-resizer').forEach(el=>el.remove());
  else if(projectExtension?.renderOverlays)projectExtension.renderOverlays({n,stage,frame:frames[current],current,mode,pageScale},()=>renderPageHotspots(n,stage));
  else{stage.querySelectorAll('.hotspot,.pin,.capture').forEach(el=>el.remove());renderPageHotspots(n,stage);}
  if(experience)return;
  const ann=model.annotations.filter(a=>a.node===current);ann.forEach((a,i)=>{const point=positions[current]?.[a.id]||a.point;if(a.imagePath&&a.imagePath!==n.path){missing.add(a.id);return;}if(a.imagePath)missing.delete(a.id);if(!point)return;const b=document.createElement('button');b.className=`pin ${point[1]*stage.clientHeight<36?'below':''} ${selected?.id===a.id?'selected':''}`;b.dataset.pin=a.id;b.textContent=i+1;b.setAttribute('aria-label',`${readonly?'查看':'编辑'}标记 ${i+1}`);b.title=`${readonly?'查看':'编辑'}标记 ${i+1}`+(a.selector&&positions[current]&&!positions[current][a.id]?'（关联元素未找到，显示原位置）':'');b.setAttribute('aria-label',b.title);b.style.left=point[0]*100+'%';b.style.top=point[1]*100+'%';b.onclick=()=>selectAnnotation(a.id);stage.append(b);});
  if(mode){const cover=document.createElement('div');cover.className='capture';cover.onpointerdown=capturePoint;stage.append(cover);}
  positionAnnotationEditor();
}
function renderPageHotspots(n,stage){
  const groups=new Map();
  for(const edge of eligibleEdges(outgoing(n.id),flowContext)){
    if(edge.imagePath&&edge.imagePath!==n.path)continue;
    const rect=positions[current]?.[edge.id]||(!edge.selector?edge.rect:null);if(!rect)continue;
    const key=edge.selector||JSON.stringify(rect);if(!groups.has(key))groups.set(key,{rect,edges:[]});groups.get(key).edges.push(edge);
  }
  for(const {rect,edges} of [...groups.values()].sort((a,b)=>b.rect[2]*b.rect[3]-a.rect[2]*a.rect[3])){
    const [x,y,w,h]=rect,button=document.createElement('button');button.className='hotspot';button.setAttribute('aria-label',edges.map(edge=>edge.label||'继续').join(' / '));button.title=edges.map(edge=>edge.condition||edge.label||'继续').join(' / ');button.style.cssText=`left:${x*100}%;top:${y*100}%;width:${w*100}%;height:${h*100}%;z-index:2`;button.onclick=()=>follow(edges);projectExtension?.decorateHotspot?.(button,edges,frames[current]);stage.append(button);
  }
}
function renderExperience(){
  const enabled=model.showPrototype!==false;
  $('#experience-start').hidden=!enabled;
  document.body.classList.toggle('prototype-hidden',!enabled);
  document.body.classList.toggle('experience',experience);readonly=originalReadonly||experience;
  const flows=enabled?flowEntries(model):[];
  if(!flows.some(flow=>flow.id===activeFlow))activeFlow=flows.find(flow=>node(flow.entry)?.module===moduleId)?.id||flows[0]?.id;
  experienceSelect.setOptions(flows.map(flow=>({value:flow.id,label:flow.title})));experienceSelect.setValue(activeFlow||'');
  $('#experience-tools').hidden=!experience||flows.length<2;
  $('#experience-start').disabled=!flows.length;
  $('#experience-start').title=flows.length?'从流程入口体验完整原型':'请先添加原型页面';
  $('#experience-start').setAttribute('aria-pressed',String(experience));
  $('#experience-exit').setAttribute('aria-pressed',String(!experience&&!documentMode));
  $('#document-start').setAttribute('aria-pressed',String(documentMode));
}
function startExperience(id,fromPage=null){
  if(model.showPrototype===false)return;
  if(documentMode){documentMode=false;documentView.leave(30000);}
  const flows=flowEntries(model),target=fromPage?node(fromPage)?.module:moduleId;
  const flow=flows.find(flow=>flow.id===id)||flows.find(flow=>flow.entry===fromPage)||flows.find(flow=>node(flow.entry)?.module===target)||flows[0];
  if(!flow){notice('请先添加原型页面。');return;}
  if(!experience){
    activeCanvasGesture?.();cancelConnection?.();closeAnnotationEditor();saveCanvasCamera();saveView();
    experienceReturn={moduleId,recycleOpen,current,pageScale,x:$('#page-viewport').scrollLeft,y:$('#page-viewport').scrollTop,camera:clone(camera),selected:clone(selected),flowContext:clone(flowContext)};
  }
  dismissImagePreview();activeFlow=flow.id;experience=true;flowContext={...clone(model.contextDefaults||{}),...cleanContext(flow.context)};
  mode=null;recycleOpen=false;closeAnnotationEditor();openNode(fromPage||flow.entry,true,{asPage:true});
  $('#page-viewport').scrollTop=0;$('#page-viewport').scrollLeft=0;
}
function exitExperience(){
  if(documentMode){documentMode=false;documentView.leave(30000);renderAll();
    if(current&&detailPosition?.id===current){zoom(detailPosition.scale/pageScale);$('#page-viewport').scrollLeft=detailPosition.x;$('#page-viewport').scrollTop=detailPosition.y;}
    return;}
  dismissImagePreview();
  if(!experience){if(current){current=null;selected=null;mode=null;renderAll();}return;}
  const hadCanvas=!!experienceReturn;experience=false;readonly=originalReadonly;
  if(experienceReturn){
    moduleId=experienceReturn.moduleId;recycleOpen=experienceReturn.recycleOpen;camera=clone(experienceReturn.camera);
    selected=experienceReturn.selected;flowContext=experienceReturn.flowContext;
  }else{recycleOpen=false;selected=null;flowContext=clone(model.contextDefaults||{});}
  const back=experienceReturn;experienceReturn=null;current=back?.current||null;mode=null;renderAll();if(!hadCanvas)fit();
  if(current&&back){zoom(back.pageScale/pageScale);$('#page-viewport').scrollLeft=back.x;$('#page-viewport').scrollTop=back.y;}
  if(!originalReadonly)startSourceSync.onExit?.();
  $(current?'#page-viewport':'#canvas-viewport').focus({preventScroll:true});
}
function capturePoint(event){
  const stage=$('#page-stage'),r=stage.getBoundingClientRect();const point=[Math.min(1,Math.max(0,(event.clientX-r.x)/r.width)),Math.min(1,Math.max(0,(event.clientY-r.y)/r.height))];
  if(mode==='annotate'){
    const n=node(current),frame=frames[current];let anchor={point};
    if(n.kind==='html'&&frame?.contentDocument){let el=frame.contentDocument.elementFromPoint(point[0]*n.width,point[1]*n.height);if(el){let target=el.closest('[data-prototype-anchor], [id]');if(target&&target.tagName!=='HTML'&&target.tagName!=='BODY'){const b=target.getBoundingClientRect();anchor={point,selector:target.id?`#${CSS.escape(target.id)}`:`[data-prototype-anchor="${target.getAttribute('data-prototype-anchor')}"]`,offset:[(point[0]*n.width-b.x)/b.width,(point[1]*n.height-b.y)/b.height]};}}}
    if(n.kind==='image')anchor.imagePath=n.path;
    edit(m=>{const a={id:uid('annotation'),node:current,text:'',...anchor};m.annotations.push(a);selected={type:'annotation',id:a.id};},false);if(n.kind==='html'&&frame)measure(frame,n);mode=null;renderOverlays();renderInspector();if(!panels.inspector)togglePanel('inspector');openAnnotationEditor(selected.id,{isNew:true});return;
  }
  mode=null;renderOverlays();
}
function field(label,value,oninput,area=false,onpaste=null){const box=document.createElement('label');box.textContent=label;const input=document.createElement(area?'textarea':'input');input.value=value||'';let previous=input.value;input.yuanxingSetValue=value=>{input.value=value;previous=value;};if(area)input.rows=6;input.oninput=()=>{const before=previous;previous=input.value;oninput(input.value,before);};input.onblur=()=>inputGroup=null;if(onpaste)input.onpaste=event=>onpaste(event,input);box.append(input);return box;}
function explanationText(owner){return requirementText(model,owner);}
function canvasText(owner){return canvasExplanation(model,owner);}
function writeExplanation(owner,text){owner.description=text;delete owner.rule;}
function updateNote(n){if(n.kind!=='note')return;const thumb=(activeCardMap.get(n.id)||document.querySelector(`.node[data-id="${n.id}"]`))?.querySelector('.note-preview');if(thumb){thumb.innerHTML=richText(n.description);fitNoteThumbnail(thumb,n);}const page=$('#page-stage .note-preview');if(current===n.id&&page){page.innerHTML=richText(n.description);prepareNote(page,n);}}
function descriptionField(n){
  const box=document.createElement('div');box.className='description-field';
  const editor=document.createElement('div');editor.className='rich-editor markdown';editor.contentEditable='true';editor.setAttribute('role','textbox');editor.setAttribute('aria-label','页面说明');editor.setAttribute('aria-multiline','true');editor.dataset.placeholder=n.kind==='note'?'输入说明正文':'输入页面核心说明';editor.yuanxingText=canvasText(n);editor.innerHTML=richText(editor.yuanxingText);
  const read=model=>{const owner=model.nodes.find(item=>item.id===n.id);return owner?canvasExplanation(model,owner):undefined;},write=(model,value)=>{const owner=model.nodes.find(item=>item.id===n.id);if(owner)writeCanvasExplanation(owner,value);};
  editor.oninput=()=>{const text=readDescription(editor),before=editor.yuanxingText;editor.yuanxingText=text;editInspectedValue(read,write,`nodes/${n.id}/${n.kind==='note'?'description':'summary'}`,text,before);const target=node(n.id);if(target)updateNote(target);};
  editor.onblur=()=>{inputGroup=null;if(!editor.dataset.uploading){const target=node(n.id);editor.yuanxingText=target?canvasText(target):'';editor.innerHTML=richText(editor.yuanxingText);}};
  editor.onpaste=event=>{event.preventDefault();event.stopPropagation();if(editor.dataset.uploading)return;const images=clipboardImages(event);if(images.length){pasteDescriptionImages(images,n.id,editor);return;}const range=editorRange(editor);range.deleteContents();const text=document.createTextNode(event.clipboardData?.getData('text/plain')||'');range.insertNode(text);range.setStartAfter(text);range.collapse(true);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);editor.oninput();};
  box.append(editor);return box;
}
function editorRange(editor){const selection=getSelection();if(selection.rangeCount&&editor.contains(selection.getRangeAt(0).commonAncestorContainer))return selection.getRangeAt(0).cloneRange();const range=document.createRange();range.selectNodeContents(editor);range.collapse(false);return range;}
function nodeTypeField(n){
  const field=document.createElement('div'),label=document.createElement('span');field.className='select-field';label.className='field-label';label.textContent='节点类型';const select=createSelect({label:'节点类型',variant:'yx-select-field',options:[{value:'pc',label:'PC'},{value:'mobile',label:'移动端'}],value:canvasNodeType(n),onChange:value=>edit(m=>{const owner=m.nodes.find(v=>v.id===n.id);if(owner)owner.canvasType=value;})});field.append(label,select.element);return field;
}
function renderInspector(){
  selectionTools();
  if(typeof panels==='object'&&!panels.inspector){if(typeof inspectorDirty!=='undefined')inspectorDirty=true;return;}
  if(typeof inspectorDirty!=='undefined')inspectorDirty=false;
  const pane=$('#inspector');pane.replaceChildren();const heading=document.createElement('header');heading.className='inspector-header';const h=document.createElement('h2');h.textContent=selected?.type==='edge'?'连线说明':'页面说明';heading.append(h);pane.append(heading);
  if(selected?.type==='nodes'){h.textContent=`已选 ${selected.ids.length} 个节点`;selectionControls(pane);if(!readonly)heading.append(nodeDeleteButton());return;}
  if(!selected&&recycleOpen){h.textContent='回收站';pane.insertAdjacentHTML('beforeend','<p class="hint">选中内容后可复制或剪切，再到模块画布粘贴。</p>');return;}
  if(!selected){h.textContent='模块设置';const m=model.modules.find(m=>m.id===moduleId);if(m&&!readonly){const read=model=>{const owner=model.modules.find(item=>item.id===m.id);return owner?owner.title||'':undefined;},write=(model,value)=>{const owner=model.modules.find(item=>item.id===m.id);if(owner)owner.title=value;};pane.append(field('模块名称',m.title,(value,previous)=>{editInspectedValue(read,write,`modules/${m.id}/title`,value,previous);sidebar();}));}return;}
  const annotation=selected.type==='annotation'?model.annotations.find(a=>a.id===selected.id):null;
  const edgeId=selected.type==='edge'?selected.id:annotation?.edge;
  if(edgeId){
    const e=model.edges.find(e=>e.id===edgeId);if(!e)return;h.textContent='连线说明';
    const visible=overviewEdges(model),shown=visible.find(item=>item.id===edgeId);
    const group=shown?visible.filter(item=>connectionKey(item)===connectionKey(shown)):[];
    const resolveEnd=(id,dir,seen=new Set())=>{
      const item=node(id);if(!item)return '';if(!isBranch(item))return item.title||'';
      if(seen.has(id))return item.title||'分叉点';seen.add(id);
      const next=dir==='from'?model.edges.filter(x=>x.to===id&&x.from!==id).map(x=>resolveEnd(x.from,'from',seen)):model.edges.filter(x=>(x.canvasFrom||x.from)===id&&x.to!==id).map(x=>resolveEnd(x.to,'to',seen));
      const names=[...new Set(next.filter(Boolean))];return names.length?names.join(' / '):(item.title||'分叉点');
    };
    if(group.length>1){
      const list=document.createElement('div');list.className='edge-actions';
      for(const item of group){
        const button=document.createElement('button');button.type='button';
        button.textContent=(item.condition||item.label||'连线')+' · '+resolveEnd(item.from,'from')+' → '+resolveEnd(item.to,'to');
        button.setAttribute('aria-pressed',String(item.id===edgeId));
        button.onclick=()=>{selected={type:'edge',id:item.id};drawLines();renderInspector();};
        list.append(button);
      }
      pane.append(list);
    }else pane.insertAdjacentHTML('beforeend',`<p class="edge-summary">${esc(resolveEnd(e.from,'from'))} <span aria-hidden="true">→</span> ${esc(resolveEnd(e.to,'to'))}</p>`);
    if(!readonly){
      if(Array.isArray(e.waypoints)){
        const reset=document.createElement('button');reset.textContent='恢复自动走线';
        reset.onclick=()=>clearEdgeWaypoints(edgeId);pane.append(reset);
      }
      const role=e.diagram?'画布示意，不触发页面跳转':e.rect?'已绑定页面热区':e.selector?'已绑定页面控件':'流程关系，未绑定控件';
      pane.insertAdjacentHTML('beforeend','<p class="edge-role">'+role+'</p>');
    }
    if(readonly)pane.insertAdjacentHTML('beforeend',`<p>${esc(e.condition||e.label)}</p><div class="markdown">${richText(canvasText(e))}</div>`);
    else{const branch=node(e.to),branchId=isBranch(branch)?branch.id:null,nameRead=model=>{if(branchId){const owner=model.nodes.find(item=>item.id===branchId);return owner?owner.title||'':undefined;}const owner=model.edges.find(item=>item.id===edgeId);return owner?owner.condition||owner.label||'':undefined;},nameWrite=(model,value)=>{if(branchId){const owner=model.nodes.find(item=>item.id===branchId);if(owner)owner.title=value;}else{const owner=model.edges.find(item=>item.id===edgeId);if(owner){owner.label=value;if(owner.condition!==undefined)owner.condition=value;}}},textRead=model=>{const owner=model.edges.find(item=>item.id===edgeId);return owner?canvasExplanation(model,owner):undefined;},textWrite=(model,value)=>{const owner=model.edges.find(item=>item.id===edgeId);if(owner)writeCanvasExplanation(owner,value);};
      pane.append(field('操作名称',branchId?branch.title:e.condition||e.label,(value,previous)=>{editInspectedValue(nameRead,nameWrite,branchId?`nodes/${branchId}/title`:`edges/${edgeId}/label`,value,previous);drawLines();}));pane.append(field('说明正文',canvasText(e),(value,previous)=>editInspectedValue(textRead,textWrite,`edges/${edgeId}/summary`,value,previous),true,(event,input)=>pasteTextAreaImages(event,'edge',edgeId,input)));
      heading.append(deleteIconButton('删除连线及其标记',deleteSelectedConnection));
    }
    pointExplanations(pane,null,e.id);return;
  }
  const n=node(annotation?.node||selected.id);if(!n)return;
  if(!readonly){if(selected.type==='node')selectionControls(pane);if(!isBranch(n))pane.append(nodeTypeField(n));const nameRead=model=>{const owner=model.nodes.find(item=>item.id===n.id);return owner?owner.title||'':undefined;},nameWrite=(model,value)=>{const owner=model.nodes.find(item=>item.id===n.id);if(owner)owner.title=value;},textRead=model=>{const owner=model.nodes.find(item=>item.id===n.id);return owner?canvasExplanation(model,owner):undefined;},textWrite=(model,value)=>{const owner=model.nodes.find(item=>item.id===n.id);if(owner)writeCanvasExplanation(owner,value);};pane.append(field(isBranch(n)?'分支名称':'页面名称',n.title,(value,previous)=>{editInspectedValue(nameRead,nameWrite,`nodes/${n.id}/title`,value,previous);sidebar();const card=typeof activeCardMap!=='undefined'?activeCardMap.get(n.id):document.querySelector(`.node[data-id="${n.id}"]`);const title=card?.querySelector('.node-header span');if(title){title.textContent=value;if(card._yxHeaderSig!==undefined)card._yxHeaderSig=null;}if(current===n.id)$('#viewer-title').textContent=value;if(isBranch(n))drawLines();}));pane.append(isBranch(n)?field('说明正文',canvasText(n),(value,previous)=>editInspectedValue(textRead,textWrite,`nodes/${n.id}/description`,value,previous),true,(event,input)=>pasteTextAreaImages(event,'node',n.id,input)):descriptionField(n));
    heading.append(nodeDeleteButton([n.id]));
  }else pane.insertAdjacentHTML('beforeend',`<strong>${esc(n.title)}</strong><div class="markdown">${richText(canvasText(n))}</div>`);
  if(missing.size&&!readonly){const outIds=new Set(outgoing(n.id).map(e=>e.id));const lost=[...missing].some(id=>outIds.has(id)||model.annotations.some(a=>a.node===n.id&&a.id===id));if(lost)pane.insertAdjacentHTML('beforeend','<p class="missing">页面已变化，部分标记或绑定需重新核对。</p>');}

  pointExplanations(pane,n.id);
}
function deleteAnnotation(id){closeAnnotationEditor();edit(m=>{const a=m.annotations.find(v=>v.id===id);m.annotations=m.annotations.filter(v=>v.id!==id);selected=a?.edge?{type:'edge',id:a.edge}:a?{type:'node',id:a.node}:null;});}
function pointExplanations(pane,nodeId,edgeId){
  const list=model.annotations.filter(a=>edgeId?a.edge===edgeId:a.node===nodeId);if(!list.length)return;
  const section=document.createElement('section');section.className='page-point-explanations';const title=document.createElement('h3');title.textContent='标记说明';section.append(title);
  list.forEach((a,i)=>{
    const row=document.createElement('div');row.className=`point-summary ${selected?.id===a.id?'selected':''}`;row.dataset.annotation=a.id;
    const button=document.createElement('button');button.className='point-summary-main';button.title=`${readonly?'查看':'编辑'}标记 ${i+1}`;button.innerHTML=`<span class="number">${i+1}</span><div class="markdown">${richText(a.text)||'<p>输入说明</p>'}</div>`;button.onclick=()=>selectAnnotation(a.id);row.append(button);
    if(!readonly)row.append(deleteIconButton(`删除标记 ${i+1}`,()=>deleteAnnotation(a.id)));section.append(row);
  });pane.append(section);
}
function renderAll(){pendingModelRender=false;updatesView.refresh();renderExperience();delete model.lockedPositions;if(annotationEditorId&&(!current||selected?.type!=='annotation'||selected.id!==annotationEditorId||!model.annotations.some(a=>a.id===annotationEditorId)))closeAnnotationEditor();closeMenus();cancelConnection?.();if(!model.modules.some(m=>m.id===moduleId)){moduleId=model.modules.some(m=>m.id===model.entryModule)?model.entryModule:model.modules[0]?.id;current=null;selected=null;if(!recycleOpen)camera=clone(cameras[moduleId]||{x:30,y:30,scale:.8});}if(current&&!node(current)){current=null;mode=null;}document.body.classList.toggle('readonly',readonly);document.body.classList.toggle('document-mode',documentMode);$('#document-view').hidden=!documentMode;if(documentMode){renderPanels();sidebar();$('#viewer').hidden=true;$('#canvas-viewport').hidden=true;$('#recycle-empty').hidden=true;updateHistoryButtons();documentView.render();rememberView();return;}renderPanels();renderLineVisibility();sidebar();$('#viewer').hidden=!current;$('#canvas-viewport').hidden=!!current;$('#canvas-viewport').setAttribute('aria-label',recycleOpen?'回收站画布':'模块概览画布');$('#recycle-empty').hidden=!recycleOpen||!!current||!!recycleNodes(model).length;$('#viewer-image-trigger').hidden=readonly||node(current)?.kind!=='image';document.querySelector('#viewer [data-action="overview"]').textContent=recycleOpen?'← 返回回收站':'← 返回概览';const zoomTools=document.querySelector?.('.zoom-tools'),viewerActions=$('#viewer-actions'),workspace=$('#workspace');if(zoomTools){const targetHost=current&&viewerActions?viewerActions:workspace;if(targetHost&&zoomTools.parentNode!==targetHost){const zoomSettings=zoomTools.querySelector?.('.zoom-settings');if(zoomSettings)zoomSettings.open=false;if(targetHost===viewerActions)viewerActions.prepend(zoomTools);else workspace.insertBefore(zoomTools,$('#document-view'));}}updateHistoryButtons();if(current)viewer();else canvas();renderInspector();rememberView();}
function fit(nodes=null){if(current){if(node(current).kind==='note'){noteFit=true;sizeNote();$('#page-viewport').scrollTop=0;}else viewer();return;}const ns=nodes||activeCanvasNodes(),v=$('#canvas-viewport');if(!ns.length)return;const bounds=[...ns.map(n=>({x:n.x,y:n.y,width:canvasNodeWidth(n),height:canvasNodeHeight(n)})),...(recycleOpen?[]:canvasSections(model,moduleId))],minX=Math.min(...bounds.map(n=>n.x)),minY=Math.min(...bounds.map(n=>n.y)),maxX=Math.max(...bounds.map(n=>n.x+n.width)),maxY=Math.max(...bounds.map(n=>n.y+n.height));camera.scale=Math.max(.08,Math.min(1,(v.clientWidth-60)/(maxX-minX),(v.clientHeight-110)/(maxY-minY)));camera.x=(v.clientWidth-(maxX-minX)*camera.scale)/2-minX*camera.scale;camera.y=32-minY*camera.scale;transform();}
function zoom(factor,event){
  if(current){const n=node(current);pageScale=Math.max(n.kind==='note' ? .03 : .08,Math.min(2.5,pageScale*factor));if(n.kind==='note'){noteFit=false;sizeNote();return;}const stage=$('#page-stage');stage.style.width=n.width*pageScale+'px';stage.style.height=n.height*pageScale+'px';const frame=frames[current]||stage.querySelector('iframe');if(frame)frame.style.transform=`scale(${pageScale})`;renderOverlays();transform();return;}
  const v=$('#canvas-viewport'),rect=viewportRectCache||v.getBoundingClientRect(),anchor=event?[event.clientX-rect.left,event.clientY-rect.top]:[v.clientWidth/2,v.clientHeight/2];camera=zoomCamera(camera,camera.scale*factor,anchor);transform();
}

function download(content,name,type){const url=URL.createObjectURL(new Blob([content],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function exportFile(view='review',legacy=false,lossless=false){
  if(exporting||conflict)return;
  exporting=true;closeMenus();const trigger=$('#export-trigger');trigger.disabled=true;trigger.firstChild.textContent='导出中… ';
  try{
    if(!originalReadonly){
      await documentView.flush();if(pendingImages.size)await Promise.all([...pendingImages]);if(saveFlight)await saveFlight;await save();
      if(dirty||conflict){if($('#message').hidden)notice('修改尚未保存，请重试。',[['重试',save]],'save');return;}
    }
    if(view==='document'){
      const md=exportDocumentMarkdown(model,bundle,explanationText);
      download(md,`${model.title}-需求文档.md`,'text/markdown;charset=utf-8');
      return;
    }
    let html;
    if(originalReadonly)html=offlineExportHTML(offlineSource||(offlineShell?offlineShell.replace('__YX_ARTIFACT__',()=>offlineArtifactEl?.textContent||''):''),view,{legacy});
    else{
      const r=await fetch(apiBase+'/api/export',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${token}`},body:JSON.stringify({module:null,entryModule:moduleId,view,legacy,lightweight:!lossless&&!legacy})});
      if(!r.ok){notice((await r.json()).error);return;}html=await r.text();
    }
    download(html,`${model.title}-完整评审台${legacy?'-兼容版':lossless?'-原画质':''}.html`,'text/html');
  }finally{exporting=false;trigger.disabled=false;trigger.firstChild.textContent='导出 ';}
}
const imageTypes=['image/png','image/jpeg','image/webp'];
function clipboardImages(event){const files=[...(event.clipboardData?.files||[])];return files.length?files:[...(event.clipboardData?.items||[])].filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);}
async function uploadImage(file){
  if(!imageTypes.includes(file.type))throw new Error('请选择 PNG、JPEG 或 WebP 图片。');
  const src=await new Promise((resolve,reject)=>{const fr=new FileReader();fr.onload=()=>resolve(fr.result);fr.onerror=()=>reject(new Error('图片无法读取'));fr.readAsDataURL(file);});
  const dim=await new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve([image.naturalWidth,image.naturalHeight]);image.onerror=()=>reject(new Error('图片无法打开'));image.src=src;});
  const r=await fetch(apiBase+'/api/image',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${token}`},body:JSON.stringify({name:file.name,type:file.type,data:src})}),data=await r.json();if(!r.ok)throw new Error(data.error||'上传失败');return {src,path:data.path,width:dim[0],height:dim[1]};
}
function pasteDescriptionImages(files,id,editor=null){
  if(readonly)return;if(pendingDescriptionNodes.has(id)){notice('图片正在上传，完成后可继续粘贴。',[],'image');return;}
  const target=node(id);if(!target)return;const before=canvasText(target),beforeHTML=editor?.innerHTML;let marker;
  if(editor&&editor.yuanxingText!==before){notice('说明已在别处更新，请重新选择后再粘贴图片。',[],'image');return;}
  pendingDescriptionNodes.add(id);
  if(editor){const range=editorRange(editor);marker=document.createElement('span');marker.dataset.uploadPending='true';marker.className='image-uploading';marker.contentEditable='false';marker.textContent='图片上传中…';range.deleteContents();range.insertNode(marker);editor.dataset.uploading='true';editor.contentEditable='false';}
  const job=(async()=>{try{
    const uploaded=[];for(const file of files){const image=await uploadImage(file);uploaded.push(image);bundle.images??={};bundle.images[image.path]=image.src;}
    const owner=node(id);if(!owner)throw new Error('页面已删除。');if(canvasText(owner)!==before)throw new Error('说明已发生变化，请重新粘贴图片。');
    let text;
    if(editor){const fragment=document.createDocumentFragment();fragment.append(document.createElement('br'));for(const image of uploaded){const img=document.createElement('img');img.alt='说明图片';img.src=image.src;img.dataset.assetPath=image.path;fragment.append(img,document.createElement('br'));}marker.replaceWith(fragment);text=readDescription(editor);}
    else text=[before,...uploaded.map(image=>`![说明图片](${image.path})`)].filter(Boolean).join('\n\n');
    inputGroup=null;edit(()=>writeCanvasExplanation(owner,text),false,null,{background:true});updateNote(owner);
    if($('#message').dataset.kind==='image')$('#message').hidden=true;
    if(editor?.isConnected){editor.yuanxingText=text;editor.innerHTML=richText(text);const range=document.createRange();range.selectNodeContents(editor);range.collapse(false);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);}
    else if(selected?.id===id)renderInspector();
  }catch(error){if(editor)editor.innerHTML=beforeHTML;notice('图片未粘贴：'+error.message,[],'image');}
  finally{pendingDescriptionNodes.delete(id);if(editor){delete editor.dataset.uploading;editor.contentEditable='true';}}})();
  pendingImages.add(job);job.finally(()=>pendingImages.delete(job));return job;
}
function pasteTextAreaImages(event,type,id,input){
  const files=clipboardImages(event);if(!files.length)return;event.preventDefault();event.stopPropagation();if(readonly)return;
  const key=type+':'+id,owner=()=>type==='edge'?model.edges.find(item=>item.id===id):node(id);if(pendingDescriptionNodes.has(key)){notice('图片正在上传，完成后可继续粘贴。',[],'image');return;}
  const target=owner();if(!target)return;const before=canvasText(target),start=input.selectionStart??input.value.length,end=input.selectionEnd??start;if(input.value!==before){notice('说明已在别处更新，请重新选择后再粘贴图片。',[],'image');return;}
  pendingDescriptionNodes.add(key);input.disabled=true;
  const job=(async()=>{try{
    const uploaded=[];for(const file of files){const image=await uploadImage(file);uploaded.push(image);bundle.images??={};bundle.images[image.path]=image.src;}
    const current=owner();if(!current)throw new Error('内容已删除。');if(canvasText(current)!==before)throw new Error('说明已发生变化，请重新粘贴图片。');
    const left=before.slice(0,start),right=before.slice(end),insert=uploaded.map(image=>`![说明图片](${image.path})`).join('\n\n'),text=left+(left&&!left.endsWith('\n')?'\n\n':'')+insert+(right&&!right.startsWith('\n')?'\n\n':'')+right;
    inputGroup=null;edit(m=>{const value=type==='edge'?m.edges.find(item=>item.id===id):m.nodes.find(item=>item.id===id);if(value)writeCanvasExplanation(value,text);},false,null,{background:true});
    if(input.isConnected){if(input.yuanxingSetValue)input.yuanxingSetValue(text);else input.value=text;}else if(selected?.type===type&&selected.id===id)renderInspector();if($('#message').dataset.kind==='image')$('#message').hidden=true;
  }catch(error){notice('图片未粘贴：'+error.message,[],'image');}
  finally{pendingDescriptionNodes.delete(key);input.disabled=false;}})();
  pendingImages.add(job);job.finally(()=>pendingImages.delete(job));return job;
}
function defaultInsertPoint(){const v=$('#canvas-viewport'),center=[(v.clientWidth/2-camera.x)/camera.scale-200,(v.clientHeight/2-camera.y)/camera.scale-145],candidates=[center],ns=activeCanvasNodes();
  const left=(24-camera.x)/camera.scale,top=(32-camera.y)/camera.scale,right=(v.clientWidth-24-camera.x)/camera.scale,bottom=(v.clientHeight-80-camera.y)/camera.scale;
  for(let y=top;y+290<=bottom;y+=354)for(let x=left;x+400<=right;x+=460)candidates.push([x,y]);
  return candidates.find(([x,y])=>ns.every(n=>x+424<=n.x||x>=n.x+canvasNodeWidth(n)+24||y+314<=n.y||y>=n.y+canvasNodeHeight(n)+24))||center;
}
function upload(files,{replacement=null,expectedPath}={}){if(readonly)return;const targetModule=replacement?node(replacement)?.module:moduleId,point=insertPoint||defaultInsertPoint(),originalPath=expectedPath??node(replacement)?.path;insertPoint=null;
  const job=(async()=>{const uploaded=[];for(const file of replacement?[...files].slice(0,1):files){if(!imageTypes.includes(file.type)){notice('请选择 PNG、JPEG 或 WebP 图片。');continue;}try{uploaded.push({...await uploadImage(file),title:file.name||'截图'});}catch(error){notice('图片未添加：'+error.message);}}if(!uploaded.length)return;
    if(!model.modules.some(m=>m.id===targetModule))throw new Error('目标模块已删除。');
    let offsetY=0;const columns=Math.min(3,uploaded.length),items=[];for(let i=0;i<uploaded.length;i+=columns){const row=uploaded.slice(i,i+columns),height=canvasNodeHeight({kind:'image'});row.forEach((image,column)=>items.push({...image,x:column*464,y:offsetY}));offsetY+=height+64;}
    const area={x:point[0],y:point[1],width:columns*464-64,height:offsetY-64},ns=moduleNodes(model,targetModule);if(!replacement&&ns.some(n=>area.x<n.x+canvasNodeWidth(n)+24&&area.x+area.width+24>n.x&&area.y<n.y+canvasNodeHeight(n)+24&&area.y+area.height+24>n.y))area.y=Math.max(area.y,...ns.map(n=>n.y+canvasNodeHeight(n)+64));
    if(replacement&&(node(replacement)?.kind!=='image'||node(replacement).path!==originalPath))throw new Error('当前图片已改变，请重新选择后替换。');
    edit(m=>{if(replacement){const n=node(replacement),data=uploaded[0];bundle.images??={};bundle.images[n.path]=nodeResource(n);if(!replaceCanvasImage(m,n.id,data,originalPath))throw new Error('无法替换该图片。');bundle.images[data.path]=data.src;bundle.resources[n.id]=data.src;}else{const ids=[];for(const image of items){const id=uid('image');m.nodes.push({id,module:targetModule,title:image.title,kind:'image',path:image.path,width:image.width,height:image.height,x:area.x+image.x,y:area.y+image.y,description:''});bundle.resources[id]=image.src;ids.push(id);}if(moduleId===targetModule){selected=ids.length>1?{type:'nodes',ids}:{type:'node',id:ids[0]};current=null;}}});if(!replacement&&moduleId===targetModule)fitSelection();$('#image-input').value='';
  })().catch(error=>notice((replacement?'图片未替换：':'图片未添加：')+error.message));pendingImages.add(job);job.finally(()=>pendingImages.delete(job));return job;
}
function chooseImageReplacement(id){
  if(readonly||node(id)?.kind!=='image')return;replaceImage=id;closeMenus();const input=$('#image-input');input.value='';input.multiple=false;input.click();
}
function closeMenus(){closeSelects();clearTimeout(exportCloseTimer);$('#export-options').hidden=true;$('#export-trigger').setAttribute('aria-expanded','false');$('#node-image-menu').hidden=true;document.querySelectorAll('[aria-controls="node-image-menu"]').forEach(button=>button.setAttribute('aria-expanded','false'));}
function dismissZoomSettings(event){if(!event.target.closest('.zoom-settings'))document.querySelector('.zoom-settings').open=false;}
function imageMenu(id,event,trigger){
  if(readonly||node(id)?.kind!=='image')return;closeMenus();const menu=$('#node-image-menu'),r=trigger?.getBoundingClientRect();menu.dataset.node=id;menu.hidden=false;
  menu.style.left=Math.max(8,Math.min(event?.clientX??(r.right-menu.offsetWidth),innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(event?.clientY??(r.bottom+4),innerHeight-menu.offsetHeight-8))+'px';
  if(trigger){trigger.setAttribute('aria-expanded','true');menu.querySelector('button').focus({preventScroll:true});}
}
function exportMenu(open=true){if(exporting)return;closeMenus();$('#export-options').hidden=!open;$('#export-trigger').setAttribute('aria-expanded',String(open));}
function toggleDeveloperMode(force){
  const next=force??!devMode,id=current,frame=frames[id],doc=frame?.contentDocument;
  devSnapshot=next&&doc?{id,html:handoffClean(doc.documentElement).outerHTML}:null;
  devMode=next;devPicker?.destroy();devPicker=null;devElement=null;mode=null;closeAnnotationEditor();$('#handoff-menu').open=false;
  document.body.classList.toggle('handoff-mode',devMode);document.querySelectorAll('[data-action="developer-mode"]').forEach(button=>button.setAttribute('aria-pressed',String(devMode)));$('#handoff-indicator').hidden=!devMode;
  if(next&&frame?.dataset.yxReady==='true'&&node(id)?.kind==='html'){
    devOriginal={id,frame};frame.hidden=true;renderOverlays();
    mountHandoffPreview();if(!doc&&frame.dataset.bridge)frame.contentWindow.postMessage({yuanxing:frame.dataset.bridge,type:'handoff-snapshot'},'*');
  }else if(!next&&devOriginal?.id===id&&devOriginal.frame.isConnected){
    frames[id]?.remove();frames[id]=devOriginal.frame;frames[id].hidden=false;devOriginal=null;renderOverlays();
  }else if(current)viewer();else renderAll();renderHandoffTools();
}
function mountHandoffPreview(){
  devPicker?.destroy();devPicker=null;devElement=null;if(frames[current]&&frames[current]!==devOriginal?.frame)frames[current].remove();
  frameFor(node(current),$('#page-stage'),pageScale,inspection=>{if(!devMode||frames[current]!==inspection)return;devPicker=createDOMPicker(inspection.contentDocument,{onSelect:element=>{devElement=element;renderHandoffTools();},onExit:()=>toggleDeveloperMode(false)});renderHandoffTools();});
}
function renderHandoffTools(){
  const bar=$('#handoff-tools');bar.hidden=!devMode||!current;if(bar.hidden)return;
  const crumbs=$('#handoff-breadcrumbs');crumbs.replaceChildren();
  if(!devElement){const hint=document.createElement('span');hint.textContent=node(current)?.kind==='html'?'点击要交付的区域，可通过层级选择扩大范围。':'当前为图片或说明，请打开 HTML 页面提取。';crumbs.append(hint);}
  else for(const element of handoffAncestors(devElement)){const button=document.createElement('button');button.textContent=element.tagName.toLowerCase()+(element.id?'#'+element.id:element.classList.length?'.'+element.classList[0]:'');button.disabled=element===devElement;button.onclick=()=>devPicker.select(element);crumbs.append(button);}
  for(const action of ['handoff-copy','handoff-download','handoff-html'])document.querySelector('[data-action="'+action+'"]').disabled=!devElement;
}
function selectedHandoff(){
  if(!devMode||!devElement)throw new Error('请先选择一个 UI 区域。');const n=node(current);
  return {snippet:collectHandoff(devElement),context:{project:model.title,module:model.modules.find(m=>m.id===n.module)?.title||n.module,title:n.title,id:n.id,path:'artifact/'+n.path,description:explanationText(n),annotations:model.annotations.filter(a=>a.node===n.id),...projectExtension?.handoffContext?.(n)}};
}
async function copyHandoff(text){
  if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return;}catch{}}
  const field=document.createElement('textarea');field.value=text;field.style.cssText='position:fixed;opacity:0';document.body.append(field);field.select();try{if(!document.execCommand('copy'))throw new Error('复制失败，请下载片段 HTML。');}finally{field.remove();}
}
async function action(name){
  switch(name){case 'document':openDocument();break;case 'export-document':await exportFile('document');break;case 'developer-mode':toggleDeveloperMode();break;case 'open-guide':if($('#handoff-menu'))$('#handoff-menu').open=false;$('#guide-dialog')?.showModal();break;case 'close-guide':$('#guide-dialog')?.close();break;case 'handoff-copy':{const {snippet,context}=selectedHandoff();await copyHandoff(handoffPrompt(snippet,context));break;}case 'handoff-html':await copyHandoff(selectedHandoff().snippet.html);break;case 'handoff-download':{const {snippet,context}=selectedHandoff();download(handoffDocument(snippet,context),(context.title+'-片段.html').replace(/[\\/:*?"<>|]/g,'-'),'text/html');break;}case 'experience':if(devMode)toggleDeveloperMode(false);if(!experience)startExperience();break;case 'experience-exit':exitExperience();break;case 'replace-image':chooseImageReplacement($('#node-image-menu').dataset.node);break;case 'replace-current-image':chooseImageReplacement(current);break;case 'confirm-image-replacement':{const pending=pendingImageReplacement;if(readonly||!pending)break;$('#image-replace-dialog').close();pendingImageReplacement=null;if(node(pending.id)?.path!==pending.path){notice('当前图片已改变，请重新粘贴后替换。');break;}await upload(pending.files,{replacement:pending.id,expectedPath:pending.path});break;}case 'cancel-image-replacement':$('#image-replace-dialog').close();pendingImageReplacement=null;break;case 'export-menu':exportMenu();break;
    case 'redo':
    case 'undo':await queueHistory(name);break;
    case 'fit':fit();break;case 'zoom-in':zoom(1.15);break;case 'zoom-out':zoom(1/1.15);break;
    case 'panel-sidebar':togglePanel('sidebar');break;case 'panel-inspector':togglePanel('inspector');break;
    case 'toggle-lines':cancelConnection?.();linesHidden=!linesHidden;if(linesHidden&&selected?.type==='edge'){selected=null;renderInspector();drawLines();}renderLineVisibility();rememberView();break;
    case 'annotate':startAnnotation();break;
    case 'image-preview-back':backFromImagePreview();break;
    case 'overview':current=null;selected=null;mode=null;renderAll();$('#canvas-viewport').focus({preventScroll:true});break;
    case 'export-all':await exportFile();break;
  }
}
document.addEventListener('click',event=>{const target=event.target.closest('[data-action]');if(target&&!(readonly&&['annotate','undo'].includes(target.dataset.action)))action(target.dataset.action).catch(error=>notice(error.message));});
$('#workbench-launch')?.addEventListener('click',()=>{if($('#handoff-menu'))$('#handoff-menu').open=false;});
$('#handoff-menu')?.addEventListener('keydown',event=>{if(event.key==='Escape'&&$('#handoff-menu').open){event.preventDefault();event.stopPropagation();$('#handoff-menu').open=false;$('#handoff-menu summary')?.focus();}});
$('#guide-dialog')?.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
$('#guide-dialog')?.addEventListener('click',event=>{if(event.target===$('#guide-dialog'))$('#guide-dialog').close();});
$('#export-menu').addEventListener('pointerenter',()=>exportMenu());$('#export-menu').addEventListener('pointerleave',()=>{exportCloseTimer=setTimeout(()=>{if(!$('#export-menu').contains(document.activeElement))closeMenus();},160);});
document.addEventListener('pointerdown',event=>{if(!event.target.closest('#handoff-menu')&&$('#handoff-menu'))$('#handoff-menu').open=false;if(!event.target.closest('#export-menu,.yx-select,.yx-select-menu,#node-image-menu,[aria-controls="node-image-menu"]')){closeMenus();insertPoint=null;}});
document.addEventListener('pointerdown',dismissZoomSettings,true);
document.addEventListener('focusout',event=>{for(const id of ['export-menu'])if(event.target.closest('#'+id)&&!$('#'+id).contains(event.relatedTarget))closeMenus();});
for(const [triggerId,menuId,open] of [['export-trigger','export-options',exportMenu]]){const trigger=$('#'+triggerId),menu=$('#'+menuId);trigger.addEventListener('keydown',event=>{if(event.key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();closeMenus();trigger.focus();}else if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();open();const items=menu.querySelectorAll('button');items[event.key==='ArrowUp'?items.length-1:0]?.focus();}});menu.addEventListener('keydown',event=>{const items=[...menu.querySelectorAll('button')],index=items.indexOf(document.activeElement);if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenus();trigger.focus();}});}
$('#node-image-menu').addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();const trigger=document.querySelector('[aria-controls="node-image-menu"][aria-expanded="true"]');closeMenus();(trigger||$('#canvas-viewport')).focus({preventScroll:true});}});
document.addEventListener('focusout',event=>{if(event.target.closest('#node-image-menu')&&!$('#node-image-menu').contains(event.relatedTarget))closeMenus();});
$('#image-input').onchange=()=>{const replacement=replaceImage;replaceImage=null;upload([...$('#image-input').files],{replacement});};
$('#image-replace-dialog').addEventListener('close',()=>{if(!$('#image-replace-dialog').open)pendingImageReplacement=null;});
$('#image-input').addEventListener('cancel',()=>{replaceImage=null;$('#image-input').value='';});
document.addEventListener('copy',event=>{if(documentMode||readonly||current||$('#image-replace-dialog').open||event.target.closest('input,textarea,select,[contenteditable],.yx-select,.yx-select-menu'))return;writeCanvasClipboard(event,copySelection());});
document.addEventListener('cut',event=>{
  if(documentMode||readonly||current||$('#image-replace-dialog').open||event.target.closest('input,textarea,select,[contenteditable],.yx-select,.yx-select-menu'))return;activeCanvasGesture?.();const ids=selectedNodeIds(),clipboard=copySelection();
  if(!writeCanvasClipboard(event,clipboard))return;
  edit(m=>{cutCanvasSelection(m,moduleId,ids,{recycle:recycleOpen});selected=null;});$('#canvas-viewport').focus({preventScroll:true});
});
document.addEventListener('paste',event=>{
  if(documentMode||readonly||$('#image-replace-dialog').open||event.target.closest('input,textarea,select,[contenteditable],.yx-select,.yx-select-menu'))return;
  const text=event.clipboardData?.getData('text/plain')||'';if(text.startsWith('YUANXING_SELECTION\n')){event.preventDefault();try{pasteSelection(JSON.parse(text.slice('YUANXING_SELECTION\n'.length)));}catch(error){notice('无法粘贴流程：'+error.message);}return;}
  const images=clipboardImages(event);if(!images.length)return;const target=imagePasteTarget(model,current,selected);
  if(target){event.preventDefault();if(images.length!==1){notice('替换图片时请每次粘贴一张图片。');return;}if(!imageTypes.includes(images[0].type)){notice('请选择 PNG、JPEG 或 WebP 图片。');return;}pendingImageReplacement={id:target.id,path:target.path,files:images};$('#image-replace-description').textContent=`是否使用粘贴的新图片覆盖「${target.title||'当前图片'}」？`;$('#image-replace-dialog').showModal();return;}
  if(!recycleOpen){event.preventDefault();if(node(current)?.kind==='note')pasteDescriptionImages(images,current);else{insertPoint=null;upload(images);}}
});
$('#workspace').ondragover=event=>{if(!documentMode&&!readonly&&!(recycleOpen&&!current)&&event.dataTransfer.types.includes('Files'))event.preventDefault();};$('#workspace').ondrop=event=>{if(!documentMode&&!readonly&&!(recycleOpen&&!current)&&event.dataTransfer.files.length){event.preventDefault();if(node(current)?.kind==='note')pasteDescriptionImages([...event.dataTransfer.files],current);else{insertPoint=current?null:canvasPoint(event);upload([...event.dataTransfer.files]);}}};
$('#page-viewport').oncontextmenu=event=>{if(!readonly&&node(current)?.kind==='image'){event.preventDefault();imageMenu(current,event);}};
$('#canvas-viewport').onpointerdown=event=>{
  const explicitPan=spacePressed||event.button===1,pan=readonly||explicitPan;
  if(![0,1].includes(event.button)||!explicitPan&&event.target.closest('.node,path,text,circle,.edge-label'))return;
  event.preventDefault();const viewport=event.currentTarget,rect=viewport.getBoundingClientRect(),start={x:event.clientX,y:event.clientY,cx:camera.x,cy:camera.y},origin=[(event.clientX-rect.left-camera.x)/camera.scale,(event.clientY-rect.top-camera.y)/camera.scale],previous=selected,base=event.shiftKey?selectedNodeIds():[],nodes=activeCanvasNodes().filter(n=>!linesHidden||!isBranch(n));
  viewport.focus({preventScroll:true});viewport.setPointerCapture(event.pointerId);let moved=false,box=null,frame=null,pending=null;
  if(!pan){box=document.createElementNS('http://www.w3.org/2000/svg','rect');box.classList.add('selection-box');$('#alignment-guides').append(box);}
  const apply=e=>{
    if(Math.hypot(e.clientX-start.x,e.clientY-start.y)<3&&!moved)return;moved=true;
    if(pan){pauseCanvasHeavyWork();camera.x=start.cx+e.clientX-start.x;camera.y=start.cy+e.clientY-start.y;transform();return;}
    const point=[(e.clientX-rect.left-camera.x)/camera.scale,(e.clientY-rect.top-camera.y)/camera.scale];
    for(const [key,value] of Object.entries({x:Math.min(origin[0],point[0]),y:Math.min(origin[1],point[1]),width:Math.abs(origin[0]-point[0]),height:Math.abs(origin[1]-point[1])}))box.setAttribute(key,value);
    selectNodes([...base,...nodesInRect(nodes,origin,point)]);
  };
  const move=e=>{pending=e;if(frame===null)frame=requestAnimationFrame(()=>{frame=null;if(pending){apply(pending);pending=null;}});};
  const end=e=>{if(frame!==null){cancelAnimationFrame(frame);frame=null;}if(e?.type==='pointerup')apply(e);else if(pending)apply(pending);pending=null;viewport.removeEventListener('pointermove',move);viewport.removeEventListener('pointerup',end);viewport.removeEventListener('pointercancel',cancel);box?.remove();activeCanvasGesture=null;if(viewport.hasPointerCapture(event.pointerId))viewport.releasePointerCapture(event.pointerId);if(!moved&&!event.shiftKey&&(!pan||readonly&&!explicitPan))selectNodes([]);};
  const cancel=()=>{end();selected=previous;renderInspector();highlightCards();drawLines();};
  activeCanvasGesture=cancel;viewport.addEventListener('pointermove',move);viewport.addEventListener('pointerup',end);viewport.addEventListener('pointercancel',cancel);
};
let wheelFrame=null,wheelDx=0,wheelDy=0,wheelZoomAcc=1,wheelAnchorEvent=null;
$('#canvas-viewport').addEventListener('wheel',event=>{
  event.preventDefault();
  if(event.ctrlKey||event.metaKey){wheelZoomAcc*=wheelZoomFactor(event.deltaY,zoomSensitivity,event.deltaMode);wheelAnchorEvent=event;}
  else{wheelDx+=event.deltaX;wheelDy+=event.deltaY;}
  if(wheelFrame===null)wheelFrame=requestAnimationFrame(()=>{
    wheelFrame=null;
    const dx=wheelDx,dy=wheelDy,zf=wheelZoomAcc,anchor=wheelAnchorEvent;
    wheelDx=0;wheelDy=0;wheelZoomAcc=1;wheelAnchorEvent=null;
    viewportRectCache??=$('#canvas-viewport').getBoundingClientRect();
    pauseCanvasHeavyWork();
    if(zf!==1&&anchor)zoom(zf,anchor);
    if(dx||dy){camera.x-=dx;camera.y-=dy;transform();}
  });
},{passive:false});
$('#image-preview-dialog').addEventListener('cancel',event=>{event.preventDefault();backFromImagePreview();});
document.addEventListener('keydown',event=>{if(devMode&&event.key==='Escape'){event.preventDefault();toggleDeveloperMode(false);return;}if(!event.defaultPrevented&&event.key==='Escape'){if($('#image-preview-dialog').open){event.preventDefault();backFromImagePreview();return;}if(experience){event.preventDefault();exitExperience();return;}}if(event.defaultPrevented||$('#image-replace-dialog').open)return;if(event.key==='Escape'){closeAnnotationEditor();closeMenus();cancelConnection?.();mode=null;renderOverlays();}else if(cancelConnection){if(['Delete','Backspace','Enter'].includes(event.key))event.preventDefault();return;}if(event.target.closest('input,textarea,select,[contenteditable],.yx-select,.yx-select-menu'))return;
  if((event.ctrlKey||event.metaKey)&&event.shiftKey&&event.key.toLowerCase()==='z'&&!readonly){event.preventDefault();activeCanvasGesture?.();action('redo');return;}
  if(documentMode){if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&event.key.toLowerCase()==='z'&&!readonly){event.preventDefault();action('undo');}return;}
  if(event.key==='Enter'&&!current&&selected?.type==='node'&&!event.target.closest('button,summary,a')){event.preventDefault();openNode(selected.id);return;}
  if(event.code==='Space'&&!current&&!event.target.closest('button,summary')){event.preventDefault();spacePressed=true;return;}
  if(event.key==='Escape'&&!current){activeCanvasGesture?.();selectNodes([]);return;}
  if(!readonly&&!current&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){event.preventDefault();selectNodes(activeCanvasNodes().filter(n=>!linesHidden||!isBranch(n)).map(n=>n.id));return;}
  if(!readonly&&!current&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='d'){event.preventDefault();duplicateSelection();return;}
  if(!readonly&&!current&&selectedNodeIds().length&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();const amount=event.shiftKey?10:1,delta={ArrowLeft:[-amount,0],ArrowRight:[amount,0],ArrowUp:[0,-amount],ArrowDown:[0,amount]}[event.key];edit(m=>{if(recycleOpen)moveRecycleNodes(m,activeCanvasNodes().filter(n=>selectedNodeIds().includes(n.id)).map(n=>({id:n.id,x:n.x+delta[0],y:n.y+delta[1]})));else nudgeCanvasNodes(m,moduleId,selectedNodeIds(),...delta);},true,`nudge:${activeCameraKey()}:${selectedNodeIds().join(',')}`);return;}
  if(!edgeEditingBlocked()&&selected?.type==='edge'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    if(event.key==='Enter'||event.key==='F2'){event.preventDefault();editConnectionLabel(selected.id,event,{anchorAtPath:false});return;}
    if(event.key.length===1&&event.key!==' '){event.preventDefault();editConnectionLabel(selected.id,event,{anchorAtPath:false,initialInput:event.key});return;}
    if(event.key==='Process'||event.keyCode===229){editConnectionLabel(selected.id,event,{anchorAtPath:false,initialInput:''});return;}
  }
  if(!current&&event.key.toLowerCase()==='f'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();if(selectedNodeIds().length)fitSelection();else fit();return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();if(!panels.sidebar)togglePanel('sidebar');library.focusSearch();return;}
  if(!readonly&&!current&&selectedNodeIds().length&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&['Delete','Backspace'].includes(event.key)){event.preventDefault();deleteSelectedNodes();return;}
  if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&event.key.toLowerCase()==='z'&&!readonly){event.preventDefault();activeCanvasGesture?.();action('undo');return;}if(!readonly&&!current&&!linesHidden&&selected?.type==='edge'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&['Delete','Backspace'].includes(event.key)){event.preventDefault();deleteSelectedConnection();}});
window.addEventListener('beforeunload',event=>{saveView();const draft=annotationEditor?.querySelector('textarea'),lineDraft=connectionLabelEditor&&connectionLabelEditor.input.value.trim()!==connectionLabelEditor.initial.trim();if(dirty||conflict||lineDraft||documentView.hasPendingChanges()||pendingImages.size||draft&&draft.value!==(model.annotations.find(a=>a.id===annotationEditorId)?.text||'')){event.preventDefault();event.returnValue='';}});
window.addEventListener('blur',()=>cancelConnection?.());
window.addEventListener('resize',resizePage);
$('#page-viewport').addEventListener('scroll',positionAnnotationEditor,{passive:true});
$('#document-view').addEventListener('scroll',rememberView,{passive:true});
window.addEventListener('pagehide',saveView);
$('#page-viewport').addEventListener('wheel',event=>{if(event.ctrlKey||event.metaKey){event.preventDefault();event.stopPropagation();zoom(wheelZoomFactor(event.deltaY,zoomSensitivity,event.deltaMode),event);}},{passive:false,capture:true});
const sensitivity=$('#zoom-sensitivity'),syncSensitivity=value=>{sensitivity.value=value;$('#zoom-sensitivity-value').value=value.toFixed(1)+'×';sensitivity.style?.setProperty?.('--range-progress',((value-.5)/5.5*100).toFixed(1)+'%');};
syncSensitivity(zoomSensitivity);
sensitivity.oninput=()=>{zoomSensitivity=Number(sensitivity.value);syncSensitivity(zoomSensitivity);try{localStorage.setItem('yuanxing-zoom-sensitivity',String(zoomSensitivity));}catch{}};

document.addEventListener('pointerdown',event=>{if(annotationEditor&&!event.target.closest('.annotation-editor,.capture,.pin,.point-summary')){
  if(annotationEditor.commit)annotationEditor.commit();else closeAnnotationEditor();
}},true);
document.addEventListener('keyup',event=>{if(event.code==='Space')spacePressed=false;});
window.addEventListener('blur',()=>{spacePressed=false;activeCanvasGesture?.();});
function renameTitle(table,id,anchor){
  if(readonly||!anchor||conflict)return;
  const get=m=>table?m[table].find(row=>row.id===id):m;
  const owner=get(model);if(!owner)return;
  const initial=owner.title,rect=anchor.getBoundingClientRect(),input=document.createElement('input');
  const label=table==='nodes'?'页面名称':table==='modules'?'模块名称':'项目名称';
  input.className='title-editor';input.setAttribute('aria-label',label);
  input.value=initial;input.autocomplete='off';
  // 保留原控件占位。侧栏、顶栏与详情标题始终位于各自的容器中。
  const local=anchor.closest?.('#sidebar,.toolbar-left,.viewer-toolbar');
  let observer;
  if(local){
    input.classList.add('title-editor-local');
    const align=()=>{
      input.style.left=anchor.offsetLeft+'px';
      input.style.width=anchor.offsetWidth+'px';
    };
    anchor.before(input);anchor.classList.add('renaming-title');align();
    if(typeof ResizeObserver!=='undefined'){
      observer=new ResizeObserver(align);
      observer.observe(anchor);observer.observe(anchor.parentElement);
    }
  }else{
    // 画布节点跟随画布缩放，编辑时使用屏幕坐标，保持文字可读。
    const width=Math.min(innerWidth-16,Math.max(120,rect.width));
    Object.assign(input.style,{width:width+'px',left:Math.max(8,Math.min(rect.left,innerWidth-width-8))+'px',top:Math.max(16,Math.min(rect.top+rect.height/2,innerHeight-16))+'px'});
    document.body.append(input);
  }
  let done=false;
  function finish(commit){
    if(done)return;done=true;
    observer?.disconnect();
    const title=input.value.trim();input.remove();
    if(local)anchor.classList.remove('renaming-title');
    if(!commit||title===initial)return;
    if(!title){notice(label+'不能为空，已保留原名。');return;}
    if(get(model)?.title!==initial){notice('名称已更新，请核对后再改。');return;}
    inputGroup=null;
    edit(m=>{get(m).title=title;},false);
    if(documentMode)documentView.render();
    sidebar();
    if(table==='nodes'){
      const host=typeof activeNodesHost==='function'?activeNodesHost():$('#nodes');
      for(const card of host.children)if(card.dataset.id===id){
        const header=card.querySelector('.node-header');header.title=title;header.firstElementChild.textContent=title;card._yxHeaderSig=null;
      }
      if(current===id)$('#viewer-title').textContent=title;
      if(!current)drawLines();
    }
    if(table)renderInspector();
  }
  input.onblur=()=>finish(true);
  input.onkeydown=e=>{
    e.stopPropagation();if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();finish(e.key==='Enter');}
  };
  input.focus({preventScroll:true});
  if(input.setSelectionRange)input.setSelectionRange(0,input.value.length,'backward');
  else input.select();
  input.scrollLeft=0;
}
let projectPicker,shownProjectTitle;
function syncProjectTitle(){
  if(shownProjectTitle===undefined){shownProjectTitle=model.title;return;}
  if(shownProjectTitle===model.title)return;
  shownProjectTitle=model.title;
  if(projectPicker){
    const item=boot.projects.find(p=>p.id===boot.projectId);
    if(item)item.title=model.title;
    projectPicker.setOptions(boot.projects.map(p=>({value:p.id,label:p.title})));
  }
}
$('#viewer-title').title='双击修改页面名称';
$('#viewer-title').ondblclick=()=>renameTitle('nodes',current,$('#viewer-title'));
$('#rename-project').onclick=()=>{
  closeSelects();
  renameTitle(null,null,projectPicker?.trigger||$('#project-title'));
};
const projectHost=$('#project-select');
if(boot.projects?.length){
  const projectSelect=createSelect({label:'切换项目',variant:'yx-select-project',options:boot.projects.map(project=>({value:project.id,label:project.title})),value:boot.projectId,onChange:async id=>{
    const target=boot.projects.find(item=>item.id===id);if(!target||target.id===boot.projectId)return;
    projectSelect.setDisabled(true);activeCanvasGesture?.();closeAnnotationEditor();clearTimeout(timer);
    try{await documentView.flush();if(pendingImages.size||pendingDescriptionNodes.size)throw new Error('内容正在保存，请稍后切换项目。');if(saveFlight)await saveFlight;await save();if(dirty||saving||conflict)throw new Error('当前修改尚未保存，请先处理保存提示。');saveView();location.assign(target.url);}
    catch(error){projectSelect.setValue(boot.projectId);projectSelect.setDisabled(false);notice(error.message,[],'save');}
  }});
  projectPicker=projectSelect;
  $('#project-title').hidden=true;projectHost.hidden=false;projectHost.append(projectSelect.element);
} else projectHost.hidden=true;
function runtimeUpdateBlocked(){
  if(typeof documentView!=='undefined'&&documentMode&&documentView.isBusy())return true;
  if(devMode||conflict||experience||exporting||dirty||saving||pendingImages.size||activeCanvasGesture||cancelConnection||annotationEditorId)return true;
  if(document.activeElement?.matches('input,textarea,select,[contenteditable],.yx-select-trigger[aria-expanded="true"],.yx-select-menu button')||document.querySelector('dialog[open]'))return true;
  for(const frame of current&&frames[current]?[frames[current]]:[]){
    const doc=frame.isConnected&&frame.contentDocument;if(!doc){
      // allow-scripts 页面隔离了 DOM，只有当前页面桥确认空闲后才允许刷新。
      if(frame.isConnected&&(!frame.dataset?.bridge||frame.dataset.editing!=='idle'))return true;
      continue;
    }
    if(doc.activeElement?.matches('input,textarea,select,[contenteditable="true"]')||doc.querySelector('dialog[open],[data-current-stage="running"],[data-mobile-stage="running"],[data-upload-state="uploading"]'))return true;
    if([...doc.querySelectorAll('input,textarea,select')].some(el=>{
      if(el.type==='hidden'||el.closest?.('[hidden],template'))return false;
      if(el.type==='checkbox'||el.type==='radio')return el.checked!==el.defaultChecked;
      if(el.tagName!=='SELECT')return el.value!==el.defaultValue;
      const options=[...el.options];
      if(!el.multiple&&el.size<=1&&!options.some(o=>o.defaultSelected))return el.selectedIndex!==options.findIndex(o=>!o.disabled&&!o.closest?.('optgroup[disabled]'));
      return options.some(o=>o.selected!==o.defaultSelected);
    }))return true;
    if(doc.querySelector('[data-prototype-attachments] [data-mobile-attachment],.sixbot-mobile__selections [data-mobile-attachment]'))return true;
    if([...doc.querySelectorAll('.sixbot-composer__input,.sixbot-mobile__input')].some(el=>el.textContent?.trim()||el.querySelector?.('[data-mobile-skill],.sixbot-skill-token,.sixbot-query-token')))return true;
  }return false;
}
function flushModelRender(){
  if(!pendingModelRender||dirty||saving||conflict||experience||!documentMode&&current||runtimeUpdateBlocked())return false;
  pendingModelRender=false;renderAll();return true;
}
document.addEventListener('focusout',()=>setTimeout(flushModelRender,0));
function reloadUpdatedWorkbench(){
  if(runtimeUpdateBlocked())return false;
  try{
    saveCanvasCamera();saveView();const viewport=$('#page-viewport');
    sessionStorage.setItem('yuanxing-runtime-return:'+location.pathname,JSON.stringify({moduleId,current,selected,camera,cameras,flowContext,linesHidden,recycleOpen,view:typeof documentMode!=='undefined'&&documentMode?'document':'review',documentPosition:documentView.capturePosition(),documentScroll:$('#document-view')?.scrollTop||0,scroll:[viewport?.scrollLeft||0,viewport?.scrollTop||0]}));
  }catch{return false;}
  location.reload();return true;
}
function restoreRuntimeView(){
  try{
    const key='yuanxing-runtime-return:'+location.pathname,value=sessionStorage.getItem(key);if(!value)return;const saved=JSON.parse(value);sessionStorage.removeItem(key);
    if(!model.modules.some(m=>m.id===saved.moduleId))return;
    moduleId=saved.moduleId;current=model.nodes.some(n=>n.id===saved.current)?saved.current:null;selected=saved.selected;
    if(selected?.type==='node'&&!node(selected.id)||selected?.type==='nodes'&&selected.ids.some(id=>!node(id)))selected=null;
    camera=saved.camera;cameras=saved.cameras;flowContext=saved.flowContext;linesHidden=saved.linesHidden;recycleOpen=saved.recycleOpen;if(saved.view==='document'&&typeof documentView!=='undefined'){documentMode=true;documentView.restorePosition(saved.documentPosition);documentView.enter();}renderAll();
    requestAnimationFrame(()=>{const viewport=$('#page-viewport');if(viewport){viewport.scrollLeft=saved.scroll[0];viewport.scrollTop=saved.scroll[1];if(saved.view==='document'&&!saved.documentPosition&&$('#document-view'))$('#document-view').scrollTop=saved.documentScroll||0;}});
  }catch{/* 无法恢复时仍保留普通视图偏好。 */}
}
async function refreshSources(){
  const blocked=()=>readonly||document.hidden||dirty||saving||conflict||pendingImages.size||activeCanvasGesture||cancelConnection||annotationEditorId||runtimeUpdateBlocked();
  const presenting=readonly&&experience;
  if(sourceRefreshFlight||document.hidden||dirty||saving||conflict||pendingImages.size||(!presenting&&blocked()))return 'busy';
  function showSourceError(error){
    if(!error||refreshSources.reportedError===error)return;
    const message=$('#message');if(!message.hidden&&message.dataset.kind==='save')return;
    const heading=/^需求正文标题(?:不存在|重复)：/.test(error);
    notice(heading?'需求文档暂未同步：'+error+'。当前仍显示上次内容，请让 AI 检查原文标题与工作台引用。':'工作台暂未同步，仍显示上次内容。'+error,[['重试',refreshSources]],'source');
    refreshSources.reportedError=error;
  }
  async function reportSourceError(response){
    showSourceError((await response.json().catch(()=>null))?.error||'暂时无法读取项目，正在自动重试。');
  }
  function clearSourceError(){
    if(!refreshSources.reportedError)return;
    refreshSources.reportedError=null;const message=$('#message');if(message.dataset.kind==='source')closeNotice();
  }
  flushModelRender();
  const requestedRevision=revision;sourceRefreshFlight=true;
  let receivedStatus=false,failed=false;
  const timeout=ms=>globalThis.AbortSignal?.timeout?.(ms);
  try{
    const metadata=await fetch(apiBase+'/api/project/status',{signal:timeout(10000)});if(!metadata.ok){await reportSourceError(metadata);return 'retry';}const status=await metadata.json();
    receivedStatus=true;
    if(presenting){
      clearSourceError();
      if(!experience||document.hidden||dirty||saving||conflict||pendingImages.size)return 'busy';
      const changed=status.revision!==revision||status.sourceVersion!==bundle.sourceVersion||status.runtimeVersion!==loadedRuntimeVersion;
      const key=JSON.stringify([status.revision,status.sourceVersion,status.runtimeVersion]);
      const message=$('#message');
      if(changed&&refreshSources.prompt!==key&&message.hidden){
        refreshSources.prompt=key;
        notice('有新版本。刷新会重置当前页的临时操作。',[['刷新原型',()=>{
          if(!experience||dirty||saving||conflict||pendingImages.size||documentView.hasPendingChanges())return;
          saveView();location.reload();
        }]],'prototype-update');
      }
      return;
    }
    if(revision!==requestedRevision||blocked())return 'busy';
    if(status.runtimeVersion&&loadedRuntimeVersion&&status.runtimeVersion!==loadedRuntimeVersion){if(pendingRuntimeVersion!==status.runtimeVersion){pendingRuntimeVersion=status.runtimeVersion;return 'confirm';}reloadUpdatedWorkbench();return;}
    pendingRuntimeVersion=null;
    if(status.revision===revision&&status.sourceVersion===bundle.sourceVersion){clearSourceError();return;}
    const transfer=editorImages.request();const r=await fetch(apiBase+'/api/project',{headers:transfer.headers,signal:timeout(60000)});if(!r.ok){await reportSourceError(r);return 'retry';}const next=transfer.decode(await r.json());
    // 请求发出后可能发生剪切、粘贴及保存；旧响应不能替换更新后的本地状态。
    if(revision!==requestedRevision||blocked()||document.activeElement?.matches('input,textarea,[contenteditable]'))return 'busy';
    clearSourceError();
    if(next.revision!==revision){
      history.rebase(baseModel,next.model);model=next.model;baseModel=clone(model);revision=next.revision;bundle=next;
      if(!node(current)||!recycleOpen&&isDeletedNode(model,node(current)))current=null;
      const selectable=id=>node(id)&&(recycleOpen||!isDeletedNode(model,node(id)));
      if(selected?.type==='nodes'){
        const ids=selected.ids.filter(selectable);
        selected=ids.length>1?{type:'nodes',ids}:ids.length?{type:'node',id:ids[0]}:null;
      }else if(selected?.type==='node'&&!selectable(selected.id)||selected?.type==='edge'&&!model.edges.some(e=>e.id===selected.id)||selected?.type==='annotation'&&!model.annotations.some(a=>a.id===selected.id))selected=null;
      renderAll();
    }else{
      // 不让本地上传缓存盖住同路径被替换的图片。
      next.images={...bundle.images,...next.images};
      for(const n of model.nodes)if(n.kind==='image'&&next.resources?.[n.id]&&Object.hasOwn(next.images,n.path))next.images[n.path]=next.resources[n.id];
      const changed=next.sourcesSignature!==bundle.sourcesSignature;
      const currentChanged=changed&&current&&canvasPreviewSignature(node(current),next)!==canvasPreviewSignature(node(current),bundle);
      bundle=next;
      if(!changed)return;
      if(documentMode)documentView.render();
      else if(current){
        if(currentChanged){
          const viewport=$('#page-viewport'),{scrollLeft,scrollTop}=viewport,scale=pageScale;
          missing.clear();viewer();
          if(node(current).kind!=='note')zoom(scale/pageScale);
          viewport.scrollLeft=scrollLeft;viewport.scrollTop=scrollTop;
        }
        renderInspector();
      }else{
        positions={};missing.clear();
        const visible=previewObserver?visibleThumbCards:(typeof activeNodesHost==='function'?activeNodesHost():$('#nodes')).children;
        for(const card of visible){
          const n=node(card.dataset.id);
          if(n)previewQueue.add(card,()=>updatePreview(card,n));
        }
        renderInspector();
      }
    }
  }catch(error){
    // 重启时的短暂断开不打扰用户。持续失败时让用户知道当前显示的是旧内容。
    failed=true;
    const failures=(refreshSources.failures||0)+1;
    if(failures>=2&&!document.hidden&&!dirty&&!saving&&!conflict){
      showSourceError(receivedStatus?'项目内容未能载入，正在自动重试。':'本机服务暂时无法连接，正在自动重试。');
    }
    refreshSources.failures=failures;
    if(receivedStatus)console.warn('工作台同步失败',error);
    return 'retry';
  }
  finally{sourceRefreshFlight=false;if(!failed)refreshSources.failures=0;}
}
function startSourceSync(){
  // 同一时间只有一次探测。忙碌或请求途中到达的变更，在空闲后合并补查。
  let stream=null,connected=false,running=false,pending=false,timer=null,suspended=false;
  function schedule(delay){
    clearTimeout(timer);
    if(!suspended&&!document.hidden)timer=setTimeout(check,delay);
  }
  function invalidate(){
    pending=true;
    if(!running)schedule(50);
  }
  async function check(){
    if(suspended||document.hidden||running)return;
    if(!stream)connect();
    running=true;pending=false;
    let result;
    try{result=await refreshSources();}
    catch(error){console.warn('工作台同步失败',error);result='retry';}
    finally{
      running=false;
      schedule(pending?50:result==='confirm'?450:result==='busy'?600:result==='retry'||!connected?3000:6000);
    }
  }
  function connect(){
    if(stream||suspended||document.hidden||typeof EventSource!=='function')return;
    try{
      const source=stream=new EventSource(apiBase+'/api/project/events');
      source.addEventListener('ready',()=>{if(stream===source){connected=true;invalidate();}});
      source.addEventListener('change',invalidate);
      source.onerror=()=>{
        if(stream!==source)return;
        connected=false;
        if(source.readyState===2)stream=null;
        if(!running&&!pending)schedule(1500);
      };
    }catch{connected=false;}
  }
  function pause(){
    clearTimeout(timer);stream?.close();stream=null;connected=false;
  }
  function resume(){
    if(document.hidden||suspended){pause();return;}
    connect();invalidate();
  }
  startSourceSync.onExit=()=>{
    refreshSources.prompt=null;
    if($('#message').dataset.kind==='prototype-update')closeNotice();
    invalidate();
  };
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('pagehide',()=>{suspended=true;pause();});
  window.addEventListener('pageshow',()=>{suspended=false;resume();});
  resume();
}
try{if(boot.bundle){bundle=boot.bundle;model=migrateNodeState(bundle.model);bundle.model=model;flowContext=clone(model.contextDefaults||{});baseModel=clone(model);}else await reload(false);loadedRuntimeVersion??=bundle.runtimeVersion;let restored=null;try{restored=restoreView(model,JSON.parse(localStorage.getItem(viewKey())||'null'));}catch{}moduleId=restored?.moduleId||model.entryModule||model.modules[0]?.id;current=restored?.current||null;selected=current?{type:'node',id:current}:null;if(restored){camera=restored.camera||camera;cameras=restored.cameras;flowContext=restored.flowContext;linesHidden=restored.linesHidden;documentView.restorePosition(restored.documentPosition);if(restored.view){documentMode=restored.view==='document';experience=restored.view==='prototype';}}if(model.showPrototype===false)experience=false;if(documentMode){documentView.enter();renderAll();}else if(experience){experience=false;startExperience(restored?.activeFlow||boot.flow);if(restored?.view==='prototype'&&restored.current){flowContext=restored.flowContext;openNode(restored.current,true,{asPage:true,restore:true});}}else{renderAll();if(!current&&!restored?.camera)fit();}viewReady=true;restoreRuntimeView();saveView();if(!originalReadonly){installSourceHistory();startSourceSync();}}catch(error){notice('无法打开工作台：'+error.message,[['重试',()=>location.reload()]],'source');}finally{
  document.getElementById('workbench-loading')?.remove();
}
