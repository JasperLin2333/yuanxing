#!/usr/bin/env node
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';

const home=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const help=`元形 · 用自然语言完成原型设计与流程评审

node scripts/yuanxing.mjs init <目录> [--template blank|iteration] [--name 名称] [--workspace <工作区.json>] [--id 项目标识]
node scripts/yuanxing.mjs add --root <目录> --source <HTML或图片> [--title 名称] [--id 标识] [--module 标识] [--width 1280 --height 800]
node scripts/yuanxing.mjs connect --root <目录> --from <页面> --to <页面> --selector <CSS选择器> [--label 操作]
node scripts/yuanxing.mjs connect --root <目录> --from <页面> --to <页面> --rect x,y,w,h [--label 操作]
node scripts/yuanxing.mjs workspace add --workspace <工作区.json> --root <项目目录> [--id <项目标识>] [--name 名称]
node scripts/yuanxing.mjs workspace list --workspace <工作区.json>
node scripts/yuanxing.mjs serve --workspace <工作区.json> [--project 标识] [--open]
node scripts/yuanxing.mjs open [--root <项目目录> | --workspace <工作区.json>] [--project 标识] [--port 4318] [--reuse | --no-browser]
node scripts/yuanxing.mjs desktop [--root <项目目录> | --workspace <工作区.json>]
node scripts/yuanxing.mjs apply --root <目录> --base <修改前JSON> --model <修改后JSON> [--workspace <工作区.json>]
node scripts/yuanxing.mjs updates add --root <目录> --text <变更说明> [--date YYYY-MM-DD] [--section 章节或位置] [--before 原文] [--after 新文] [--node 页面标识] [--label 跳转名称] [--id 标识]
node scripts/yuanxing.mjs updates list --root <目录> [--json]
node scripts/yuanxing.mjs locate --root <目录> [--query 关键词或页面标识] [--module 模块标识] [--limit 6] [--json]
node scripts/yuanxing.mjs design-clean --input <设计导出.json> [--out <清洗结果.json>] [--tokens] [--styles]
node scripts/yuanxing.mjs check --root <目录>
node scripts/yuanxing.mjs check --root <目录> --connections [--module 模块标识] [--json]
node scripts/yuanxing.mjs serve --root <目录> [--port 4318] [--open]
node scripts/yuanxing.mjs export --root <目录> --view review|prototype|document [--module 标识] [--flow 标识] [--out 文件.html] [--replace] [--lossless | --lightweight | --legacy-data]

--rect 使用 0～1 的相对坐标。普通返回等页面内导航加 --navigation。仅画布关系用 --diagram --label 操作或条件。
check --connections 只读核对画布连线与待确认的业务关系，不构建资源。
HTML 支持本地 CSS、图片和普通 JavaScript；外部服务与工程模块需先适配。
serve / open / desktop / export / check 可加 --extension <扩展目录>、--builder <项目内Python脚本>、--validator <项目内校验脚本>。
设计迭代用 open --reuse：仅新启动服务时开页，已有工作台只复用；手动重新打开用 open，不带 --reuse。
`;

function options(args){
  const result={_:[]};
  for(let i=0;i<args.length;i++){
    const value=args[i];if(!value.startsWith('--')){result._.push(value);continue;}
    const key=value.slice(2);if(['open','replace','diagram','navigation','connections','json','reuse','no-browser','legacy-data','lightweight','lossless','tokens','styles'].includes(key))result[key]=true;
    else{if(!args[i+1]||args[i+1].startsWith('--'))throw new Error(`缺少 --${key} 的值`);result[key]=args[++i];}
  }return result;
}
function required(flags,key){if(!flags[key])throw new Error(`请指定 --${key}`);return flags[key];}
function identifier(value){if(!/^[a-zA-Z][\w-]*$/.test(value))throw new Error('标识只能包含字母、数字、下划线或连字符，并以字母开头');return value;}
async function exists(target){try{await fs.lstat(target);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
function sameOrInside(root,target){return target===root||target.startsWith(root+path.sep);}
// 输出目录可能尚不存在；从最近的现有父目录解析符号链接后再判断边界。
async function resolveOutputPath(target){
  let parent=path.dirname(target),suffix=[path.basename(target)];
  for(;;){
    try{return path.join(await fs.realpath(parent),...suffix);}
    catch(error){const next=path.dirname(parent);if(error.code!=='ENOENT'||next===parent)throw error;suffix.unshift(path.basename(parent));parent=next;}
  }
}
function today(){const date=new Date();return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
function calendarDate(value){
  const valid=/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  if(!valid)throw new Error('日期应为有效的 YYYY-MM-DD');return value;
}

export function formatExportSummary(out,bytes,{lossless=false,legacy=false}={}){
  const modeLabel=legacy?'兼容旧版':lossless?'原画质':'轻量';
  const lines=[`已生成 ${out}（${modeLabel}，${(bytes/1_000_000).toFixed(2)} MB，${bytes} 字节）`];
  if(bytes>=50_000_000){
    lines.push('[注意] 文件已达或超过 50,000,000 字节，将超出 WorkBuddy 50 MB 预览上限；请排查重复图片/大体积资源，或改用默认轻量导出后重核字节数。');
  }else if(bytes>=45_000_000){
    lines.push('[注意] 文件接近 50 MB 预览上限，提交 WorkBuddy 预览前请留意余量或压缩大图资源。');
  }
  return lines.join('\n');
}

function bindingKey(edge){
  const context=value=>Object.entries(value||{}).sort(([a],[b])=>a.localeCompare(b));
  return JSON.stringify([edge.from,edge.to,edge.selector,edge.rect,context(edge.when),context(edge.setContext)]);
}

export async function checkConnections(model,moduleId){
  const {moduleNodes,overviewEdges,connectionKey,routeConnections,canvasNodeWidth,canvasNodeHeight,isBranch}=await import('../runtime/core.mjs');
  const {routingSegments,routingConflict}=await import('../runtime/routing.mjs');
  const modules=model.modules.filter(m=>!moduleId||m.id===moduleId);
  if(!modules.length)throw new Error('模块不存在');
  const edges=overviewEdges(model),owners=new Map(model.edges.map(e=>[e.id,e]));
  return modules.map(m=>{
    const nodes=moduleNodes(model,m.id),byId=new Map(nodes.map(n=>[n.id,n])),groups=new Map(),issues=[];
    for(const e of edges){
      const a=byId.get(e.from),b=byId.get(e.to);if(!a||!b||a.reference&&b.reference)continue;
      const key=connectionKey(e);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(e);
    }
    const lines=routeConnections(nodes,[...groups.values()].map(g=>g[0]),{scope:'check:'+m.id});
    const segments=[],report=(reason,...ids)=>issues.push({reason,edges:ids});
    let crossings=0,overlaps=0;
    for(const line of lines){
      const group=groups.get(connectionKey(line.edge)),bindings=new Map();
      if(group.length>1&&group.some(e=>e.diagram))report('同一节点对有额外示意线，核对是否重复',...group.map(e=>e.id));
      for(const e of group){
        const owner=owners.get(e.id);
        if(e.diagram&&(e.selector||e.rect))report('示意线上的控件绑定不会执行',e.id);
        if(!e.selector&&!e.rect&&!isBranch(line.from)&&!isBranch(line.to)&&
          ![e.condition,e.label,e.summary,e.description,model.rules?.[e.rule]].some(v=>v&&String(v).trim()&&!/^(继续|下一步)$/.test(String(v).trim())))report('缺少操作、条件或关系说明，请核对依据',e.id);
        if(/^(返回|取消|关闭|上一步|返回上一页)$/.test(String(e.label||'').trim()))report('确认是否为普通导航',e.id);
        if(e.selector||e.rect){
          const key=bindingKey(owner);
          if(bindings.has(key))report('同一触发条件重复绑定',bindings.get(key),e.id);
          bindings.set(key,e.id);
        }
      }
      const {edge,route}=line,id=edge.id;
      if(edge.lineType==='curve'||edge.lineType==='straight'&&line.start[0]!==line.end[0]&&line.start[1]!==line.end[1]){
        report('非正交线，核对是否刻意保留，未计入折线冲突',id);continue;
      }
      if(route.repaired)report('保存的折点已失效，当前显示自动路径',id);
      const parts=routingSegments(route.points);
      if(parts.some(p=>nodes.some(n=>{
        if(isBranch(n))return false;
        const lo=p.axis?n.y:n.x,k=p.axis?n.x:n.y;
        return p.hi>lo&&p.lo<lo+(p.axis?canvasNodeHeight(n):canvasNodeWidth(n))&&p.k>k&&p.k<k+(p.axis?canvasNodeWidth(n):canvasNodeHeight(n));
      })))report('折线穿过卡片',id);
      for(const p of parts)for(const q of segments){
        const conflict=routingConflict(p,q);
        if(conflict<0){crossings++;report('交叉',q.id,id);}
        else if(conflict>0){
          overlaps++;
          if(conflict>=60)report('共线较长，核对是否为共用分支',q.id,id);
        }
      }
      for(const p of parts)segments.push({...p,id});
    }
    return {module:m.id,title:m.title,visible:lines.length,crossings,overlaps,issues};
  });
}

export async function run(args,{sessionToken}={}){
  const [command,...rest]=args;
  if(!command||['help','--help','-h'].includes(command)){console.log(help);return;}
  const flags=options(rest);
  if(command==='open'||command==='desktop'){
    const {configureLauncher,openWorkbench}=await import('../runtime/launcher.mjs');
    const target=await configureLauncher(flags);
    if(command==='desktop'){
      const {installDesktop}=await import('../runtime/desktop.mjs');
      const result=await installDesktop();console.log('已创建桌面入口：'+result.desktop);if(result.backup)console.log('原入口已备份：'+result.backup);console.log('启动链接：'+result.protocol);return result;
    }
    const result=await openWorkbench(target,{browser:flags['no-browser']?false:flags.reuse?'once':true,project:flags.project});
    console.log(`${result.reused?'已复用':'已启动'}元形工作台：${result.url}`);console.log('可直接拖动页面、编辑说明、粘贴图片，也可以继续让 AI 修改。');return result;
  }
  if(command==='locate'){
    const {locateProject,formatLocateResult}=await import('../runtime/locate.mjs');
    const result=await locateProject(path.resolve(required(flags,'root')),{query:flags.query,module:flags.module,limit:flags.limit===undefined?6:Number(flags.limit)});
    console.log(flags.json?JSON.stringify(result,null,2):formatLocateResult(result));return result;
  }
  if(command==='design-clean'){
    const {cleanDesignFile,formatCleanSummary}=await import('../runtime/design-clean.mjs');
    const input=flags.input||flags._[0];if(!input)throw new Error('请指定 --input <设计导出.json>');
    const {cleaned,text,outPath}=await cleanDesignFile(input,{outPath:flags.out,includeTokens:!!flags.tokens,includeStyles:!!flags.styles});
    console.log(outPath?formatCleanSummary(cleaned,outPath):text.trimEnd());return cleaned;
  }
  if(command==='serve'&&!process.env.YUANXING_WATCH_CHILD){
    const port=Number(flags.port||4318);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('端口应为 1～65535');
    const child=spawn(process.execPath,['--watch','--watch-preserve-output',fileURLToPath(import.meta.url),...args.filter(arg=>arg!=='--open')],{env:{...process.env,YUANXING_WATCH_CHILD:'1',YUANXING_SESSION_TOKEN:sessionToken||randomBytes(24).toString('hex')},stdio:['inherit','pipe','inherit']});
    let opened=false,output='';child.stdout.on('data',data=>{process.stdout.write(data);output=(output+data).slice(-4096);const url=output.match(/元形(?:工作区|工作台)：(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if(flags.open&&!opened&&url){opened=true;const command=process.platform==='darwin'?'open':process.platform==='win32'?'cmd':'xdg-open';execFile(command,process.platform==='win32'?['/c','start','',url]:[url],error=>{if(error)console.log('请在浏览器打开 '+url);});}});
    const stop=()=>child.kill('SIGTERM');process.once('SIGINT',stop);process.once('SIGTERM',stop);
    child.once('exit',code=>{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.exitCode=code||0;});child.once('error',error=>{console.error(error.message);process.exitCode=1;});return child;
  }
  if(command==='init'){
    const root=path.resolve(flags._[0]||required(flags,'root')),template=flags.template||'blank';
    if(await exists(root))throw new Error('目标目录已存在，请选择新目录');
    if(!['blank','iteration'].includes(template))throw new Error('模板应为 blank 或 iteration');
    if(flags.workspace&&flags.id!==undefined)identifier(flags.id);
    const title=flags.name||path.basename(root)||'我的原型';
    if(template==='iteration'){
      const sample=path.join(home,'examples/product-iteration'),packedModule=path.join(home,'runtime/iteration-template.mjs');
      if(await exists(sample))await fs.cp(sample,root,{recursive:true,errorOnExist:true,force:false});
      else{
        const files=await exists(packedModule)?(await import(pathToFileURL(packedModule).href)).default:JSON.parse(await fs.readFile(path.join(home,'assets/iteration.json'),'utf8'));
        for(const [relative,data] of Object.entries(files)){
          const file=path.resolve(root,relative);if(!sameOrInside(root,file)||file===root)throw new Error('示例资源路径不正确');
          await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,Buffer.from(data,'base64'),{flag:'wx'});
        }
      }
    }
    else{
      await fs.mkdir(path.join(root,'artifact/pages'),{recursive:true});await fs.mkdir(path.join(root,'artifact/assets'));
      await fs.writeFile(path.join(root,'需求.md'),`# ${title}\n\n## 1. 背景与目标\n\n待补充需求背景、核心痛点与本期目标。\n\n## 2. 功能清单\n\n| 模块 | 功能点 | 说明 |\n| --- | --- | --- |\n| 主要流程 | 待补充 | 待补充 |\n\n## 3. 功能详情\n\n### 3.1 主要流程\n\n待补充交互流程与业务规则。\n`,{flag:'wx'});
      await fs.writeFile(path.join(root,'artifact/workbench.json'),JSON.stringify({version:1,nodeStateVersion:1,title,showPrototype:false,entryModule:'main',modules:[{id:'main',title:'主要流程'}],nodes:[],edges:[],annotations:[],document:{version:1,blocks:[{id:'prd-main',type:'source',path:'需求.md'}]}},null,2)+'\n',{flag:'wx'});
    }
    if(template==='iteration'){const {migrateNodeState}=await import('../runtime/node-state.mjs');const file=path.join(root,'artifact/workbench.json'),model=migrateNodeState(JSON.parse(await fs.readFile(file,'utf8')));model.showPrototype=false;if(flags.name)model.title=flags.name;await fs.writeFile(file,JSON.stringify(model,null,2)+'\n');}
    if(flags.workspace){
      const {registerProject}=await import('../runtime/workspace.mjs');
      const workspace=path.resolve(flags.workspace);
      try{
        const item=await registerProject(workspace,{id:flags.id,title:flags.name,root});
        console.log(`已创建 ${root} 并登记到工作区：${item.title}（${item.id}）`);return;
      }catch(error){
        throw new Error(`项目已创建：${root}\n工作区 ${workspace} 登记失败：${error.message}\n处理登记问题后，用 workspace add 登记已创建的项目。`,{cause:error});
      }
    }
    console.log(`已创建 ${root}`);return;
  }
  if(command==='workspace'){
    const {readWorkspace,registerProject}=await import('../runtime/workspace.mjs');
    const file=path.resolve(required(flags,'workspace'));
    if(flags._[0]==='list'){console.log(JSON.stringify(await readWorkspace(file),null,2));return;}
    if(flags._[0]!=='add')throw new Error('工作区操作应为 add 或 list');
    const item=await registerProject(file,{id:flags.id,title:flags.name,root:required(flags,'root'),builder:flags.builder,validator:flags.validator,extension:flags.extension});console.log(`已登记 ${item.title}（${item.id}）`);return;
  }
  if(command==='serve'&&flags.workspace){
    const {serveWorkspace}=await import('../runtime/workspace.mjs');
    const port=Number(flags.port||4318);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('端口应为 1～65535');
    return serveWorkspace(path.resolve(flags.workspace),{port,open:!!flags.open,project:flags.project,sessionToken});
  }
  const root=path.resolve(required(flags,'root'));
  const {createStore,standalone,serve,safePath}=await import('../runtime/server.mjs');
  const {validate,exportIssues,overviewEdges,connectionKey}=await import('../runtime/core.mjs');
  const store=await createStore(root,{builder:flags.builder,validator:flags.validator,extension:flags.extension});
  if(command==='serve'){
    const port=Number(flags.port||4318);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('端口应为 1～65535');
    await serve(root,{port,open:!!flags.open,builder:flags.builder,validator:flags.validator,extension:flags.extension,sessionToken});return;
  }
  if(command==='check'&&flags.connections){
    const {model}=await store.readModel(),errors=validate(model);if(errors.length)throw new Error(errors.join('；'));
    const results=await checkConnections(model,flags.module);
    if(flags.json)console.log(JSON.stringify(results,null,2));
    else for(const r of results){
      console.log(r.title+' ['+r.module+'] '+r.visible+' 条可见连线，'+r.crossings+' 处交叉，'+r.overlaps+' 对线段部分重合（含共用分支）');
      for(const issue of r.issues)console.log('  '+issue.reason+' · '+issue.edges.join(' / '));
    }
    return results;
  }
  if(command==='check'){
    await store.check();const bundle=await store.load(),errors=exportIssues(bundle.model);if(errors.length)throw new Error(errors.join('；'));
    console.log(`结构与资源检查通过：${bundle.model.nodes.length} 个页面，${bundle.model.edges.length} 条关系`);return;
  }
  if(command==='export'){
    const {flowEntries}=await import('../runtime/player.mjs');
    await store.check();const view=flags.view||'review';if(!['review','prototype','document'].includes(view))throw new Error('视图应为 review、prototype 或 document');
    const bundle=await store.load();
    if(flags.module&&!bundle.model.modules.some(m=>m.id===flags.module))throw new Error('模块不存在');
    if(flags.flow&&!flowEntries(bundle.model).some(flow=>flow.id===flags.flow))throw new Error('体验流程不存在');
    if([flags.lossless,flags.lightweight,flags['legacy-data']].filter(Boolean).length>1)throw new Error('请一次选择一种导出格式');
    const basename=view==='review'?'workbench':view;
    const out=await resolveOutputPath(path.resolve(flags.out||path.join(root,'dist',basename+(flags['legacy-data']?'-legacy':flags.lossless?'-lossless':flags.lightweight?'-lightweight':'')+'.html')));
    if(sameOrInside(store.artifact,out)||!out.toLowerCase().endsWith('.html'))throw new Error('导出应为 artifact 目录以外的 HTML 文件');
    if(await exists(out)){const stat=await fs.lstat(out);if(stat.isSymbolicLink()||!stat.isFile()||!flags.replace)throw new Error('输出已存在；确认是生成文件后使用 --replace');}
    const html=await standalone(bundle,{module:flags.module,entryModule:flags.module,view,flow:flags.flow,legacy:!!flags['legacy-data'],lightweight:!flags.lossless,extension:store.extension});
    await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,html,{flag:flags.replace?'w':'wx'});
    console.log(formatExportSummary(out,Buffer.byteLength(html),{lossless:!!flags.lossless,legacy:!!flags['legacy-data']}));
    return;
  }
  if(command==='apply'){
    const baseRaw=await fs.readFile(path.resolve(required(flags,'base')),'utf8'),base=JSON.parse(baseRaw),next=JSON.parse(await fs.readFile(path.resolve(required(flags,'model')),'utf8'));
    let syncTitle;
    if(next.title!==base.title){
      const {workspaceTitleSync}=await import('../runtime/workspace.mjs');
      syncTitle=await workspaceTitleSync(flags.workspace,root);
      if(!syncTitle)console.warn('独立项目改名未同步登记名。已登记项目请使用 --workspace 指定工作区。');
    }
    try{const saved=await store.save(next,createHash('sha256').update(baseRaw).digest('hex'),base,syncTitle,{checkImportant:true});console.log('已合并保存 '+saved.revision);}
    catch(error){if(error.details)console.error(JSON.stringify({base,local:next,...error.details},null,2));throw error;}return;
  }
  const {model,revision}=await store.readModel(),base=JSON.parse(JSON.stringify(model));
  if(command==='updates'){
    const action=flags._[0];
    if(action==='list'){
      const updates=[...(model.updates||[])].sort((a,b)=>b.date.localeCompare(a.date));
      if(flags.json)console.log(JSON.stringify(updates,null,2));
      else console.log(updates.length?updates.map(item=>`${item.date}  ${item.text}${item.node?`  → ${item.label||model.nodes.find(n=>n.id===item.node)?.title||item.node}`:''}  (${item.id})`).join('\n'):'暂无更新说明');
      return updates;
    }
    if(action!=='add')throw new Error('更新说明操作应为 add 或 list');
    const text=required(flags,'text').trim(),date=calendarDate(flags.date||today());if(!text)throw new Error('更新说明不能为空');
    const id=identifier(flags.id||`update-${date}-${randomBytes(3).toString('hex')}`);
    if((model.updates||[]).some(item=>item.id===id))throw new Error('更新说明标识已存在');
    if(flags.node&&!model.nodes.some(n=>n.id===flags.node))throw new Error('关联页面不存在：'+flags.node);
    if(flags.section!==undefined&&!flags.before?.trim()&&!flags.after?.trim())throw new Error('--section 需搭配有内容的 --before 或 --after');
    // 最新记录放在最前；并行新增由共同基线逐项合并。
    const change=(flags.before!==undefined||flags.after!==undefined)?[{...(flags.section?{title:flags.section}:{}),...(flags.before!==undefined?{before:flags.before}:{}),...(flags.after!==undefined?{after:flags.after}:{})}]:null;
    model.updates=[{id,date,text,...(flags.node?{node:flags.node}:{}),...(flags.label?{label:flags.label}:{}),...(change?{changes:change}:{})},...(model.updates||[])];
    const errors=validate(model);if(errors.length)throw new Error(errors.join('；'));
    await store.save(model,revision,base);console.log(`已添加更新说明 ${id}`);return model.updates[0];
  }
  if(command==='add'){
    const source=await fs.realpath(path.resolve(required(flags,'source'))),extension=path.extname(source).toLowerCase();
    const kind=['.html','.htm'].includes(extension)?'html':['.png','.jpg','.jpeg','.webp'].includes(extension)?'image':null;
    if(!kind)throw new Error('请选择 HTML、PNG、JPEG 或 WebP 文件');
    const id=identifier(flags.id||'page-'+randomUUID()),moduleId=flags.module||model.modules[0]?.id;
    if(model.nodes.some(n=>n.id===id))throw new Error('页面标识已存在');
    if(!model.modules.some(m=>m.id===moduleId))throw new Error('模块不存在');
    let content=await fs.readFile(source),width=Number(flags.width||1280),height=Number(flags.height||800);
    if(kind==='html'){const {inlineHTML}=await import('../runtime/resources.mjs');content=await inlineHTML(content.toString('utf8'),source,path.dirname(source));}
    else if(extension==='.png'&&content.length>=24&&!flags.width&&!flags.height){width=content.readUInt32BE(16);height=content.readUInt32BE(20);}
    else if(!flags.width||!flags.height)throw new Error('JPEG / WebP 图片请指定 --width 和 --height');
    const relative=`${kind==='html'?'pages':'assets'}/${id}${kind==='html'?'.html':extension}`,target=path.join(store.artifact,relative),siblings=model.nodes.filter(n=>n.module===moduleId);
    model.nodes.push({id,module:moduleId,title:flags.title||path.basename(source,path.extname(source)),kind,path:relative,width,height,x:siblings.length?Math.max(...siblings.map(n=>n.x+440)):60,y:60,description:''});
    const module=model.modules.find(m=>m.id===moduleId);module.entry??=id;
    const errors=validate(model);if(errors.length)throw new Error(errors.join('；'));
    await fs.mkdir(path.dirname(target),{recursive:true});await safePath(store.artifact,relative,true);await fs.writeFile(target,content,{flag:'wx'});
    try{await store.save(model,revision,base);}catch(error){await fs.unlink(target);throw error;}
    console.log(`已添加 ${id}`);return;
  }
  if(command==='connect'){
    const from=required(flags,'from'),to=required(flags,'to');if(!flags.selector&&!flags.rect&&!flags.diagram)throw new Error('可操作跳转需指定 --selector 或 --rect；画布关系使用 --diagram');
    if(flags.diagram&&(flags.navigation||flags.selector||flags.rect))throw new Error('示意线不能同时指定导航或控件绑定');
    const edge={id:identifier(flags.id||'edge-'+randomUUID()),from,to,label:flags.label||'继续',...(flags.navigation?{navigation:true}:{}),...(flags.diagram?{diagram:true}:{}),...(flags.selector?{selector:flags.selector}:{}),...(flags.rect?{rect:flags.rect.split(',').map(Number)}:{}),...(flags.when?{when:JSON.parse(flags.when)}:{}),...(flags.set?{setContext:JSON.parse(flags.set)}:{})};
    if(flags.rect){const source=model.nodes.find(n=>n.id===from);if(source?.kind==='image')edge.imagePath=source.path;}
    if(flags.diagram){
      const visible=overviewEdges({...model,edges:[edge]})[0];
      if(from===to)throw new Error('画布连线需要两个不同节点');
      if(visible&&overviewEdges(model).some(e=>connectionKey(e)===connectionKey(visible)))throw new Error('这两个节点已有连线。返回操作请绑定实际控件。');
      if(!String(flags.label||'').trim()||/^(继续|下一步)$/.test(flags.label.trim()))throw new Error('请用 --label 说明示意线对应的操作或条件');
    }else if(model.edges.some(e=>!e.diagram&&bindingKey(e)===bindingKey(edge)))throw new Error('相同操作和条件已绑定到该页面');
    model.edges.push(edge);const errors=validate(model);if(errors.length)throw new Error(errors.join('；'));await store.save(model,revision,base);console.log(`已连接 ${from} → ${to}`);return;
  }
  throw new Error(`未知命令：${command}`);
}
if(process.argv[1]&&await fs.realpath(process.argv[1]).catch(()=>'')===fileURLToPath(import.meta.url))run(process.argv.slice(2),{sessionToken:process.env.YUANXING_SESSION_TOKEN}).catch(error=>{console.error(error.message);process.exitCode=1;});
