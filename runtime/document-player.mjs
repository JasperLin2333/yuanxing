import {prototypeDocument,thumbnailHTML,bindNativeDocument,cleanContext,bindDocumentCanvasGestures,visibleComponentRect} from './player.mjs';
import {isDeletedNode,expandHTML,eligibleEdges,nextContext,initialNodeContext,wheelZoomFactor} from './core.mjs';

export function documentPrototypeLayout(node,availableWidth,rect,height,{maxWidth=960,maxHeight=560,frameScale,copyHeight}={}) {
  const contentWidth=rect?rect[2]+24:node.width,contentHeight=rect?rect[3]+24:node.height;
  const available=Math.max(80,availableWidth-2),baseWidth=Math.min(maxWidth,available);
  const fitWidth=rect?Math.max(16,baseWidth-32):baseWidth;
  // 说明很短时适度收紧局部预览。保留组件的可读比例，手动尺寸优先。
  const baseHeight=Math.max(120,Math.min(maxHeight,height??(contentHeight*Math.min(1,fitWidth/contentWidth)+52)));
  if(rect&&height==null&&frameScale==null&&copyHeight>0){
    // 按实际外框比例起拖，避免轻微拖动时跳回未经适配的整幅尺寸。
    const readable=Math.max(contentHeight*.76+52,(contentWidth*.76+32)*baseHeight/baseWidth);
    frameScale=Math.min(1,Math.max(copyHeight,readable,200)/baseHeight);
  }
  frameScale??=1;
  frameScale=Math.max(Math.max(.2,Math.min(240,baseWidth)/baseWidth),Math.min(2,available/baseWidth,frameScale));
  const width=baseWidth*frameScale,viewHeight=Math.max(120,baseHeight*frameScale);
  const scale=Math.min(1,Math.max(16,width-32)/contentWidth,Math.max(16,viewHeight-52)/contentHeight);
  return {scale,width,height:viewHeight,frameScale,contentWidth,contentHeight,left:rect?-rect[0]+12:0,top:rect?-rect[1]+12:0};
}
export function constrainDocumentCamera(camera,layout){
  const scale=Math.max(layout.scale/2,Math.min(Math.max(2.5,layout.scale),camera.scale));
  const axis=(offset,content,available)=>content<=available?(available-content)/2:Math.max(available-content-16,Math.min(16,offset));
  return {scale,x:axis(camera.x,layout.contentWidth*scale,layout.width),y:axis(camera.y,layout.contentHeight*scale,layout.height-36)};
}
// 共享窗口事件与可视区域观察器：28 个嵌入原型共用 5 个全局监听与 1 个观察器。
const activePlayers=new Set(),playersByToken=new Map(),liveDocumentFrames=new Set(),MAX_LIVE_DOC_FRAMES=10;
const rootObservers=new WeakMap();
let boundWindow=null,windowResizeFrame=null;
const dispatchWindowKey=event=>{for(const player of activePlayers)if(player.mounted)player.onKey(event);};
const dispatchWindowBlur=()=>{for(const player of activePlayers)if(player.mounted)player.onBlur();};
const dispatchWindowMessage=event=>{const token=event.data?.yuanxing;if(token){playersByToken.get(token)?.onMessage(event);}};
const dispatchWindowResize=()=>{
  if(typeof requestAnimationFrame!=='function'){for(const player of activePlayers)player.onResize();return;}
  if(windowResizeFrame!==null)return;
  windowResizeFrame=requestAnimationFrame(()=>{windowResizeFrame=null;for(const player of activePlayers)player.onResize();});
};
function detachWindowListeners(){
  if(!boundWindow)return;
  boundWindow.removeEventListener('keydown',dispatchWindowKey);
  boundWindow.removeEventListener('keyup',dispatchWindowKey);
  boundWindow.removeEventListener('blur',dispatchWindowBlur);
  boundWindow.removeEventListener('message',dispatchWindowMessage);
  boundWindow.removeEventListener('resize',dispatchWindowResize);
  if(windowResizeFrame!==null&&typeof cancelAnimationFrame==='function'){cancelAnimationFrame(windowResizeFrame);windowResizeFrame=null;}
  boundWindow=null;
}
function syncWindowListeners(){
  if(activePlayers.size===0){detachWindowListeners();return;}
  if(boundWindow===window)return;
  detachWindowListeners();
  boundWindow=window;
  boundWindow.addEventListener('keydown',dispatchWindowKey);
  boundWindow.addEventListener('keyup',dispatchWindowKey);
  boundWindow.addEventListener('blur',dispatchWindowBlur);
  boundWindow.addEventListener('message',dispatchWindowMessage);
  boundWindow.addEventListener('resize',dispatchWindowResize);
}
function observeVisibility(viewport,rootEl,callback){
  const key=rootEl||viewport.ownerDocument||globalThis.document;
  let entry=rootObservers.get(key);
  if(!entry){
    const callbacks=new WeakMap();
    const observer=new IntersectionObserver(entries=>{
      for(const item of entries)callbacks.get(item.target)?.(item.isIntersecting);
    },{root:rootEl||null,rootMargin:'600px 0px'});
    entry={observer,callbacks};
    rootObservers.set(key,entry);
  }
  entry.callbacks.set(viewport,callback);
  entry.observer.observe(viewport);
  return ()=>{entry.callbacks.delete(viewport);entry.observer.unobserve(viewport);};
}
function evictDocumentFrames(){
  if(liveDocumentFrames.size<=MAX_LIVE_DOC_FRAMES)return;
  for(const item of liveDocumentFrames){
    if(liveDocumentFrames.size<=MAX_LIVE_DOC_FRAMES)break;
    if(item.inView||item.isBusy())continue;
    item.suspend();
    liveDocumentFrames.delete(item);
  }
}

// 每个文档嵌入项拥有自己的播放上下文，翻页和输入不会改写文档或其他嵌入项。
export function mountDocumentPrototype(host, initialNode, viewport, block) {
  let node=initialNode,context=initialNodeContext(host.model().contextDefaults,initialNode),frame,stage,focusRect,disposed=false,pageScale=1,layout,camera,fitted=true,tools,zoomLabel,hand=false,space=false,drag=null,unbindFrame;
  let frameScale=block.frameScale??1,savedFrameScale=frameScale,frameDrag=null,extension,playbackGeneration=0,unobserveVisibility=null;
  const useLazy=typeof IntersectionObserver!=='undefined'&&host.lazy!==false;
  const bridgeToken=globalThis.crypto.randomUUID();
  const paint=()=>{
    if(!stage||!layout)return;
    camera=constrainDocumentCamera(camera,layout);pageScale=camera.scale;
    stage.style.transform=`translate3d(${camera.x}px,${camera.y}px,0) scale(${camera.scale})`;
    if(zoomLabel)zoomLabel.textContent=Math.round(camera.scale*100)+'%';
    viewport.classList.toggle('doc-canvas-pan',hand||space);
    viewport.classList.toggle('doc-canvas-dragging',!!drag);
    viewport.classList.toggle('doc-canvas-resizing',!!frameDrag);
  };
  const fit=()=>{if(!playerEntry.mounted)ensureMounted();if(!layout)return;fitted=true;camera={scale:layout.scale,x:0,y:0};paint();};
  const pairedCopy=()=>viewport.closest?.('.doc-inline-grid')?.lastElementChild;
  const computeLayout=()=>documentPrototypeLayout(node,viewport.parentElement?.clientWidth||viewport.clientWidth||960,focusRect,block.height,{
    copyHeight:!host.inspect&&block.placement?.width&&window.innerWidth>900?pairedCopy()?.offsetHeight:undefined,
    maxWidth:focusRect?Math.min(960,Math.max(320,focusRect[2]+56)):960,
    maxHeight:host.inspect?Math.max(160,viewport.parentElement?.clientHeight||360):Math.min(560,Math.max(240,(window.innerHeight||800)-160)),
    frameScale:block.frameScale==null&&frameScale===1?undefined:frameScale
  });
  const resize=()=>{
    if(disposed||!viewport.isConnected)return;
    const old=layout;
    layout=computeLayout();
    const width=(layout.width+2)+'px',height=(layout.height+2)+'px';
    if(viewport.style.width!==width)viewport.style.width=width;
    if(viewport.style.height!==height)viewport.style.height=height;
    if(!stage)return;
    stage.style.clipPath=focusRect?'inset(12px)':'';
    stage.style.visibility=node.id===initialNode.id&&block.selector&&(!focusRect||missing)?'hidden':'';
    stage.style.width=layout.contentWidth+'px';stage.style.height=layout.contentHeight+'px';
    const content=stage.firstElementChild;if(content){content.style.left=layout.left+'px';content.style.top=layout.top+'px';}
    if(fitted||!camera)fit();else{if(old){camera.x+=(layout.width-old.width)/2;camera.y+=(layout.height-old.height)/2;}paint();}
  };
  const changeFrameScale=value=>{frameScale=value;fitted=true;resize();frameScale=layout.frameScale;};
  const finishFrameResize=(cancel=false)=>{
    if(!frameDrag)return;const before=frameDrag.before,id=frameDrag.id;frameDrag=null;
    if(cancel){frameScale=before;fitted=true;resize();}else if(frameScale!==before)host.resizeFrame?.(frameScale);
    if(viewport.hasPointerCapture?.(id))viewport.releasePointerCapture(id);paint();
  };
  const frameResizeMove=event=>{
    if(!frameDrag||event.pointerId!==frameDrag.id)return;event.preventDefault();
    const dx=(event.clientX-frameDrag.x)*2/frameDrag.width,dy=(event.clientY-frameDrag.y)/frameDrag.height;
    changeFrameScale(frameDrag.scale*(1+(Math.abs(dx)>Math.abs(dy)?dx:dy)));
  };
  const frameResizeEnd=event=>{if(frameDrag?.id===event.pointerId)finishFrameResize(event.type==='pointercancel'||event.type==='lostpointercapture');};
  viewport.addEventListener('pointermove',frameResizeMove);viewport.addEventListener('pointerup',frameResizeEnd);viewport.addEventListener('pointercancel',frameResizeEnd);viewport.addEventListener('lostpointercapture',frameResizeEnd);
  const zoom=(factor,anchor)=>{
    if(!playerEntry.mounted)ensureMounted();
    if(!layout||!camera)return;
    anchor??=[layout.width/2,(layout.height-36)/2];
    const scale=Math.max(layout.scale/2,Math.min(2.5,camera.scale*factor)),ratio=scale/camera.scale;
    camera={scale,x:anchor[0]-(anchor[0]-camera.x)*ratio,y:anchor[1]-(anchor[1]-camera.y)*ratio};fitted=false;paint();
  };
  const gesture=(data,inside=false)=>{
    if(disposed||!layout)return;
    if(data.action==='zoom'&&[data.delta,data.x,data.y].every(Number.isFinite)){
      const rect=viewport.getBoundingClientRect(),origin=inside?frame.getBoundingClientRect():rect;
      zoom(wheelZoomFactor(data.delta,1,data.mode),[origin.left-rect.left+data.x*(inside?pageScale:1),origin.top-rect.top+data.y*(inside?pageScale:1)]);
    }else if(data.action==='space'){space=data.value;paint();}
    else if(data.action==='pan'&&[data.dx,data.dy].every(Number.isFinite)){fitted=false;camera.x+=data.dx*(inside?pageScale:1);camera.y+=data.dy*(inside?pageScale:1);paint();}
    else if(data.action==='scroll'&&[data.dx,data.dy].every(Number.isFinite)){const unit=data.mode===1?16:data.mode===2?(window.innerHeight||800):1;viewport.closest('#document-view')?.scrollBy({left:data.dx*unit,top:data.dy*unit});}
  };
  const control=(text,label,action)=>{const button=document.createElement('button');button.type='button';button.textContent=text;button.title=label;button.setAttribute('aria-label',label);button.onclick=action;tools.append(button);return button;};
  const mountControls=()=>{
    tools=document.createElement('div');tools.className='doc-canvas-controls';tools.setAttribute('role','group');tools.setAttribute('aria-label','画布查看');
    const icon=(label,path,action)=>{const button=control('',label,action);button.innerHTML=`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;return button;};
    const pan=icon('拖动画布（再次点击退出）','<path d="M8 12V5a2 2 0 0 1 4 0v5-6a2 2 0 0 1 4 0v7-4a2 2 0 0 1 4 0v8c0 4-2 6-6 6h-2c-3 0-4-1-6-4l-2-3a2 2 0 0 1 3-2l1 1"/>',()=>{hand=!hand;pan.setAttribute('aria-pressed',String(hand));paint();});pan.setAttribute('aria-pressed',String(hand));
    icon('缩小','<path d="M5 12h14"/>',()=>zoom(1/1.25));zoomLabel=document.createElement('span');zoomLabel.className='doc-canvas-scale';tools.append(zoomLabel);
    icon('放大','<path d="M5 12h14M12 5v14"/>',()=>zoom(1.25));
    icon('适应画布','<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5M3 3l6 6M21 3l-6 6M21 21l-6-6M3 21l6-6"/>',fit);
    icon('刷新当前画布，恢复初始状态','<path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7M20 12l-5-5"/>',reset);viewport.append(tools);
    const hint=document.createElement('span');hint.className='doc-canvas-hint';hint.textContent='空格拖动 · ⌘/Ctrl + 滚轮缩放';viewport.append(hint);
    const handle=document.createElement('button');handle.type='button';handle.className='doc-canvas-resize';handle.title='拖动等比调整画布外框大小';handle.setAttribute('aria-label',handle.title);
    handle.innerHTML='<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 11 11 3M7 11l4-4M11 11h.01" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    handle.onpointerdown=event=>{
      if(disposed||frameDrag||event.button!==0||!layout)return;event.preventDefault();event.stopPropagation();
      frameDrag={id:event.pointerId,x:event.clientX,y:event.clientY,width:layout.width,height:layout.height,scale:layout.frameScale,before:frameScale};viewport.setPointerCapture(event.pointerId);paint();
    };
    handle.onkeydown=event=>{
      if(!['ArrowUp','ArrowLeft','ArrowDown','ArrowRight','Home'].includes(event.key))return;event.preventDefault();event.stopPropagation();
      const before=frameScale;changeFrameScale(event.key==='Home'?1:(layout?.frameScale??frameScale)+(['ArrowUp','ArrowLeft'].includes(event.key)?-.05:.05));if(frameScale!==before)host.resizeFrame?.(frameScale);
    };
    viewport.append(handle);
  };
  const panDown=event=>{
    if(event.target.closest?.('.doc-canvas-controls,.doc-canvas-resize')||event.button!==0||!(hand||space))return;
    event.preventDefault();event.stopPropagation();drag={id:event.pointerId,x:event.clientX,y:event.clientY};viewport.setPointerCapture(event.pointerId);paint();
  };
  const panMove=event=>{if(!drag||drag.id!==event.pointerId)return;event.preventDefault();fitted=false;camera.x+=event.clientX-drag.x;camera.y+=event.clientY-drag.y;drag.x=event.clientX;drag.y=event.clientY;paint();};
  const panEnd=()=>{drag=null;paint();};
  viewport.addEventListener('pointerdown',panDown,true);viewport.addEventListener('pointermove',panMove);viewport.addEventListener('pointerup',panEnd);viewport.addEventListener('pointercancel',panEnd);
  const wheel=event=>{if(!(event.ctrlKey||event.metaKey))return;event.preventDefault();event.stopPropagation();const rect=viewport.getBoundingClientRect();zoom(wheelZoomFactor(event.deltaY,1,event.deltaMode),[event.clientX-rect.left,event.clientY-rect.top]);};
  viewport.addEventListener('wheel',wheel,{passive:false});
  const key=event=>{if(event.code!=='Space'||event.type==='keydown'&&event.target?.closest?.('input,textarea,select,[contenteditable="true"]'))return;space=event.type==='keydown';if(space&&viewport.matches(':hover'))event.preventDefault();paint();};
  const blur=()=>{space=false;drag=null;finishFrameResize(true);paint();};
  const navigate=id=>{if(disposed)return;const target=host.model().nodes.find(n=>n.id===id&&n.kind!=='note'&&!isDeletedNode(host.model(),n));if(target){node=target;context=initialNodeContext(context,node);render();}};
  // 每轮演示独立创建扩展；刷新前的异步回调不能再操作新一轮画布。
  function createExtension(){
    const generation=++playbackGeneration,active=()=>!disposed&&generation===playbackGeneration;
    return host.createExtension?.({
      getState:()=>({model:host.model(),n:node,current:node.id,frames:active()&&frame?{[node.id]:frame}:{},frame:active()?frame:null,pageScale,experience:true,mode:null}),
      openNode:id=>{if(active())navigate(id);},measure:()=>{if(active())resize();},renderOverlays:()=>{if(active())resize();},renderInspector:()=>{},exitExperience:()=>{if(active())navigate(initialNode.id);}
    })??host.extension;
  }
  function reset(){
    if(disposed)return;
    finishFrameResize(true);drag=null;hand=false;space=false;
    ++playbackGeneration;extension?.dispose?.();
    node=host.model().nodes.find(n=>n.id===initialNode.id)??initialNode;
    context=initialNodeContext(host.model().contextDefaults,node);
    unbindFrame?.();unbindFrame=null;frame=null;
    extension=useLazy?null:createExtension();render();
  }
  extension=useLazy?null:createExtension();
  const outgoing=()=>host.model().edges.filter(edge=>edge.from===node.id&&!edge.diagram&&!isDeletedNode(host.model(),host.model().nodes.find(n=>n.id===edge.to)));
  const scoped=fn=>host.scope?host.scope({n:node,current:node.id,frames:{[node.id]:frame},frame,pageScale,experience:true,model:host.model()},fn):fn();
  const follow=edges=>{const edge=eligibleEdges(edges,context)[0];if(!edge)return;if(scoped(()=>extension?.travel?.(edge)))return;context=nextContext(context,edge);navigate(edge.to);};
  let componentObserver,boundsObserver,observedTarget,inspectTimer,boundsFrame=null,missing=false;
  let missingTimer,closedDialog=false;
  function clearMissing(){
    clearTimeout(missingTimer);missingTimer=undefined;
    missing=false;closedDialog=false;
  }
  const showComponentMessage=(closed=false)=>{
    if(disposed||!stage||!block.selector||node.id!==initialNode.id)return;
    closedDialog=closed;
    if(missing)return;
    // 先遮住裁切区，避免弹窗关闭后露出底页。短暂重排不重建 iframe。
    missing=true;stage.style.visibility='hidden';
    missingTimer=setTimeout(()=>{
      if(disposed||!stage||!missing)return;
      // 只恢复曾经显示过且明确关闭的弹窗，避免加载失败时循环刷新。
      if(closedDialog&&focusRect&&!host.inspect){reset();return;}
      const message=document.createElement('div');message.className='doc-component-message';
      const hint=document.createElement('span'),retry=document.createElement('button');
      hint.textContent=focusRect?'组件已离开当前预览范围':'未找到选中的组件';
      retry.type='button';retry.textContent='恢复初始状态';retry.onclick=reset;
      message.append(hint,retry);viewport.append(message);
    },focusRect?400:1500);
  };
  const setFocus=rect=>{
    if(!block.selector||node.id!==initialNode.id)return;
    if(!Array.isArray(rect)||rect.length!==4||!rect.every(Number.isFinite)||rect[2]<=0||rect[3]<=0){showComponentMessage();return;}
    const changed=!focusRect||focusRect[0]!==rect[0]||focusRect[1]!==rect[1]||focusRect[2]!==rect[2]||focusRect[3]!==rect[3];
    const warning=viewport.querySelector('.doc-component-message');
    if(!changed&&!missing&&!warning)return;
    clearMissing();warning?.remove();focusRect=rect;if(changed)fitted=true;resize();
  };
  const componentBounds=()=>{
    if(disposed||node.id!==initialNode.id||!block.selector||!frame?.contentDocument)return;
    try{
      const target=frame.contentDocument.querySelector(block.selector);
      if(observedTarget!==target){
        boundsObserver?.disconnect();observedTarget=target;
        if(target&&typeof ResizeObserver!=='undefined'){
          boundsObserver=new ResizeObserver(scheduleComponentBounds);boundsObserver.observe(target);
        }
      }
      if(target?.tagName==='DIALOG'&&!target.open)showComponentMessage(true);
      else setFocus(visibleComponentRect(target));
    }catch{showComponentMessage();}
  };
  const scheduleComponentBounds=()=>{
    if(disposed)return;
    if(typeof requestAnimationFrame!=='function'){componentBounds();return;}
    if(boundsFrame!==null)return;
    boundsFrame=requestAnimationFrame(()=>{boundsFrame=null;componentBounds();});
  };
  function disconnectComponent(){
    clearMissing();
    if(boundsFrame!==null&&typeof cancelAnimationFrame==='function'){cancelAnimationFrame(boundsFrame);boundsFrame=null;}
    componentObserver?.disconnect();boundsObserver?.disconnect();observedTarget=null;clearTimeout(inspectTimer);
  }
  // 选择器预览仅返回候选范围，隔离页面继续通过原令牌通信。
  function probe(query={}){
    if(!host.inspect||!frame||disposed)return;
    if(extension?.declarative){
      host.onComponents(host.inspect(frame.contentDocument,query),query);
    }else frame.contentWindow.postMessage({yuanxing:bridgeToken,type:'inspect-components',query},'*');
  }
  function render(){
    playerEntry.mounted=true;
    if(!extension)extension=createExtension();
    unbindFrame?.();unbindFrame=null;frame=null;focusRect=null;fitted=true;camera=null;disconnectComponent();viewport.replaceChildren();stage=document.createElement('div');stage.className='doc-prototype-stage';viewport.append(stage);if(!host.inspect)mountControls();
    if(node.kind==='image'){
      const image=document.createElement('img');image.alt=node.title;image.src=host.bundle().resources[node.id];image.style.width=node.width+'px';image.style.height=node.height+'px';stage.append(image);
      for(const edge of eligibleEdges(outgoing(),context))if(edge.rect){const control=document.createElement('button');control.className='doc-image-hotspot';control.setAttribute('aria-label',edge.label||'继续');const [x,y,w,h]=edge.rect;Object.assign(control.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});control.onclick=()=>follow([edge]);stage.append(control);}
      resize();return;
    }
    const html=expandHTML(host.bundle().resources[node.id]||'',host.bundle().fragments||{});
    frame=document.createElement('iframe');frame.title=node.title;frame.style.width=node.width+'px';frame.style.height=node.height+'px';frame.style.transformOrigin='0 0';
    if(extension?.declarative){frame.setAttribute('sandbox','allow-same-origin');frame.srcdoc=thumbnailHTML(html);}
    else{frame.setAttribute('sandbox','allow-scripts');frame.srcdoc=prototypeDocument(html,{token:bridgeToken,width:node.width,height:node.height,context,edges:outgoing().map(({id,selector,when})=>({id,selector,when})),annotations:[],documentCanvas:true,focusSelector:node.id===initialNode.id?block.selector:undefined});}
    if(host.inspect&&!extension?.declarative){
      const code='('+host.inspect.toString()+')';
      const script='<script>window.addEventListener("message",e=>{const d=e.data;if(e.source!==parent||d?.yuanxing!=='+JSON.stringify(bridgeToken)+'||d.type!=="inspect-components")return;parent.postMessage({yuanxing:d.yuanxing,type:"component-options",query:d.query,items:'+code+'(document,d.query)},"*")});</script>';
      frame.srcdoc=/<\/body\s*>/i.test(frame.srcdoc)?frame.srcdoc.replace(/<\/body\s*>/i,()=>script+'</body>'):frame.srcdoc+script;
    }
    const mountedFrame=frame;
    frame.onload=()=>{
      if(disposed||frame!==mountedFrame||!frame.isConnected)return;
      if(extension?.declarative){unbindFrame=bindDocumentCanvasGestures(frame.contentDocument,data=>gesture(data,true),{frame:true});scoped(()=>{extension.layout?.(frame.contentDocument,node);extension.mount?.(frame.contentDocument,node,{interactive:true,surface:'document',context:cleanContext(context)});});
        bindNativeDocument(frame.contentDocument,{getEdges:()=>eligibleEdges(scoped(()=>extension.outgoing?extension.outgoing(outgoing(),frame.contentDocument,node.id):outgoing()),context),follow,onInput:(event,type)=>scoped(()=>extension.nativeInput?.(event,type)),onKeyDown:event=>scoped(()=>extension.nativeKeyDown?.(event))});
        if(block.selector){
          const doc=frame.contentDocument,release=unbindFrame;
          doc.addEventListener('scroll',scheduleComponentBounds,{capture:true,passive:true});
          unbindFrame=()=>{doc.removeEventListener('scroll',scheduleComponentBounds,true);release?.();};
          componentBounds();
          if(typeof MutationObserver!=='undefined'){componentObserver=new MutationObserver(scheduleComponentBounds);componentObserver.observe(doc.body,{subtree:true,attributes:true,childList:true});}
        }
      }
      resize();
      if(host.inspect){
        probe();
        inspectTimer=setTimeout(()=>{if(frame===mountedFrame)probe();},350);
      }
    };
    stage.append(frame);resize();
    if(useLazy){liveDocumentFrames.delete(playerEntry);liveDocumentFrames.add(playerEntry);evictDocumentFrames();}
  }
  function suspend(){
    if(!playerEntry.mounted||disposed)return;
    playerEntry.mounted=false;++playbackGeneration;
    unbindFrame?.();unbindFrame=null;disconnectComponent();componentObserver=null;
    extension?.dispose?.();extension=null;
    frame=null;stage=null;tools=null;zoomLabel=null;
    viewport.replaceChildren();
    if(layout){viewport.style.width=(layout.width+2)+'px';viewport.style.height=(layout.height+2)+'px';}
  }
  function ensureMounted(){
    if(disposed)return;
    if(!playerEntry.mounted)render();
    else if(useLazy&&node.kind!=='image'){liveDocumentFrames.delete(playerEntry);liveDocumentFrames.add(playerEntry);evictDocumentFrames();}
  }
  const message=event=>{
    if(disposed||!frame||event.source!==frame.contentWindow||event.data?.yuanxing!==bridgeToken)return;
    const data=event.data;
    if(data.type==='document-canvas')gesture(data,true);
    if(data.type==='context')context={...context,...cleanContext(data.context)};
    if(data.type==='follow'&&Array.isArray(data.ids)){context={...context,...cleanContext(data.context)};follow(outgoing().filter(edge=>data.ids.includes(edge.id)));}
    if(host.inspect&&data.type==='component-options'&&Array.isArray(data.items))host.onComponents(data.items,data.query||{});
    if(data.type==='component-bounds'){if(data.missing)showComponentMessage(data.closed===true);else setFocus(data.rect);}
  };
  const isBusy=()=>{if(frameDrag||drag)return true;if(!frame)return false;try{const doc=frame.contentDocument;return document.activeElement===frame||!!doc?.activeElement?.matches('input,textarea,select,[contenteditable="true"]');}catch{return document.activeElement===frame;}};
  const playerEntry={mounted:false,inView:!useLazy,onKey:key,onBlur:blur,onMessage:message,onResize:resize,isBusy,suspend};
  activePlayers.add(playerEntry);playersByToken.set(bridgeToken,playerEntry);syncWindowListeners();
  const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(resize):null;
  let refreshPending=false,observedRoot;
  const refresh=()=>{
    if(disposed||refreshPending)return;
    refreshPending=true;
    queueMicrotask(()=>{
    refreshPending=false;
    if(disposed)return;
    observer?.disconnect();observer?.observe(viewport.parentElement||viewport);
    const copy=pairedCopy();if(copy)observer?.observe(copy);
    resize();
    const root=viewport.closest?.('#document-view')||null;
    if(useLazy&&observedRoot!==root){
      observedRoot=root;
      unobserveVisibility?.();
      unobserveVisibility=observeVisibility(viewport,root,visible=>{
        playerEntry.inView=visible;
        if(visible)ensureMounted();
        else if(playerEntry.mounted&&node.kind!=='image')evictDocumentFrames();
      });
    }
  });};
  if(useLazy){layout=computeLayout();viewport.style.width=(layout.width+2)+'px';viewport.style.height=(layout.height+2)+'px';}
  else render();
  refresh();
  return {refresh,fit,zoom,probe,updateBlock(next){block=next;const value=block.frameScale??1;if(value!==savedFrameScale){savedFrameScale=value;changeFrameScale(value);}},dispose(){if(disposed)return;finishFrameResize(true);disposed=true;++playbackGeneration;unobserveVisibility?.();unobserveVisibility=null;unbindFrame?.();viewport.removeEventListener('pointermove',frameResizeMove);viewport.removeEventListener('pointerup',frameResizeEnd);viewport.removeEventListener('pointercancel',frameResizeEnd);viewport.removeEventListener('lostpointercapture',frameResizeEnd);viewport.removeEventListener('pointerdown',panDown,true);viewport.removeEventListener('pointermove',panMove);viewport.removeEventListener('pointerup',panEnd);viewport.removeEventListener('pointercancel',panEnd);viewport.removeEventListener('wheel',wheel);observer?.disconnect();disconnectComponent();extension?.dispose?.();activePlayers.delete(playerEntry);playersByToken.delete(bridgeToken);liveDocumentFrames.delete(playerEntry);viewport.replaceChildren();frame=null;stage=null;tools=null;zoomLabel=null;syncWindowListeners();},isBusy};
}
