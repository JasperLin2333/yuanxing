import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {defaultDocument,ensureDocument,findDocumentBlock,newDocumentBlock,moveDocumentBlock,walkDocument,extractDocumentSource,documentSourceKey,patchDocumentSource} from '../runtime/document.mjs';
import {clone,validate,removeNodes,removeConnections,exportSubset,mergeProject,descriptionImagePaths,markdown,readDescription,requirementText,canvasExplanation,writeCanvasExplanation} from '../runtime/core.mjs';
import {documentPrototypeLayout} from '../runtime/document-player.mjs';
import {createCompatibilityBundle} from '../runtime/compatibility.mjs';
import {createStore,standalone,createHandler} from '../runtime/server.mjs';
import {Readable} from 'node:stream';
import {run} from '../scripts/yuanxing.mjs';

const sample=()=>({version:1,title:'客户分配',modules:[{id:'main',title:'分配客户',entry:'list'},{id:'other',title:'独立功能',entry:'other'}],nodes:[
  {id:'list',module:'main',title:'客户列表',kind:'html',path:'pages/list.html',width:1280,height:800,x:0,y:0,description:'选择客户后分配。'},
  {id:'detail',module:'main',title:'分配表单',kind:'html',path:'pages/detail.html',width:1280,height:800,x:500,y:0,description:'填写负责成员。'},
  {id:'other',module:'other',title:'独立页面',kind:'html',path:'pages/other.html',width:1280,height:800,x:0,y:0,description:'独立说明。'}
],edges:[{id:'open',from:'list',to:'detail',label:'分配',selector:'#open'}],annotations:[]});
async function project(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'yuanxing-document-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(path.join(root,'artifact/pages'),{recursive:true});await fs.mkdir(path.join(root,'artifact/assets'));const model=sample();ensureDocument(model);model.document.blocks.unshift({id:'intro',type:'text',format:'heading1',text:'本次需求'});await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));for(const node of model.nodes)await fs.writeFile(path.join(root,'artifact',node.path),'<main><button id="open">分配</button><input id="name"><script>document.querySelector("#name").value="顾言";</script></main>');return {root,model};}

test('旧项目打开文档时保持源数据不变，页面与说明引用同一个对象',()=>{
  const model=sample(),before=JSON.stringify(model),doc=defaultDocument(model);assert.equal(JSON.stringify(model),before);
  assert(!doc.blocks.some(b=>b.type==='table'));let page,description;walkDocument(doc.blocks,block=>{if(block.node==='detail'&&block.type==='prototype')page=block;if(block.node==='detail'&&block.type==='description')description=block;});assert(page&&description);assert(doc.blocks.indexOf(page)<doc.blocks.indexOf(description));assert(!('text' in description));
  ensureDocument(model);model.nodes[1].description='修改后规则';assert(!JSON.stringify(model.document).includes('填写负责成员'));assert.deepEqual(validate(model),[]);
});
test('正文能跨单元格编排，同时拒绝将分栏拖入自己的子内容',()=>{
  const model=sample();model.document={version:1,blocks:[newDocumentBlock('columns')]};const columns=model.document.blocks[0],left=columns.columns[0],right=columns.columns[1],id=left.blocks[0].id;
  left.blocks[0].text='业务条件';assert.equal(moveDocumentBlock(model,id,right.id),true);assert.equal(left.blocks.length,0);assert.equal(right.blocks.at(-1).text,'业务条件');assert.equal(moveDocumentBlock(model,columns.id,right.id),false);assert.deepEqual(validate(model),[]);
});
test('正文、编排和页面描述的独立修改通过共同基线合并',()=>{
  const base=sample();base.document={version:1,blocks:[{id:'intro',type:'text',text:'原说明'},{id:'page',type:'prototype',node:'list'}]};const local=clone(base),remote=clone(base);local.document.blocks[0].text='人工补充规则';remote.nodes[0].description='AI 更新页面说明';remote.document.blocks.push({id:'next',type:'text',text:'后续操作'});
  const result=mergeProject(base,local,remote);assert.deepEqual(result.conflicts,[]);assert.equal(result.model.document.blocks[0].text,'人工补充规则');assert.equal(result.model.document.blocks[2].text,'后续操作');assert.equal(result.model.nodes[0].description,'AI 更新页面说明');
  remote.document.blocks[0].text='另一份说明';assert(mergeProject(base,local,remote).conflicts.includes('document/blocks/intro/text'));
});
test('正文加粗、斜体和编号列表可保存再读取，业务文字被当作文本转义',()=>{
  const text=value=>({nodeType:3,textContent:value}),element=(tag,children)=>({nodeType:1,tagName:tag,childNodes:children,children:children.filter(n=>n.nodeType===1),hasAttribute:()=>false});
  const root=element('DIV',[element('P',[element('B',[text('重要规则')]),text('与'),element('I',[text('补充说明')])]),element('OL',[element('LI',[text('选择客户')]),element('LI',[text('确认结果')])])]);
  const saved=readDescription(root),html=markdown(saved);assert(saved.includes('**重要规则**'));assert(saved.includes('*补充说明*'));assert(saved.includes('1. 选择客户'));assert.match(html,/<strong>重要规则<\/strong>/);assert.match(html,/<em>补充说明<\/em>/);assert.match(html,/<ol><li>选择客户<\/li><li>确认结果<\/li><\/ol>/);assert(!markdown('<script>unexpected()</script>').includes('<script>'));
});
test('文档校验发现失效引用、重复标识、列数及非法图片路径',()=>{
  const model=sample();model.document={version:1,blocks:[{id:'bad',type:'prototype',node:'missing'},{id:'bad',type:'text',text:'正文'},{id:'image',type:'image',path:'../private.png'},newDocumentBlock('table')]};model.document.blocks[3].rows[1].cells.pop();const errors=validate(model).join('；');assert.match(errors,/不存在/);assert.match(errors,/重复/);assert.match(errors,/列数/);assert.match(errors,/图片/);
  model.document={version:1,blocks:[null,{id:'broken',type:'columns',columns:null}]};assert(validate(model).length>0);
});
test('删除源页面和操作后清除文档引用，模块导出只保留其实际页面',()=>{
  const model=sample();ensureDocument(model);model.document.blocks.push({id:'operation',type:'description',edge:'open'});removeConnections(model,['open']);assert(!findDocumentBlock(model,'operation'));removeNodes(model,['detail']);let ids=[];walkDocument(model.document.blocks,b=>ids.push(b.node));assert(!ids.includes('detail'));assert.deepEqual(validate(model),[]);
  const subset=exportSubset(model,'main');ids=[];walkDocument(subset.document.blocks,b=>ids.push(b.node));assert(!ids.includes('other'));assert.deepEqual(validate(subset),[]);
});
test('文档正文和独立图片的本地资源参与加载与导出',async t=>{
  const {root,model}=await project(t);model.document.blocks.push({id:'picture',type:'image',path:'assets/diagram.png',alt:'范围示意'},{id:'text-image',type:'text',text:'![说明](assets/diagram.png)'});await fs.writeFile(path.join(root,'artifact/assets/diagram.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm9sAAAAASUVORK5CYII=','base64'));await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));assert.deepEqual(descriptionImagePaths(model),['assets/diagram.png']);const bundle=await(await createStore(root)).load();assert.match(bundle.images['assets/diagram.png'],/^data:image\/png/);
  const html=await standalone(bundle,{view:'document'});assert(html.includes('YUANXING_BOOT={"readonly":true,"view":"document"'));assert(html.includes('data:image/png;base64,'));
});
test('三种离线导出携带同一文档、页面源和可独立读取的研发数据，脚本语法有效',async t=>{
  const {root}=await project(t),bundle=await(await createStore(root)).load();bundle.model.document.blocks.push({id:'literal',type:'text',text:'原文 </script><script>unexpected()</script> 必须作为数据保留'});
  for(const view of ['review','prototype','document']){const html=await standalone(bundle,{view}),payload=JSON.parse(html.match(/<script id="yuanxing-artifact" type="application\/json">([\s\S]*?)<\/script>/)[1]);assert.deepEqual(payload.yuanxing.document,bundle.model.document);assert.equal(payload.manifest.requirements.length,2);assert.equal(Object.keys(payload.files).length,3);assert(!html.includes(root));
    for(const [,attrs,source] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi))if(!/type="(?:application\/json|text\/plain)"/.test(attrs)){const parsed=spawnSync(process.execPath,['--check','--input-type',attrs.includes('module')?'module':'commonjs'],{input:source,encoding:'utf8'});assert.equal(parsed.status,0,parsed.stderr);}
  }
});
test('document CLI 使用独立输出并保护已有文件，开发入口提供文档模块',async t=>{
  const {root}=await project(t);await run(['export','--root',root,'--view','document']);assert((await fs.stat(path.join(root,'dist/document.html'))).size>1000);await assert.rejects(run(['export','--root',root,'--view','document']),/已存在/);
  const handler=createHandler(await createStore(root),'session');for(const url of ['/document.mjs','/document-player.mjs']){const request=Readable.from([]);Object.assign(request,{method:'GET',url,headers:{host:'localhost:4318'}});let status,body;await handler(request,{writeHead(code){status=code;},end(value){body=value;}});assert.equal(status,200);assert(body.includes('export function'));}
});

test('画布摘要修改不覆盖完整规则，详细正文修改也不抹去摘要',()=>{
  const model=sample(),node=model.nodes[0];model.rules={permission:'只有管理员可以分配。'};node.rule='permission';
  assert.equal(canvasExplanation(model,node),'选择客户后分配。\n\n只有管理员可以分配。');
  writeCanvasExplanation(node,'从列表发起客户分配。');assert.equal(canvasExplanation(model,node),'从列表发起客户分配。');assert.equal(requirementText(model,node),'选择客户后分配。\n\n只有管理员可以分配。');
  node.description='选择客户后进入分配表单。';assert.equal(canvasExplanation(model,node),'从列表发起客户分配。');assert(requirementText(model,node).includes('只有管理员'));
  const note={kind:'note',description:'流程说明'};writeCanvasExplanation(note,'补充说明');assert.equal(note.description,'补充说明');
  const base=clone(model),local=clone(base),remote=clone(base);writeCanvasExplanation(local.nodes[0],'人工摘要');remote.nodes[0].description='AI 补充完整规则';const merged=mergeProject(base,local,remote);assert.deepEqual(merged.conflicts,[]);assert.equal(merged.model.nodes[0].summary,'人工摘要');assert.equal(merged.model.nodes[0].description,'AI 补充完整规则');
});

test('引用章节包含子节，忽略代码中的伪标题并拒绝失效或重名定位',()=>{
  const text='# 需求\n## 背景\n原背景\n## 分配\n规则\n### 确认\n选成员\n```text\n## 伪标题\n```\n## 其他\n未选内容';
  const selected=extractDocumentSource(text,'分配');assert(selected.includes('选成员'));assert(selected.includes('## 伪标题'));assert(!selected.includes('未选内容'));assert(!extractDocumentSource(text,'分配',true).startsWith('## 分配'));
  assert.throws(()=>extractDocumentSource(text,'不存在'),/不存在/);assert.throws(()=>extractDocumentSource('## 重复\na\n## 重复\nb','重复'),/重复/);
  assert.match(markdown(selected),/<h2>分配<\/h2>/);assert.match(markdown(selected),/<h3>确认<\/h3>/);
});

test('引用正文与图片变化更新版本，离线及基础交付保留所选规则且不泄露未选章节',async t=>{
  const {root,model}=await project(t),file=path.join(root,'需求.md');
  await fs.writeFile(file,'# 需求\n## 分配\n只有管理员可分配。\n![规则](artifact/assets/rule.png)\n## 未选\n私有未选内容');
  const image=path.join(root,'artifact/assets/rule.png');await fs.writeFile(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm9sAAAAASUVORK5CYII=','base64'));
  model.document={version:1,blocks:[{id:'requirements',type:'source',path:'需求.md',section:'分配',nodes:['list']}]};await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));
  const store=await createStore(root),first=await store.load(),status1=await store.status();assert(first.documentSources[documentSourceKey(model.document.blocks[0])].includes('只有管理员'));assert(Object.keys(first.images).some(key=>key.startsWith('assets/source-')));
  const payload=createCompatibilityBundle(first);assert(payload.manifest.requirements.flatMap(r=>r.logic).some(l=>l.text.includes('只有管理员')));assert(!JSON.stringify(payload).includes('私有未选内容'));
  const copied={...model.document.blocks[0],id:'copied-reference'};assert.equal(first.documentSources[documentSourceKey(copied)],first.documentSources[documentSourceKey(model.document.blocks[0])]);
  const html=await standalone(first,{view:'document'});assert(html.includes('只有管理员'));assert(!html.includes('私有未选内容'));assert(!html.includes(root));assert(html.includes('data:image/png;base64,'));
  await fs.writeFile(file,(await fs.readFile(file,'utf8')).replace('只有管理员','具备权限的管理员'));const second=await store.load();assert.notEqual(second.sourcesSignature,first.sourcesSignature);assert.notEqual((await store.status()).sourceVersion,status1.sourceVersion);
  const beforeImage=(await store.status()).sourceVersion;await fs.appendFile(image,Buffer.from([0]));assert.notEqual((await store.status()).sourceVersion,beforeImage);
});

test('相对图片路径在加载、修改标题和离线导出后仍对应同一 HTML 图及外框比例',async t=>{
  const {root,model}=await project(t),relative='artifact/assets/flow.png';
  await fs.writeFile(path.join(root,'需求.md'),'## 流程\n![流程]('+relative+')\n原有规则');
  await fs.writeFile(path.join(root,relative),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm9sAAAAASUVORK5CYII=','base64'));
  const block={id:'prd',type:'source',path:'需求.md',section:'流程',imageFrames:{[relative]:{node:'detail',frameScale:.65}}};model.document={version:1,blocks:[block]};
  await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));const store=await createStore(root),bundle=await store.load(),key=documentSourceKey(block),alias=Object.keys(bundle.documentImagePaths[key])[0];
  assert.equal(bundle.documentImagePaths[key][alias],relative);assert(bundle.documentSources[key].includes('('+alias+')'));assert(bundle.resources.detail.includes('<input'));
  const compatible=createCompatibilityBundle(bundle);assert.equal(compatible.yuanxing.documentImagePaths[key][alias],relative);assert.equal(compatible.yuanxing.document.blocks[0].imageFrames[relative].frameScale,.65);
  const html=await standalone(bundle,{view:'document'}),payload=JSON.parse(html.match(/<script id="yuanxing-artifact" type="application\/json">([\s\S]*?)<\/script>/)[1]);assert.equal(payload.yuanxing.documentImagePaths[key][alias],relative);assert.equal(payload.yuanxing.document.blocks[0].imageFrames[relative].node,'detail');
  const changed=await store.saveDocumentSource({id:block.id,key,version:bundle.documentSourceVersions[key],line:0,before:'流程',value:'处理流程'}),nextKey=changed.keyChanges[key];
  assert.equal(changed.documentImagePaths[nextKey][alias],relative);assert.equal((await store.load()).documentImagePaths[nextKey][alias],relative);assert((await fs.readFile(path.join(root,'需求.md'),'utf8')).includes('('+relative+')'));
});

test('正文引用保护项目边界，失效章节阻止导出，单模块不携带其他模块专属正文',async t=>{
  const {root,model}=await project(t);model.document={version:1,blocks:[{id:'owned',type:'source',path:'需求.md',section:'分配',nodes:['list']},{id:'other-owned',type:'source',path:'需求.md',section:'其他',nodes:['other']}]};
  const subset=exportSubset(model,'main');assert(findDocumentBlock(subset,'owned'));assert(!findDocumentBlock(subset,'other-owned'));assert.deepEqual(validate(subset),[]);
  model.document.blocks[0].path='../outside.md';assert(validate(model).some(error=>error.includes('路径')));model.document.blocks=[{id:'bad',type:'source',path:'需求.md',section:'不存在'}];await fs.writeFile(path.join(root,'需求.md'),'## 其他\n内容');await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));await assert.rejects((await createStore(root)).load(),/不存在/);
  await fs.symlink(path.join(root,'..'),path.join(root,'outside'));model.document.blocks[0].path='outside/secret.md';await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));await assert.rejects((await createStore(root)).load(),/越界|ENOENT/);
});

test('页面和组件自动按宽度与比例显示，仍兼容已有视口数据',()=>{
  const node={width:1280,height:800},page=documentPrototypeLayout(node,642);assert.equal(page.scale,.475);assert.equal(page.height,452);assert.equal(page.width,640);
  const component=documentPrototypeLayout(node,402,[100,200,176,100]);assert.equal(component.contentWidth,200);assert.equal(component.width,400);assert.equal(component.height,176);assert.equal(component.left,-88);assert.equal(component.top,-188);
  assert.equal(documentPrototypeLayout(node,642,null,480).height,480);
});

async function editableProject(t,text,prepare){
  const {root,model}=await project(t),block={id:'source-edit',type:'source',path:'需求.md',section:'功能',nodes:['list']};
  model.document={version:1,blocks:[block,{...block,id:'source-copy',omitHeading:true}]};await fs.writeFile(path.join(root,'需求.md'),text);await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));
  await prepare?.(root);const store=await createStore(root),bundle=await store.load(),key=documentSourceKey(block);
  return {root,block,store,bundle,key,change:(line,before,value,extra={})=>({id:block.id,key,version:bundle.documentSourceVersions[key],line,before,value,...extra})};
}
test('直接文字修订只替换对应行或单元格，保留 CRLF、编号、表格空白及其他章节',()=>{
  const text='# 需求\r\n## 功能\r\n  2. **原说明**\r\n| 字段 | 说明 |\r\n| --- | --- |\r\n| 客户 | - 可选 |\r\n## 其他\r\n保持原文\r\n',block={section:'功能'};
  const first=patchDocumentSource(text,block,{line:1,before:'**原说明**',value:'**新说明**'});assert.equal(first.text,text.replace('原说明','新说明'));
  const cell=patchDocumentSource(first.text,block,{line:4,column:1,before:'- 可选',value:'- 必填'});assert.equal(cell.text,first.text.replace('- 可选','- 必填'));
});
test('清空引用正文的段落或列表项可删除原行，后续引用坐标仍指向原内容',async t=>{
  const text='# 需求\r\n## 功能\r\n\r\n- 待删除\r\n紧随其后的段落\r\n## 其他\r\n保持原文\r\n';
  const f=await editableProject(t,text);
  const handler=createHandler(f.store,'session');
  async function deleteLine(headers){
    const request=Readable.from([JSON.stringify(f.change(2,'待删除',''))]);
    Object.assign(request,{method:'DELETE',url:'/api/document/source',headers:{host:'localhost:4318',...headers}});
    let status,data;
    await handler(request,{writeHead(code){status=code;},end(value){data=JSON.parse(value);}});
    return {status,data};
  }
  assert.equal((await deleteLine()).status,403);
  assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text);
  const {status,data:saved}=await deleteLine({authorization:'Bearer session'});
  assert.equal(status,200);
  assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text.replace('- 待删除\r\n',''));
  const copyKey=documentSourceKey(saved.model.document.blocks[1]);
  assert.deepEqual(saved.sourceLineShifts[f.key],{removed:2,offset:0});
  assert.deepEqual(saved.sourceLineShifts[copyKey],{removed:0,offset:0});
  await f.store.saveDocumentSource(f.change(0,'紧随其后的段落','',{
    id:'source-copy',key:copyKey,version:saved.documentSourceVersions[copyKey],removeLine:true
  }));
  assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text.replace('- 待删除\r\n紧随其后的段落\r\n',''));
  assert.throws(()=>patchDocumentSource(text,f.block,{line:0,before:'功能',value:'',removeLine:true}),/调整章节引用/);
  assert.throws(()=>patchDocumentSource('## 功能\n| 标题 | 说明 |\n| --- | --- |',f.block,{line:1,column:1,before:'说明',value:'',removeLine:true}),/只能删除/);
});
test('源文字保存接口写回 PRD，标题改名同步引用且重新加载有效',async t=>{
  const text='# 需求\n## 功能\n- **原说明**\n### 子章节\n原规则\n## 其他\n保持原文\n',f=await editableProject(t,text);
  const handler=createHandler(f.store,'session'),request=Readable.from([JSON.stringify(f.change(1,'**原说明**','**新说明**'))]);Object.assign(request,{method:'PUT',url:'/api/document/source',headers:{host:'localhost:4318',authorization:'Bearer session'}});let status,result;
  await handler(request,{writeHead(code){status=code;},end(value){result=JSON.parse(value);}});assert.equal(status,200);assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text.replace('原说明','新说明'));
  const renamed=await f.store.saveDocumentSource(f.change(0,'功能','功能范围',{version:result.documentSourceVersions[f.key]}));assert(renamed.model.document.blocks.every(block=>block.section==='功能范围'));
  const reloaded=await f.store.load();assert(reloaded.documentSources[documentSourceKey(reloaded.model.document.blocks[0])].includes('**新说明**'));assert((await fs.readFile(path.join(f.root,'需求.md'),'utf8')).endsWith('## 其他\n保持原文\n'));
});
test('外部修改同一引用段落或切换引用时不覆盖；其他章节的独立改动保留',async t=>{
  const text='# 需求\n## 功能\n原说明\n## 其他\n旧正文\n',f=await editableProject(t,text),file=path.join(f.root,'需求.md');
  await fs.writeFile(file,text.replace('原说明','AI 修改'));await assert.rejects(f.store.saveDocumentSource(f.change(1,'原说明','人的修改')),error=>error.status===409);assert((await fs.readFile(file,'utf8')).includes('AI 修改'));
  await fs.writeFile(file,text.replace('旧正文','其他章节的新正文'));await f.store.saveDocumentSource(f.change(1,'原说明','人的修改'));assert.equal(await fs.readFile(file,'utf8'),text.replace('原说明','人的修改').replace('旧正文','其他章节的新正文'));
  await assert.rejects(f.store.saveDocumentSource(f.change(1,'人的修改','覆盖',{key:'另一份引用'})),error=>error.status===409);
});
test('修订含图片的原文保留实际图片路径，未授权请求不写文件',async t=>{
  const image={nodeType:1,tagName:'IMG',hasAttribute:()=>false,getAttribute:key=>key==='data-asset-path'?'assets/rule.png':key==='alt'?'':null};assert.equal(readDescription({childNodes:[image]}),'![](assets/rule.png)');
  const text='## 功能\n![规则](artifact/assets/rule.png) **原说明**\n',f=await editableProject(t,text,root=>fs.writeFile(path.join(root,'artifact/assets/rule.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm9sAAAAASUVORK5CYII=','base64'))),shown=f.bundle.documentSources[f.key].split('\n')[1];
  await f.store.saveDocumentSource(f.change(1,shown,shown.replace('原说明','新说明')));assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text.replace('原说明','新说明'));
  const handler=createHandler(f.store,'session'),request=Readable.from([]);Object.assign(request,{method:'PUT',url:'/api/document/source',headers:{host:'localhost:4318'}});let status;await handler(request,{writeHead(code){status=code;},end(){}});assert.equal(status,403);
});

test('移动原型跨段落和分栏可还原，原文、标红、尺寸不变',async()=>{
  const {placeDocumentPrototype,pairDocumentPrototype,stackDocumentColumns,documentColumnWidths,exportDocumentMarkdown}=await import('../runtime/document.mjs');
  const model=sample(),source={id:'section',type:'source',path:'需求.md',section:'功能',important:['保留']};
  const page={id:'page',type:'prototype',node:'detail',frameScale:.65};
  const doc=model.document={version:1,blocks:[source,page]};
  const bundle={documentSources:{[documentSourceKey(source)]:'## 功能\n保留'}};
  const original=exportDocumentMarkdown(model,bundle);
  assert(pairDocumentPrototype(model,'page','section'));
  const group=doc.blocks[0];
  assert.deepEqual(documentColumnWidths([50,50],0,70),[85,15]);
  assert.deepEqual(documentColumnWidths([25,25,25,25],1,-5),[25,20,30,25]);
  assert(stackDocumentColumns(model,group.id));
  assert.deepEqual(doc.blocks,[source,page]);
  assert(pairDocumentPrototype(model,'page','section'));
  assert(placeDocumentPrototype(model,'page',{container:doc.blocks[0].columns[0].id,source:source.id,after:'功能'}));
  assert.deepEqual(doc.blocks,[source,page]);assert.deepEqual(page.placement,{source:source.id,after:'功能'});
  assert.equal(exportDocumentMarkdown(model,bundle),original);
  assert.deepEqual(validate(model),[]);
  assert(!placeDocumentPrototype(model,'page',{container:'@document',source:'unknown',after:'功能'}));
  assert(placeDocumentPrototype(model,'page',{container:'@document',before:'section'}));
  assert.deepEqual(doc.blocks,[page,source]);assert.equal(page.placement,undefined);
  assert.equal(page.frameScale,.65);assert.deepEqual(source.important,['保留']);
  page.placement={source:'section',after:'功能',width:-5};assert.match(validate(model).join(),/段落位置/);
});

test('段落插图与默认折叠跟随工作台标题改名，离线编译只保留阅读功能',async t=>{
  const {root,model}=await project(t),source={id:'s',type:'source',path:'需求.md',section:'说明',folded:['例外']};
  const page={id:'p',type:'prototype',node:'detail',placement:{source:'s',after:'例外'}};
  model.document={version:1,blocks:[source,page]};
  await fs.writeFile(path.join(root,'需求.md'),'## 说明\n正文\n### 例外\n必须检查');
  await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));
  const store=await createStore(root),bundle=await store.load(),key=documentSourceKey(source);
  const next=await store.saveDocumentSource({id:'s',key,version:bundle.documentSourceVersions[key],line:2,before:'例外',value:'其他限制'});
  const [rules,preview]=next.model.document.blocks;
  assert.deepEqual(rules.folded,['其他限制']);assert.equal(preview.placement.after,'其他限制');
  const html=await standalone(await store.load(),{view:'document'});
  assert(html.includes('doc-fold'));assert(!html.includes('function documentLayoutControls('));
  assert.equal(await fs.readFile(path.join(root,'需求.md'),'utf8'),'## 说明\n正文\n### 其他限制\n必须检查');
});

test('恢复删行保留原始格式，拒绝覆盖并发修改和重复恢复',async t=>{
  const text='# 需求\r\n## 功能\r\n- 原话\r\n下一行\r\n## 其他\r\n保持\r\n';
  const f=await editableProject(t,text),file=path.join(f.root,'需求.md');
  const deleted=await f.store.saveDocumentSource(f.change(1,'原话','',{removeLine:true}));
  const restore=()=>f.store.saveDocumentSource({id:f.block.id,key:f.key,version:deleted.documentSourceVersions[f.key],restoreToken:deleted.restoreToken});
  const remaining=await fs.readFile(file,'utf8');
  await fs.writeFile(file,remaining+'新内容');await assert.rejects(restore,{status:409});
  await fs.writeFile(file,remaining);await restore();assert.equal(await fs.readFile(file,'utf8'),text);
  await assert.rejects(restore,{status:409});
});

test('插图定位失效或重复时阻止写入与导出，保留原文和旧编排',async t=>{
  const {root,model}=await project(t),source={id:'s',type:'source',path:'需求.md',section:'说明'};
  const page={id:'p',type:'prototype',node:'detail',placement:{source:'s',after:'入口'}};
  model.document={version:1,blocks:[source,page]};
  const file=path.join(root,'需求.md'),raw='## 说明\n### 入口\n说明正文\n### 其他';
  await fs.writeFile(file,raw);
  await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));
  const store=await createStore(root),bundle=await store.load(),key=documentSourceKey(source);
  await assert.rejects(store.saveDocumentSource({id:'s',key,version:bundle.documentSourceVersions[key],line:1,before:'入口',value:'其他'}),/插图位置/);
  assert.equal(await fs.readFile(file,'utf8'),raw);
  page.placement.after='丢失';
  await assert.rejects(store.save(model,bundle.revision),/插图位置/);
  assert.equal((await store.readModel()).model.document.blocks[1].placement.after,'入口');
  await fs.writeFile(file,raw.replace('入口','新入口'));
  await assert.rejects(store.check(),/插图位置/);
  await assert.rejects(standalone(await store.load()),/插图位置/);
});
test('导出时文档标题优先，首段同名不重复，保留独立的原文标题',async()=>{
  const {exportDocumentMarkdown}=await import('../runtime/document.mjs');
  const source={id:'s',type:'source',path:'需求.md'},model={title:'项目',document:{blocks:[source]}};
  const bundle={documentSources:{[documentSourceKey(source)]:'# 项目\n原文'}};
  assert.equal(exportDocumentMarkdown(model,bundle),'# 项目\n原文\n');
  model.document.title='独立标题';
  assert.equal(exportDocumentMarkdown(model,bundle),'# 独立标题\n\n# 项目\n原文\n');
});

test('重点随正文校验，代码示例中的同名标题不干扰插图',async()=>{
  const {documentReferenceIssues}=await import('../runtime/document.mjs');
  const source={type:'source',id:'s',path:'需求.md',important:['旧重点']},page={id:'p',type:'prototype',placement:{source:'s',after:'详情'}};
  const model={document:{blocks:[source,page]}},texts={[documentSourceKey(source)]:'## 详情\n新重点\n~~~\n## 详情\n~~~'};
  assert.match(documentReferenceIssues(model,texts).join(),/旧重点/);
  source.important=['新重点'];assert.deepEqual(documentReferenceIssues(model,texts),[]);
});

test('删除全文中的主标题和普通小标题，仅移除标题行，保留子章节与正文',()=>{
  const text='# 项目\r\n## 1. 需求背景\r\n说明\r\n### 场景\r\n正文';
  const first=patchDocumentSource(text,{},{line:0,before:'项目',value:'',removeLine:true});
  assert.equal(first.removedLine,0);
  assert.equal(first.text,text.slice(6));
  const second=patchDocumentSource(first.text,{},{line:0,before:'1. 需求背景',value:'',removeLine:true});
  assert.equal(second.text,'说明\r\n### 场景\r\n正文');
});

test('段落拆分与合并保留 CRLF、章节和后续引用坐标',async t=>{
  const text='## 功能\r\n甲乙丙丁\r\n### 说明\r\n后文\r\n';
  const f=await editableProject(t,text);
  const split=await f.store.saveDocumentSource(f.change(1,'甲乙丙丁','甲乙',{structure:'split',right:'丙丁'}));
  assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text.replace('乙丙','乙\r\n丙'));
  assert.deepEqual(split.sourceLineShifts[f.key],{at:1,delta:1,offset:0});
  await f.store.saveDocumentSource(f.change(2,'丙丁','丙丁',{structure:'join',version:split.documentSourceVersions[f.key]}));
  assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text);
});

test('标题下新增正文，列表延续编号、缩进及空项退出，单元格换行保留表格',()=>{
  const split=(text,before,value,right='')=>patchDocumentSource(text,{},{line:0,before,value,right,structure:'split'}).text;
  assert.equal(split('## 背景','背景','背景'),'## 背景\n<br>');
  assert.equal(split('  3. 规则','规则','规','则'),'  3. 规\n  4. 则');
  assert.equal(split('- 范围','范围','范围'),'- 范围\n- <br>');
  assert.equal(patchDocumentSource('- <br>',{},{line:0,before:'<br>',value:'',structure:'exit'}).text,'<br>');
  const table=patchDocumentSource('| 甲乙 | 丙 |',{},{line:0,column:0,before:'甲乙',value:'甲<br>乙'}).text;
  assert.equal(table,'| 甲<br>乙 | 丙 |');
  assert.match(markdown(table),/甲<br data-doc-break>乙/);
  assert.doesNotMatch(markdown('甲<br onclick="bad()">乙'),/<br onclick/);
  assert.throws(()=>split('行','行','行','甲\n乙'),/新段落/);
  assert.throws(()=>patchDocumentSource('## 章节\n正文',{},{line:1,before:'正文',value:'正文',structure:'join'}),/相邻正文/);
});

test('父列表项回车时子项保留在父项下，新增同级项的行号位于子树末尾',()=>{
  const text='- 父项\n  - 子项\n    - 细节\n- 其他';
  const result=patchDocumentSource(text,{},{line:0,before:'父项',value:'父项',right:'新增',structure:'split'});
  assert.equal(result.text,'- 父项\n  - 子项\n    - 细节\n- 新增\n- 其他');
  assert.equal(result.insertAfter,2);
});

test('合并段落后跟随第二段的插图定位到合并结果',async t=>{
  const {documentAnchor}=await import('../runtime/document.mjs');
  const {root,model}=await project(t),source={id:'s',type:'source',path:'需求.md'};
  model.document={version:1,blocks:[source,{id:'p',type:'prototype',node:'detail',placement:{source:'s',after:documentAnchor('乙')}}]};
  await fs.writeFile(path.join(root,'需求.md'),'## 标题\n甲\n\n乙\n');
  await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify(model));
  const store=await createStore(root),bundle=await store.load(),key=documentSourceKey(source);
  const next=await store.saveDocumentSource({id:'s',key,version:bundle.documentSourceVersions[key],line:3,before:'乙',value:'乙',structure:'join'});
  assert.equal(next.model.document.blocks[1].placement.after,documentAnchor('甲乙'));
  assert.equal(await fs.readFile(path.join(root,'需求.md'),'utf8'),'## 标题\n甲乙\n');
});

test('正文误删、画布修改、整行删除依次撤销与重做，原始格式及其他章节保留',async t=>{
  const {History}=await import('../runtime/core.mjs');
  const text='## 功能\r\n2. **能力与状态**　语音转写\r\n下一行\r\n## 其他\r\n保持\r\n';
  const f=await editableProject(t,text),file=path.join(f.root,'需求.md'),history=new History();
  const first=await f.store.saveDocumentSource(f.change(1,'**能力与状态**　语音转写','****语音'));
  history.push({sourceStep:first.inverse});
  history.push(first.model);
  const moved=clone(first.model);moved.nodes[0].x+=10;
  const second=await f.store.saveDocumentSource(f.change(2,'下一行','',{version:first.inverse.version,removeLine:true}));
  history.push({sourceStep:second.inverse});
  const apply=async direction=>{
    const entry=(direction==='undo'?history.past:history.future).at(-1);
    const result=await f.store.saveDocumentSource(entry.sourceStep);
    history.completeSource(direction,entry,result.inverse);
    return fs.readFile(file,'utf8');
  };
  const saved=await fs.readFile(file,'utf8');
  await fs.writeFile(file,saved.replace('保持','外部修改'));
  assert.match(await apply('undo'),/下一行/);
  assert.deepEqual(history.undo(moved),first.model);
  assert.equal(await apply('undo'),text.replace('保持','外部修改'));
  await apply('redo');
  assert.deepEqual(history.redo(first.model),moved);
  assert.equal(await apply('redo'),saved.replace('保持','外部修改'));
  await assert.rejects(f.store.saveDocumentSource(second.inverse),{status:409});
  await fs.writeFile(file,saved.replace('语音','别处改动'));
  await assert.rejects(apply('undo'),{status:409});
  assert.equal(history.past.length,3);
});
test('拆段和标题改名可连续反向写回',async t=>{
  const text='## 功能\n前后\n## 其他\n其他';
  const f=await editableProject(t,text);
  const split=await f.store.saveDocumentSource(f.change(1,'前后','前',{structure:'split',right:'后'}));
  const rename=await f.store.saveDocumentSource(f.change(0,'功能','新标题',{version:split.inverse.version}));
  const restored=await f.store.saveDocumentSource(rename.inverse);
  assert.equal(restored.model.document.blocks[0].section,'功能');
  await f.store.saveDocumentSource(split.inverse);
  assert.equal(await fs.readFile(path.join(f.root,'需求.md'),'utf8'),text);
});
