import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {createStore,standalone,createHandler,safePath} from '../runtime/server.mjs';
import {validate,exportSubset,removeNodes,eligibleEdges,initialNodeContext,History,clone} from '../runtime/core.mjs';
import {flowEntries,cleanContext,prototypeDocument,thumbnailHTML,pageBridge} from '../runtime/player.mjs';
import {inlineHTML} from '../runtime/resources.mjs';
import {run,formatExportSummary,checkConnections} from '../scripts/yuanxing.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
async function temporary(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yuanxing-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function sample(t){const dir=await temporary(t),project=path.join(dir,'项目 with spaces');await fs.cp(path.join(root,'examples/product-iteration'),project,{recursive:true});return project;}

test('案例复用旧页面截图，根据角色进入不同分支，批注不改变跳转',async t=>{
  const store=await createStore(await sample(t)),bundle=await store.load(),model=bundle.model;
  assert.deepEqual(validate(model),[]);assert.equal(model.nodes.filter(n=>n.kind==='html').length,4);
  assert.equal(eligibleEdges(model.edges.filter(e=>e.from==='list'),{role:'admin'})[0].to,'assign');
  assert.equal(eligibleEdges(model.edges.filter(e=>e.from==='list'),{role:'member'})[0].to,'permission');
  const before=JSON.stringify(model.edges);model.annotations[0].text='改为管理员权限';assert.equal(JSON.stringify(model.edges),before);
  assert(bundle.resources.list.includes('data:image/png;base64,'));assert.equal(flowEntries(model).length,2);
});

test('从同一来源导出三种离线单文件，所有可执行脚本都能静态解析',async t=>{
  const bundle=await(await createStore(await sample(t))).load();
  for(const view of ['review','prototype','document']){
    const html=await standalone(bundle,{view});
    assert(!/<script\b[^>]*\bsrc=|<link\b[^>]*href="\//i.test(html));
    const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m=>!m[1].includes('text/plain')&&!m[1].includes('application/json'));
    assert.equal(scripts.length,3);
    assert(!html.includes('/api/project/events'));assert(!html.includes('startSourceSync'));
    assert.match(html,/const connectionKey\s*=/);
    for(const [,attrs,source] of scripts){const result=spawnSync(process.execPath,['--check',...(attrs.includes('module')?['--input-type=module']:[])],{input:source,encoding:'utf8'});assert.equal(result.status,0,result.stderr);}
    assert(html.includes(`"view":"${view}"`));assert(html.includes('普通成员访问'));assert(html.includes('Copyright (c) 2023 Arjun Barrett'));assert(!html.includes('GNU LESSER GENERAL PUBLIC LICENSE'));assert(!html.includes('Apache License'));assert(!html.includes('data-action="export-lossless"'));
  }
});

test('文件版本冲突不覆盖外部变更，移动与撤销保留批注和手动布局',async t=>{
  const store=await createStore(await sample(t)),first=await store.readModel(),changed=clone(first.model);
  changed.nodes[0].x=-120;changed.annotations[0].text='用户补充';await store.save(changed,first.revision);
  await assert.rejects(store.save(first.model,first.revision),/外部修改/);
  const latest=await store.readModel();assert.equal(latest.model.nodes[0].x,-120);assert.equal(latest.model.annotations[0].text,'用户补充');
  const history=new History();history.push(latest.model);const edited=clone(latest.model);edited.nodes[0].x=999;
  const undone=history.undo(edited);assert.equal(undone.nodes[0].x,-120);assert.equal(undone.annotations[0].text,'用户补充');
});

test('删除入口清理流程引用，模块导出不携带无关流程',async t=>{
  const model=(await(await createStore(await sample(t))).readModel()).model;
  model.modules.push({id:'other',title:'其他模块',entry:'outside'});model.nodes.push({id:'outside',module:'other',title:'无关页面',kind:'note',width:640,height:320,x:0,y:0});model.flows.push({id:'outside-flow',title:'其他任务',entry:'outside'});
  assert.equal(exportSubset(model,'assignment').flows.length,2);
  removeNodes(model,['list']);assert(!model.flows.some(f=>f.entry==='list'));assert.notEqual(model.modules[0].entry,'list');assert(model.nodes.some(n=>n.id===model.modules[0].entry));assert.deepEqual(validate(model),[]);
});

test('页面脚本隔离，输入材料不能通过 closing script 注入导出外层',()=>{
  const html=prototypeDocument('<html><head><meta http-equiv="refresh" content="0;url=https://example.com"></head><body><input id="x"><script>document.querySelector("#x").value="ok";</script></body></html>',{token:'x',width:1280,height:800,context:{value:'</script><script>bad()</script>'},edges:[],annotations:[]});
  assert(!html.includes('http-equiv="refresh"'));assert(html.includes("connect-src 'none'"));assert(html.includes("script-src 'unsafe-inline'"));assert(html.includes('document.querySelector("#x")'));
  const bridge=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];assert(!bridge.includes('</script>'));new vm.Script(bridge);
  assert(prototypeDocument('<!doctype html><html><body>页面</body></html>',{context:{},edges:[],annotations:[]}).startsWith('<!doctype html>'));
  assert(prototypeDocument('<main>片段</main>',{context:{},edges:[],annotations:[]}).startsWith('<!doctype html>'));
  assert(!thumbnailHTML(html).includes('<script'));assert.deepEqual(cleanContext(JSON.parse('{"__proto__":"x","role":"admin","bad":[],"count":2}')),{role:'admin',count:2});
});

test('本地 CSS、图片与脚本内嵌，脚本中的 HTML 字符串不被当成资源路径',async t=>{
  const dir=await temporary(t);await fs.writeFile(path.join(dir,'pixel.png'),Buffer.from([137,80,78,71]));await fs.writeFile(path.join(dir,'base.css'),'body{background:url("pixel.png")}');await fs.writeFile(path.join(dir,'logic.js'),'const sample = \'<img src="dynamic.png">\';');
  const html=await inlineHTML('<link rel="stylesheet" href="base.css"><img src="pixel.png"><script src="logic.js"></script>',path.join(dir,'index.html'),dir);
  assert(!html.includes('<link'));assert(html.includes('data:image/png;base64,'));assert(html.includes('src="dynamic.png"'));assert(!html.includes('src="logic.js"'));
  await assert.rejects(inlineHTML('<img src="https://example.com/private.png">',path.join(dir,'index.html'),dir),/项目内/);
  await assert.rejects(inlineHTML('<script type="module">import x from "x"</script>',path.join(dir,'index.html'),dir),/模块/);
});

test('拒绝资源路径与符号链接越界',async t=>{
  const dir=await temporary(t),inside=path.join(dir,'inside');await fs.mkdir(inside);await fs.writeFile(path.join(dir,'secret.txt'),'secret');await fs.symlink(path.join(dir,'secret.txt'),path.join(inside,'escape.txt'));
  await assert.rejects(safePath(inside,'../secret.txt'),/越界/);await assert.rejects(safePath(inside,'escape.txt'),/越界/);
});

test('CLI 从空目录建项目、导入现有 HTML、连接并导出，保护输入原件',async t=>{
  const dir=await temporary(t),project=path.join(dir,'new'),input=path.join(dir,'input.html'),original='<html><body><button id="go">继续</button><script>document.title="保留本地脚本";</script></body></html>';
  await fs.writeFile(input,original);await run(['init',project,'--name','独立项目']);await run(['add','--root',project,'--source',input,'--id','first']);await run(['add','--root',project,'--source',input,'--id','second']);
  await run(['connect','--root',project,'--from','first','--to','second','--selector','#go']);await run(['check','--root',project]);await run(['export','--root',project,'--view','prototype']);
  assert.equal(JSON.parse(await fs.readFile(path.join(project,'artifact/workbench.json'),'utf8')).showPrototype,false);
  assert.equal(await fs.readFile(input,'utf8'),original);assert((await fs.readFile(path.join(project,'dist/prototype.html'),'utf8')).includes('保留本地脚本'));
  await assert.rejects(run(['init',project]),/已存在/);await assert.rejects(run(['export','--root',project,'--view','prototype']),/已存在/);
  await assert.rejects(run(['connect','--root',project,'--from','first','--to','second']),/可操作跳转/);
  await assert.rejects(run(['connect','--root',project,'--from','second','--to','first','--diagram']),/已有连线/);
  await assert.rejects(run(['connect','--root',project,'--from','first','--to','second','--selector','#go']),/相同操作/);
  await assert.rejects(run(['connect','--root',project,'--from','first','--to','second','--diagram','--selector','#go']),/不能同时/);
  await run(['connect','--root',project,'--from','second','--to','first','--selector','#back','--navigation']);
  const [result]=await run(['check','--root',project,'--connections','--json']);
  assert.equal(result.visible,1);assert.deepEqual(result.issues,[]);
  const stored=JSON.parse(await fs.readFile(path.join(project,'artifact/workbench.json'),'utf8'));
  assert.equal(stored.edges[1].navigation,true);
  await run(['add','--root',project,'--source',input,'--id','third']);
  await assert.rejects(run(['connect','--root',project,'--from','first','--to','third','--diagram']),/--label/);
  await run(['connect','--root',project,'--from','first','--to','third','--diagram','--label','审批拒绝']);
});

test('CLI 导出解析父目录链接，已有原型与尚不存在的后代目录均受保护',async t=>{
  const dir=await temporary(t),project=path.join(dir,'project'),input=path.join(dir,'input.html'),alias=path.join(dir,'artifact-alias'),original='<h1>原型源</h1>';
  await fs.writeFile(input,original);await run(['init',project]);await run(['add','--root',project,'--source',input,'--id','first']);
  const artifact=path.join(project,'artifact'),modelFile=path.join(artifact,'workbench.json'),before=await fs.readFile(modelFile,'utf8');
  await fs.symlink(artifact,alias,process.platform==='win32'?'junction':'dir');
  await assert.rejects(run(['export','--root',project,'--out',path.join(alias,'pages/first.html'),'--replace']),/artifact/);
  await assert.rejects(run(['export','--root',project,'--out',path.join(alias,'new/nested/share.html')]),/artifact/);
  assert.equal(await fs.readFile(path.join(artifact,'pages/first.html'),'utf8'),original);assert.equal(await fs.readFile(modelFile,'utf8'),before);
  await assert.rejects(fs.lstat(path.join(artifact,'new')),{code:'ENOENT'});
  const output=path.join(dir,'delivery/new/share.html');await run(['export','--root',project,'--out',output]);assert((await fs.stat(output)).size>1000);
});

test('导出回显标明画质模式，并在接近或超过 50 MB 时提示风险',()=>{
  const normal=formatExportSummary('/tmp/a.html',1_200_000,{});
  assert(normal.includes('轻量'));assert(!normal.includes('[注意]'));
  const near=formatExportSummary('/tmp/b.html',46_000_000,{lossless:true});
  assert(near.includes('原画质'));assert(near.includes('[注意]'));assert(near.includes('接近 50 MB'));
  const over=formatExportSummary('/tmp/c.html',50_000_000,{legacy:true});
  assert(over.includes('兼容旧版'));assert(over.includes('[注意]'));assert(over.includes('50,000,000'));
});

test('CLI 新增 HTML 和图片拒绝目录链接越界，外部文件与编排保持不变',async t=>{
  const dir=await temporary(t),input=path.join(dir,'input.html'),image=path.join(dir,'input.png');await fs.writeFile(input,'<h1>原型</h1>');await fs.writeFile(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB','base64'));
  for(const [folder,source] of [['pages',input],['assets',image]]){
    const project=path.join(dir,'project-'+folder),outside=path.join(dir,'outside-'+folder);await run(['init',project]);await fs.mkdir(outside);await fs.writeFile(path.join(outside,'keep.txt'),'外部原文');
    const modelFile=path.join(project,'artifact/workbench.json'),before=await fs.readFile(modelFile,'utf8');await fs.rmdir(path.join(project,'artifact',folder));await fs.symlink(outside,path.join(project,'artifact',folder),process.platform==='win32'?'junction':'dir');
    await assert.rejects(run(['add','--root',project,'--source',source,'--id','added']),/越界/);
    assert.deepEqual(await fs.readdir(outside),['keep.txt']);assert.equal(await fs.readFile(path.join(outside,'keep.txt'),'utf8'),'外部原文');assert.equal(await fs.readFile(modelFile,'utf8'),before);
  }
});

test('本地 API 限制来源与会话令牌，不接受来自外部网页的写入',async t=>{
  const handler=createHandler(await createStore(await sample(t)),'test-token');
  async function request(host,authorization,origin){const req=Readable.from([JSON.stringify({})]);Object.assign(req,{method:'PUT',url:'/api/project',headers:{host,authorization,origin}});let status,body;await handler(req,{writeHead(value){status=value;},end(value){body=value;}});return{status,body};}
  assert.equal((await request('evil.example','Bearer test-token')).status,403);assert.equal((await request('localhost:4318','Bearer wrong')).status,403);assert.equal((await request('localhost:4318','Bearer test-token','https://evil.example')).status,403);
});

test('安装包脱离源码目录后可真实执行命令；符号链接和空格路径不会跳过入口',async t=>{
  const dir=await temporary(t),target=path.join(dir,'skills','yuanxing'),project=path.join(dir,'独立项目 with spaces');
  const installed=spawnSync(process.execPath,[path.join(root,'scripts/install.mjs'),'--target',target],{encoding:'utf8'});assert.equal(installed.status,0,installed.stderr);
  const alias=path.join(dir,'skill-link');await fs.symlink(target,alias,'dir');
  for(const args of [['init',project,'--template','iteration'],['check','--root',project],['export','--root',project,'--view','prototype']]){
    const result=spawnSync(process.execPath,[path.join(alias,'scripts/yuanxing.mjs'),...args],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert(result.stdout.trim().length>0,'CLI 没有执行入口');
  }
  assert.equal(JSON.parse(await fs.readFile(path.join(project,'artifact/workbench.json'),'utf8')).showPrototype,false);
  assert((await fs.stat(path.join(project,'dist/prototype.html'))).size>1000);
  const again=spawnSync(process.execPath,[path.join(root,'scripts/install.mjs'),'--target',target],{encoding:'utf8'});assert.notEqual(again.status,0);assert((await fs.stat(path.join(target,'SKILL.md'))).isFile());
});

function bridgeFixture(){
  const listeners={},messages=[],targets=new Map(),fields=[];
  const doc={body:{},querySelector:selector=>targets.get(selector)||null,querySelectorAll:selector=>selector==='[data-yx-bind]'?fields:selector==='[data-yx-text]'?[...(targets.get('texts')||[])]:selector==='[data-yx-visible]'?[]:targets.has(selector)?[targets.get(selector)]:[],addEventListener:(type,handler)=>listeners[type]=handler};
  const context=vm.createContext({document:doc,window:{addEventListener(){}},parent:{postMessage:message=>messages.push(message)}});
  return {listeners,messages,targets,fields,run(config){vm.runInContext(`(${pageBridge.toString()})(${JSON.stringify({token:'frame',width:1280,height:800,annotations:[],edges:[],context:{},...config})})`,context);}};
}
test('真实运行页面桥：跨页输入恢复，点击提交携带当前字段',()=>{
  const f=bridgeFixture(),field={dataset:{yxBind:'assignee'},value:'',type:'select-one'},button={disabled:false,type:'button',getAttribute:()=>null,closest:selector=>selector==='#confirm'?button:null};f.fields.push(field);f.run({context:{assignee:'许安'},edges:[{id:'confirm',selector:'#confirm'}]});
  assert.equal(field.value,'许安');field.value='顾言';f.listeners.input();f.listeners.click({target:button,preventDefault(){},stopImmediatePropagation(){}});
  const follow=f.messages.find(message=>message.type==='follow');assert.deepEqual([...follow.ids],['confirm']);assert.equal(follow.context.assignee,'顾言');
});
test('真实运行页面桥：声明式局部弹窗与普通批注相互独立',()=>{
  const f=bridgeFixture(),panel={hidden:true},button={dataset:{yxAction:'show',yxTarget:'#dialog'},disabled:false,getAttribute:()=>null,closest:selector=>selector==='[data-yx-action]'?button:null};f.targets.set('#dialog',panel);f.run({});f.listeners.click({target:button,preventDefault(){}});assert.equal(panel.hidden,false);assert(!f.messages.some(message=>message.type==='follow'));
});

test('同一页面的节点初值只初始化表单与弹窗一次，后续关闭和输入不会恢复初始状态',()=>{
  const f=bridgeFixture(),field={dataset:{yxBind:'customer'},value:'',type:'text'},panel={dataset:{yxInitialVisible:'dialog',yxValue:'open'},hidden:true};
  const close={dataset:{yxAction:'hide',yxTarget:'#dialog'},disabled:false,getAttribute:()=>null,closest:selector=>selector==='[data-yx-action]'?close:null};
  f.fields.push(field);f.targets.set('[data-yx-initial-visible]',panel);f.targets.set('#dialog',panel);f.run({context:{customer:'许安',dialog:'open'}});
  assert.equal(field.value,'许安');assert.equal(panel.hidden,false);
  f.listeners.click({target:close,preventDefault(){}});assert.equal(panel.hidden,true);
  field.value='顾言';f.listeners.input();assert.equal(panel.hidden,true,'输入不会重新应用初始可见状态');
});


test('节点初值仅覆盖显式上下文，不改变来源并校验数据格式',async t=>{
  const model=(await(await createStore(await sample(t))).readModel()).model,base={role:'admin',customer:'顾言'},node=model.nodes[0];
  node.initialContext={dialog:'open',role:'member'};assert.deepEqual(initialNodeContext(base,node),{role:'member',customer:'顾言',dialog:'open'});assert.deepEqual(base,{role:'admin',customer:'顾言'});assert.deepEqual(validate(model),[]);
  node.initialContext={dialog:['open']};assert(validate(model).some(message=>message.includes('页面初始状态不正确')));
});

test('条件不匹配的流程边不拦截本地关闭操作，条件匹配后仍可跳转',()=>{
  const f=bridgeFixture(),role={dataset:{yxBind:'role'},value:'admin',type:'text'},panel={hidden:false};
  const close={dataset:{yxAction:'hide',yxTarget:'#dialog'},disabled:false,getAttribute:()=>null,closest:selector=>selector==='#close'||selector==='[data-yx-action]'?close:null};
  f.fields.push(role);f.targets.set('#dialog',panel);f.run({context:{role:'admin'},edges:[{id:'member-close',selector:'#close',when:{role:'member'}}]});
  let stopped=0;f.listeners.click({target:close,preventDefault(){},stopImmediatePropagation(){stopped++;}});assert.equal(panel.hidden,true);assert.equal(stopped,0);assert(!f.messages.some(message=>message.type==='follow'));
  panel.hidden=false;role.value='member';f.listeners.input();f.listeners.click({target:close,preventDefault(){},stopImmediatePropagation(){stopped++;}});
  assert.equal(panel.hidden,false);assert.equal(stopped,1);assert.equal(f.messages.find(message=>message.type==='follow').ids[0],'member-close');
});

test('详情页桥只上报编辑状态，预填项不阻止刷新，未提交输入在失焦后仍受保护',()=>{
  const events={},messages=[],selector='input:not([type="hidden"]),textarea,select,[contenteditable="true"]';
  const input={value:'预填',isConnected:true,matches:s=>s===selector,closest:()=>input};
  const document={body:{},activeElement:null,querySelector:()=>null,querySelectorAll:s=>s===selector?[input]:[],
    addEventListener(name,fn){(events[name]??=[]).push(fn);}};
  const emit=name=>events[name].forEach(fn=>fn({target:input}));
  const ctx=vm.createContext({document,queueMicrotask:fn=>fn(),window:{addEventListener(){}},parent:{postMessage:msg=>messages.push(msg)}});
  vm.runInContext('('+pageBridge.toString()+')({trackEditing:true,token:"frame",context:{},edges:[],annotations:[]})',ctx);
  document.activeElement=input;emit('focusin');input.value='草稿';emit('input');document.activeElement=null;emit('focusout');
  assert.deepEqual(messages.filter(m=>m.type==='editing').map(m=>m.busy),[false,true]);
  input.value='预填';emit('input');
  assert.deepEqual(messages.filter(m=>m.type==='editing').map(m=>m.busy),[false,true,false]);
  assert(!JSON.stringify(messages).includes('草稿'));
});

test('画布检查只读核对可见关系，区分别名、普通导航、控件与说明缺口',async()=>{
  const nodes=[['a',0,400],['b',1200,400],['c',600,0],['d',600,800]].map(([id,x,y])=>({id,x,y,title:id,module:'m',kind:'note'}));
  nodes.push({...nodes[0],id:'alias',overviewAlias:'a',overview:false});
  const edges=[{id:'one',from:'a',to:'b',diagram:true},{id:'two',from:'c',to:'d',selector:'#submit'},
    {id:'again',from:'alias',to:'b',selector:'#go'},{id:'back',from:'d',to:'c',navigation:true,label:'返回'}];
  const model={modules:[{id:'m',title:'示例'}],nodes,edges,annotations:[]},before=clone(model);
  const [r]=await checkConnections(model,'m');
  assert.equal(r.visible,2);assert.equal(r.crossings,1);assert.equal(r.overlaps,0);
  assert(r.issues.some(i=>i.reason.includes('说明')&&i.edges.includes('one')));
  assert(r.issues.some(i=>i.reason.includes('重复')&&i.edges.includes('again')));
  assert(!r.issues.some(i=>i.edges.includes('back')));assert.deepEqual(model,before);
  await assert.rejects(checkConnections(model,'absent'),/模块不存在/);
});
