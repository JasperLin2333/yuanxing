import {promises as fs, watch as fsWatch} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {optimizeShareImages} from './share-images.mjs';
import {inlineHTML,readDataURL} from './resources.mjs';
import {packEditorProject} from './editor-transfer.mjs';
import {gzip} from 'node:zlib';
import {promisify} from 'node:util';
import {exportArtifactTag,createCompatibilityBundle} from './compatibility.mjs';
import {compactExportBoot,restoreExportBoot,packExportArtifactAsync} from './export-data.mjs';
import {offlineRouting,offlineDocument,offlineCore,offlineLibrary,offlineApp,offlineStyles,offlineIndex,offlinePlayer,minifyCSS,minifyJS} from './offline-compile.mjs';
import {launchIdentity} from './launcher.mjs';
import {safePath} from './paths.mjs';
export {safePath} from './paths.mjs';
import {documentReferenceIssues,documentSourceBlocks,documentSourceKey,documentSourceRange,extractDocumentSource,patchDocumentSource,updateDocumentAnchors,walkDocument} from './document.mjs';
import {clone,migrateNodeState,isDeletedNode,validate,exportSubset,expandHTML,importManifest,exportIssues,descriptionImagePaths,removeNodes,mergeProject} from './core.mjs';
const exec=promisify(execFile),tool=path.dirname(fileURLToPath(import.meta.url));
const sha=value=>createHash('sha256').update(value).digest('hex');
const gzipAsync=promisify(gzip);
const inside=(root,target)=>target===root||target.startsWith(root+path.sep);
const statSig=stat=>`${stat.mode}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
async function fileStatSig(target){
  try{
    const stat=await fs.lstat(target,{bigint:true});
    return stat.isSymbolicLink()?statSig(stat)+':'+await fs.readlink(target)+':'+statSig(await fs.stat(target,{bigint:true})):statSig(stat);
  }catch(error){if(error.code==='ENOENT')return 'missing';throw error;}
}
async function mapLimit(items,limit,fn){
  const results=new Array(items.length);
  let next=0;
  const worker=async()=>{while(next<items.length){const i=next++;results[i]=await fn(items[i],i);}};
  await Promise.all(Array.from({length:Math.min(limit,items.length)},worker));
  return results;
}
// 版本探测只读文件元数据，不重复读取和编码页面、图片。ctime 同时覆盖保留 mtime 的替换。
async function fingerprint(target,collected=null){
  try{
    const stat=await fs.lstat(target,{bigint:true});
    if(stat.isDirectory()){
      const names=(await fs.readdir(target)).filter(name=>!['__pycache__','.workbench-snapshots','workbench.json','workbench.json.lock','workbench.json.lock.recover'].includes(name)&&!name.endsWith('.tmp')).sort();
      const digest=sha(JSON.stringify(await Promise.all(names.map(async name=>[name,await fingerprint(path.join(target,name),collected)]))));
      collected?.set(target,digest);
      return digest;
    }
    const digest=sha([stat.mode,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.isSymbolicLink()?await fs.readlink(target):''].join(':'));
    collected?.set(target,digest);
    return digest;
  }catch(error){if(error.code==='ENOENT'){collected?.set(target,'missing');return 'missing';}throw error;}
}
// 只有项目显式声明的完整校验输入才可复用；符号链接可能指向未监视的内容，遇到时退回逐次校验。
async function validationFingerprint(target){
  try{
    const stat=await fs.lstat(target,{bigint:true});
    if(stat.isSymbolicLink()){const error=new Error('校验输入含符号链接');error.code='VALIDATION_SYMLINK';throw error;}
    if(stat.isDirectory()){const names=(await fs.readdir(target)).sort();return sha(JSON.stringify(await Promise.all(names.map(async name=>[name,await validationFingerprint(path.join(target,name))]))));}
    return sha([stat.mode,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'));
  }catch(error){if(error.code==='ENOENT')return 'missing';throw error;}
}
// 扩展必须由启动参数明确指定；只提供清单内的脚本，不暴露项目目录。
export async function loadProjectExtension(directory){
  if(!directory)return null;
  const root=await fs.realpath(path.resolve(directory)),config=JSON.parse(await fs.readFile(await safePath(root,'extension.json'),'utf8'));
  if(!Array.isArray(config.files)||!config.files.length||new Set(config.files).size!==config.files.length||!config.files.includes(config.entry)||config.files.some(file=>typeof file!=='string'||!/^\w[\w/-]*\.mjs$/.test(file)||file.includes('..')))throw new Error('项目扩展清单不正确');
  const cache=config.validationCache;
  if(cache!==undefined&&(!cache||typeof cache!=='object'||Array.isArray(cache)||typeof cache.validator!=='string'||!cache.validator||path.isAbsolute(cache.validator)||!Array.isArray(cache.inputs)||!cache.inputs.length||cache.inputs.some(input=>typeof input!=='string'||!input||path.isAbsolute(input)||input.split(/[\\/]/).includes('..'))||cache.validator.split(/[\\/]/).includes('..')))throw new Error('项目校验缓存配置不正确');
  const previous=new Set();
  for(const file of config.files){
    const source=await fs.readFile(await safePath(root,file),'utf8');
    for(const match of source.matchAll(/^import\s+[^\n]*?from\s*['"]([^'"]+)['"]/gm)){
      const dependency=path.posix.normalize(path.posix.join(path.posix.dirname(file),match[1]));
      if(!match[1].startsWith('./')||!previous.has(dependency))throw new Error('扩展依赖必须在清单中按引用顺序列出');
    }
    if(/^import\s*['"]|\bimport\s*\(/m.test(source))throw new Error('项目扩展不支持动态或外部导入');
    previous.add(file);
  }
  if(config.files.at(-1)!==config.entry)throw new Error('扩展入口必须位于清单末尾');
  return {root,entry:config.entry,files:config.files,declarative:config.declarative===true,...(cache?{validationCache:cache}:{})};
}
async function extensionSource(extension,file,basePath=""){
  const source=await fs.readFile(await safePath(extension.root,file),'utf8');
  return source.replace(/\bfrom\s*(['"])(\.\/[^'"]+)\1/g,(match,quote,relative)=>`from ${quote}${basePath}/project-extension/${path.posix.normalize(path.posix.join(path.posix.dirname(file),relative))}${quote}`);
}
function freeze(text){return text.replace(/<script\b[\s\S]*?<\/script\s*>/gi,'').replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'').replace(/contenteditable="true"/g,'contenteditable="false"');}
function assertDeclarativeOffline(text,label){
  if(/<(?:script|iframe|object|embed)\b/i.test(text)||/@import\b/i.test(text)||/\s(?:src|href)\s*=\s*["'](?!data:|#)(?:https?:|\/\/|file:)/i.test(text)||/url\(\s*["']?(?!data:|#)(?:https?:|\/\/|file:|\.\.?\/)/i.test(text))throw new Error(`${label} 含未内嵌的资源或可执行内容`);
  const urls=[...text.matchAll(/\s(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(m=>m[1]);
  if(urls.some(u=>!u.startsWith('#')&&!u.startsWith('data:')))throw new Error(`${label} 含未内嵌的资源`);
}
function assertOffline(text,label,declarative=false){
  if(declarative)return assertDeclarativeOffline(text,label);
  if(declarative&&/<script\b/i.test(text))throw new Error(`${label} 含可执行内容`);
  if(/<(?:iframe|object|embed)\b/i.test(text)||/@import\b/i.test(text)||/<script\b[^>]*\bsrc\s*=/i.test(text)||/\s(?:src|href)\s*=\s*["'](?:https?:|\/\/|file:)/i.test(text))throw new Error(`${label} 含未内嵌的资源`);
}
function assertClipboardHTML(text,label){
  assertOffline(text,label);const markup=text.replace(/<script\b[\s\S]*?<\/script\s*>/gi,'');
  const tags=[...markup.matchAll(/<[^>]*>/g)].map(match=>match[0]),styles=[...markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map(match=>match[1]);
  for(const tag of tags){for(const match of tag.matchAll(/\b(src|poster|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi))if(match[1].toLowerCase()==='srcset'||!/^(?:data:|#)/i.test(match[2]??match[3]??match[4]))throw new Error(`${label} 含未内嵌的资源`);for(const match of tag.matchAll(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/gi))styles.push(match[2]);}
  for(const style of styles)for(const match of style.matchAll(/url\(\s*(["']?)([^)'"\s]+)\1\s*\)/gi))if(!/^(?:data:|#)/i.test(match[2]))throw new Error(`${label} 含未内嵌的资源`);
}
export async function createStore(root,{builder,validator,extension}={}){
  const projectExtension=await loadProjectExtension(extension);
  root=await fs.realpath(root);const artifact=await fs.realpath(path.join(root,'artifact')),modelFile=path.join(artifact,'workbench.json');if(!inside(root,artifact))throw new Error('artifact 目录越界');let building,buildSig,queue=Promise.resolve(),validationSig,validationFlight;
  const projectKey=sha(root);
  let modelCache=null,bundleCache=null;
  const assetCache=new Map(),pageCache=new Map(),mdCache=new Map();
  async function readModelCached(){
    try{
      const target=await safePath(artifact,'workbench.json');
      const sig=await fileStatSig(target);
      if(modelCache&&modelCache.target===target&&modelCache.sig===sig)return modelCache.value;
      const raw=await fs.readFile(target,'utf8');
      const value={model:migrateNodeState(JSON.parse(raw)),revision:sha(raw)};
      modelCache={target,sig,value};
      return value;
    }catch(error){
      if(error.code!=='ENOENT')throw error;
      modelCache=null;
      const manifest=JSON.parse(await fs.readFile(await safePath(artifact,'manifest.json'),'utf8'));
      const model=importManifest(manifest);
      for(const r of manifest.requirements||[])for(const s of r.states||[]){const html=await fs.readFile(await safePath(artifact,s.html),'utf8');for(const t of r.transitions||[])if(html.includes(`data-transition-id="${t.id}"`))model.edges.push({id:`${r.id}:${s.id}:${t.id}`,from:`${r.id}:${s.id}`,to:`${r.id}:${t.to}`,label:t.id,selector:`[data-transition-id="${t.id}"]`});}
      return {model,revision:'import'};
    }
  }
  async function readModel(){const cached=await readModelCached();return {model:clone(cached.model),revision:cached.revision};}
  async function readMarkdownCached(file){
    const sig=await fileStatSig(file);
    let entry=mdCache.get(file);
    if(!entry||entry.sig!==sig){
      const text=await fs.readFile(file,'utf8');
      entry={sig,text,sections:new Map()};
      mdCache.set(file,entry);
      if(mdCache.size>64)mdCache.delete(mdCache.keys().next().value);
    }
    return entry;
  }
  async function getMarkdownSection(block){
    const file=await safePath(root,block.path);
    const entry=await readMarkdownCached(file);
    const key=documentSourceKey(block);
    let section=entry.sections.get(key);
    if(!section){
      const text=extractDocumentSource(entry.text,block.section,block.omitHeading);
      const refs=[];
      for(const match of text.matchAll(/`[^`]*`|!\[[^\]\n]*\]\(([^)\n]+)\)/g))if(match[1])refs.push({full:match[0],raw:match[1],relative:path.posix.normalize(path.posix.join(path.posix.dirname(block.path),match[1]))});
      section={text,version:sha(text),refs};
      entry.sections.set(key,section);
    }
    return {file,section};
  }
  async function checkReferences(model,options){
    const sources={},files=new Map();
    for(const block of documentSourceBlocks(model)){
      const key=documentSourceKey(block);
      if(!files.has(block.path))files.set(block.path,await readMarkdownCached(await safePath(root,block.path)));
      const entry=files.get(block.path);
      sources[key]=entry.sections.get(key)?.text??extractDocumentSource(entry.text,block.section,block.omitHeading);
    }
    const issues=documentReferenceIssues(model,sources,options);
    if(issues.length)throw new Error(issues.join('；'));
  }
  const renderInputs=model=>model.nodes.filter(n=>n.kind!=='note').map(n=>({
    id:n.id,path:n.path,render:n.render,
    ...(builder&&Array.isArray(n.sources)?{title:n.title,initialContext:n.initialContext,copySourcePath:n.copySourcePath,deleted:n.deleted}:{}),
  }));
  // 同一份构建输入同时用于失效判断和轻量资源版本，包含同目录辅助脚本及参考图片。
  async function buildInputs(model,knownHashes=null){
    const dirs=[...(builder?[path.dirname(await safePath(root,builder))]:[]),...['components','modules','assets'].map(dir=>path.join(artifact,dir)),...(projectExtension?[projectExtension.root]:[])];
    if(builder&&model.nodes.some(n=>Array.isArray(n.sources)&&n.sources.some(s=>typeof s==='string'&&s.startsWith('artifact/pages/'))))dirs.push(path.join(artifact,'pages'));
    const hashes=await Promise.all(dirs.map(dir=>knownHashes?.has(dir)?knownHashes.get(dir):fingerprint(dir)));
    return sha(JSON.stringify([renderInputs(model),hashes]));
  }
  async function documentInputs(model,knownHashes=null){
    const files=new Set();
    for(const block of documentSourceBlocks(model)){
      const {file,section}=await getMarkdownSection(block);
      files.add(file);
      for(const ref of section.refs)files.add(await safePath(root,ref.relative));
    }
    return Promise.all([...files].map(file=>knownHashes?.has(file)?knownHashes.get(file):fingerprint(file)));
  }
  async function sourceVersion(model){
    const subhashes=new Map();
    const artifactHash=await fingerprint(artifact,subhashes);
    const [bHash,dHashes]=await Promise.all([buildInputs(model,subhashes),documentInputs(model,subhashes)]);
    return sha(JSON.stringify([artifactHash,bHash,dHashes]));
  }
  async function runtimeVersion(){return sha(JSON.stringify(await Promise.all([tool,...(projectExtension?[projectExtension.root]:[])].map(dir=>fingerprint(dir)))));}
  async function status(){const {model,revision}=await readModelCached();const [sv,rv]=await Promise.all([sourceVersion(model),runtimeVersion()]);return {revision,sourceVersion:sv,runtimeVersion:rv};}
  async function buildIfNeeded(model){
    if(!builder)return;const previous=building,job=(async()=>{
      if(previous)await previous;
      const script=await safePath(root,builder),sig=await buildInputs(model);if(sig===buildSig)return;
      await exec('python3',[script],{cwd:root,maxBuffer:2*1024*1024});buildSig=sig;
    })();building=job;try{await job;}finally{if(building===job)building=null;}
  }
  async function readAssetCached(file,mime){
    const sig=await fileStatSig(file);
    let entry=assetCache.get(file);
    if(!entry||entry.sig!==sig||entry.mime!==mime){
      const dataURL=await readDataURL(file,mime);
      entry={sig,mime,dataURL,hash:sha(dataURL)};
      assetCache.set(file,entry);
      if(assetCache.size>512)assetCache.delete(assetCache.keys().next().value);
    }
    return entry;
  }
  async function pageEntryValid(entry,file){
    if(!entry)return false;
    if(await fileStatSig(file)!==entry.sig)return false;
    if(entry.deps&&entry.deps.size){
      for(const [depFile,depSig] of entry.deps){if(await fileStatSig(depFile)!==depSig)return false;}
    }
    return true;
  }
  async function load(){
    const {model:cachedModel,revision}=await readModelCached(),errors=validate(cachedModel);
    if(errors.length)throw new Error(errors.join('；'));
    await buildIfNeeded(cachedModel);
    const [sv,rv]=await Promise.all([sourceVersion(cachedModel),runtimeVersion()]);
    const cacheKey=revision+':'+sv+':'+rv;
    if(bundleCache&&bundleCache.key===cacheKey){
      const b=bundleCache.bundle;
      return {model:clone(b.model),revision:b.revision,projectKey:b.projectKey,runtimeVersion:b.runtimeVersion,resources:{...b.resources},fragments:{...b.fragments},images:{...b.images},documentSources:{...b.documentSources},documentSourceVersions:{...b.documentSourceVersions},documentImagePaths:{...b.documentImagePaths},sourcesSignature:b.sourcesSignature,sourceVersion:b.sourceVersion};
    }
    const model=clone(cachedModel);
    const resources={},fragments={},images={},documentSources={},documentSourceVersions={},documentImagePaths={};
    const resourceHashes={},fragmentHashes={},imageHashes={},docSourceHashes={};
    const inflightAssets=new Map(),inflightPages=new Map();
    function readAsset(file,mime){
      if(!inflightAssets.has(file))inflightAssets.set(file,readAssetCached(file,mime).then(e=>e.dataURL));
      return inflightAssets.get(file);
    }
    async function readAssetWithHash(file,mime){
      const entry=await readAssetCached(file,mime);
      inflightAssets.set(file,Promise.resolve(entry.dataURL));
      return entry;
    }
    function readPageEntry(file){
      if(!inflightPages.has(file))inflightPages.set(file,(async()=>{
        const existing=pageCache.get(file);
        if(await pageEntryValid(existing,file))return existing;
        const sig=await fileStatSig(file);
        const input=await fs.readFile(file,'utf8');
        const deps=new Map();
        // 在读文件前记录版本。内嵌途中发生覆盖时，旧页面不能命中新文件的缓存。
        const html=projectExtension?.declarative?freeze(input):await inlineHTML(input,file,artifact,readAsset,async dep=>{
          if(deps.has(dep))return;
          const version=await fileStatSig(dep);
          if(!deps.has(dep))deps.set(dep,version);
        });
        const entry={sig,html,hash:sha(html),deps};
        pageCache.set(file,entry);
        if(pageCache.size>1024)pageCache.delete(pageCache.keys().next().value);
        return entry;
      })());
      return inflightPages.get(file);
    }
    async function readImageEntry(relative){
      const file=await safePath(artifact,relative),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[path.extname(file).toLowerCase()];
      if(!mime)throw new Error('图片格式不支持');
      return readAssetWithHash(file,mime);
    }
    async function addFragment(key,trail=[]){
      if(trail.includes(key))throw new Error('组件循环引用');
      if(fragments[key]!==undefined)return;
      const entry=await readPageEntry(await safePath(artifact,key));
      fragments[key]=entry.html;fragmentHashes[key]=entry.hash;
      for(const match of entry.html.matchAll(/<!--\s*include:([^>]+?)\s*-->/g))await addFragment(match[1],[...trail,key]);
    }
    const nonNoteNodes=model.nodes.filter(n=>n.kind!=='note');
    await mapLimit(nonNoteNodes,16,async n=>{
      const file=await safePath(artifact,n.path);
      if(n.kind==='image'){
        const entry=await readImageEntry(n.path);
        resources[n.id]=entry.dataURL;resourceHashes[n.id]=entry.hash;
      }else{
        const entry=await readPageEntry(file);
        resources[n.id]=entry.html;resourceHashes[n.id]=entry.hash;
      }
    });
    for(const n of nonNoteNodes){
      if(n.kind==='html'){
        for(const match of resources[n.id].matchAll(/<!--\s*include:([^>]+?)\s*-->/g))await addFragment(match[1]);
        assertOffline(expandHTML(resources[n.id],fragments),n.title,projectExtension?.declarative);
      }
    }
    const descImages=descriptionImagePaths(model);
    await mapLimit(descImages,16,async relative=>{
      try{const entry=await readImageEntry(relative);images[relative]=entry.dataURL;imageHashes[relative]=entry.hash;}
      catch(error){throw new Error(`说明图片无法读取：${relative}（${error.code==='ENOENT'?'文件不存在':error.message}）`);}
    });
    for(const block of documentSourceBlocks(model)){
      const {section}=await getMarkdownSection(block);
      const key=documentSourceKey(block);
      let text=section.text;
      documentSourceVersions[key]=section.version;
      const imagePaths=documentImagePaths[key]={};
      const replacements=new Map();
      for(const ref of section.refs){
        const file=await safePath(root,ref.relative),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[path.extname(file).toLowerCase()];
        if(!mime)throw new Error('需求正文图片格式不支持');
        const alias='assets/source-'+sha(ref.relative).slice(0,20)+path.extname(file).toLowerCase();
        const entry=await readAssetWithHash(file,mime);
        images[alias]=entry.dataURL;imageHashes[alias]=entry.hash;imagePaths[alias]=ref.raw;
        replacements.set(ref.full,ref.full.replace('('+ref.raw+')','('+alias+')'));
      }
      if(replacements.size)text=text.replace(/`[^`]*`|!\[[^\]\n]*\]\(([^)\n]+)\)/g,match=>replacements.get(match)||match);
      documentSources[key]=text;
      docSourceHashes[key]=replacements.size?sha(text):section.version;
    }
    const sigHash=createHash('sha256');
    for(const map of [resourceHashes,fragmentHashes,imageHashes,docSourceHashes]){
      sigHash.update('\0');
      for(const k of Object.keys(map).sort())sigHash.update(k).update('\x01').update(map[k]).update('\x02');
    }
    const result={model,revision,projectKey,runtimeVersion:rv,resources,fragments,images,documentSources,documentSourceVersions,documentImagePaths,sourcesSignature:sigHash.digest('hex'),sourceVersion:sv};
    bundleCache={key:cacheKey,bundle:result};
    return {model:clone(result.model),revision:result.revision,projectKey:result.projectKey,runtimeVersion:result.runtimeVersion,resources:{...result.resources},fragments:{...result.fragments},images:{...result.images},documentSources:{...result.documentSources},documentSourceVersions:{...result.documentSourceVersions},documentImagePaths:{...result.documentImagePaths},sourcesSignature:result.sourcesSignature,sourceVersion:result.sourceVersion};
  }
  async function watchDirs(){
    const dirs=new Set([artifact,tool]);
    if(builder)dirs.add(path.dirname(await safePath(root,builder)));
    if(projectExtension?.root)dirs.add(projectExtension.root);
    try{
      const {model}=await readModelCached();
      for(const block of documentSourceBlocks(model)){
        const file=await safePath(root,block.path).catch(()=>null);
        if(!file)continue;
        dirs.add(path.dirname(file));
        const {section}=await getMarkdownSection(block);
        for(const ref of section.refs){
          const image=await safePath(root,ref.relative).catch(()=>null);
          if(image)dirs.add(path.dirname(image));
        }
      }
    }catch{}
    return [...dirs];
  }
  async function transaction(operation){const previous=queue;let release;queue=new Promise(resolve=>release=resolve);await previous;try{return await operation();}finally{release();}}
  function assertRevision(actual,revision,required=false){if((required||revision!==undefined)&&actual.revision!==revision){const error=new Error('项目已被外部修改');error.status=409;throw error;}}
  function assertModel(model){const errors=validate(model);if(errors.length)throw new Error(errors.join('；'));}
  async function writeModel(model,revision){const raw=JSON.stringify(model,null,2)+'\n',tmp=modelFile+'.'+randomUUID()+'.tmp';await fs.writeFile(tmp,raw,{flag:'wx'});try{assertRevision(await readModel(),revision);await fs.rename(tmp,modelFile);}finally{await fs.rm(tmp,{force:true});}return {revision:sha(raw)};}
  async function materializeCopies(model){for(const node of model.nodes.filter(n=>n.kind==='html'&&n.copySourcePath)){const target=await safePath(artifact,node.path,true);try{await fs.access(target);continue;}catch(error){if(error.code!=='ENOENT')throw error;}const source=await safePath(artifact,node.copySourcePath);await fs.copyFile(source,target,1);}}
  async function withProjectLock(operation){return transaction(async()=>{
    // CLI 与网页使用同一把项目锁；不覆盖其他写入方的锁。
    let lock;for(let attempt=0;attempt<80;attempt++){
      try{lock=await fs.open(modelFile+'.lock','wx');break;}
      catch(error){if(error.code!=='EEXIST')throw error;
        let recovery;
        try{recovery=await fs.open(modelFile+'.lock.recover','wx');const owner=JSON.parse(await fs.readFile(modelFile+'.lock','utf8'));if(Number.isInteger(owner.pid)&&owner.pid>0){try{process.kill(owner.pid,0);}catch(check){if(check.code==='ESRCH')await fs.rm(modelFile+'.lock',{force:true});}}}catch{}
        finally{if(recovery){await recovery.close();await fs.rm(modelFile+'.lock.recover',{force:true});}}
        await new Promise(resolve=>setTimeout(resolve,25));
      }
    }
    if(!lock){const error=new Error('其他编辑正在保存，请稍后重试。');error.status=423;throw error;}
    try{
      await lock.writeFile(JSON.stringify({pid:process.pid}));
      return await operation();
    }finally{await lock.close();await fs.rm(modelFile+'.lock',{force:true});}
  });}
  async function save(model,revision,baseModel,syncTitle,{checkImportant=false}={}){model=migrateNodeState(model);if(baseModel)baseModel=migrateNodeState(baseModel);assertModel(model);return withProjectLock(async()=>{
      const actual=await readModel();let next=model;
      if(actual.revision!==revision){
        if(!baseModel)assertRevision(actual,revision,true);
        assertModel(baseModel);const merged=mergeProject(baseModel,model,actual.model),issues=validate(merged.model);
        if(merged.conflicts.length||issues.length){const error=new Error('同一内容被同时修改，双方修改均已保留。');Object.assign(error,{status:409,details:{revision:actual.revision,model:actual.model,conflicts:merged.conflicts.length?merged.conflicts:issues}});throw error;}
        next=merged.model;
      }
      assertModel(next);
      // 输入中的重点样式先存入编排，再写正文。两者一致性在检查与导出时核对。
      await checkReferences(next,{checkImportant});
      await materializeCopies(next);
      const persist=()=>writeModel(next,actual.revision);
      let saved;
      if(syncTitle&&next.title!==actual.model.title){
        saved=await syncTitle(next.title,persist,rev=>writeModel(actual.model,rev));
      }else saved=sha(JSON.stringify(next,null,2)+'\n')===actual.revision?{revision:actual.revision}:await persist();
      return {...saved,model:next};
  });}
  const deletedLines=new Map(),sourceSteps=new Map();
  // 只记反向行差异，客户端不能提交任意文件快照。相对章节定位允许其他章节独立修改。
  function rememberSourceStep(file,id,original,patched,block,anchors){
    if(original===patched.text)return null;
    const before=original.split('\n'),after=patched.text.split('\n');
    let start=0,end=0;
    while(start<before.length&&before[start]===after[start])start++;
    while(end<Math.min(before.length,after.length)-start&&before.at(-1-end)===after.at(-1-end))end++;
    const range=documentSourceRange(patched.text,block.section,block.omitHeading);
    const token=randomUUID(),key=documentSourceKey(block),version=sha(range.text);
    const rename=patched.rename&&{before:patched.rename.after,after:patched.rename.before};
    sourceSteps.set(token,{file,id,key,version,offset:start-range.firstLine,rename,anchors,
      expected:after.slice(start,after.length-end),replacement:before.slice(start,before.length-end)});
    if(sourceSteps.size>256)sourceSteps.delete(sourceSteps.keys().next().value);
    return {id,key,version,historyToken:token};
  }
  async function saveDocumentSource(change){return withProjectLock(async()=>{
    const conflict=()=>Object.assign(new Error('这段需求已在别处修改，当前输入已保留，请让 AI 合并。'),{status:409});
    const actual=await readModel(),block=documentSourceBlocks(actual.model).find(item=>item.id===change.id);
    if(!block||documentSourceKey(block)!==change.key)throw conflict();
    const file=await safePath(root,block.path),original=await fs.readFile(file,'utf8'),selected=extractDocumentSource(original,block.section,block.omitHeading);
    if(sha(selected)!==change.version)throw conflict();
    const aliases=new Map();
    for(const match of selected.matchAll(/`[^`]*`|!\[[^\]\n]*\]\(([^)\n]+)\)/g))if(match[1]){const relative=path.posix.normalize(path.posix.join(path.posix.dirname(block.path),match[1]));aliases.set('assets/source-'+sha(relative).slice(0,20)+path.extname(relative).toLowerCase(),match[1]);}
    const restore=value=>typeof value==='string'?value.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g,(all,alt,url)=>aliases.has(url)?`![${alt}](${aliases.get(url)})`:all):value;
    let restored;
    const step=sourceSteps.get(change.historyToken);
    if(change.historyToken){
      if(!step||step.file!==file||step.id!==change.id||step.key!==change.key||step.version!==change.version)throw conflict();
      const rows=original.split('\n');
      const start=documentSourceRange(original,block.section,block.omitHeading).firstLine+step.offset;
      if(start<0||start>rows.length||step.expected.some((row,i)=>rows[start+i]!==row))throw conflict();
      rows.splice(start,step.expected.length,...step.replacement);
      restored={text:rows.join('\n'),rename:step.rename};
    }else if(change.restoreToken){
      const record=deletedLines.get(change.restoreToken);
      if(!record||record.file!==file||record.hash!==sha(original)||record.id!==change.id)throw conflict();
      const lines=original.split('\n');lines.splice(record.index,0,record.raw);
      restored={text:lines.join('\n')};
    }
    const patched=restored||patchDocumentSource(original,block,{...change,before:restore(change.before),value:restore(change.value),right:restore(change.right)}),next=clone(actual.model),beforeVersions={},documentSources={},documentSourceVersions={},documentImagePaths={},keyChanges={};
    const prior=documentSourceBlocks(actual.model).filter(item=>item.path===block.path),after=documentSourceBlocks(next).filter(item=>item.path===block.path);
    const previousStarts={},previousTexts={},sourceLineShifts={};
    for(const item of prior){
      const key=documentSourceKey(item),range=documentSourceRange(original,item.section,item.omitHeading);
      beforeVersions[key]=sha(range.text);previousStarts[key]=range.firstLine;previousTexts[key]=range.text;
    }
    for(const item of after){
      const oldKey=documentSourceKey(item);if(patched.rename&&item.section===patched.rename.before)item.section=patched.rename.after;
      const key=documentSourceKey(item);keyChanges[oldKey]=key;
      const range=documentSourceRange(patched.text,item.section,item.omitHeading);
      const text=range.text;documentSourceVersions[key]=sha(text);
      if(!restored&&patched.removedLine===undefined){
        const relativeLine=(patched.anchorLine??(previousStarts[change.key]+change.line))-previousStarts[oldKey];
        if(relativeLine>=0&&text!==previousTexts[oldKey]){
          updateDocumentAnchors(next,item,previousTexts[oldKey],text,relativeLine);
          if(patched.delta<0)updateDocumentAnchors(next,item,previousTexts[oldKey],text,relativeLine-patched.delta,relativeLine);
        }
      }
      if(patched.delta){
        sourceLineShifts[oldKey]={at:patched.insertAfter-previousStarts[oldKey],delta:patched.delta,offset:range.firstLine-previousStarts[oldKey]};
      }
      if(patched.removedLine!==undefined){
        const previousStart=previousStarts[oldKey];
        sourceLineShifts[oldKey]={removed:patched.removedLine-previousStart,offset:range.firstLine-previousStart};
      }
      const imagePaths=documentImagePaths[key]={};
      const replacements=new Map();
      for(const match of text.matchAll(/`[^`]*`|!\[[^\]\n]*\]\(([^)\n]+)\)/g))if(match[1]){
        const relative=path.posix.normalize(path.posix.join(path.posix.dirname(item.path),match[1])),image=await safePath(root,relative);
        if(!/\.(png|jpe?g|webp)$/i.test(image))throw new Error('需求正文图片格式不支持');
        const alias='assets/source-'+sha(relative).slice(0,20)+path.extname(image).toLowerCase();imagePaths[alias]=match[1];replacements.set(match[0],match[0].replace('('+match[1]+')','('+alias+')'));
      }
      documentSources[key]=text.replace(/`[^`]*`|!\[[^\]\n]*\]\(([^)\n]+)\)/g,match=>replacements.get(match)||match);
    }
    // 标题重命名、拆段与合段可能同时改变插图位置。仅反转本次改变的定位字段。
    const anchors=[],oldBlocks=new Map();
    walkDocument(actual.model.document.blocks,b=>oldBlocks.set(b.id,b));
    walkDocument(next.document.blocks,b=>{
      for(const field of ['placement','folded']){
        const prior=oldBlocks.get(b.id)?.[field],undo=step?.anchors.find(a=>a.id===b.id&&a.field===field);
        if(undo){
          if(JSON.stringify(prior)!==JSON.stringify(undo.expected))throw conflict();
          b[field]=undo.value;
        }
        if(JSON.stringify(prior)!==JSON.stringify(b[field]))anchors.push({id:b.id,field,expected:b[field],value:prior});
      }
    });
    // 检查所有引用同一原文的区块，避免一个标题修改悄悄破坏另一处插图。
    const affected=(model,refs)=>{
      const ids=new Set(refs.map(b=>b.id)),blocks=[...refs];
      walkDocument(model.document?.blocks,b=>{if(ids.has(b.placement?.source))blocks.push(b);});
      return {document:{blocks}};
    };
    const existing=new Set(documentReferenceIssues(affected(actual.model,prior),previousTexts,{checkImportant:false}));
    const issues=documentReferenceIssues(affected(next,after),documentSources,{checkImportant:false}).filter(issue=>!existing.has(issue));
    if(issues.length)throw new Error('请先调整文档引用。'+issues.join('；'));
    const tmp=file+'.'+randomUUID()+'.tmp';let revision=actual.revision;
    try{
      await fs.writeFile(tmp,patched.text,{flag:'wx',mode:(await fs.stat(file)).mode});
      assertRevision(await readModel(),actual.revision);if(await fs.readFile(file,'utf8')!==original)throw conflict();
      await fs.rename(tmp,file);
      try{if(JSON.stringify(next)!==JSON.stringify(actual.model))revision=(await writeModel(next,actual.revision)).revision;}
      catch(error){if(await fs.readFile(file,'utf8')===patched.text)await fs.writeFile(file,original);throw error;}
    }finally{await fs.rm(tmp,{force:true});}
    if(change.restoreToken)deletedLines.delete(change.restoreToken);
    if(step)sourceSteps.delete(change.historyToken);
    const inverse=rememberSourceStep(file,change.id,original,patched,after.find(b=>b.id===change.id),anchors);
    const restoreToken=patched.removedLine===undefined?null:randomUUID();
    if(restoreToken){
      deletedLines.set(restoreToken,{file,id:change.id,index:patched.removedLine,raw:original.split('\n')[patched.removedLine],hash:sha(patched.text)});
      if(deletedLines.size>32)deletedLines.delete(deletedLines.keys().next().value);
    }
    return {model:next,revision,documentSources,documentSourceVersions,documentImagePaths,beforeVersions,keyChanges,sourceLineShifts,restoreToken,inverse};
  });}
  async function upload({type,data}){const allowed={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};if(!allowed[type]||typeof data!=='string'||!data.startsWith(`data:${type};base64,`))throw new Error('图片格式不支持');const bytes=Buffer.from(data.split(',')[1],'base64');const valid=type==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):type==='image/jpeg'?bytes[0]===255&&bytes[1]===216:bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';if(!valid)throw new Error('图片内容不正确');await fs.mkdir(path.join(artifact,'assets'),{recursive:true});const relative=`assets/${randomUUID()}.${allowed[type]}`;await fs.writeFile(await safePath(artifact,relative,true),bytes,{flag:'wx'});return {path:relative};}
  async function importClipboard(input){
    if(!input||!Array.isArray(input.nodes)||!input.nodes.length)throw new Error('复制内容为空');
    const copy=migrateNodeState(input),candidate={version:1,nodeStateVersion:copy.nodeStateVersion,title:'复制内容',modules:[{id:'clipboard',title:'复制内容'}],nodes:copy.nodes.map(n=>{const next={...n,module:'clipboard'};delete next.section;return next;}),edges:copy.edges||[],annotations:copy.annotations||[],rules:copy.rules||{}};
    const errors=validate(candidate);if(errors.length)throw new Error('复制内容不正确：'+errors.join('；'));
    if(copy.nodes.some(n=>n.kind==='html')&&(copy.sourceExtension!==false||projectExtension))throw new Error('含项目专用交互的页面不能直接跨项目粘贴，请在来源项目复制图片或说明，或让 AI 迁移页面。');
    const created=[],paths=new Map(),images={};
    try{
      const refs=new Set([...descriptionImagePaths(candidate),...copy.nodes.filter(n=>n.kind==='image').map(n=>n.path)]);
      for(const old of refs){const item=copy.nodes.find(n=>n.kind==='image'&&n.path===old),data=copy.images?.[old]||(item&&copy.resources?.[item.id]),type=typeof data==='string'&&data.match(/^data:(image\/(?:png|jpeg|webp));base64,/i)?.[1];if(!type)throw new Error('复制内容缺少图片：'+old);const result=await upload({type,data});created.push(result.path);paths.set(old,result.path);images[result.path]=data;}
      const rewrite=value=>typeof value!=='string'?value:value.replace(/`[^`]*`|!\[([^\]\n]*)\]\(([^)\n]+)\)/g,(all,alt,relative)=>relative&&paths.has(relative)?`![${alt}](${paths.get(relative)})`:all);
      for(const item of [...copy.nodes,...(copy.edges||[])]){for(const key of ['description','summary'])if(key in item)item[key]=rewrite(item[key]);if(item.imagePath&&paths.has(item.imagePath))item.imagePath=paths.get(item.imagePath);}
      for(const item of copy.annotations||[]){item.text=rewrite(item.text);if(item.imagePath&&paths.has(item.imagePath))item.imagePath=paths.get(item.imagePath);}
      for(const [id,text] of Object.entries(copy.rules||{}))copy.rules[id]=rewrite(text);
      for(const item of copy.nodes){delete item.sources;if(item.kind==='image')item.path=paths.get(item.path);if(item.kind!=='html')continue;
        const original=copy.resources?.[item.id];if(typeof original!=='string')throw new Error('复制内容缺少页面：'+item.title);
        const text=expandHTML(original,copy.fragments||{}),relative=`imports/${randomUUID()}.html`;assertClipboardHTML(text,item.title);await fs.mkdir(path.join(artifact,'imports'),{recursive:true});const target=await safePath(artifact,relative,true),html=await inlineHTML(text,target,artifact);assertOffline(html,item.title);await fs.writeFile(target,html,{flag:'wx'});created.push(relative);item.path=relative;delete item.render;delete item.copySourcePath;copy.resources[item.id]=html;
      }
      copy.images=images;copy.fragments={};copy.imported=true;copy.projectKey=sha(root);copy.sourceExtension=!!projectExtension;return copy;
    }catch(error){for(const relative of created)await fs.rm(path.join(artifact,relative),{force:true});throw error;}
  }
  async function check(){
    const {model}=await readModel(),errors=validate(model);if(errors.length)throw new Error(errors.join('；'));await checkReferences(model);if(!validator)return;
    const script=await safePath(root,validator),cache=projectExtension?.validationCache;
    if(!cache||path.normalize(cache.validator)!==path.normalize(validator)){await exec('python3',[script,'--validate'],{cwd:root,maxBuffer:2*1024*1024});return;}
    const prior=validationFlight;
    const snapshot=async()=>{try{return sha(JSON.stringify([(await readModel()).revision,await validationFingerprint(script),await Promise.all(cache.inputs.map(async input=>validationFingerprint(await safePath(root,input))))]));}catch(error){if(error.code==='VALIDATION_SYMLINK')return null;throw error;}};
    const job=(async()=>{if(prior)await prior;const before=await snapshot();if(before&&before===validationSig)return;await exec('python3',[script,'--validate'],{cwd:root,maxBuffer:2*1024*1024});const after=await snapshot();validationSig=before&&before===after?after:undefined;})();
    validationFlight=job;try{await job;}finally{if(validationFlight===job)validationFlight=undefined;}
  }
  return {root,artifact,load,status,runtimeVersion,watchDirs,readModel,save,saveDocumentSource,upload,importClipboard,check,extension:projectExtension};
}
let offlineShellCache=null;
async function loadOfflineShell(){
  const sig=await fingerprint(tool);
  if(offlineShellCache&&offlineShellCache.sig===sig)return offlineShellCache;
  const stripImports=text=>text.replace(/^import[^\n]+\n/gm,'').replace(/^export \{[^\n]+\} from [^\n]+\n/gm,'');
  const stripExports=text=>stripImports(text).replace(/^export (?=(?:async )?function |const |let |class )/gm,'');
  const [nodeStateRaw,cssRaw,docRaw,docPlayerRaw,coreRaw,routingRaw,playerRaw,handoffRaw,libraryRaw,appRaw,updatesRaw,selectRaw,extRaw,codecRaw,indexRaw,fflateRaw,fflateLic]=await Promise.all([
    'node-state.mjs','style.css','document.mjs','document-player.mjs','core.mjs','routing.mjs','player.mjs','handoff.mjs','library.mjs','app.mjs','updates.mjs','select.mjs','extension.mjs','artifact-codec.mjs','index.html','fflate.min.js','FFLATE-LICENSE'
  ].map(name=>fs.readFile(path.join(tool,name),'utf8')));
  const css=minifyCSS(offlineStyles(cssRaw));
  const sharedBase=minifyJS([
    stripExports(offlineRouting(stripImports(routingRaw))),stripExports(nodeStateRaw),stripExports(offlineDocument(stripImports(docRaw))),stripExports(offlineCore(stripImports(coreRaw))),
    stripExports(offlinePlayer(stripImports(playerRaw))),stripExports(docPlayerRaw),stripExports(handoffRaw),
    stripExports(offlineLibrary(stripImports(libraryRaw))),stripExports(updatesRaw),stripExports(selectRaw)
  ].join('\n'));
  const defaultExtension=minifyJS(stripExports(extRaw));
  const appRuntime=minifyJS(offlineApp(stripExports(appRaw)));
  const codec=minifyJS(codecRaw.replace(/^export /gm,''));
  const restore=`${codec}\nif(globalThis.YUANXING_BOOT.sharedStrings)globalThis.YUANXING_BOOT=(${minifyJS(restoreExportBoot.toString())})(globalThis.YUANXING_BOOT,decodeExportArtifact(JSON.parse(document.getElementById('yuanxing-artifact').textContent)));`;
  const indexHtml=offlineIndex(indexRaw).replace('<link rel="stylesheet" href="/style.css">',()=>`<style>${css}</style>`);
  offlineShellCache={sig,sharedBase,defaultExtension,appRuntime,restore,indexHtml,fflateRaw,fflateLic};
  return offlineShellCache;
}
export async function standalone(bundle,{module,entryModule,view='review',flow,extension,legacy=false,lightweight=true}={}){
  const projectExtension=typeof extension==='string'?await loadProjectExtension(extension):extension;
  if(!['review','prototype','document'].includes(view))throw new Error('导出视图不正确');
  const source=migrateNodeState(bundle.model),recycled=source.nodes.filter(node=>isDeletedNode(source,node)).map(n=>n.id);
  if(recycled.length){
    const priorNodes=source.nodes,priorEdges=source.edges;
    removeNodes(source,recycled,{dissolveBranches:false});
    const nodeIds=new Set(source.nodes.map(n=>n.id)),edgeIds=new Set(source.edges.map(e=>e.id));
    const recycledIds=new Set(recycled);if(source.updates)source.updates=source.updates.filter(update=>!recycledIds.has(update.node));
    const removedRules=new Set([...priorNodes.filter(n=>!nodeIds.has(n.id)),...priorEdges.filter(e=>!edgeIds.has(e.id))].map(item=>item.rule).filter(Boolean));
    const retainedRules=new Set([...source.nodes,...source.edges].map(item=>item.rule).filter(Boolean));
    walkDocument(source.document?.blocks,block=>{if(block.rule)retainedRules.add(block.rule);});
    for(const rule of removedRules)if(!retainedRules.has(rule))delete source.rules?.[rule];
  }
  delete source.recyclePositions;
  const model=exportSubset(source,module);
  if(view==='prototype'&&model.showPrototype===false)model.showPrototype=true;
  if(entryModule&&model.modules.some(m=>m.id===entryModule))model.entryModule=entryModule;
  const errors=[...exportIssues(model),...documentReferenceIssues(model,bundle.documentSources)];if(errors.length)throw new Error(errors.join('；'));
  const resources=Object.fromEntries(model.nodes.filter(n=>bundle.resources[n.id]).map(n=>[n.id,bundle.resources[n.id]]));
  const images={};for(const relative of descriptionImagePaths(model)){if(!bundle.images?.[relative])throw new Error(`说明图片未载入：${relative}`);images[relative]=bundle.images[relative];}
  const documentSources={},documentImagePaths={};for(const block of documentSourceBlocks(model)){const key=documentSourceKey(block),text=bundle.documentSources?.[key];if(text===undefined)throw new Error('需求正文未载入：'+block.path);documentSources[key]=text;documentImagePaths[key]=bundle.documentImagePaths?.[key]||{};for(const match of text.matchAll(/!\[[^\]\n]*\]\((assets\/[^)\n]+)\)/g)){if(!bundle.images?.[match[1]])throw new Error('需求正文图片未载入');images[match[1]]=bundle.images[match[1]];}}
  for(const n of model.nodes.filter(n=>n.kind==='html'))assertOffline(expandHTML(resources[n.id],bundle.fragments),n.title);
  const fragments={},add=key=>{if(fragments[key]!==undefined)return;fragments[key]=bundle.fragments[key];for(const m of fragments[key].matchAll(/<!--\s*include:([^>]+?)\s*-->/g))add(m[1]);};for(const text of Object.values(resources))for(const m of text.matchAll(/<!--\s*include:([^>]+?)\s*-->/g))add(m[1]);
  const strip=text=>text.replace(/^import[^\n]+\n/gm,'').replace(/^export \{[^\n]+\} from [^\n]+\n/gm,''),inline=text=>text.replace(/<\/script/gi,'<\\/script');
  const [shell,extensionCode]=await Promise.all([
    loadOfflineShell(),
    projectExtension?(Promise.all(projectExtension.files.map(async file=>fs.readFile(await safePath(projectExtension.root,file),'utf8'))).then(files=>minifyJS(files.map(strip).join('\n')))):Promise.resolve(null),
    legacy?null:optimizeShareImages([resources,fragments,images],lightweight)
  ]);
  const ext=extensionCode??shell.defaultExtension;
  // 内置画布直接使用 routing.mjs；仅当项目扩展实际引用旧版 Avoid 全局路由时才附带 libavoid。
  const needsAvoid=!!projectExtension&&/\bAvoid(?:Routing)?\b/.test(ext);
  let vendors=shell.fflateRaw,licenses=shell.fflateLic;
  if(needsAvoid){
    const [la,lr,l1,l2,l3,l4]=await Promise.all(['libavoid.min.js','libavoid-routing.js','LIBAVOID-LICENSE','DRAWIO-LICENSE','DRAWIO-NOTICE','THIRD-PARTY-README.md'].map(name=>fs.readFile(path.join(tool,name),'utf8')));
    vendors=[la,lr,shell.fflateRaw].join('\n');
    licenses=[l1,l2,l3,shell.fflateLic,l4].join('\n\n');
  }
  const exportBundle={model,resources,fragments,images,documentSources,...(Object.values(documentImagePaths).some(paths=>Object.keys(paths).length)?{documentImagePaths}:{})},compatible=createCompatibilityBundle(exportBundle);
  const data=JSON.stringify(compactExportBoot({readonly:true,view,flow,...(legacy?{legacy:true}:{}),bundle:exportBundle},compatible)).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  let html=shell.indexHtml.replace('<!-- routing-vendor -->',()=>`<script>${inline(vendors)}</script><script type="text/plain" id="third-party-licenses">${inline(licenses)}</script>`).replace('<script type="module" src="/app.mjs"></script>',()=>`<script>globalThis.YUANXING_BOOT=${data};</script><script type="module">${inline([shell.restore,shell.sharedBase,ext,'const esc=escapeHTML;',shell.appRuntime].join('\n'))}</script>`);
  const packed=await packExportArtifactAsync(compatible,{legacy});
  html=html.replace('</head>',()=>exportArtifactTag(packed)+'</head>');
  return html;
}
async function body(req){const parts=[];let bytes=0;for await(const part of req){const buffer=Buffer.isBuffer(part)?part:Buffer.from(part);bytes+=buffer.length;if(bytes>64*1024*1024)throw new Error('图片或数据过大');parts.push(buffer);}return JSON.parse(Buffer.concat(parts,bytes).toString('utf8')||'{}');}
const staticAssets=new Set(['/app.mjs','/editor-transfer.mjs','/artifact-codec.mjs','/document.mjs','/document-player.mjs','/handoff.mjs','/select.mjs','/core.mjs','/node-state.mjs','/routing.mjs','/library.mjs','/player.mjs','/updates.mjs','/style.css','/libavoid.min.js','/libavoid-routing.js']);
const staticCache=new Map();
function acceptsGzip(req){
  return (req.headers['accept-encoding']||'').split(',').some(item=>{
    const [coding,quality]=item.trim().toLowerCase().split(/\s*;\s*q=/);
    return coding==='gzip'&&(quality===undefined||Number(quality)>0);
  });
}
async function readStaticAsset(filePath){
  const sig=await fileStatSig(filePath);
  let entry=staticCache.get(filePath);
  if(!entry||entry.sig!==sig){
    const text=await fs.readFile(filePath,'utf8');
    const etag=`"${sha(sig+':'+text.length).slice(0,16)}"`;
    const gz=text.length>=2048?await gzipAsync(text,{level:6}):null;
    entry={sig,text,etag,gz};
    staticCache.set(filePath,entry);
  }
  return entry;
}
const eventStreams=Symbol('eventStreams');
export function createHandler(store,token,{basePath="",projectId,projects,launcherIdentity,syncTitle}={}){
  // 仅保留本项目最后一次完整的压缩响应。增量请求的资源清单属于各自标签页。
  let initialResponse=null;
  async function editorResponse(bundle,inventory,gzip){
    const key=inventory==='v2'&&gzip&&bundle.revision&&bundle.sourceVersion&&bundle.runtimeVersion&&bundle.sourcesSignature
      ?JSON.stringify([bundle.revision,bundle.sourceVersion,bundle.runtimeVersion,bundle.sourcesSignature]):null;
    if(key&&initialResponse?.key===key)return initialResponse.pending;
    const pending=(async()=>{
      const data=JSON.stringify(packEditorProject(bundle,inventory,sha));
      const compressed=data.length>=65536&&gzip;
      return {compressed,result:compressed?await gzipAsync(data,{level:1}):data};
    })();
    if(key){
      initialResponse={key,pending};
      const clear=()=>{if(initialResponse?.pending===pending)initialResponse=null;};
      pending.then(({result})=>{if(result.length>16*1024*1024)clear();},clear);
    }
    return pending;
  }
  const sseClients=new Set();
  const watchers=new Map();
  let notifyTimer=null,watchFlight=null;
  function broadcastChange(){
    if(!sseClients.size)return;
    clearTimeout(notifyTimer);
    notifyTimer=setTimeout(()=>{
      notifyTimer=null;
      for(const client of sseClients)if(client.headersSent!==false&&!client.writableEnded)client.write('event: change\ndata: {}\n\n');
    },60);
  }
  // 编排与正文都能引入新目录。复用现有监听，最后一个标签页离开时释放。
  async function syncWatchers(){
    if(!sseClients.size||!store.watchDirs)return;
    if(watchFlight)return watchFlight;
    watchFlight=(async()=>{
      const dirs=new Set(await store.watchDirs());
      if(!sseClients.size)return;
      for(const [dir,w] of watchers)if(!dirs.has(dir)){w.close();watchers.delete(dir);}
      for(const dir of dirs){
        if(watchers.has(dir))continue;
        try{
          const w=fsWatch(dir,{recursive:true},(_,name)=>{
            if(name&&(name.endsWith('.tmp')||name.endsWith('.lock')||name.includes('__pycache__')))return;
            broadcastChange();
          });
          w.on('error',()=>{w.close();if(watchers.get(dir)===w)watchers.delete(dir);});
          w.unref?.();
          watchers.set(dir,w);
        }catch{/* 不支持递归监听时仍按版本轮询。 */}
      }
    })();
    try{await watchFlight;}finally{watchFlight=null;}
  }
  function stopWatchersIfIdle(){
    if(sseClients.size)return;
    clearTimeout(notifyTimer);notifyTimer=null;
    for(const w of watchers.values())w.close();
    watchers.clear();
  }
  return async(req,res)=>{
  const send=(status,data,type='application/json')=>{res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});res.end(type==='application/json'?JSON.stringify(data):data);};
  try{const url=new URL(req.url,'http://localhost');const host=req.headers.host||'';if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return send(403,{error:'仅允许本机访问'});
    if(['PUT','POST','DELETE'].includes(req.method)){if(req.headers.authorization!==`Bearer ${token}`||req.headers.origin&&new URL(req.headers.origin).host!==host)return send(403,{error:'请求来源不正确'});}
    if(req.method==='GET'&&url.pathname==='/api/launcher')return send(200,{app:'yuanxing',identity:launcherIdentity});
    if(req.method==='GET'&&url.pathname==='/api/project/events'){
      const streams=req[eventStreams];
      if(streams?.closing)return send(503,{error:'工作台正在重启'});
      streams?.add(res);
      sseClients.add(res);
      let heartbeat;
      (res.once?res:req).once('close',()=>{
        clearInterval(heartbeat);streams?.delete(res);sseClients.delete(res);stopWatchersIfIdle();
      });
      await syncWatchers().catch(()=>{});
      if(!sseClients.has(res)||streams?.closing||res.destroyed)return;
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive'});
      res.write('event: ready\ndata: {}\n\n');
      heartbeat=setInterval(()=>res.write(': ping\n\n'),25000);
      heartbeat.unref?.();
      return;
    }
    if(req.method==='GET'&&url.pathname==='/api/project'){
      const bundle=await store.load(),inventory=req.headers['x-yuanxing-images'];
      if(sseClients.size)await syncWatchers().catch(()=>{});
      const ver=typeof inventory==='string'?inventory.split(',',1)[0]:'';
      if(ver!=='v1'&&ver!=='v2')return send(200,bundle);
      const {compressed,result}=await editorResponse(bundle,inventory,acceptsGzip(req));
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...(compressed?{'Content-Encoding':'gzip'}:{})});
      return res.end(result);
    }
    if(req.method==='GET'&&url.pathname==='/api/project/status')return send(200,await store.status());
    if(req.method==='PUT'&&url.pathname==='/api/project'){const data=await body(req);return send(200,await store.save(data.model,data.revision,data.baseModel,syncTitle));}
    if(req.method==='POST'&&url.pathname==='/api/image')return send(200,await store.upload(await body(req)));
    if(req.method==='POST'&&url.pathname==='/api/clipboard/import')return send(200,await store.importClipboard(await body(req)));
    if(['PUT','DELETE'].includes(req.method)&&url.pathname==='/api/document/source')return send(200,await store.saveDocumentSource({...await body(req),removeLine:req.method==='DELETE'}));
    if(req.method==='POST'&&url.pathname==='/api/export'){await store.check();return send(200,await standalone(await store.load(),{...await body(req),extension:store.extension}),'text/html');}
    if(req.method==='GET'&&url.pathname==='/'){
      const [runtimeVersion,indexEntry]=await Promise.all([
        store.runtimeVersion?store.runtimeVersion():store.status().then(s=>s.runtimeVersion),
        readStaticAsset(path.join(tool,'index.html'))
      ]);
      const boot=JSON.stringify({token,basePath,projectId,projects,runtimeVersion,projectKey:sha(store.root)}).replace(/</g,'\\u003c');
      // 与编辑器模块并行请求项目。只预取首次完整响应，后续同步仍按标签页声明已有资源。
      const preload='<script>globalThis.YUANXING_BOOT='+boot+';(()=>{const b=globalThis.YUANXING_BOOT;b.initialProject=fetch(b.basePath+"/api/project",{headers:{"x-yuanxing-images":"v2"},signal:globalThis.AbortSignal?.timeout?.(60000)});b.initialProject.catch(()=>{});})();</script>';
      let html=indexEntry.text.replace('</title>',()=>'</title>'+preload)
        .replace('<body>','<body><div id="workbench-loading" role="status">正在加载工作台…</div>');
      if(basePath)html=html.replace('href="/style.css"','href="'+basePath+'/style.css"').replace('src="/app.mjs"','src="'+basePath+'/app.mjs"');
      return send(200,html,'text/html');
    }
    if(req.method==='GET'&&url.pathname==='/extension.mjs')return send(200,store.extension?await extensionSource(store.extension,store.extension.entry,basePath):(await readStaticAsset(path.join(tool,'extension.mjs'))).text,'text/javascript');
    if(req.method==='GET'&&url.pathname.startsWith('/project-extension/')){const file=url.pathname.slice('/project-extension/'.length);if(!store.extension?.files.includes(file))return send(404,{error:'扩展资源不存在'});return send(200,await extensionSource(store.extension,file,basePath),'text/javascript');}
    if(req.method==='GET'&&staticAssets.has(url.pathname)){
      const entry=await readStaticAsset(path.join(tool,url.pathname.slice(1)));
      const type=url.pathname.endsWith('.css')?'text/css':'text/javascript';
      if(req.headers['if-none-match']===entry.etag){res.writeHead(304,{'ETag':entry.etag,'Cache-Control':'no-cache'});return res.end('');}
      const useGzip=entry.gz&&acceptsGzip(req);
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-cache','ETag':entry.etag,...(useGzip?{'Content-Encoding':'gzip'}:{})});
      return res.end(useGzip?entry.gz:entry.text);
    }
    send(404,{error:'入口不存在'});
  }catch(error){const detail=String(error.stderr||'').match(/ValueError:\s*([\s\S]*)/)?.[1]?.trim();send(error.status||400,{error:detail||error.message,...error.details});}
};}
export function gracefulShutdown(server){
  const streams=new Set();
  server.prependListener('request',req=>{req[eventStreams]=streams;});
  const stop=()=>{
    streams.closing=true;
    server.close(()=>process.exit(0));
    // 长连接不会自行结束。只关闭通知流，保存、导出等普通请求仍等其完成。
    for(const res of streams)res.end();
    server.closeIdleConnections?.();
  };
  process.once('SIGTERM',stop);process.once('SIGINT',stop);return server;
}
export async function serve(root,{port=4318,open=false,builder,validator,extension,sessionToken}={}){
  const store=await createStore(root,{builder,validator,extension});await store.load();
  const token=sessionToken||randomBytes(24).toString('hex'),launcherIdentity=launchIdentity({root:store.root,builder,validator,extension}),server=gracefulShutdown(createServer(createHandler(store,token,{launcherIdentity})));
  server.on('error',error=>{console.error(error.code==='EADDRINUSE'?'端口已占用，请指定 --port。':error.message);process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>{
    const url=`http://127.0.0.1:${server.address().port}`;console.log(`元形工作台：${url}`);
    if(open){const command=process.platform==='darwin'?'open':process.platform==='win32'?'cmd':'xdg-open',args=process.platform==='win32'?['/c','start','',url]:[url];execFile(command,args,error=>{if(error)console.log(`请在浏览器打开 ${url}`);});}
  });return server;
}
