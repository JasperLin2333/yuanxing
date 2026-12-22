import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {exportDocumentMarkdown} from '../runtime/document.mjs';
const app=await readFile(new URL('../runtime/app.mjs',import.meta.url),'utf8');
const documentSource=await readFile(new URL('../runtime/document.mjs',import.meta.url),'utf8');

test('导出菜单仅保留导出工作台与需求文档，完整原型视图可见且可导出，导出前等待文字保存',async()=>{
  const index=await readFile(new URL('../runtime/index.html',import.meta.url),'utf8'),menu=index.match(/<div id="export-options"[\s\S]*?<\/div>/)[0];
  assert.deepEqual([...menu.matchAll(/data-action="([^"]+)"/g)].map(match=>match[1]),['export-all','export-document']);
  const css=await readFile(new URL('../runtime/style.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/\.experience\s+#export-menu/);
  assert.doesNotMatch(css,/\.readonly\s+#export-menu/);
  const calls=[],elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,{firstChild:{textContent:''},hidden:true});return elements.get(id);};
  const model={title:'项目',modules:[{id:'main',title:'主流程'}],nodes:[{id:'p1',module:'main',title:'列表',kind:'html'}],edges:[],document:{version:1,title:'项目需求文档',blocks:[{id:'b1',type:'text',format:'heading1',text:'1. 概述'},{id:'b2',type:'source',path:'需求/prd.md',section:'2. 详情'},{id:'b3',type:'prototype',node:'p1'},{id:'b4',type:'table',rows:[{id:'r1',cells:[{id:'c1',blocks:[{id:'t1',type:'text',text:'字段'}]},{id:'c2',blocks:[{id:'t2',type:'text',text:'说明'}]}]},{id:'r2',cells:[{id:'c3',blocks:[{id:'t3',type:'text',text:'名称'}]},{id:'c4',blocks:[{id:'t4',type:'text',text:'必填'}]}]}]}]}};
  const bundle={documentSources:{[JSON.stringify(['需求/prd.md','2. 详情',false])]:'## 2. 详情\n\n<span style="color:#d92d20">重点要求</span>\n\n![图1](assets/source-1.png)'},documentImagePaths:{[JSON.stringify(['需求/prd.md','2. 详情',false])]:{'assets/source-1.png':'../artifact/assets/demo.png'}}};
  const state={exporting:false,conflict:false,dirty:false,readonly:false,originalReadonly:false,$:get,closeMenus(){},documentView:{async flush(){calls.push('文字保存');}},pendingImages:new Set(),saveFlight:null,async save(){calls.push('编排保存');},apiBase:'',token:'session',moduleId:'main',model,bundle,explanationText:()=>'',exportDocumentMarkdown,async fetch(url,options){calls.push(JSON.parse(options.body));return {ok:true,text:async()=>'<html>工作台</html>'};},download(content,name,type){calls.push(['download',content,name,type]);},notice(){}};
  const context=vm.createContext(state);vm.runInContext(app.slice(app.indexOf('async function exportFile('),app.indexOf('\nconst imageTypes=')),context);

  await context.exportFile('review');
  assert.deepEqual(calls.slice(0,2),['文字保存','编排保存']);
  assert.equal(calls[2].module,null);assert.equal(calls[2].view,'review');assert.equal(calls[2].lightweight,true);
  assert.deepEqual(calls[3],['download','<html>工作台</html>','项目-完整评审台.html','text/html']);

  calls.length=0;
  await context.exportFile('review',false,true);
  assert.equal(calls[2].lightweight,false);assert.equal(calls[3][2],'项目-完整评审台-原画质.html');
  calls.length=0;
  await context.exportFile('review',true);
  assert.equal(calls[2].legacy,true);assert.equal(calls[3][2],'项目-完整评审台-兼容版.html');
  calls.length=0;
  await context.exportFile('document');
  assert.deepEqual(calls.slice(0,2),['文字保存','编排保存']);
  assert.equal(calls.length,3);
  assert.equal(calls[2][0],'download');
  assert.equal(calls[2][2],'项目-需求文档.md');
  assert.equal(calls[2][3],'text/markdown;charset=utf-8');
  assert.match(calls[2][1],/^# 项目需求文档\n\n## 1\. 概述\n\n## 2\. 详情\n\n重点要求\n\n!\[图1\]\(\.\.\/artifact\/assets\/demo\.png\)\n\n\| 字段 \| 说明 \|\n\| --- \| --- \|\n\| 名称 \| 必填 \|\n$/);

  calls.length=0;
  state.readonly=true;state.originalReadonly=false;
  await context.exportFile('review');
  assert.equal(calls.length,4);
  assert.deepEqual(calls[3],['download','<html>工作台</html>','项目-完整评审台.html','text/html']);
  state.readonly=false;

  state.documentView.flush=async()=>{throw new Error('原文冲突');};calls.length=0;await assert.rejects(context.exportFile('document'),/原文冲突/);assert.equal(calls.length,0);assert.equal(get('#export-trigger').disabled,false);
});

test('离线分享支持导出离线工作台 HTML 或需求文档 MD，且不连接服务器',async()=>{
  const calls=[],trigger={firstChild:{textContent:''}},state={exporting:false,conflict:false,readonly:true,originalReadonly:true,offlineSource:'完整离线源码',model:{title:'示例',modules:[],nodes:[],edges:[],document:{version:1,title:'示例PRD',blocks:[{id:'t',type:'text',text:'正文内容'}]}},bundle:{},explanationText:()=>'',exportDocumentMarkdown,$:()=>trigger,closeMenus(){},offlineExportHTML(source,view){calls.push([source,view]);return '离线 HTML';},download(content,name,type){calls.push([content,name,type]);},fetch(){throw new Error('离线导出不得联网');}};
  const context=vm.createContext(state);vm.runInContext(app.slice(app.indexOf('async function exportFile('),app.indexOf('\nconst imageTypes=')),context);
  await context.exportFile('review');
  assert.deepEqual(calls[0],['完整离线源码','review']);
  assert.deepEqual(calls[1],['离线 HTML','示例-完整评审台.html','text/html']);
  assert.equal(trigger.disabled,false);

  calls.length=0;
  await context.exportFile('document');
  assert.deepEqual(calls[0],['# 示例PRD\n\n正文内容\n','示例-需求文档.md','text/markdown;charset=utf-8']);
  assert.equal(trigger.disabled,false);
});

test('需求文档使用同一个顶栏侧栏按钮，折叠目录不改画布偏好，只在对应内容旁提供排版操作',()=>{
  const elements=new Map(),get=key=>{if(!elements.has(key))elements.set(key,{classList:{toggle(){}},attrs:{},setAttribute(name,value){this.attrs[name]=value;}});return elements.get(key);};let open=true,writes=0;
  const state={documentMode:true,panels:{sidebar:true,inspector:true},documentView:{isOutlineOpen:()=>open,toggleOutline(){open=!open;}},$:get,document:{querySelector:get},localStorage:{setItem(){writes++;}},resizePage(){throw new Error('文档折叠不触发画布缩放');}};
  const context=vm.createContext(state);vm.runInContext(app.slice(app.indexOf('function renderPanels('),app.indexOf('function installControlTooltips(')),context);context.renderPanels();context.togglePanel('sidebar');
  const control=get('[data-action="panel-sidebar"]');assert.equal(open,false);assert.equal(control.attrs['aria-controls'],'yuanxing-document-outline');assert.equal(control.attrs['aria-expanded'],'false');assert.equal(state.panels.sidebar,true);assert.equal(writes,0);
  state.documentMode=false;context.renderPanels();assert.equal(control.attrs['aria-controls'],'sidebar');assert.equal(control.attrs['aria-expanded'],'true');
  assert.doesNotMatch(documentSource.slice(documentSource.indexOf('export function createDocumentView(')),/doc-toolbar|doc-format/);
  assert.match(documentSource,/if\(host.readonly\|\|!host.changeStructure\)return;/);
});

test('连续文字修订逐次保存，保存期间的新输入和引用改名均保留；失败时保留草稿',async()=>{
  const binding={id:'source',key:'old-key',version:'v0',before:'原文'},drafts=new Map([[binding,'第一处修改']]),bindings=new Set([binding]);let complete;const gate=new Promise(resolve=>complete=resolve),requests=[];
  const state={active:true,sourceTimer:null,sourceFlight:null,sourceStructureChanged:false,drafts,bindings,clearTimeout(){},host:{async saveSource(change){requests.push(change);if(requests.length===1){await gate;return {beforeVersions:{'old-key':'v0'},keyChanges:{'old-key':'new-key'},documentSourceVersions:{'new-key':'v1'}};}return {beforeVersions:{'new-key':'v1'},keyChanges:{'new-key':'new-key'},documentSourceVersions:{'new-key':'v2'}};}}};
  const context=vm.createContext(state),source=documentSource.slice(documentSource.indexOf('  function flushSources(){'),documentSource.indexOf('  function pasteText('));vm.runInContext(source,context);
  const flight=context.flushSources();drafts.set(binding,'继续修订');complete();await flight;assert.equal(requests.length,2);assert.equal(requests[1].key,'new-key');assert.equal(requests[1].version,'v1');assert.equal(requests[1].before,'第一处修改');assert.equal(binding.before,'继续修订');assert.equal(drafts.size,0);
  drafts.set(binding,'未保存输入');state.host.saveSource=async()=>{throw new Error('源文件冲突');};await assert.rejects(context.flushSources(),/源文件冲突/);assert.equal(drafts.get(binding),'未保存输入');
});

test('删除引用正文行后，排队的下一行编辑使用更新后的行号',async()=>{
  const removed={id:'first',key:'source',version:'v0',line:1,before:'原文',editor:{}};
  const following={id:'first',key:'source',version:'v0',line:2,before:'后续段落'};
  const drafts=new Map([[removed,null],[following,'修改后的段落']]);
  const requests=[];
  let rendered=false;
  const state={
    active:true,sourceTimer:null,sourceFlight:null,sourceStructureChanged:false,
    drafts,bindings:new Set([removed,following]),clearTimeout(){},
    render(){rendered=true;},
    host:{async saveSource(change){
      requests.push(change);
      if(change.removeLine)return {
        beforeVersions:{source:'v0'},keyChanges:{source:'source'},documentSourceVersions:{source:'v1'},
        sourceLineShifts:{source:{removed:1,offset:0}},
      };
      return {beforeVersions:{source:'v1'},keyChanges:{source:'source'},documentSourceVersions:{source:'v2'}};
    }},
  };
  const context=vm.createContext(state);
  vm.runInContext(documentSource.slice(documentSource.indexOf('  function flushSources(){'),documentSource.indexOf('  function pasteText(')),context);
  await context.flushSources();
  assert.equal(requests[0].removeLine,true);
  assert.equal(requests[1].line,1);
  assert.equal(requests[1].version,'v1');
  assert.equal(requests[1].before,'后续段落');
  assert.equal(drafts.size,0);
  assert.equal(rendered,true);
});

test('画布图片节点不显示替换图片按钮；进入详情把缩放工具栏移入顶栏右侧；快速上手弹窗可开关',async()=>{
  const index=await readFile(new URL('../runtime/index.html',import.meta.url),'utf8');
  assert.match(index,/<div id="viewer-actions" class="viewer-actions"><button id="viewer-image-trigger"/);
  assert.doesNotMatch(app,/node-image-actions/);

  const detach=item=>{if(item.parentNode){const i=item.parentNode.children.indexOf(item);if(i>=0)item.parentNode.children.splice(i,1);}};
  const el=(tag='div')=>{const node={tag,children:[],style:{},dataset:{},className:'',attrs:{},classList:{toggle(){},add(){},remove(){}},
    append(...items){for(const item of items)if(item&&typeof item==='object'){detach(item);item.parentNode=this;this.children.push(item);}},
    prepend(...items){for(const item of [...items].reverse())if(item&&typeof item==='object'){detach(item);item.parentNode=this;this.children.unshift(item);}},
    insertBefore(item,ref){detach(item);const idx=this.children.indexOf(ref);item.parentNode=this;if(idx>=0)this.children.splice(idx,0,item);else this.children.push(item);},
    replaceChildren(){this.children=[];},setAttribute(k,v){this.attrs[k]=v;},querySelectorAll(){return [];},querySelector(s){return s==='.zoom-settings'?zoomSettings:null;},
    focus(){},showModal(){this.open=true;},close(){this.open=false;}};return node;};
  const zoomSettings={open:true},zoomTools=el('div'),viewerActions=el('div'),workspace=el('section'),docView=el('section'),handoffMenu=el('details'),guideDialog=el('dialog');
  workspace.append(docView,zoomTools);
  const elements=new Map([['#document-view',docView],['#viewer',el('div')],['#canvas-viewport',el('div')],['#recycle-empty',el('p')],['#viewer-image-trigger',el('button')],['#viewer-actions',viewerActions],['#workspace',workspace],['#handoff-menu',handoffMenu],['#guide-dialog',guideDialog],['#viewer [data-action="overview"]',el('button')]]);
  const get=sel=>{if(!elements.has(sel))elements.set(sel,el());return elements.get(sel);};
  const state={
    pendingModelRender:false,updatesView:{refresh(){}},renderExperience(){},model:{modules:[{id:'m',title:'主模块'}],nodes:[{id:'img1',module:'m',kind:'image',title:'截图'}]},
    annotationEditorId:null,closeAnnotationEditor(){},closeMenus(){},cancelConnection:null,moduleId:'m',current:'img1',selected:null,mode:null,recycleOpen:false,
    cameras:{},camera:{x:0,y:0,scale:1},clone:v=>JSON.parse(JSON.stringify(v)),readonly:false,originalReadonly:false,documentMode:false,
    document:{body:{classList:{toggle(){}}},querySelector:s=>s==='.zoom-tools'?zoomTools:get(s)},$:get,
    renderPanels(){},renderLineVisibility(){},sidebar(){},recycleNodes:()=>[],node:id=>state.model.nodes.find(n=>n.id===id),
    updateHistoryButtons(){},viewer(){},canvas(){},renderInspector(){},rememberView(){},
  };
  const context=vm.createContext(state);
  vm.runInContext(app.slice(app.indexOf('function renderAll('),app.indexOf('function fit(')),context);
  vm.runInContext(app.slice(app.indexOf('async function action('),app.indexOf("document.addEventListener('click'")),context);

  context.renderAll();
  assert.equal(zoomTools.parentNode,viewerActions);
  assert.equal(viewerActions.children[0],zoomTools);
  assert.equal(zoomSettings.open,false);

  state.current=null;
  context.renderAll();
  assert.equal(zoomTools.parentNode,workspace);
  assert.equal(workspace.children[0],zoomTools);

  handoffMenu.open=true;
  await context.action('open-guide');
  assert.equal(handoffMenu.open,false);
  assert.equal(guideDialog.open,true);
  await context.action('close-guide');
  assert.equal(guideDialog.open,false);
});

test('左右栏拖动方向相反，宽度限制、键盘调整、双击恢复和本地记忆',()=>{
  const prefs={},values={},handles=[];
  const layout={append:el=>handles.push(el),style:{setProperty:(k,v)=>values[k]=v,removeProperty:k=>delete values[k]},classList:{add(){},remove(){}}};
  const state={document:{createElement:()=>({setAttribute(){},setPointerCapture(){}})},localStorage:{getItem:k=>prefs[k],setItem:(k,v)=>prefs[k]=v},
    $:sel=>sel==='.layout'?layout:{offsetWidth:250},resizePage(){}};
  const context=vm.createContext(state);
  vm.runInContext(app.slice(app.indexOf('function installPanelHandles(){'),app.indexOf('function installControlTooltips(){')),context);
  context.installPanelHandles();
  for(const h of handles){
    h.onpointerdown({pointerId:1,button:0,clientX:300,preventDefault(){}});
    h.onpointermove({pointerId:1,clientX:320});h.onlostpointercapture();
  }
  assert.equal(values['--preferred-sidebar'],'270px');assert.equal(values['--preferred-inspector'],'230px');
  handles[0].onkeydown({key:'End',preventDefault(){},stopPropagation(){}});assert.equal(values['--preferred-sidebar'],'440px');
  handles[1].ondblclick();assert.equal(values['--preferred-inspector'],undefined);
  assert.deepEqual(JSON.parse(prefs['yuanxing-panel-widths']),{sidebar:440});
});

test('目录单击零延迟定位、原地复用支持双击改名，键盘打开、搜索和选中跟随',async t=>{
  const {createLibrary}=await import('../runtime/library.mjs');
  const previous=globalThis.document;
  t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  function el(tag){
    const item={tag,children:[],className:'',dataset:{},attrs:{},textContent:'',
      append(...args){for(const child of args){if(typeof child==='string')continue;this.children.push(child);child.parentElement=this;}},
      replaceChildren(){this.children=[];},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},
      matches(sel){return sel.startsWith('.')?this.className.split(' ').includes(sel.slice(1)):sel===this.tag;},
      closest(sel){return this.matches(sel)?this:this.parentElement?.closest(sel);},
      querySelectorAll(sel){const target=sel.split(' ').at(-1);return this.children.flatMap(c=>[...(c.matches(target)?[c]:[]),...c.querySelectorAll(sel)]);},
      querySelector(sel){return this.querySelectorAll(sel)[0]||null;},click(){this.onclick({detail:0});},scrollIntoView(){this.scrolled=true;}};
    item.classList={toggle(k,on){const classes=new Set(item.className.split(' ').filter(Boolean));if(on)classes.add(k);else classes.delete(k);item.className=[...classes].join(' ');}};
    return item;
  }
  globalThis.document={createElement:el,createElementNS:(_,tag)=>el(tag),activeElement:{}};
  const nav=el('nav'),actions=[],model={modules:[{id:'a',title:'销售'},{id:'b',title:'服务'}],nodes:[{id:'x',module:'a',kind:'html',title:'列表'},{id:'y',module:'b',kind:'html',title:'详情'}]};
  let activeModule='a',selected=null;
  const library=createLibrary({getModel:()=>model,getModule:()=>activeModule,getSelected:()=>selected,rename:(table,id)=>actions.push('rename '+table+' '+id),
    locateNode:id=>{actions.push('locate '+id);selected={type:'node',id};library.syncSelection();},
    openPage:id=>actions.push('open '+id),
    selectModule:id=>{actions.push('switch '+id);activeModule=id;library.renderSidebar(nav);}});
  library.renderSidebar(nav);
  const folds=nav.querySelectorAll('.library-fold'),pages=nav.querySelectorAll('.library-pages');
  assert.equal(pages[1].hidden,true);folds[1].click();assert(pages.every(p=>!p.hidden));assert.deepEqual(actions,[]);
  const second=nav.querySelectorAll('.state')[1],module=nav.querySelectorAll('.module')[1];
  // 单击零延迟响应，且原地复用按钮节点，双击改名不丢目标。
  second.onclick({detail:1});assert.equal(actions.at(-1),'locate y');
  second.onclick({detail:2});assert.equal(actions.at(-1),'rename nodes y');
  module.onclick({detail:1});assert.equal(actions.at(-1),'switch b');
  assert.equal(nav.querySelectorAll('.module')[1],module);
  module.onclick({detail:2});assert.equal(actions.at(-1),'rename modules b');
  second.click();assert.equal(actions.at(-1),'open y');
  assert.equal(nav.querySelectorAll('.library-module-row')[1].attrs['aria-current'],'true');
  assert.equal(nav.querySelectorAll('.library-module-row')[0].attrs['aria-current'],undefined);
  folds[1].click();selected={type:'node',id:'y'};library.syncSelection(true);assert(!pages[1].hidden&&second.scrolled);
  const search=nav.querySelector('.library-search'),key=key=>search.onkeydown({key,preventDefault(){},stopPropagation(){}});
  search.value='服务';search.oninput();assert(nav.querySelector('mark'));key('ArrowDown');key('Enter');assert.equal(actions.at(-1),'switch b');
  search.value='详情';search.oninput();key('ArrowUp');key('Enter');assert.equal(actions.at(-1),'open y');
  key('Escape');assert.equal(search.value,'');assert.equal(nav.querySelector('.library-modules').hidden,false);
});

test('重命名支持回车、取消与失焦，保留稳定标识，不接受空名称或只读修改',()=>{
  let input,writes=0;
  const state={model:{title:'项目',modules:[{id:'m',title:'模块'}],nodes:[{id:'n',title:'页面'}]},
    documentMode:false,documentView:{render(){state.refreshed=true;}},readonly:false,conflict:false,current:null,inputGroup:null,innerWidth:960,innerHeight:600,
    document:{createElement(){return {style:{},setAttribute(){},remove(){},focus(){},select(){}};},body:{append(el){input=el;}}},
    edit(fn){writes++;fn(state.model);},sidebar(){},renderInspector(){},drawLines(){},notice(){},$:()=>({children:[]})};
  const context=vm.createContext(state);
  vm.runInContext(app.slice(app.indexOf('function renameTitle('),app.indexOf('let projectPicker,')),context);
  const anchor={getBoundingClientRect:()=>({top:18,left:12,width:100,height:26})};
  const key=(key,isComposing=false)=>input.onkeydown({key,isComposing,preventDefault(){},stopPropagation(){}});
  context.renameTitle('nodes','n',anchor);input.value='详情';key('Enter',true);assert.equal(writes,0);
  key('Enter');input.onblur();assert.equal(writes,1);assert.deepEqual(state.model.nodes[0],{id:'n',title:'详情'});
  context.renameTitle('modules','m',anchor);input.value='总览';key('Escape');assert.equal(state.model.modules[0].title,'模块');
  context.renameTitle('modules','m',anchor);input.value='总览';input.onblur();assert.equal(state.model.modules[0].title,'总览');
  context.renameTitle(null,null,anchor);input.value='  ';key('Enter');assert.equal(state.model.title,'项目');
  state.documentMode=true;context.renameTitle(null,null,anchor);input.value='新项目';key('Enter');assert(state.refreshed);
  input=null;state.readonly=true;context.renameTitle(null,null,anchor);assert.equal(input,null);
});

test('重做使用撤销路径的水平镜像，项目改名按钮独立于下拉选择',async()=>{
  const html=await readFile(new URL('../runtime/index.html',import.meta.url),'utf8');
  const icon=action=>html.split('data-action="'+action+'"')[1].split('</button>')[0];
  assert.equal(icon('redo').match(/ d="([^"]+)"/)[1],icon('undo').match(/ d="([^"]+)"/)[1]);
  assert(icon('redo').includes('scale(-1 1)'));
  assert(html.includes('id="project-select" hidden></div><button id="rename-project"'));
  assert(!app.includes('bindRename(projectSelect.trigger)'));
});

test('项目、模块和页面改名沿用标题占位，跟随侧栏调整，不让长标题向右溢出',()=>{
  for(const table of [null,'modules','nodes']){
    let editor,resize,released=false,hidden=false;
    const title='联络中心 1.10 · 按需速览与内容反馈';
    const anchor={
      getBoundingClientRect:()=>({top:40,left:28,width:148,height:32}),
      closest:()=>({}),parentElement:{},offsetLeft:24,offsetWidth:148,
      before(input){editor=input;},
      classList:{add(){hidden=true;},remove(){hidden=false;}}
    };
    const state={
      model:{title,modules:[{id:'item',title}],nodes:[{id:'item',title}]},readonly:false,conflict:false,
      document:{createElement:()=>({style:{},classList:{add(){}},setAttribute(){},remove(){},focus(){},scrollLeft:80,
        setSelectionRange(start,end,direction){assert.deepEqual([start,end,direction],[0,title.length,'backward']);}})},
      ResizeObserver:class{constructor(fn){resize=fn;}observe(){}disconnect(){released=true;}}
    };
    vm.runInContext(app.slice(app.indexOf('function renameTitle('),app.indexOf('let projectPicker,')),vm.createContext(state));
    state.renameTitle(table,'item',anchor);
    assert.equal(hidden,true);assert.equal(editor.scrollLeft,0);
    assert.deepEqual(editor.style,{left:'24px',width:'148px'});
    anchor.offsetWidth=92;resize();assert.equal(editor.style.width,'92px');
    editor.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
    assert.equal(hidden,false);assert.equal(released,true);
  }
});
