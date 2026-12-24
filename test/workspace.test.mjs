import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Readable} from 'node:stream';
import {run} from '../scripts/yuanxing.mjs';
import {readWorkspace,registerProject,createWorkspaceHandler,workspaceTitleSync} from '../runtime/workspace.mjs';
import {flowEntries,createPreviewQueue} from '../runtime/player.mjs';
import {validate,exportSubset,removeNodes,moduleNodes,recycleNodes} from '../runtime/core.mjs';

async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yuanxing-projects-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function request(handler,url,{method='GET',data,host='localhost:4318',token='session'}={}){
  const req=Readable.from(data?[JSON.stringify(data)]:[]);Object.assign(req,{url,method,headers:{host,authorization:'Bearer '+token}});let status,body,headers;
  await handler(req,{writeHead(code,value){status=code;headers=value;},end(value){body=value;}});return {status,headers,body,json:()=>JSON.parse(body)};
}
test('多项目在独立 URL 读写和导出，过期版本与其他项目均受保护',async t=>{
  const dir=await fixture(t),file=path.join(dir,'workspace.json');
  for(const id of ['a','b']){
    const root=path.join(dir,id),extension=path.join(root,'extension');await run(['init',root,'--template','iteration','--name',id]);await fs.mkdir(extension);
    await fs.writeFile(path.join(extension,'extension.json'),JSON.stringify({entry:'index.mjs',files:['dep.mjs','index.mjs']}));
    await fs.writeFile(path.join(extension,'dep.mjs'),`export const project='${id}';`);await fs.writeFile(path.join(extension,'index.mjs'),"import {project} from './dep.mjs';\nexport function createProjectExtension(){return {project};}");
    await registerProject(file,{id,root,extension});
  }
  const handler=createWorkspaceHandler(file,'session');
  assert.equal((await request(handler,'/')).headers.Location,'/p/a/');
  assert.equal((await request(handler,'/p/a/',{host:'evil.example'})).status,403);
  const index=await request(handler,'/p/b/');assert(index.body.includes('"projectId":"b"'));assert(index.body.includes('/p/b/app.mjs'));
  assert.equal((await request(handler,'/api/projects')).json().projects.length,2);
  assert((await request(handler,'/p/a/extension.mjs')).body.includes('/p/a/project-extension/dep.mjs'));
  assert((await request(handler,'/p/b/project-extension/dep.mjs')).body.includes("project='b'"));
  const a=(await request(handler,'/p/a/api/project')).json(),b=(await request(handler,'/p/b/api/project')).json();
  a.model.title='甲的修改';assert.equal((await request(handler,'/p/a/api/project',{method:'PUT',data:a})).status,200);
  assert.equal((await request(handler,'/p/a/api/project',{method:'PUT',data:a})).status,409);
  assert.equal((await request(handler,'/p/b/api/project')).json().model.title,b.model.title);
  const exported=await request(handler,'/p/b/api/export',{method:'POST',data:{view:'prototype'}});assert.equal(exported.status,200);assert(exported.body.includes('"title":"b"'));assert(!exported.body.includes('甲的修改'));
  assert.equal((await request(handler,'/p/missing/api/project')).status,404);
  await assert.rejects(registerProject(file,{id:'a',root:path.join(dir,'b')}),/其他目录/);
  await assert.rejects(registerProject(file,{id:'c',root:path.join(dir,'b')}),/已经登记/);
  assert.equal((await readWorkspace(file)).projects.length,2);
});
test('模块默认合成一个完整原型；平台入口可跨模块，删除与子集导出清理引用',()=>{
  const model={version:1,title:'产品',entryModule:'a',modules:[{id:'a',title:'A',entry:'one'},{id:'b',title:'B',entry:'two'}],nodes:[{id:'one',kind:'html',path:'one.html',module:'a',x:0,y:0,width:1280,height:800},{id:'two',kind:'html',path:'two.html',module:'b',x:500,y:0,width:390,height:844}],edges:[],annotations:[]};
  assert.deepEqual(flowEntries(model),[{id:'product',title:'产品',entry:'one'}]);
  model.experiences=[{id:'pc',title:'PC',entry:'one'},{id:'mobile',title:'移动端',entry:'two'}];assert.equal(flowEntries(model).length,2);assert.deepEqual(validate(model),[]);
  assert.deepEqual(exportSubset(model,'a').experiences,[model.experiences[0]]);
  removeNodes(model,['two']);assert.equal(model.experiences.length,1);assert.deepEqual(validate(model),[]);
  model.experiences.push({id:'missing',title:'错误',entry:'gone'});assert(validate(model).length>0);
});
test('大量缩略图分帧创建，离屏取消且切换画布不运行过期预览',()=>{
  const callbacks=new Map();let serial=0,mounted=[];const queue=createPreviewQueue({request:fn=>{callbacks.set(++serial,fn);return serial;},cancel:id=>callbacks.delete(id),batch:3});
  for(let i=0;i<100;i++)queue.add(i,()=>mounted.push(i));assert.equal(callbacks.size,1);
  queue.remove(1);const tick=()=>{const [id,fn]=callbacks.entries().next().value;callbacks.delete(id);fn();};tick();assert.deepEqual(mounted,[0,2,3]);assert.equal(callbacks.size,1);
  queue.clear();assert.equal(callbacks.size,0);queue.add('next',()=>mounted.push('next'));tick();assert.equal(mounted.at(-1),'next');assert.equal(mounted.length,4);
});

test('交互内部状态保留在完整原型和导出中，不进入用户画布或回收站',()=>{
  const model={version:1,title:'产品',modules:[{id:'a',title:'模块'}],nodes:[{id:'home',kind:'html',module:'a',width:100,height:100,x:0,y:0,path:'home.html'},{id:'result',kind:'html',module:'a',width:100,height:100,x:0,y:0,path:'result.html',overview:false,canvas:false}],edges:[{id:'submit',from:'home',to:'result',selector:'#submit'}],annotations:[]};
  assert.deepEqual(validate(model),[]);assert.deepEqual(moduleNodes(model,'a').map(n=>n.id),['home']);assert.equal(recycleNodes(model).length,0);assert.equal(exportSubset(model,'a').nodes.length,2);
});

test('init 支持一步初始化需求文档并自动派生标识登记到工作区',async t=>{
  const dir=await fixture(t),file=path.join(dir,'workspace.json'),first=path.join(dir,'客户回捞');
  await run(['init',first,'--workspace',file]);
  const prd=await fs.readFile(path.join(first,'需求.md'),'utf8');
  assert(!prd.includes('# 客户回捞'));
  const model=JSON.parse(await fs.readFile(path.join(first,'artifact/workbench.json'),'utf8'));
  assert.equal(model.title,'客户回捞');
  assert.deepEqual(model.document.blocks,[{id:'prd-main',type:'source',path:'需求.md'}]);
  let ws=await readWorkspace(file);
  assert.equal(ws.projects.length,1);
  assert.match(ws.projects[0].id,/^[a-zA-Z][\w-]*$/);
  const firstId=ws.projects[0].id;
  const second=path.join(dir,'sub','客户回捞');
  await run(['init',second,'--workspace',file]);
  ws=await readWorkspace(file);
  assert.equal(ws.projects.length,2);
  assert.equal(ws.projects[1].id,firstId+'-2');
  const third=path.join(dir,'third-app');
  await run(['init',third]);
  await run(['workspace','add','--workspace',file,'--root',third,'--name','My App']);
  ws=await readWorkspace(file);
  assert.equal(ws.projects.length,3);
  assert.equal(ws.projects[2].id,'my-app');
  await run(['workspace','add','--workspace',file,'--root',third]);
  ws=await readWorkspace(file);
  assert.equal(ws.projects.length,3);
  assert.equal(ws.projects[2].id,'my-app');
  const fourth=path.join(dir,'slug-folder');
  await run(['init',fourth]);
  await run(['workspace','add','--workspace',file,'--root',fourth]);
  ws=await readWorkspace(file);
  assert.equal(ws.projects.length,4);
  assert.equal(ws.projects[3].id,'slug-folder');
  await assert.rejects(registerProject(file,{id:'123',root:third}),/字母开头/);
});

test('工作区登记失败时保留项目和原配置，修正配置后可独立重试',async t=>{
  const dir=await fixture(t),file=path.join(dir,'workspace.json'),root=path.join(dir,'项目');
  const config=JSON.stringify({version:2,projects:[]});
  await fs.writeFile(file,config);
  await assert.rejects(run(['init',root,'--workspace',file,'--id','123']),/字母开头/);
  await assert.rejects(fs.access(root),{code:'ENOENT'});
  await assert.rejects(run(['init',root,'--workspace',file]),/项目已创建：[\s\S]*工作区配置格式不正确[\s\S]*workspace add/);
  await fs.access(path.join(root,'需求.md'));
  assert.equal(await fs.readFile(file,'utf8'),config);
  await fs.writeFile(file,JSON.stringify({version:1,defaultProject:'old',projects:[]}));
  await run(['workspace','add','--workspace',file,'--root',root]);
  const workspace=await readWorkspace(file);
  assert.equal(workspace.projects.length,1);
  assert.equal(workspace.defaultProject,workspace.projects[0].id);
});

test('一个复杂缩略图用完本帧时间后，下一张等到下一帧，离屏任务仍可撤销',()=>{
  let time=0,callback;
  const mounted=[];
  const queue=createPreviewQueue({now:()=>time,request:fn=>{callback=fn;return 1;},cancel(){},budget:8});
  for(const id of ['a','b','c'])queue.add(id,()=>{mounted.push(id);time+=12;});
  callback();
  assert.deepEqual(mounted,['a']);
  queue.remove('b');callback();
  assert.deepEqual(mounted,['a','c']);
});

test('项目改名同步登记与原型，保留其他配置，锁冲突不写入且可改回',async t=>{
  const dir=await fixture(t),file=path.join(dir,'workspace.json'),root=path.join(dir,'demo');
  await run(['init',root,'--template','iteration','--name','原标题']);
  await registerProject(file,{id:'demo',title:'展示名',root});
  const handler=createWorkspaceHandler(file,'session'),url='/p/demo/api/project';
  const load=async()=> (await request(handler,url)).json();
  const name=async()=> (await request(handler,'/api/projects')).json().projects[0].title;
  const save=data=>request(handler,url,{method:'PUT',data});
  const data=await load();data.model.modules[0].title='修改模块';assert.equal((await save(data)).status,200);
  assert.equal(await name(),'展示名');
  const next=await load();next.model.title='新名称';
  await fs.writeFile(file+'.lock','busy');assert.notEqual((await save(next)).status,200);
  assert.equal((await load()).model.title,'原标题');assert.equal(await name(),'展示名');
  await fs.unlink(file+'.lock');assert.equal((await save(next)).status,200);
  assert.equal(await name(),'新名称');assert.equal((await load()).model.title,'新名称');
  const restored=await load();restored.model.title='原标题';assert.equal((await save(restored)).status,200);
  assert.equal(await name(),'原标题');assert.equal((await readWorkspace(file)).projects[0].id,'demo');
});

test('Agent 按项目目录同步登记名，工作区不匹配时不落盘',async t=>{
  const dir=await fixture(t),file=path.join(dir,'workspace.json'),root=path.join(dir,'demo');
  await run(['init',root,'--name','原名']);
  const original=await fs.readFile(path.join(root,'需求.md'),'utf8');
  assert.match(original,/^## 1[.] 需求背景\n/);
  const base=path.join(root,'artifact/workbench.json'),next=path.join(dir,'next.json');
  const model=JSON.parse(await fs.readFile(base,'utf8'));model.title='新名';
  await fs.writeFile(next,JSON.stringify(model));
  const apply=()=>run(['apply','--root',root,'--base',base,'--model',next,'--workspace',file]);
  await assert.rejects(apply());
  assert.equal(JSON.parse(await fs.readFile(base,'utf8')).title,'原名');
  await registerProject(file,{id:'demo',root});
  await fs.writeFile(path.join(dir,'launcher.json'),JSON.stringify({workspace:file}));
  assert.equal(typeof await workspaceTitleSync(undefined,root,dir),'function');
  assert.equal(await workspaceTitleSync(undefined,dir,dir),undefined);
  await apply();
  assert.equal((await readWorkspace(file)).projects[0].title,'新名');
  assert.equal(JSON.parse(await fs.readFile(base,'utf8')).title,'新名');
  assert.equal(await fs.readFile(path.join(root,'需求.md'),'utf8'),original);
});
