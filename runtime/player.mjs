import {isDeletedNode} from './node-state.mjs';
// 页面在不具备同源权限的 iframe 中运行；这里只传递演示上下文和已声明的跳转。
export function cleanContext(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, item]) =>
    /^[A-Za-z][\w-]*$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key) &&
    (typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item))));
}

export function flowEntries(model) {
  const playable=node=>node&&!isDeletedNode(model,node)&&node.kind!=='note';
  const explicit=model.experiences?.length?model.experiences:model.flows;
  if (explicit?.length) return explicit.filter(flow => playable(model.nodes.find(node => node.id === flow.entry)));
  const module=model.modules.find(item=>item.id===model.entryModule)||model.modules[0];
  const entry=model.nodes.find(node=>node.id===module?.entry&&playable(node))||model.nodes.find(node=>node.module===module?.id&&node.overview!==false&&playable(node))||model.nodes.find(node=>node.overview!==false&&playable(node));
  return entry?[{id:'product',title:model.title||'完整原型',entry:entry.id}]:[];
}

// 缩略预览分帧挂载，取消离屏任务，不让回收站同时创建大量 iframe。
export function createPreviewQueue({request,cancel,batch=3,now=()=>performance.now(),budget=8}){
  const jobs=new Map();let frame=null,paused=false;
  const schedule=()=>{if(!paused&&jobs.size&&frame===null)frame=request(tick);};
  const tick=()=>{
    frame=null;if(paused)return;
    const start=now(),limit=Math.min(batch,jobs.size);
    for(let i=0;i<limit&&jobs.size;i++){
      const [key,run]=jobs.entries().next().value;
      jobs.delete(key);
      if(run()===true||now()-start>=budget)break;
    }
    schedule();
  };
  return {add(key,run){jobs.set(key,run);schedule();},remove(key){jobs.delete(key);},pause(){paused=true;if(frame!==null){cancel(frame);frame=null;}},resume(){if(!paused)return;paused=false;schedule();},clear(){jobs.clear();if(frame!==null)cancel(frame);frame=null;}};
}

export function thumbnailHTML(html) {
  const cache=(thumbnailHTML._c??=new Map()),cached=cache.get(html);
  if(cached!==undefined)return cached;
  const out=html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:refresh|content-security-policy)\b[^>]*>/gi, '').replace(/<base\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  if(cache.size>=64)cache.delete(cache.keys().next().value);
  cache.set(html,out);
  return out;
}

// 声明式扩展在真实页面 DOM 上处理操作，不以父页面的透明控件覆盖产品。
export function bindNativeDocument(doc,{getEdges,follow,onInput,onKeyDown}){
  doc.addEventListener('click',event=>{
    const target=event.target?.closest?.('button,input,select,textarea,a,[role="button"],[contenteditable="true"]');
    if(target?.disabled||target?.getAttribute?.('aria-disabled')==='true')return;
    const matches=[];
    for(const edge of getEdges())if(edge.selector){try{const element=event.target.closest(edge.selector);if(element)matches.push({edge,element});}catch{/* 忽略已失效的选择器，交由项目检查报告。 */}}
    if(!matches.length)return;
    const nearest=matches.reduce((a,b)=>a.element.contains(b.element)?b:a).element;
    if(nearest.disabled||nearest.getAttribute?.('aria-disabled')==='true')return;
    const form=nearest.closest?.('form');
    if(nearest.type==='submit'&&form&&!form.checkValidity()){event.preventDefault();form.reportValidity();return;}
    event.preventDefault();follow(matches.filter(item=>item.element===nearest).map(item=>item.edge));
  });
  doc.addEventListener('submit',event=>event.preventDefault());
  doc.addEventListener('input',event=>onInput?.(event,'input'));
  doc.addEventListener('change',event=>onInput?.(event,'change'));
  doc.addEventListener('keydown',event=>onKeyDown?.(event));
}

// 同一手势绑定用于文档查看区与 iframe；可独立序列化到隔离页面。
export function bindDocumentCanvasGestures(doc,send,{frame=false}={}) {
  let space=false,drag=null,moved=false;
  const removers=[],listen=(target,type,fn,options)=>{target.addEventListener(type,fn,options);removers.push(()=>target.removeEventListener(type,fn,options));};
  const editing=target=>!!target?.closest?.('input,textarea,select,[contenteditable="true"]');
  const stop=event=>{event.preventDefault();event.stopImmediatePropagation();};
  listen(doc,'keydown',event=>{if(event.code==='Space'&&!editing(event.target)){space=true;stop(event);send({action:'space',value:true});}},true);
  listen(doc,'keyup',event=>{if(event.code==='Space'){space=false;send({action:'space',value:false});}},true);
  listen(doc,'pointerdown',event=>{
    if(event.button!==0||!space||editing(event.target))return;
    drag={id:event.pointerId,x:event.clientX,y:event.clientY};moved=false;stop(event);
    event.target.setPointerCapture?.(event.pointerId);send({action:'pan-start'});
  },true);
  listen(doc,'pointermove',event=>{if(!drag||event.pointerId!==drag.id)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;drag.x=event.clientX;drag.y=event.clientY;if(dx||dy)moved=true;stop(event);send({action:'pan',dx,dy});},true);
  const end=event=>{if(!drag)return;drag=null;stop(event);send({action:'pan-end'});};
  listen(doc,'pointerup',end,true);listen(doc,'pointercancel',end,true);
  listen(doc,'click',event=>{if(moved){moved=false;stop(event);}},true);
  listen(doc,'wheel',event=>{
    if(event.ctrlKey||event.metaKey){stop(event);send({action:'zoom',x:event.clientX,y:event.clientY,delta:event.deltaY,mode:event.deltaMode});return;}
    if(!frame)return;
    // 内部列表有可滚动内容时使用原生滚动，到边界才续接外层文档。
    const win=doc.defaultView,dx=event.deltaX,dy=event.deltaY;
    for(let element=event.target?.nodeType===1?event.target:event.target?.parentElement;element;element=element.parentElement){
      const style=win.getComputedStyle(element),root=element===doc.scrollingElement;
      const y=(root||/(auto|scroll)/.test(style.overflowY))&&element.scrollHeight>element.clientHeight+1&&((dy<0&&element.scrollTop>0)||(dy>0&&element.scrollTop+element.clientHeight<element.scrollHeight-1));
      const x=(root||/(auto|scroll)/.test(style.overflowX))&&element.scrollWidth>element.clientWidth+1&&((dx<0&&element.scrollLeft>0)||(dx>0&&element.scrollLeft+element.clientWidth<element.scrollWidth-1));
      if(y||x)return;
    }
    stop(event);send({action:'scroll',dx,dy,mode:event.deltaMode});
  },{capture:true,passive:false});
  if(doc.defaultView)listen(doc.defaultView,'blur',()=>{space=false;drag=null;send({action:'space',value:false});send({action:'pan-end'});});
  return ()=>removers.forEach(remove=>remove());
}

// 局部引用只计入 iframe 和滚动容器内可见的区域。隔离页面也复用此函数。
export function visibleComponentRect(target) {
  if (!target) return null;
  const rect=target.getBoundingClientRect(),win=target.ownerDocument?.defaultView;
  if (!rect.width || !rect.height) return null;
  if (!win?.getComputedStyle) return [rect.left,rect.top,rect.width,rect.height];
  let left=Math.max(0,rect.left),top=Math.max(0,rect.top);
  let right=Math.min(win.innerWidth,rect.right),bottom=Math.min(win.innerHeight,rect.bottom);
  const clips=value=>['hidden','clip','scroll','auto','overlay'].includes(value);
  const style=win.getComputedStyle(target);
  if (style.visibility==='hidden') return null;
  // 固定定位的浮层不随普通滚动祖先裁剪。
  if (style.position!=='fixed') {
    for(let p=target.parentElement;p&&p!==target.ownerDocument.documentElement;p=p.parentElement){
      const s=win.getComputedStyle(p);
      if(s.display==='contents'||s.display==='inline')continue;
      if(clips(s.overflowX)||clips(s.overflowY)){
        const box=p.getBoundingClientRect();
        const sx=p.offsetWidth?box.width/p.offsetWidth:1,sy=p.offsetHeight?box.height/p.offsetHeight:1;
        const x=box.left+p.clientLeft*sx,y=box.top+p.clientTop*sy;
        if(clips(s.overflowX)){left=Math.max(left,x);right=Math.min(right,x+p.clientWidth*sx);}
        if(clips(s.overflowY)){top=Math.max(top,y);bottom=Math.min(bottom,y+p.clientHeight*sy);}
      }
      if(s.position==='fixed')break;
    }
  }
  return right>left&&bottom>top?[left,top,right-left,bottom-top]:null;
}

// 此函数会内嵌到原型页面，不引用模块内变量。
export function pageBridge(config,componentRect) {
  let context = {...config.context};
  const send = (type, data = {}) => parent.postMessage({yuanxing: config.token, type, ...data}, '*');
  const query = selector => { try { return document.querySelector(selector); } catch { return null; } };
  const queryAll = selector => { try { return [...document.querySelectorAll(selector)]; } catch { return []; } };
  const valueOf = element => element.type === 'checkbox' ? element.checked : element.value;
  function collect() {
    for (const element of queryAll('[data-yx-bind]')) {
      if (element.type === 'radio' && !element.checked) continue;
      context[element.dataset.yxBind] = valueOf(element);
    }
    return context;
  }
  function paint() {
    for (const element of queryAll('[data-yx-text]')) element.textContent = String(context[element.dataset.yxText] ?? '');
    for (const element of queryAll('[data-yx-visible]')) element.hidden = String(context[element.dataset.yxVisible] ?? '') !== element.dataset.yxValue;
  }
  const needMeasure = (config.annotations?.length > 0) || !!config.focusSelector;
  let measureFrame = 0,focusTarget,focusObserver;
  function measure() {
    if (!needMeasure) return;
    const positions = {};
    for (const annotation of config.annotations) {
      const element = query(annotation.selector);
      if (!element || element.closest('[hidden]')) continue;
      const rect = element.getBoundingClientRect(), offset = annotation.offset || [.5, .5];
      if (rect.width && rect.height) positions[annotation.id] = [(rect.x + rect.width * offset[0]) / config.width, (rect.y + rect.height * offset[1]) / config.height];
    }
    send('measure', {positions});
    if (config.focusSelector) {
      const target=query(config.focusSelector),rect=(componentRect||visibleComponentRect)(target);
      if(target!==focusTarget){
        focusObserver?.disconnect();focusTarget=target;
        if(target&&typeof ResizeObserver!=='undefined'){focusObserver=new ResizeObserver(scheduleMeasure);focusObserver.observe(target);}
      }
      send('component-bounds',rect?{rect}:{missing:true,closed:target?.tagName==='DIALOG'&&!target.open});
    }
  }
  function scheduleMeasure() {
    if (!needMeasure) return;
    if (typeof requestAnimationFrame !== 'function') { measure(); return; }
    if (measureFrame) return;
    measureFrame = requestAnimationFrame(() => { measureFrame = 0; measure(); });
  }
  window.addEventListener('message',event=>{
    if(event.source!==parent||event.data?.yuanxing!==config.token||event.data?.type!=='handoff-snapshot')return;
    const copy=document.documentElement.cloneNode(true),originals=[document.documentElement,...document.documentElement.querySelectorAll('*')],nodes=[copy,...copy.querySelectorAll('*')];
    nodes.forEach((n,i)=>{if(n.matches('script,iframe,object,embed')){n.remove();return;}for(const a of [...n.attributes])if(/^on/i.test(a.name))n.removeAttribute(a.name);
      if(n.tagName==='INPUT'&&n.type!=='file'){n.setAttribute('value',originals[i].value);if(originals[i].checked)n.setAttribute('checked','');else n.removeAttribute('checked');}
      if(n.tagName==='TEXTAREA')n.textContent=originals[i].value;if(n.tagName==='OPTION'){if(originals[i].selected)n.setAttribute('selected','');else n.removeAttribute('selected');}
    });send('handoff-snapshot',{html:copy.outerHTML});
  });
  function sync() { collect(); paint(); send('context', {context}); scheduleMeasure(); }
  function localAction(element) {
    const action = element.dataset.yxAction, targets = queryAll(element.dataset.yxTarget || '');
    if (action === 'show' || action === 'hide' || action === 'toggle') {
      for (const target of targets) target.hidden = action === 'toggle' ? !target.hidden : action === 'hide';
    } else if (action === 'tab') {
      for (const target of queryAll(element.dataset.yxGroup || '[data-yx-panel]')) target.hidden = !targets.includes(target);
      for (const sibling of element.parentElement?.querySelectorAll('[data-yx-action="tab"]') || []) {
        sibling.classList.toggle('active', sibling === element);
        sibling.setAttribute('aria-selected', String(sibling === element));
      }
    } else if (action === 'set' && element.dataset.yxKey) {
      context[element.dataset.yxKey] = element.dataset.yxValue ?? '';
    }
    // 不重新读取旧表单值，以免覆盖 set 操作刚设置的上下文。
    paint(); send('context', {context}); scheduleMeasure();
  }
  document.addEventListener('click', event => {
    const clicked = event.target.closest?.('button,a,input,[data-yx-action],[data-yx-id]') || event.target;
    if (clicked.disabled || clicked.getAttribute?.('aria-disabled') === 'true') return;
    collect();
    const matches = config.edges.filter(edge => edge.selector && Object.entries(edge.when || {}).every(([key,value]) => context[key] === value) && (() => { try { return !!event.target.closest(edge.selector); } catch { return false; } })());
    if (matches.length) {
      const form = clicked.closest?.('form');
      if (form && clicked.type === 'submit' && !form.checkValidity()) { event.preventDefault(); form.reportValidity(); return; }
      event.preventDefault(); event.stopImmediatePropagation();
      send('follow', {ids: matches.map(edge => edge.id), context}); return;
    }
    const action = event.target.closest?.('[data-yx-action]');
    if (action) { event.preventDefault(); localAction(action); }
    if (event.target.closest?.('a[href]')) event.preventDefault();
  }, true);
  document.addEventListener('submit', event => event.preventDefault());
  document.addEventListener('input', sync);
  document.addEventListener('change', sync);
  if (needMeasure) document.addEventListener('scroll', scheduleMeasure, true);
  for (const element of queryAll('[data-yx-bind]')) {
    const key = element.dataset.yxBind;
    if (!(key in context)) continue;
    if (element.type === 'checkbox') element.checked = !!context[key];
    else if (element.type === 'radio') element.checked = element.value === String(context[key]);
    else element.value = String(context[key]);
  }
  // 初始可见性只在进入时应用，后续可由页面操作自由改变。
  for (const element of queryAll('[data-yx-initial-visible]')) element.hidden = String(context[element.dataset.yxInitialVisible] ?? '') !== element.dataset.yxValue;
  paint(); measure();
  if(config.trackEditing){
    // 只报告忙闲，不跨沙箱读取 DOM。以节点初始化后的值为基线，避免预填项永久阻塞。
    const selector='input:not([type="hidden"]),textarea,select,[contenteditable="true"]';
    const initial=new WeakMap(),changed=new Set();
    const value=el=>el.type==='checkbox'||el.type==='radio'?el.checked:
      el.tagName==='SELECT'?[...el.options].map(o=>Number(o.selected)).join(''):
      el.isContentEditable?el.innerHTML:el.value;
    const remember=el=>{if(el&&!initial.has(el))initial.set(el,value(el));};
    for(const el of queryAll(selector))remember(el);
    let last;
    function report(){
      for(const el of changed)if(!el.isConnected||value(el)===initial.get(el))changed.delete(el);
      const busy=!!(changed.size||document.activeElement?.matches(selector)||query('dialog[open],[data-current-stage="running"],[data-mobile-stage="running"],[data-upload-state="uploading"]'));
      if(busy!==last){last=busy;send('editing',{busy});}
    }
    document.addEventListener('focusin',event=>{remember(event.target.closest?.(selector));report();},true);
    document.addEventListener('focusout',()=>queueMicrotask(report),true);
    const update=event=>{const el=event.target.closest?.(selector);if(el)changed.add(el);report();};
    document.addEventListener('input',update,true);
    document.addEventListener('change',update,true);
    document.addEventListener('reset',()=>setTimeout(report,0),true);
    if(typeof MutationObserver!=='undefined')new MutationObserver(report).observe(document.body,{
      subtree:true,childList:true,attributeFilter:['open','data-current-stage','data-mobile-stage','data-upload-state']
    });
    report();
  }
  if (needMeasure && typeof ResizeObserver !== 'undefined') new ResizeObserver(scheduleMeasure).observe(document.body);
  if (config.focusSelector && typeof MutationObserver !== 'undefined') new MutationObserver(scheduleMeasure).observe(document.body,{subtree:true,childList:true,attributes:true});
  if (needMeasure) window.addEventListener('load', measure, {once: true});
}

export function prototypeDocument(html, config) {
  const data = JSON.stringify({...config, context: cleanContext(config.context)}).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">`;
  // CSP 必须早于输入内容；移除输入自己的 CSP、base 和页面自动跳转。
  html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:refresh|content-security-policy)\b[^>]*>/gi, '').replace(/<base\b[^>]*>/gi, '');
  if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, match => match + policy);
  else if (/<html\b[^>]*>/i.test(html)) html = html.replace(/<html\b[^>]*>/i, match => match + `<head>${policy}</head>`);
  else html = `<!doctype html><html><head>${policy}</head><body>${html}</body></html>`;
  const gestures=config.documentCanvas?`<script>(${bindDocumentCanvasGestures.toString()})(document,data=>parent.postMessage({yuanxing:${JSON.stringify(config.token)},type:'document-canvas',...data},'*'),{frame:true});</script>`:'';
  const bounds=config.focusSelector?visibleComponentRect.toString():'null';
  const bridge = gestures+`<script>(${pageBridge.toString()})(${data},${bounds});</script>`;
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, bridge + '</body>') : html + bridge;
}
