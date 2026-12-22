import test from 'node:test';
import assert from 'node:assert/strict';
import {documentPrototypeLayout,constrainDocumentCamera,mountDocumentPrototype} from '../runtime/document-player.mjs';
import {bindDocumentCanvasGestures,prototypeDocument} from '../runtime/player.mjs';
import vm from 'node:vm';
import {createDocumentView,validateDocument} from '../runtime/document.mjs';

// 只模拟挂载接口与事件分发，不启动浏览器。
function environment(t){
  const listeners=new Map(),cleanups=[],originals={document:globalThis.document,window:globalThis.window,ResizeObserver:globalThis.ResizeObserver,requestAnimationFrame:globalThis.requestAnimationFrame,cancelAnimationFrame:globalThis.cancelAnimationFrame};
  const emitter=()=>{const handlers=new Map();return {addEventListener(type,fn){if(!handlers.has(type))handlers.set(type,new Set());handlers.get(type).add(fn);},removeEventListener(type,fn){handlers.get(type)?.delete(fn);},dispatch(type,data={}){let stopped=false;const event={target:this,preventDefault(){this.prevented=true;},stopPropagation(){},stopImmediatePropagation(){stopped=true;},...data,type};for(const fn of handlers.get(type)||[]){fn(event);if(stopped)break;}return event;}};};
  const element=tag=>({...emitter(),
    classList:{toggle(){}},closest(){return null;},matches(){return false;},getBoundingClientRect(){return {left:0,top:0};},setPointerCapture(){},tagName:tag.toUpperCase(),style:{},dataset:{},children:[],attrs:{},isConnected:true,clientWidth:1400,
    append(...children){for(const child of children){child.parentElement=this;this.children.push(child);}},
    replaceChildren(...children){for(const child of this.children)child.isConnected=false;this.children=[];this.append(...children);},
    get firstElementChild(){return this.children[0];},
    setAttribute(key,value){this.attrs[key]=value;},querySelector(){return null;},querySelectorAll(){return [];},
    ...(tag==='iframe'?{contentWindow:{scrollX:0,scrollY:0},contentDocument:{}}:{})
  });
  globalThis.document={createElement:element};
  globalThis.window={innerHeight:800,
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn);}
  };
  globalThis.ResizeObserver=undefined;
  const frames=new Map();let frameId=0;globalThis.requestAnimationFrame=fn=>{frames.set(++frameId,fn);return frameId;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
  t.after(()=>{for(const cleanup of cleanups)cleanup();for(const [key,value] of Object.entries(originals)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  return {viewport(){const parent=element('article'),viewport=element('div');parent.append(viewport);return viewport;},
    message(event){for(const fn of listeners.get('message')||[])fn(event);},cleanup:fn=>cleanups.push(fn)};
}
const model=()=>({nodes:[{id:'one',title:'页面一',kind:'html',width:1280,height:800},{id:'two',title:'页面二',kind:'html',width:1280,height:800}],edges:[{id:'next',from:'one',to:'two',selector:'#next'}],contextDefaults:{role:'admin'}});

test('删除空白文字块可撤销，不影响有内容或图片的块及输入法',t=>{
  const env=environment(t),root=env.viewport(),m=model(),history=[];
  m.document={version:1,blocks:[{id:'empty',type:'text',format:'heading1',text:''},{id:'keep',type:'text',text:'保留'}]};
  let view;view=createDocumentView({root,model:()=>m,bundle:()=>({}),markdown:value=>value,read:node=>node.textContent||'',changeText:fn=>fn(m),changeStructure:fn=>{history.push(structuredClone(m.document));fn(m);view.render();}});
  env.cleanup(()=>view.leave());view.enter();
  const editor=()=>root.children[1].children[0].children[1].children[0].children[0];
  const key=(extra={})=>{const event={key:'Backspace',preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...extra};editor().onkeydown(event);return event;};
  editor().textContent='文字';assert(!key().prevented);assert.equal(m.document.blocks.length,2);
  editor().textContent='';assert(!key({isComposing:true}).prevented);
  editor().querySelector=()=>({});assert(!key().prevented);editor().querySelector=()=>null;
  editor().textContent=' \u200b';assert(key({key:'Delete'}).prevented);assert.deepEqual(m.document.blocks.map(b=>b.id),['keep']);
  m.document=history.pop();view.render();assert.deepEqual(m.document.blocks.map(b=>b.id),['empty','keep']);
});
function frameOf(viewport){return viewport.firstElementChild.firstElementChild;}
function loadFrame(frame){
  const listeners={};frame.contentDocument={addEventListener(name,fn){const previous=listeners[name];listeners[name]=previous?event=>{previous(event);fn(event);}:fn;},removeEventListener(){}};frame.onload();
  return {listeners,click(selector){const control={contains:other=>other===control,closest:()=>null};listeners.click({target:{closest:value=>value===selector?control:null},preventDefault(){}});}};
}

test('长图完整适应有边界画布，缩放复位只变换原内容，热点位置不变',t=>{
  const env=environment(t),viewport=env.viewport(),m=model();m.nodes[0]={...m.nodes[0],kind:'image',width:1258,height:1148};m.edges[0].rect=[.315,.882,.213,.06];
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'agreement.png',two:'<main>结果</main>'}})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  const stage=viewport.firstElementChild,image=stage.firstElementChild,hotspot=stage.children[1],size=[viewport.style.width,viewport.style.height],initial=stage.style.transform;
  assert.equal(parseFloat(stage.style.width),1258);assert.equal(parseFloat(viewport.style.height),562);
  const layout=documentPrototypeLayout(m.nodes[0],1400);assert(layout.scale*1148<=layout.height-52);assert(layout.scale*1258<layout.width);
  assert.equal(hotspot.style.top,'88.2%');assert.equal(hotspot.style.left,'31.5%');
  mounted.zoom(2);assert.notEqual(stage.style.transform,initial);assert.deepEqual([viewport.style.width,viewport.style.height],size);assert.equal(frameOf(viewport),image);
  mounted.fit();assert.equal(stage.style.transform,initial);assert.equal(frameOf(viewport),image);
  const narrow=documentPrototypeLayout(m.nodes[0],402);assert(narrow.width<=400);assert(narrow.height<=560);
});

test('拖动与缩放都有边界，适应后完整可见且不落入控制栏',()=>{
  const layout=documentPrototypeLayout({width:1280,height:800},642),fit=constrainDocumentCamera({scale:layout.scale,x:0,y:0},layout);
  assert(fit.x>=16);assert(fit.y>=8);assert(fit.y+800*fit.scale<=layout.height-36);
  const far=constrainDocumentCamera({scale:100,x:-1e6,y:1e6},layout);assert.equal(far.scale,2.5);assert(far.x+1280*far.scale>=layout.width-16);assert.equal(far.y,16);
  assert.equal(constrainDocumentCamera({scale:0,x:0,y:0},layout).scale,layout.scale/2);
});

test('项目局部操作交给自己的播放器，输入和尺寸切换不重建 iframe',t=>{
  const env=environment(t),viewport=env.viewport(),m=model(),travelled=[],inputs=[];let api;
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<input><button>选择</button>'}}),createExtension:host=>{
    api=host;return {declarative:true,outgoing:()=>[{id:'local',from:'one',to:'one',selector:'#local',prototypeAction:true}],travel(edge){travelled.push(edge);return true;},nativeInput(event,type){inputs.push([event.target.value,type,host.getState().current]);}};
  }},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  const frame=frameOf(viewport),doc=loadFrame(frame);frame.contentDocument.draft='保留输入';doc.click('#local');
  assert.equal(travelled.length,1);assert(travelled[0].prototypeAction);assert.equal(frameOf(viewport),frame);
  doc.listeners.input({target:{value:'填写内容'}});assert.deepEqual(inputs,[['填写内容','input','one']]);
  mounted.zoom(1.25);mounted.fit();assert.equal(frameOf(viewport),frame);assert.equal(frame.contentDocument.draft,'保留输入');assert.equal(api.getState().frame,frame);
  doc.click('#next');assert.equal(frameOf(viewport),frame,'扩展只暴露的局部操作不会误触全局跳转');
});

test('每个嵌入项独立创建扩展，普通跳转与异步回调留在原嵌入项',async t=>{
  const env=environment(t),first=env.viewport(),second=env.viewport(),m=model(),apis=[];
  const host={model:()=>m,bundle:()=>({resources:{one:'<button>下一页</button>',two:'<input>'}}),createExtension:api=>{apis.push(api);return {declarative:true};}};
  const a=mountDocumentPrototype(host,m.nodes[0],first,{}),b=mountDocumentPrototype(host,m.nodes[0],second,{});env.cleanup(()=>{a.dispose();b.dispose();});
  const beforeSecond=frameOf(second);loadFrame(frameOf(first)).click('#next');assert.equal(apis[0].getState().current,'two');assert.equal(apis[1].getState().current,'one');assert.equal(frameOf(second),beforeSecond);
  await Promise.resolve();apis[1].openNode('two');assert.equal(apis[1].getState().current,'two');assert.equal(apis[1].getState().frames.two,frameOf(second));assert.equal(apis[0].getState().current,'two');
  a.dispose();assert.equal(first.children.length,0);apis[0].openNode('one');assert.equal(first.children.length,0,'销毁后的回调不再挂载页面');
});

test('截图热点也调用项目操作，旧 iframe 的加载和消息不改变当前页',t=>{
  const env=environment(t),viewport=env.viewport(),m=model(),handled=[];m.nodes.unshift({id:'agreement',title:'协议',kind:'image',width:1258,height:1148});m.edges.push({id:'agree',from:'agreement',to:'one',rect:[.3,.8,.2,.1],agreementAction:'agree'});let api;
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<input>',two:'<input>'}}),createExtension:host=>{
    api=host;return {declarative:true,travel(edge){if(!edge.agreementAction)return false;handled.push(edge.agreementAction);host.openNode(edge.to);return true;}};
  }},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  viewport.firstElementChild.children[1].onclick();assert.deepEqual(handled,['agree']);assert.equal(api.getState().current,'one');
  const old=frameOf(viewport);api.openNode('two');old.onload();assert.equal(api.getState().current,'two');
  env.message({source:old.contentWindow,data:{type:'follow',ids:['next']}});assert.equal(api.getState().current,'two');
});

test('隔离页面注入相同手势绑定，普通滚轮保留内部列表并续接外层文档',()=>{
  const handlers=new Map(),messages=[],win={addEventListener(){},removeEventListener(){},getComputedStyle:()=>({overflowY:'auto',overflowX:'hidden'})};
  const doc={defaultView:win,addEventListener(name,fn){if(!handlers.has(name))handlers.set(name,[]);handlers.get(name).push(fn);},removeEventListener(name,fn){handlers.set(name,handlers.get(name).filter(item=>item!==fn));}};
  const dispose=bindDocumentCanvasGestures(doc,data=>messages.push(data),{frame:true});
  const list={nodeType:1,scrollHeight:500,clientHeight:100,scrollTop:50,scrollWidth:100,clientWidth:100,parentElement:null};
  const wheel=(extra={})=>{const event={target:list,deltaX:0,deltaY:40,deltaMode:0,preventDefault(){this.prevented=true;},stopImmediatePropagation(){},...extra};handlers.get('wheel')[0](event);return event;};
  assert(!wheel().prevented);assert.equal(messages.length,0);
  list.scrollTop=400;assert(wheel().prevented);assert.equal(messages.at(-1).action,'scroll');
  assert(wheel({ctrlKey:true,clientX:30,clientY:40}).prevented);assert.equal(messages.at(-1).action,'zoom');
  dispose();assert.equal(handlers.get('wheel').length,0);
  const html=prototypeDocument('<body><input></body>',{token:'token',width:1280,height:800,context:{},edges:[],annotations:[],documentCanvas:true});
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];assert.equal(scripts.length,2);for(const script of scripts)new vm.Script(script[1]);
  assert(html.includes("type:'document-canvas'"));
});

test('查看区拖动和缩放不改变文档尺寸，普通滚轮保持默认行为，销毁移除手势',t=>{
  const env=environment(t),viewport=env.viewport(),m=model();m.nodes[0].kind='image';
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'page.png'}})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  const stage=viewport.firstElementChild,size=[viewport.style.width,viewport.style.height];mounted.zoom(2);
  const tools=viewport.children[1];tools.children[0].onclick();
  viewport.dispatch('pointerdown',{button:0,pointerId:1,clientX:300,clientY:300});const before=stage.style.transform;
  viewport.dispatch('pointermove',{pointerId:1,clientX:230,clientY:260});assert.notEqual(stage.style.transform,before);viewport.dispatch('pointerup');
  assert.deepEqual([viewport.style.width,viewport.style.height],size);assert(!viewport.dispatch('wheel',{deltaY:30}).prevented);
  assert(viewport.dispatch('wheel',{ctrlKey:true,deltaY:-100,clientX:200,clientY:100}).prevented);
  const last=stage.style.transform;mounted.dispose();viewport.dispatch('wheel',{ctrlKey:true,deltaY:-100});assert.equal(stage.style.transform,last);
});

test('宽扁流程图可缩小外框宽度，控制栏仍有最小操作高度',()=>{
  const node={width:1510,height:150},full=documentPrototypeLayout(node,1400),small=documentPrototypeLayout(node,1400,null,undefined,{frameScale:.5});
  assert.equal(small.width,full.width/2);assert(small.height>=120);assert(small.scale*node.width<=small.width-32+1e-9);assert(small.scale*node.height<=small.height-52+1e-9);
});

test('PRD 图片原位置使用共享查看器，保存外框不改写正文且缓存独立复用',t=>{
  const env=environment(t),create=document.createElement,paragraphs=[];
  document.createElement=tag=>{
    const element=create(tag);
    Object.defineProperty(element,'innerHTML',{set(value){
      if(value!=='source-fixture')return;
      const picture=create('p'),image=create('img'),text=create('p');picture.dataset.sourceLine='0';text.dataset.sourceLine='1';picture.textContent='';text.textContent='业务规则';
      image.getAttribute=key=>key==='data-asset-path'?'assets/source-flow.png':null;picture.append(image);element.append(picture,text);
      element.querySelectorAll=selector=>selector==='img[data-asset-path]'?[image]:selector==='[data-source-line]'?[picture,text]:[];paragraphs.push({picture,text,image});
    }});return element;
  };
  const m=model(),path='../artifact/assets/flow.png';m.document={version:1,blocks:[{id:'prd',type:'source',path:'需求.md',imageFrames:{[path]:{node:'one',frameScale:.8}}}]};
  let mounts=0,saves=0,sourceWrites=0,viewport,disposals=0;
  const bundle={resources:{one:'<svg viewBox="0 0 1280 800"></svg>'},documentImagePaths:{'["需求.md","",false]':{'assets/source-flow.png':path}}};
  const view=createDocumentView({root:env.viewport(),model:()=>m,bundle:()=>bundle,sourceMarkdown:()=> 'source-fixture',read:node=>node.textContent,changeText:fn=>{fn(m);saves++;},saveSource:()=>{sourceWrites++;},mountPrototype(node,target,block,options){mounts++;viewport=target;const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>bundle,...options},node,target,block);return {...mounted,dispose(){disposals++;mounted.dispose();}};}});
  env.cleanup(()=>view.leave());view.enter();
  assert.equal(paragraphs[0].picture.contentEditable,'false');assert.equal(paragraphs[0].text.contentEditable,'true');assert.equal(paragraphs[0].picture.children[0],viewport);
  const frame=frameOf(viewport);resizeHandle(viewport).onkeydown({key:'ArrowLeft',preventDefault(){},stopPropagation(){}});
  assert(Math.abs(m.document.blocks[0].imageFrames[path].frameScale-.75)<1e-9);assert.equal(saves,1);assert.equal(sourceWrites,0);
  view.render();assert.equal(mounts,1);assert.equal(frameOf(viewport),frame);assert.equal(paragraphs[1].picture.children[0],viewport);
  m.document.blocks[0].imageFrames={};view.render();assert.equal(disposals,1);assert.equal(paragraphs.at(-1).picture.children[0],paragraphs.at(-1).image);
});

const resizeHandle=viewport=>viewport.children.find(child=>child.className==='doc-canvas-resize');
function startResize(viewport,id=9){resizeHandle(viewport).onpointerdown({button:0,pointerId:id,clientX:800,clientY:600,preventDefault(){},stopPropagation(){}});}

test('外框可等比缩为二分之一或三分之一，内容适应新空间且比例保持一致',()=>{
  const node={width:1280,height:800},full=documentPrototypeLayout(node,1400);
  for(const frameScale of [.5,1/3]){
    const resized=documentPrototypeLayout(node,1400,null,undefined,{frameScale});
    assert.equal(resized.width,full.width*frameScale);assert.equal(resized.height,full.height*frameScale);
    assert(resized.scale*node.width<=resized.width-32);assert(resized.scale*node.height<=resized.height-52);
  }
  const narrow=documentPrototypeLayout(node,360,null,undefined,{frameScale:2});assert(narrow.width<=358);assert(narrow.height>=120);
  const tiny=documentPrototypeLayout(node,1400,null,undefined,{frameScale:.001});assert(tiny.width>=240);assert(tiny.height>=120);
});

test('拖动外框缩小实际文档占位，松手后保存一次，原 iframe 和输入保持不变',t=>{
  const env=environment(t),viewport=env.viewport(),m=model(),saved=[];
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<input>'}}),resizeFrame:value=>saved.push(value)},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  const frame=frameOf(viewport),width=parseFloat(viewport.style.width)-2,height=parseFloat(viewport.style.height)-2;frame.contentDocument.draft='已填写内容';
  startResize(viewport);assert(mounted.isBusy());viewport.dispatch('pointermove',{pointerId:9,clientX:800,clientY:600-height/2});
  assert.equal(parseFloat(viewport.style.width)-2,width/2);assert.equal(parseFloat(viewport.style.height)-2,height/2);assert.deepEqual(saved,[]);
  viewport.dispatch('pointerup',{pointerId:9});assert.deepEqual(saved,[.5]);assert(!mounted.isBusy());
  mounted.updateBlock({frameScale:.5});assert.equal(frameOf(viewport),frame);assert.equal(frame.contentDocument.draft,'已填写内容');
  mounted.updateBlock({frameScale:1/3});assert.equal(parseFloat(viewport.style.height)-2,height/3);assert.equal(frameOf(viewport),frame);
  resizeHandle(viewport).onkeydown({key:'Home',preventDefault(){},stopPropagation(){}});assert.equal(parseFloat(viewport.style.height)-2,height);assert.equal(saved.at(-1),1);
});

test('取消外框调整恢复原尺寸，独立预览及只读原文保持不变',t=>{
  const env=environment(t),first=env.viewport(),second=env.viewport(),m=model(),block={},before=JSON.stringify(m);
  const host={model:()=>m,bundle:()=>({resources:{one:'<input>'}})},a=mountDocumentPrototype(host,m.nodes[0],first,block),b=mountDocumentPrototype(host,m.nodes[0],second,{});env.cleanup(()=>{a.dispose();b.dispose();});
  const size=[first.style.width,first.style.height];startResize(first);first.dispatch('pointermove',{pointerId:9,clientX:800,clientY:450});
  assert.notDeepEqual([first.style.width,first.style.height],size);assert.deepEqual([second.style.width,second.style.height],size);
  first.dispatch('pointercancel',{pointerId:9});assert.deepEqual([first.style.width,first.style.height],size);assert.deepEqual(block,{});assert.equal(JSON.stringify(m),before);
  startResize(first);first.dispatch('pointermove',{pointerId:9,clientX:800,clientY:450});first.dispatch('pointerup',{pointerId:9});assert.notEqual(first.style.height,size[1]);assert.deepEqual(block,{});
});

test('文档保存外框比例并复用缓存，重绘和撤销都不重建原型',t=>{
  const env=environment(t),root=env.viewport(),m=model();m.document={version:1,blocks:[{id:'preview',type:'prototype',node:'one'}]};
  let viewport,mounts=0,saves=0;const bundle={resources:{one:'<input>'}};
  const view=createDocumentView({root,model:()=>m,bundle:()=>bundle,changeText:fn=>{fn(m);saves++;},mountPrototype(node,target,block,options){mounts++;viewport=target;return mountDocumentPrototype({model:()=>m,bundle:()=>bundle,...options},node,target,block);}});env.cleanup(()=>view.leave());view.enter();
  const frame=frameOf(viewport),height=parseFloat(viewport.style.height)-2;startResize(viewport);viewport.dispatch('pointermove',{pointerId:9,clientX:800,clientY:600-height/2});viewport.dispatch('pointerup',{pointerId:9});
  assert.equal(m.document.blocks[0].frameScale,.5);assert.equal(saves,1);assert.deepEqual(validateDocument(m),[]);view.render();assert.equal(mounts,1);assert.equal(frameOf(viewport),frame);
  delete m.document.blocks[0].frameScale;view.render();assert.equal(mounts,1);assert.equal(parseFloat(viewport.style.height)-2,height);assert.equal(frameOf(viewport),frame);
  m.document.blocks[0].frameScale=NaN;assert(validateDocument(m).some(error=>error.includes('外框比例')));
});

test('文档中同一 HTML 按节点应用初值，跳转继承输入且仅覆盖指定字段',t=>{
  const env=environment(t),viewport=env.viewport(),m=model();
  m.nodes[0].initialContext={dialog:'open',customer:'初始客户'};m.nodes[1].initialContext={dialog:'closed'};m.edges[0].setContext={step:'next'};
  const html='<button data-yx-action="hide" data-yx-target="#form">关闭</button><section id="form" data-yx-initial-visible="dialog" data-yx-value="open"></section>';
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:html,two:html}})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  const first=frameOf(viewport),token=first.srcdoc.match(/"token":"([^"]+)"/)[1];assert(first.srcdoc.includes('"dialog":"open"'));assert(first.srcdoc.includes('"customer":"初始客户"'));
  env.message({source:first.contentWindow,data:{yuanxing:token,type:'context',context:{customer:'顾言'}}});
  env.message({source:first.contentWindow,data:{yuanxing:token,type:'follow',ids:['next']}});
  const next=frameOf(viewport);assert.notEqual(next,first);assert(next.srcdoc.includes('"dialog":"closed"'));assert(next.srcdoc.includes('"customer":"顾言"'));assert(next.srcdoc.includes('"step":"next"'));assert(next.srcdoc.includes('"role":"admin"'));
});

test('文档声明式页面不拦截条件不匹配的控件，匹配时沿流程跳转',t=>{
  const env=environment(t),m=model();m.edges[0].when={role:'member'};
  const build=()=>{const viewport=env.viewport();const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<button>继续</button>',two:'<p>完成</p>'}}),createExtension:()=>({declarative:true})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());return viewport;};
  const first=build(),frame=frameOf(first),doc=loadFrame(frame),control={contains:other=>other===control,closest:()=>null};let prevented=0;
  doc.listeners.click({target:{closest:value=>value==='#next'?control:null},preventDefault(){prevented++;}});assert.equal(prevented,0);assert.equal(frameOf(first),frame);
  m.nodes[0].initialContext={role:'member'};const second=build(),original=frameOf(second),next=loadFrame(original);
  next.listeners.click({target:{closest:value=>value==='#next'?control:null},preventDefault(){prevented++;}});assert.equal(prevented,1);assert.notEqual(frameOf(second),original);
});

test('声明式扩展读取节点合并后的初始上下文副本',t=>{
  const env=environment(t),viewport=env.viewport(),m=model(),mountedOptions=[];
  m.contextDefaults={customer:'原始客户'};m.nodes[0].initialContext={dialog:'open'};
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<p>页面</p>'}}),createExtension:()=>({declarative:true,mount(doc,node,options){mountedOptions.push(options);options.context.customer='扩展内部修改';}})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  loadFrame(frameOf(viewport));assert.equal(mountedOptions[0].surface,'document');assert.equal(mountedOptions[0].interactive,true);assert.equal(mountedOptions[0].context.dialog,'open');assert.equal(m.contextDefaults.customer,'原始客户');
});


const refreshCanvas=viewport=>viewport.children.find(child=>child.className==='doc-canvas-controls').children.find(child=>child.attrs?.['aria-label']==='刷新当前画布，恢复初始状态').onclick();

test('工具栏局部刷新恢复节点初值与适应，保留外框、文档和其他嵌入项',t=>{
  const env=environment(t),first=env.viewport(),second=env.viewport(),m=model();
  m.nodes[0].initialContext={customer:'初始客户',dialog:'open'};m.nodes[1].initialContext={dialog:'closed'};
  const before=JSON.stringify(m),host={model:()=>m,bundle:()=>({resources:{one:'<input>',two:'<input>'}})};
  const a=mountDocumentPrototype(host,m.nodes[0],first,{frameScale:.5}),b=mountDocumentPrototype(host,m.nodes[0],second,{});env.cleanup(()=>{a.dispose();b.dispose();});
  const original=frameOf(first),other=frameOf(second),size=[first.style.width,first.style.height],transform=first.firstElementChild.style.transform;
  const token=original.srcdoc.match(/"token":"([^"]+)"/)[1];other.contentDocument.draft='其他画布输入';first.parentElement.scrollTop=321;
  env.message({source:original.contentWindow,data:{yuanxing:token,type:'follow',ids:['next'],context:{customer:'已输入客户',temporary:'本轮数据'}}});
  const next=frameOf(first);assert(next.srcdoc.includes('已输入客户'));a.zoom(2);refreshCanvas(first);
  const reset=frameOf(first);assert.notEqual(reset,original);assert.notEqual(reset,next);assert(reset.srcdoc.includes('初始客户'));assert(reset.srcdoc.includes('"dialog":"open"'));assert(!reset.srcdoc.includes('本轮数据'));
  assert.equal(first.firstElementChild.style.transform,transform);assert.deepEqual([first.style.width,first.style.height],size);assert.equal(first.parentElement.scrollTop,321);
  assert.equal(frameOf(second),other);assert.equal(other.contentDocument.draft,'其他画布输入');assert.equal(JSON.stringify(m),before);
  next.onload();env.message({source:next.contentWindow,data:{yuanxing:token,type:'follow',ids:['next']}});assert.equal(frameOf(first),reset);
  refreshCanvas(first);assert.notEqual(frameOf(first),reset,'可重复刷新');
});

test('刷新重建声明式扩展，丢弃临时状态并隔离旧异步回调',async t=>{
  const env=environment(t),viewport=env.viewport(),m=model(),sessions=[];
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<input>',two:'<p>结果</p>'}}),createExtension:api=>{
    const session={api,temporary:'初始',disposed:0};sessions.push(session);return {declarative:true,dispose(){session.disposed++;}};
  }},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  sessions[0].temporary='修改';sessions[0].api.openNode('two');refreshCanvas(viewport);
  assert.equal(sessions.length,2);assert.equal(sessions[0].disposed,1);assert.equal(sessions[1].temporary,'初始');assert.equal(sessions[1].api.getState().current,'one');
  const frame=frameOf(viewport);await Promise.resolve();sessions[0].api.openNode('two');sessions[0].api.exitExperience();sessions[0].api.measure();assert.equal(frameOf(viewport),frame);assert.equal(sessions[0].api.getState().frame,null);
  sessions[1].api.openNode('two');assert.notEqual(frameOf(viewport),frame,'新一轮仍可正常交互');
  mounted.dispose();assert.equal(sessions[1].disposed,1);
});

test('截图热点跳转后局部刷新返回原截图及热点',t=>{
  const env=environment(t),viewport=env.viewport(),m=model();m.nodes[0].kind='image';m.edges[0].rect=[.1,.1,.2,.2];
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'page.png',two:'<input>'}})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  viewport.firstElementChild.children[1].onclick();assert.equal(frameOf(viewport).tagName,'IFRAME');refreshCanvas(viewport);
  assert.equal(frameOf(viewport).tagName,'IMG');assert.equal(frameOf(viewport).src,'page.png');assert.equal(viewport.firstElementChild.children[1].attrs['aria-label'],'继续');
});


test('嵌入画布工具以图标按拖动、缩放、适应和刷新排列',t=>{
  const env=environment(t),viewport=env.viewport(),m=model();
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<main></main>'}})},m.nodes[0],viewport,{});env.cleanup(()=>mounted.dispose());
  const controls=viewport.children.find(child=>child.className==='doc-canvas-controls').children;
  assert.deepEqual(controls.map(item=>item.attrs?.['aria-label']||'缩放比例'),['拖动画布（再次点击退出）','缩小','缩放比例','放大','适应画布','刷新当前画布，恢复初始状态']);
  for(const button of controls.filter(item=>item.tagName==='BUTTON'))assert.match(button.innerHTML,/<svg/);
  controls[0].onclick();assert.equal(controls[0].attrs['aria-pressed'],'true');
});

test('选择组件优先识别弹窗本体，忽略整屏遮罩并保留子控件',async()=>{
  const {inspectDocumentComponents}=await import('../runtime/document.mjs');
  const win={innerWidth:1280,innerHeight:800,CSS:{escape:v=>v},getComputedStyle:()=>({visibility:'visible',opacity:'1'})};
  const element=(id,tagName,w,h,parentElement,modal)=>({
    id,tagName,parentElement,classList:[],textContent:id,closest:()=>null,
    matches:()=>!!modal,getAttribute:()=>null,querySelector:()=>null,
    getBoundingClientRect:()=>({left:0,top:0,width:w,height:h,bottom:h,right:w})
  });
  const mask=element('mask','DIV',1280,800,null,true),panel=element('modal-body','SECTION',450,360,mask,true);
  const btn=element('save','BUTTON',60,28,panel,false),items=[mask,panel,btn];
  const doc={defaultView:win,elementFromPoint:()=>btn,getElementById:()=>null,
    querySelectorAll:q=>q.startsWith('#')?items.filter(item=>q==='#'+item.id):[mask,panel],
    querySelector:q=>items.find(item=>q==='#'+item.id)};
  const choices=inspectDocumentComponents(doc,{x:20,y:10});
  assert.equal(choices.find(c=>c.modal).selector,'#modal-body');
  assert.equal(choices[0].selector,'#save');
  assert.equal(choices.length,2);
  assert.deepEqual(inspectDocumentComponents(doc).map(c=>c.selector),['#modal-body']);
});

test('短说明收紧并排局部预览，保留手调高度和完整内容',()=>{
  const node={width:1280,height:800},rect=[25,90,440,450];
  const normal=documentPrototypeLayout(node,650,rect);
  const compact=documentPrototypeLayout(node,650,rect,undefined,{copyHeight:170});
  assert(compact.height<normal.height-90);
  assert(compact.scale>=.75&&compact.scale*compact.contentHeight<=compact.height-52+.001);
  assert.deepEqual(documentPrototypeLayout(node,650,rect,undefined,{copyHeight:830}),normal);
  assert.equal(documentPrototypeLayout(node,650,rect,500,{copyHeight:170}).height,500);
  assert.deepEqual(documentPrototypeLayout(node,650,rect,undefined,{copyHeight:170,frameScale:.8}),documentPrototypeLayout(node,650,rect,undefined,{frameScale:.8}));
});

test('局部预览按滚动区和页面可见范围适配，长列表不挤压正文',()=>{
  const win={innerWidth:1280,innerHeight:800,getComputedStyle:t=>t.style,addEventListener(){}};
  const outer={style:{overflowY:'auto',overflowX:'hidden'},clientTop:1,clientLeft:1,clientWidth:882,clientHeight:500,
    getBoundingClientRect:()=>({left:200,top:360,width:884,height:502})};
  const target={ownerDocument:{defaultView:win},parentElement:outer,style:{},getBoundingClientRect:()=>({left:160,top:240,width:960,height:2600,right:1120,bottom:2840})};
  const source=prototypeDocument('<body></body>',{annotations:[],edges:[],focusSelector:'.list',context:{},width:1280,height:800});
  const results=[],listeners={};
  vm.runInNewContext(source.match(/<script>([\s\S]*?)<\/script>/)[1],{window:win,parent:{postMessage:m=>{if(m.type==='component-bounds')results.push(m);}},
    document:{querySelectorAll:()=>[],querySelector:()=>target,addEventListener:(k,f)=>listeners[k]=f}});
  const visible=Array.from(results.at(-1).rect);
  assert.deepEqual(visible,[201,361,882,439]);
  const layout=documentPrototypeLayout({},726,visible);
  assert(layout.scale>.75);
  assert(Math.abs(layout.height-52-layout.scale*layout.contentHeight)<.01);
  outer.getBoundingClientRect=()=>({left:200,top:801,width:884,height:502});
  listeners.scroll();assert.equal(results.at(-1).missing,true);
});

test('隔离预览按组件范围裁切，失效不露出整页，再次显示恢复交互',t=>{
  const env=environment(t),viewport=env.viewport(),m=model();
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<section id="dialog">弹窗</section>'}})},m.nodes[0],viewport,{selector:'#dialog'});
  env.cleanup(()=>mounted.dispose());
  const stage=viewport.firstElementChild,frame=frameOf(viewport),token=frame.srcdoc.match(/"token":"([^"]+)"/)[1];
  assert.equal(stage.style.visibility,'hidden');
  const send=rect=>env.message({source:frame.contentWindow,data:{yuanxing:token,type:'component-bounds',rect}});
  send([200,120,420,300]);assert.equal(stage.style.clipPath,'inset(12px)');
  assert.equal(frame.style.left,'-188px');assert.equal(frame.style.top,'-108px');
  assert.equal(stage.style.visibility,'');assert.equal(stage.style.width,'444px');
  send([0,0,0,0]);mounted.fit();assert.equal(stage.style.visibility,'hidden');
  send([200,120,420,350]);assert.equal(stage.style.visibility,'');assert.equal(stage.style.height,'374px');
  assert.equal(frameOf(viewport),frame);
});

test('隔离页面选区探测使用独立令牌并拒绝其他来源',async t=>{
  const {inspectDocumentComponents}=await import('../runtime/document.mjs');
  const env=environment(t),viewport=env.viewport(),m=model(),received=[];
  const mounted=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<html><head></head><main>内容</main></html>'}}),
    inspect:inspectDocumentComponents,onComponents:(items,q)=>received.push([items,q])},m.nodes[0],viewport,{});
  env.cleanup(()=>mounted.dispose());
  const frame=frameOf(viewport),token=frame.srcdoc.match(/"token":"([^"]+)"/)[1],sent=[];
  const script=[...frame.srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const parent={postMessage:data=>sent.push(data)},win={CSS:{escape:v=>v}};let receive;
  win.addEventListener=(name,fn)=>{receive=fn;};
  vm.runInNewContext(script,{window:win,parent,document:{defaultView:win,querySelectorAll:()=>[]}});
  const data={yuanxing:token,type:'inspect-components',query:{id:5}};
  receive({data,source:{}});receive({data:{...data,yuanxing:'bad'},source:parent});
  assert.equal(sent.length,0);receive({data,source:parent});assert.equal(sent.length,1);
  env.message({source:{},data:sent[0]});assert.equal(received.length,0);
  env.message({source:frame.contentWindow,data:sent[0]});assert.equal(received[0][1].id,5);
});

test('局部弹窗短暂消失后同尺寸恢复，关闭后仅恢复当前画布一次',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const env=environment(t),m=model(),viewport=env.viewport();
  const player=mountDocumentPrototype({model:()=>m,bundle:()=>({resources:{one:'<dialog open>申请</dialog>'}})},m.nodes[0],viewport,{selector:'dialog'});
  env.cleanup(()=>player.dispose());
  const original=frameOf(viewport);
  const send=data=>{
    const frame=frameOf(viewport),yuanxing=frame.srcdoc.match(/"token":"([^"]+)"/)[1];
    env.message({source:frame.contentWindow,data:{yuanxing,type:'component-bounds',...data}});
  };
  const visible={rect:[100,100,420,320]},closed={missing:true,closed:true};
  send(visible);send(closed);t.mock.timers.tick(120);send(visible);t.mock.timers.tick(600);
  assert.equal(frameOf(viewport),original);assert.equal(viewport.firstElementChild.style.visibility,'');
  send(closed);t.mock.timers.tick(450);
  const next=frameOf(viewport);assert.notEqual(next,original);
  send(closed);t.mock.timers.tick(2000);assert.equal(frameOf(viewport),next);
  const warning=viewport.children.find(child=>child.className==='doc-component-message');
  warning.children[1].onclick();assert.notEqual(frameOf(viewport),next);
  send(visible);send({missing:true});t.mock.timers.tick(450);
  assert(viewport.children.some(child=>child.className==='doc-component-message'));
  refreshCanvas(viewport);send(visible);send(closed);player.dispose();t.mock.timers.tick(1000);
});
