import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {gunzipSync} from 'node:zlib';
import {createHash,randomBytes} from 'node:crypto';
import {createStore, createHandler, gracefulShutdown} from '../runtime/server.mjs';
import {packEditorProject, createEditorImageCache} from '../runtime/editor-transfer.mjs';
import {packExportArtifact, decodeExportArtifact, compactExportBoot, restoreExportBoot} from '../runtime/export-data.mjs';
import {createCompatibilityBundle} from '../runtime/compatibility.mjs';
import {mountDocumentPrototype, documentPrototypeLayout} from '../runtime/document-player.mjs';
import {createPreviewQueue, thumbnailHTML} from '../runtime/player.mjs';
import {expandHTML, mergeProject} from '../runtime/core.mjs';

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuanxing-perf-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  return dir;
}

test('store.load 缓存外部依赖，修改被 HTML 引用的 CSS 后自动失效并重新内嵌', async t => {
  const root = await tempDir(t);
  const artifact = path.join(root, 'artifact');
  await fs.mkdir(path.join(artifact, 'pages'), {recursive: true});
  await fs.writeFile(path.join(artifact, 'pages', 'theme.css'), '.box{color:#111}');
  await fs.writeFile(path.join(artifact, 'pages', 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body><div class="box">hi</div></body></html>');
  await fs.writeFile(path.join(artifact, 'workbench.json'), JSON.stringify({
    version: 1, nodeStateVersion: 1, title: '依赖缓存测试',
    modules: [{id: 'm1', title: '主模块', entry: 'n1'}],
    nodes: [{id: 'n1', module: 'm1', title: '首页', kind: 'html', path: 'pages/index.html', width: 1280, height: 800, x: 0, y: 0}],
    edges: [], annotations: []
  }));
  const store = await createStore(root);
  const first = await store.load();
  assert(first.resources.n1.includes('.box{color:#111}'));
  const second = await store.load();
  assert.equal(second.sourceVersion, first.sourceVersion);
  assert.equal(second.resources.n1, first.resources.n1);
  // 修改被引用 CSS，同时改变长度与 mtime，确认缓存立即失效
  await fs.writeFile(path.join(artifact, 'pages', 'theme.css'), '.box{color:#00b831;font-weight:600}');
  const third = await store.load();
  assert.notEqual(third.sourceVersion, first.sourceVersion);
  assert(third.resources.n1.includes('.box{color:#00b831;font-weight:600}'));
});

test('editor-transfer v2 跨请求内容寻址去重，二次传输零重传并无损还原，兼容 v1', () => {
  const sha = v => createHash('sha256').update(v).digest('hex');
  const img = 'data:image/png;base64,' + randomBytes(6000).toString('base64');
  const style = '<style>' + '.item{display:flex;gap:8px;padding:12px}\n'.repeat(80) + '</style>';
  const svg = '<svg viewBox="0 0 24 24">' + '<path d="M0 0h24v24H0z"/>'.repeat(120) + '</svg>';
  const bodyA = `<!doctype html><html><head>${style}</head><body><img src="${img}">${svg}<main>${'a'.repeat(5000)}</main></body></html>`;
  const bodyB = `<!doctype html><html><head>${style}</head><body><img src="${img}">${svg}<main>${'b'.repeat(5000)}</main></body></html>`;
  const bundle = {
    revision: 'r1', sourceVersion: 's1', sourcesSignature: 'sig-1',
    model: {version: 1, title: 'v2测试', modules: [], nodes: [], edges: [], annotations: []},
    resources: {a: bodyA, b: bodyB},
    fragments: {shared: style},
    images: {'assets/p.png': img}
  };
  const cache = createEditorImageCache();
  const req1 = cache.request();
  assert.equal(req1.headers['x-yuanxing-images'], 'v2');
  const packed1 = packEditorProject(bundle, req1.headers['x-yuanxing-images'], sha);
  assert(Array.isArray(packed1.assets) && packed1.assets.length >= 3);
  const decoded1 = req1.decode(structuredClone(packed1));
  assert.deepEqual(decoded1.resources, bundle.resources);
  assert.deepEqual(decoded1.fragments, bundle.fragments);
  assert.deepEqual(decoded1.images, bundle.images);

  // 第二次热请求携带已缓存 ID，载荷体积应大幅缩减且仍无损还原
  const req2 = cache.request();
  assert(req2.headers['x-yuanxing-images'].startsWith('v2,'));
  const packed2 = packEditorProject(bundle, req2.headers['x-yuanxing-images'], sha);
  assert(packed2.assets.every(item => item.length === 1), '热请求所有命中块应仅传 ID');
  assert(JSON.stringify(packed2).length < JSON.stringify(packed1).length * 0.15);
  const decoded2 = req2.decode(structuredClone(packed2));
  assert.deepEqual(decoded2.resources, bundle.resources);
  assert.deepEqual(decoded2.fragments, bundle.fragments);
  assert.deepEqual(decoded2.images, bundle.images);

  // v1 客户端仍能收到 v1 协议载荷并正常解码
  const packedV1 = packEditorProject(bundle, 'v1', sha);
  assert(Array.isArray(packedV1.assets) && packedV1.assets.length >= 1);
  const decodedV1 = createEditorImageCache().request().decode(structuredClone(packedV1));
  assert.deepEqual(decodedV1.resources, bundle.resources);
});

test('SSE /api/project/events 建立连接即推送 ready，文件变更后推送 change，断开后清理监听', async t => {
  const root = await tempDir(t);
  const artifact = path.join(root, 'artifact');
  await fs.mkdir(path.join(artifact, 'pages'), {recursive: true});
  await fs.writeFile(path.join(artifact, 'pages', 'p.html'), '<main>v1</main>');
  await fs.writeFile(path.join(artifact, 'workbench.json'), JSON.stringify({
    version: 1, nodeStateVersion: 1, title: 'SSE测试',
    modules: [{id: 'm1', title: '主', entry: 'n1'}],
    nodes: [{id: 'n1', module: 'm1', title: '页', kind: 'html', path: 'pages/p.html', width: 1280, height: 800, x: 0, y: 0}],
    edges: [], annotations: []
  }));
  await fs.mkdir(path.join(root,'scripts'));
  await fs.writeFile(path.join(root,'scripts','build.py'),'# empty');
  const store = await createStore(root,{builder:'scripts/build.py'});
  assert((await store.watchDirs()).includes(path.join(store.root,'scripts')));
  const handler = createHandler(store, 'tok');
  const req = Object.assign(new EventEmitter(), {method: 'GET', url: '/api/project/events', headers: {host: '127.0.0.1:4318'}});
  const chunks = [];
  let onChange;
  const changeSeen = new Promise(resolve => { onChange = resolve; });
  const res = Object.assign(new EventEmitter(),{
    status: 0, headers: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    write(chunk) {
      chunks.push(String(chunk));
      if (chunks.join('').includes('event: change')) onChange();
    },
    end() {this.ended=true;this.emit('close');}
  });
  t.after(()=>{if(!res.ended)res.end();});
  const server=new EventEmitter(),previous=new Set(process.listeners('SIGTERM'));
  const signals=['SIGTERM','SIGINT'];
  server.close=()=>{server.closing=true;};
  gracefulShutdown(server);
  const stop=process.listeners('SIGTERM').find(fn=>!previous.has(fn));
  t.after(()=>{for(const name of signals)process.removeListener(name,stop);});
  server.emit('request',req,res);
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.match(res.headers['Content-Type'], /text\/event-stream/);
  assert(chunks.join('').includes('event: ready'));
  const client=createEditorImageCache();
  async function loadProject(){
    const transfer=client.request();
    let payload;
    await handler({method:'GET',url:'/api/project',headers:{...req.headers,...transfer.headers}},{
      writeHead(code){assert.equal(code,200);},end(text){payload=JSON.parse(text);}
    });
    return transfer.decode(payload);
  }
  const first=await loadProject();
  assert.equal(first.resources.n1,'<main>v1</main>');
  await fs.writeFile(path.join(artifact,'pages','p.html.tmp'),'<main>v2</main>');
  await fs.rename(path.join(artifact,'pages','p.html.tmp'),path.join(artifact,'pages','p.html'));
  let timeout;
  try{await Promise.race([changeSeen,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('SSE change 超时')),2000);})]);}
  finally{clearTimeout(timeout);}
  assert(chunks.join('').includes('event: change'));
  const status=await store.status(),second=await loadProject();
  assert.equal(status.revision,first.revision);
  assert.notEqual(status.sourceVersion,first.sourceVersion);
  assert.equal(status.sourceVersion,second.sourceVersion);
  assert.equal(second.resources.n1,'<main>v2</main>');
  const save={end(){this.ended=true;}};
  server.emit('request',{method:'PUT'},save);
  stop();assert(server.closing);assert(res.ended);assert(!save.ended);

});

test('跨文件整块 HTML 与研发清单/PRD 段落去重无损还原，且 YUANXING_BOOT fromArtifact 复原大字段', () => {
  const sharedShell = '<aside class="nav">\n' + Array.from({length: 60}, (_, i) => `  <div class="nav-item"><svg viewBox="0 0 16 16"><path d="M${i} 0h10v10H0z"/></svg><span>菜单项 ${i}</span></div>\n`).join('') + '</aside>\n';
  const sharedPrd = '#### 3.1 核心规则\n' + Array.from({length: 80}, (_, i) => `- 规则条文 ${i}：所有状态节点均需校验权限与上下文一致性。\n`).join('');
  const nodes = Array.from({length: 12}, (_, i) => ({
    id: `p${i}`, module: 'm1', title: `页面 ${i}`, kind: 'html', path: `pages/p${i}.html`,
    width: 1280, height: 800, x: i * 440, y: 0, description: `页面 ${i} 独有说明。\n\n${sharedPrd}`
  }));
  const resources = Object.fromEntries(nodes.map(n => [n.id, `<!doctype html><html><head><style>.nav{display:flex;width:240px}</style></head><body>${sharedShell}<main><h1>${n.title}</h1></main></body></html>`]));
  const docKey = JSON.stringify(['prd.md', '核心规则', false]);
  const bundle = {
    model: {
      version: 1, nodeStateVersion: 1, title: '去重压缩测试',
      modules: [{id: 'm1', title: '模块', entry: 'p0'}],
      nodes, edges: [], annotations: [],
      rules: {r1: sharedPrd, r2: '补充条款。\n\n' + sharedPrd},
      document: {version: 1, blocks: [{id: 's1', type: 'source', path: 'prd.md', section: '核心规则'}]}
    },
    resources, fragments: {}, images: {},
    documentSources: {[docKey]: sharedPrd}
  };
  const expected = createCompatibilityBundle(bundle);
  const packed = packExportArtifact(expected);
  const legacy = packExportArtifact(expected, {legacy: true});
  assert.equal(packed.encoding, 'gzip-base64-assets-v1');
  assert(packed.data.length < legacy.data.length * 0.65, `期望资产池去重明显小于 legacy：${packed.data.length} vs ${legacy.data.length}`);
  assert.deepEqual(decodeExportArtifact(JSON.parse(JSON.stringify(packed)), gunzipSync), expected);

  // 验证 compactExportBoot 使用 fromArtifact 零冗余引用大 model 与 documentSources
  const boot = {readonly: true, view: 'review', bundle};
  const compacted = compactExportBoot(boot, expected);
  assert(compacted.sharedStrings?.fromArtifact?.includes('model'));
  assert(compacted.sharedStrings?.fromArtifact?.includes('documentSources'));
  assert.deepEqual(restoreExportBoot(JSON.parse(JSON.stringify(compacted)), expected), boot);
});

test('document-player 懒挂载保持精确占位、可视才创建 iframe、离屏按 LRU 回收并共享 window 监听', async t => {
  const originals = {
    document: globalThis.document, window: globalThis.window,
    IntersectionObserver: globalThis.IntersectionObserver, ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame
  };
  const winListeners = new Map();
  let observerCount = 0, observerCb = null;
  const observed = new Set();
  globalThis.IntersectionObserver = class {
    constructor(cb) { observerCount++; observerCb = cb; }
    observe(el) { observed.add(el); }
    unobserve(el) { observed.delete(el); }
    disconnect() { observed.clear(); }
  };
  globalThis.ResizeObserver = undefined;
  globalThis.requestAnimationFrame = fn => { fn(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  const makeEl = tag => {
    const handlers = new Map();
    return {
      tagName: tag.toUpperCase(), style: {}, dataset: {}, children: [], attrs: {}, isConnected: true, clientWidth: 1000,
      classList: {toggle() {}}, closest() { return null; }, matches() { return false; },
      getBoundingClientRect() { return {left: 0, top: 0}; }, setPointerCapture() {},
      addEventListener(k, fn) { if (!handlers.has(k)) handlers.set(k, new Set()); handlers.get(k).add(fn); },
      removeEventListener(k, fn) { handlers.get(k)?.delete(fn); },
      append(...items) { for (const c of items) { c.parentElement = this; this.children.push(c); } },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      get firstElementChild() { return this.children[0]; },
      setAttribute(k, v) { this.attrs[k] = v; }, querySelector() { return null; }, querySelectorAll() { return []; },
      ...(tag === 'iframe' ? {contentWindow: {scrollX: 0, scrollY: 0}, contentDocument: {}} : {})
    };
  };
  globalThis.document = {createElement: makeEl};
  globalThis.window = {
    innerHeight: 800,
    addEventListener(k, fn) { if (!winListeners.has(k)) winListeners.set(k, new Set()); winListeners.get(k).add(fn); },
    removeEventListener(k, fn) { winListeners.get(k)?.delete(fn); }
  };
  t.after(() => {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  });

  const nodes = Array.from({length: 12}, (_, i) => ({id: `n${i}`, title: `P${i}`, kind: 'html', width: 1280, height: 800}));
  const m = {nodes, edges: [], contextDefaults: {}};
  const resources = Object.fromEntries(nodes.map(n => [n.id, `<main>${n.id}</main>`]));
  const players = [], viewports = [];
  const expected = documentPrototypeLayout(nodes[0], 1000);
  for (const n of nodes) {
    const parent = makeEl('article'), vp = makeEl('div'); parent.append(vp);
    const p = mountDocumentPrototype({model: () => m, bundle: () => ({resources})}, n, vp, {});
    players.push(p); viewports.push(vp);
  }
  await Promise.resolve();
  // 12 个嵌入项只注册 1 个共享 IntersectionObserver 且 window 每类事件仅 1 个监听
  assert.equal(observerCount, 1);
  assert.equal(winListeners.get('message').size, 1);
  assert.equal(winListeners.get('keydown').size, 1);
  assert.equal(winListeners.get('resize').size, 1);
  // 未进入可视区域前不创建 iframe，但占位尺寸与 layout 完全一致（零 CLS）
  assert.equal(viewports[0].children.length, 0);
  assert.equal(viewports[0].style.width, (expected.width + 2) + 'px');
  assert.equal(viewports[0].style.height, (expected.height + 2) + 'px');
  // 进入视口后按需挂载 iframe，滚动离开并超出 LRU 上限（10）后自动回收最旧离屏项
  for (let i = 0; i < 12; i++) {
    if (i > 0) observerCb([{target: viewports[i - 1], isIntersecting: false}]);
    observerCb([{target: viewports[i], isIntersecting: true}]);
  }
  const mountedCount = viewports.filter(vp => vp.children.length > 0).length;
  assert.equal(mountedCount, 10);
  assert.equal(viewports[0].children.length, 0);
  assert.equal(viewports[11].firstElementChild.firstElementChild.tagName, 'IFRAME');
  // 销毁全部后，window 监听清零
  for (const p of players) p.dispose();
  assert.equal(winListeners.get('message').size, 0);
  assert.equal(winListeners.get('keydown').size, 0);
});

test('previewQueue 支持暂停与恢复，thumbnailHTML 缓存幂等，expandHTML 对片段原地变更安全失效，mergeProject 结构判等准确', () => {
  const frames = new Map(); let seq = 0; const ran = [];
  const q = createPreviewQueue({request: fn => { const id = ++seq; frames.set(id, fn); return id; }, cancel: id => frames.delete(id), batch: 2});
  q.add('a', () => ran.push('a'));
  q.pause();
  assert.equal(frames.size, 0);
  q.add('b', () => ran.push('b'));
  assert.equal(frames.size, 0);
  q.resume();
  assert.equal(frames.size, 1);
  frames.values().next().value();
  assert.deepEqual(ran, ['a', 'b']);

  const rawHtml = '<main onclick="alert(1)"><script>x()</script><p>ok</p></main>';
  const cleaned1 = thumbnailHTML(rawHtml);
  const cleaned2 = thumbnailHTML(rawHtml);
  assert.equal(cleaned1, cleaned2);
  assert(!cleaned1.includes('<script'));

  const fragments = {part: '<span>旧内容</span>'};
  const tpl = '<div><!-- include:part --></div>';
  assert.equal(expandHTML(tpl, fragments), '<div><span>旧内容</span></div>');
  fragments.part = '<span>新内容</span>';
  assert.equal(expandHTML(tpl, fragments), '<div><span>新内容</span></div>');

  const base = {version: 1, title: 'A', modules: [{id: 'm1', title: 'M1'}], nodes: [{id: 'n1', x: 10, y: 20}, {id: 'n2', x: 30, y: 40}], edges: [], annotations: []};
  const local = structuredClone(base); local.nodes[0].x = 99;
  const remote = structuredClone(base); remote.nodes[1].y = 88;
  const merged = mergeProject(base, local, remote);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.model.nodes[0].x, 99);
  assert.equal(merged.model.nodes[1].y, 88);
});

test('编辑器预取当前项目一次，刷新复用压缩包，改编排、换页面或带增量清单时不会串用',async t=>{
  const root=await tempDir(t),artifact=path.join(root,'artifact');
  await fs.mkdir(artifact);
  const script='<script>const seed="'+randomBytes(50000).toString('hex')+'";</script>';
  const nodes=['a','b'].map((id,i)=>({id,module:'m',title:id,kind:'html',path:id+'.html',width:1280,height:800,x:i*450,y:0}));
  const model={version:1,nodeStateVersion:1,title:'首次加载',modules:[{id:'m',title:'模块'}],nodes,edges:[],annotations:[]};
  const modelFile=path.join(artifact,'workbench.json');
  await fs.writeFile(modelFile,JSON.stringify(model));
  for(const n of nodes)await fs.writeFile(path.join(artifact,n.path),n.id+script);
  const store=await createStore(root),handler=createHandler(store,'session',{basePath:'/p/test'});
  async function request(url='/api/project',inventory='v2',encoding='gzip'){
    let data,headers;
    await handler({method:'GET',url,headers:{host:'localhost','x-yuanxing-images':inventory,'accept-encoding':encoding}},{
      writeHead(status,h){assert.equal(status,200);headers=h;},end(value){data=value;}
    });
    return {data,headers,json:async()=>JSON.parse(headers['Content-Encoding']==='gzip'?gunzipSync(data):data),ok:true};
  }
  const index=(await request('/')).data;
  assert(index.includes('id="workbench-loading"'));assert(index.indexOf('initialProject')<index.indexOf('src="/p/test/app.mjs"'));
  const urls=[],client=createEditorImageCache();
  const state={fetch:(url,options)=>{urls.push(url);assert.equal(options.headers['x-yuanxing-images'],'v2');return request();}};
  const startup=index.match(/<script>(globalThis\.YUANXING_BOOT=[\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(startup,state);
  const first=await state.YUANXING_BOOT.initialProject;
  const app=await fs.readFile(new URL('../runtime/app.mjs',import.meta.url),'utf8');
  Object.assign(state,{boot:state.YUANXING_BOOT,editorImages:client,moduleId:null,history:{clear(){}},clone:structuredClone,updateHistoryButtons(){},$:()=>({})});
  vm.runInNewContext(app.slice(app.indexOf('async function reload('),app.indexOf('async function saveDocumentText(')),state);
  await state.reload(false);
  assert.deepEqual(urls,['/p/test/api/project']);assert.equal(state.boot.initialProject,undefined);
  assert.equal(state.bundle.resources.a,'a'+script);assert.equal(state.bundle.resources.b,'b'+script);
  assert.equal((await first.json()).assets.filter(([,v])=>v===script).length,1);
  assert.equal((await request()).data,first.data);
  const delta=client.request(),incremental=await (await request(undefined,delta.headers['x-yuanxing-images'])).json();
  assert(incremental.assets.every(a=>a.length===1));assert.equal(delta.decode(incremental).resources.a,'a'+script);
  assert.equal((await request(undefined,'v2','identity')).headers['Content-Encoding'],undefined);
  model.nodes[0].x+=18;await fs.writeFile(modelFile,JSON.stringify(model));
  assert.equal((await (await request()).json()).body.model.nodes[0].x,18);
  await fs.writeFile(path.join(artifact,'b.html'),'modified'+script);
  const updated=await request();
  assert.equal(createEditorImageCache().request().decode(await updated.json()).resources.b,'modified'+script);
});

test('已声明的页面模板、标题和初始状态会触发重建，纯画布位移不会',async t=>{
  const root=await tempDir(t),artifact=path.join(root,'artifact'),modelFile=path.join(artifact,'workbench.json');
  await fs.mkdir(path.join(artifact,'pages'),{recursive:true});await fs.mkdir(path.join(root,'scripts'));
  const source='artifact/pages/source.html',node={id:'a',module:'m',title:'页',kind:'html',path:'a.html',sources:[source],width:1280,height:800,x:0,y:0};
  const model={version:1,nodeStateVersion:1,title:'加载',modules:[{id:'m',title:'模块'}],nodes:[node],edges:[],annotations:[]};
  const store=await createStore(root,{builder:'scripts/build.py'});
  await fs.writeFile(path.join(root,'scripts/build.py'),"from pathlib import Path\nwith open('builds','a') as f: f.write('x')\nPath('artifact/a.html').write_text(Path('artifact/pages/source.html').read_text())\n");
  await fs.writeFile(path.join(root,source),'A');
  const run=async expected=>{
    await fs.writeFile(modelFile,JSON.stringify(model));
    const b=await store.load();
    assert.equal((await fs.readFile(path.join(root,'builds'),'utf8')).length,expected);
    return b.resources.a;
  };
  assert.equal(await run(1),'A');node.x+=12;await run(1);
  node.title='重命名';await run(2);node.initialContext={tab:'other'};await run(3);
  await fs.writeFile(path.join(root,source),'B');assert.equal(await run(4),'B');
});

test('侧栏切换模块原地复用 DOM，不重建搜索框与已展开列表，previewQueue 按重任务分帧，选择器跳过相同选项重建',async t=>{
  const {createLibrary}=await import('../runtime/library.mjs');
  const {createSelect}=await import('../runtime/select.mjs');
  const originals={document:globalThis.document};
  t.after(()=>{if(originals.document===undefined)delete globalThis.document;else globalThis.document=originals.document;});
  let created=0;
  function makeEl(tag){
    created++;
    const listeners=new Map();
    const item={tag,children:[],className:'',dataset:{},attrs:{},style:{},textContent:'',
      append(...args){for(const child of args){if(typeof child==='string')continue;this.children.push(child);child.parentElement=this;}},
      replaceChildren(){this.children=[];},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},
      addEventListener(k,fn){listeners.set(k,fn);},removeEventListener(){},
      matches(sel){return sel.startsWith('.')?this.className.split(' ').includes(sel.slice(1)):sel===this.tag;},
      closest(sel){return this.matches(sel)?this:this.parentElement?.closest(sel);},
      querySelectorAll(sel){const target=sel.split(' ').at(-1);return this.children.flatMap(c=>[...(c.matches(target)?[c]:[]),...c.querySelectorAll(sel)]);},
      querySelector(sel){return this.querySelectorAll(sel)[0]||null;},scrollIntoView(){}};
    item.classList={toggle(k,on){const classes=new Set(item.className.split(' ').filter(Boolean));if(on)classes.add(k);else classes.delete(k);item.className=[...classes].join(' ');}};
    return item;
  }
  globalThis.document={createElement:makeEl,createElementNS:(_,tag)=>makeEl(tag),activeElement:{}};
  const modules=Array.from({length:8},(_,i)=>({id:'m'+i,title:'模块 '+i}));
  const nodes=modules.flatMap((m,mi)=>Array.from({length:10},(_,ni)=>({id:`n-${mi}-${ni}`,module:m.id,kind:'html',title:`页面 ${mi}-${ni}`,x:0,y:ni*100})));
  const model={title:'性能测试',modules,nodes};
  let cur='m0',sel=null;
  const nav=makeEl('nav');
  const lib=createLibrary({getModel:()=>model,getModule:()=>cur,getSelected:()=>sel,selectModule:id=>{cur=id;},locateNode:id=>{sel={type:'node',id};}});
  lib.renderSidebar(nav);
  const searchBefore=nav.querySelector('.library-search');
  // 切换模块展开 m1 后再切回 m0、m1：二次切换应零新建 DOM
  cur='m1';lib.renderSidebar(nav);
  const afterExpand=created;
  cur='m0';lib.renderSidebar(nav);
  cur='m1';lib.renderSidebar(nav);
  assert.equal(created,afterExpand,'来回切换已展开模块不应新建任何侧栏 DOM');
  assert.equal(nav.querySelector('.library-search'),searchBefore,'搜索框应全程复用');
  // 仅改标题时原地更新 textContent，不重建按钮节点
  const pageBtn=nav.querySelectorAll('.state')[0];
  model.nodes[0].title='页面 0-0 改名';
  const beforeRename=created;
  lib.renderSidebar(nav);
  assert.equal(created,beforeRename);
  assert.equal(pageBtn.textContent,'页面 0-0 改名');

  // previewQueue 遇到重任务（返回 true）时单帧即让出主线程，避免多 iframe 同帧阻塞
  const frames=[];let heavyRan=[];
  const q=createPreviewQueue({request:fn=>{frames.push(fn);return frames.length;},cancel(){},batch:3});
  q.add('i1',()=>{heavyRan.push('i1');return true;});
  q.add('i2',()=>{heavyRan.push('i2');return true;});
  frames.shift()();
  assert.deepEqual(heavyRan,['i1']);
  frames.shift()();
  assert.deepEqual(heavyRan,['i1','i2']);

  // select.mjs 相同选项跳过菜单 DOM 重建
  const selWidget=createSelect({label:'测试',options:[{value:'a',label:'甲'},{value:'b',label:'乙'}],value:'a'});
  const beforeOpts=created;
  selWidget.setOptions([{value:'a',label:'甲'},{value:'b',label:'乙'}]);
  assert.equal(created,beforeOpts);
});
