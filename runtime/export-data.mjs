import {gzip,gzipSync} from 'node:zlib';
import {promisify} from 'node:util';
import {artifactEncodingCandidates,smallestArtifactEncoding} from './artifact-codec.mjs';
export {decodeExportArtifact} from './artifact-codec.mjs';

const compress=promisify(gzip),toBase64=buffer=>buffer.toString('base64');
export function packExportArtifact(artifact,options){
  const candidates=artifactEncodingCandidates(artifact,options);
  const compressed=candidates.map(({bytes})=>gzipSync(bytes,{level:9}));
  return smallestArtifactEncoding(artifact,candidates,compressed,toBase64);
}

export async function packExportArtifactAsync(artifact,options){
  const candidates=artifactEncodingCandidates(artifact,options);
  const compressed=await Promise.all(candidates.map(({bytes})=>compress(bytes,{level:9})));
  return smallestArtifactEncoding(artifact,candidates,compressed,toBase64);
}

// 展示数据引用同一份研发数据中的字符串，解压后还原 manifest/files 与共享元信息。
const anchorSize=96;
function anchors(text){
  const positions=[];let prev=-1;
  positions.push(0);prev=0;
  for(let i=0;i<text.length;i++){
    const c=text.charCodeAt(i);
    if(c===60||c===62||c===10){
      if(i>prev){positions.push(i);prev=i;}
      if(i+1<=text.length){positions.push(i+1);prev=i+1;}
    }else if(c===100&&text.startsWith('data:',i)){
      if(i>prev){positions.push(i);prev=i;}
      positions.push(i+5);prev=i+5;
    }
  }
  return positions;
}
function commonLength(a,start,b,offset){
  const limit=Math.min(a.length-start,b.length-offset);let length=anchorSize;
  while(length+1024<=limit&&a.slice(start+length,start+length+1024)===b.slice(offset+length,offset+length+1024))length+=1024;
  while(length<limit&&a.charCodeAt(start+length)===b.charCodeAt(offset+length))length++;
  return length;
}
function matchAgainstSingle(text,fileIndex,target){
  const targetIndex=new Map();
  for(const start of anchors(target)){
    if(start+anchorSize>target.length)continue;
    const key=target.slice(start,start+anchorSize);
    if(!targetIndex.has(key))targetIndex.set(key,start);
  }
  const parts=[];let cursor=0;
  for(const start of anchors(text)){
    if(start<cursor||start+anchorSize>text.length)continue;
    const offset=targetIndex.get(text.slice(start,start+anchorSize));
    if(offset===undefined)continue;
    const size=commonLength(text,start,target,offset);
    if(start>cursor)parts.push(text.slice(cursor,start));
    parts.push([fileIndex,offset,size]);
    cursor=start+size;
  }
  if(!parts.length)return null;
  if(cursor<text.length)parts.push(text.slice(cursor));
  return parts;
}
export function compactExportBoot(boot,artifact){
  const files=Object.entries(artifact.files);
  const fileIndexByName=new Map(files.map(([name],i)=>[name,i]));
  let globalIndex=null;
  function getGlobalIndex(){
    if(globalIndex)return globalIndex;
    globalIndex=new Map();
    for(let file=0;file<files.length;file++){
      const text=files[file][1];
      for(const start of anchors(text)){
        if(start+anchorSize>text.length)continue;
        const key=text.slice(start,start+anchorSize),matches=globalIndex.get(key);
        if(!matches)globalIndex.set(key,[[file,start]]);
        else if(matches.length<4&&!matches.some(ref=>ref[0]===file))matches.push([file,start]);
      }
    }
    return globalIndex;
  }
  const bundle={...boot.bundle},entries=[];
  for(const section of ['resources','fragments','images']){
    const values={...bundle[section]};
    for(const [key,text] of Object.entries(values)){
      if(typeof text!=='string'||text.length<4096)continue;
      let parts=null;
      // 优先直接比对同名研发状态文件，避免为绝大多数 HTML 页面构建全局 60MB 锚点表。
      if(section==='resources'){
        const directName='states/'+Buffer.from(key).toString('hex')+'.html';
        const fi=fileIndexByName.get(directName);
        if(fi!==undefined){
          const candidate=matchAgainstSingle(text,fi,files[fi][1]);
          if(candidate&&JSON.stringify(candidate).length+key.length+section.length+40<text.length*.9)parts=candidate;
        }
      }
      if(!parts){
        const index=getGlobalIndex();
        const found=[];let cursor=0;
        for(const start of anchors(text)){
          if(start<cursor||start+anchorSize>text.length)continue;
          const matches=index.get(text.slice(start,start+anchorSize));if(!matches)continue;
          let best=null,length=0;
          for(const [file,offset] of matches){const size=commonLength(text,start,files[file][1],offset);if(size>length){length=size;best=[file,offset,size];}}
          if(start>cursor)found.push(text.slice(cursor,start));found.push(best);cursor=start+length;
        }
        if(!found.length)continue;
        if(cursor<text.length)found.push(text.slice(cursor));
        if(JSON.stringify(found).length+key.length+section.length+40>=text.length*.9)continue;
        parts=found;
      }
      entries.push([section,key,parts]);values[key]='';
    }
    bundle[section]=values;
  }
  // 大型项目的 model、documentSources、documentImagePaths 已完整存在 artifact.yuanxing 中，避免在 YUANXING_BOOT 中重复存放未压缩副本。
  const fromArtifact=[];
  if(artifact?.yuanxing){
    for(const [field,minLen] of [['model',4096],['documentSources',1024],['documentImagePaths',1024]]){
      if(bundle[field]===undefined||artifact.yuanxing[field]===undefined)continue;
      const a=JSON.stringify(bundle[field]);
      if(a.length>=minLen&&a===JSON.stringify(artifact.yuanxing[field])){
        fromArtifact.push(field);
        bundle[field]=null;
      }
    }
  }
  return entries.length||fromArtifact.length?{...boot,bundle,sharedStrings:{version:1,files:files.map(([name])=>name),entries,...(fromArtifact.length?{fromArtifact}:{})}}:boot;
}

// 自包含函数：同时用于离线启动和 Node 的无浏览器还原验证。
export function restoreExportBoot(boot,artifact){
  const shared=boot.sharedStrings;if(!shared)return boot;
  if(shared.version!==1||!artifact?.files)throw new Error('离线共享数据缺失或版本不支持');
  const bundle={...boot.bundle};
  if(Array.isArray(shared.fromArtifact)){
    if(!artifact.yuanxing)throw new Error('离线共享元信息缺失');
    for(const field of shared.fromArtifact){
      if(!['model','documentSources','documentImagePaths'].includes(field)||artifact.yuanxing[field]===undefined)throw new Error('离线共享元信息无效');
      bundle[field]=artifact.yuanxing[field];
    }
  }
  for(const section of ['resources','fragments','images'])bundle[section]={...bundle[section]};
  for(const [section,key,parts] of shared.entries){
    if(!['resources','fragments','images'].includes(section))throw new Error('离线共享数据分组无效');
    const text=parts.map(part=>{
      if(typeof part==='string')return part;
      const [file,start,length]=part,source=artifact.files[shared.files[file]];
      if(typeof source!=='string'||!Number.isInteger(start)||!Number.isInteger(length)||start<0||length<0||start+length>source.length)throw new Error('离线共享资源引用无效');
      return source.slice(start,start+length);
    }).join('');
    Object.defineProperty(bundle[section],key,{value:text,enumerable:true,writable:true,configurable:true});
  }
  const restored={...boot,bundle};delete restored.sharedStrings;return restored;
}
