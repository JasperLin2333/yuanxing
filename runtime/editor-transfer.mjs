import {splitImageReferences} from './artifact-codec.mjs';

const fields=['resources','fragments','images'];
const header='x-yuanxing-images';
const maxCachedAssets=256;
const cacheBudget=96*1024*1024;
const v2MinChunk=2048;
const v2Pattern=/data:image\/[\w.+-]+;base64,[a-z0-9+/]+=*|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi;

function splitEditorValueV2(value,indexOf){
  if(typeof value!=='string'||value.length<v2MinChunk)return value;
  const parts=[];
  let end=0;
  for(const match of value.matchAll(v2Pattern)){
    const chunk=match[0];
    if(chunk.length<v2MinChunk)continue;
    const index=indexOf(chunk);
    if(match.index>end)parts.push(value.slice(end,match.index));
    parts.push(index);
    end=match.index+chunk.length;
  }
  if(!parts.length){
    if(value.length>=4096)return [indexOf(value)];
    return value;
  }
  if(end<value.length){
    const tail=value.slice(end);
    parts.push(tail.length>=4096?indexOf(tail):tail);
  }
  // 将夹在媒体/样式块之间的大段 HTML 原文也一并纳入内容寻址，热刷新时无需重传未改页面。
  for(let i=0;i<parts.length;i++){
    if(typeof parts[i]==='string'&&parts[i].length>=4096)parts[i]=indexOf(parts[i]);
  }
  return parts;
}

let lastV2Sig=null,lastV2Result=null;

// 请求只声明此标签页仍持有的内容哈希；旧客户端继续接收原有项目 JSON，v1 客户端仅去重图片，v2 去重图片、脚本、样式、SVG 与页面正文。
export function packEditorProject(bundle,inventory,digest){
  const tokens=inventory.split(',');
  const version=tokens[0];
  const isV2=version==='v2';
  const limit=isV2?maxCachedAssets:48;
  const known=new Set(tokens.slice(1,limit+1));
  if(isV2&&bundle.sourcesSignature&&bundle.sourcesSignature===lastV2Sig&&lastV2Result){
    const body={...bundle};
    for(const field of fields)body[field]=lastV2Result.fields[field];
    const assets=lastV2Result.assets.map(([id,full,chunk])=>known.has(id)||known.has(full)?[id]:[id,chunk]);
    return assets.length?{body,assets}:bundle;
  }
  const indices=new Map(),assets=[],rawAssets=[],body={...bundle};
  function indexOf(chunk){
    if(indices.has(chunk))return indices.get(chunk);
    const index=assets.length,full=digest(chunk),id=isV2?full.slice(0,20):full;
    const hit=known.has(id)||(isV2&&known.has(full));
    assets.push(hit?[id]:[id,chunk]);
    if(isV2)rawAssets.push([id,full,chunk]);
    indices.set(chunk,index);
    return index;
  }
  const split=isV2?splitEditorValueV2:splitImageReferences;
  const packedFields={};
  for(const field of fields){
    packedFields[field]=Object.fromEntries(Object.entries(bundle[field]).map(([key,value])=>[key,split(value,indexOf)]));
    body[field]=packedFields[field];
  }
  if(isV2&&bundle.sourcesSignature){lastV2Sig=bundle.sourcesSignature;lastV2Result={fields:packedFields,assets:rawAssets};}
  return assets.length?{body,assets}:bundle;
}

export function createEditorImageCache(){
  let cache=new Map();
  return {request(){
    // 并发刷新可能按不同顺序返回；各响应只引用这次请求声明过的资源。
    const known=cache;
    return {
      headers:{[header]:['v2',...known.keys()].join(',')},
      decode(payload){
        if(!Array.isArray(payload.assets)||!payload.body){cache=new Map();return payload;}
        const {body,assets}=payload;
        const chunks=assets.map(([id,chunk])=>{
          const value=chunk??known.get(id);
          if(typeof value!=='string')throw new Error('编辑图片未完整载入');
          return value;
        });
        const resolve=part=>{
          if(typeof part==='string')return part;
          if(!Number.isInteger(part)||part<0||part>=chunks.length)throw new Error('编辑图片引用无效');
          return chunks[part];
        };
        for(const field of fields){
          for(const [key,parts] of Object.entries(body[field])){
            if(!Array.isArray(parts))continue;
            body[field][key]=parts.length===1?resolve(parts[0]):parts.map(resolve).join('');
          }
        }
        const next=new Map();
        let bytes=0;
        const largest=assets.map(([id],i)=>[id,chunks[i]]).sort((a,b)=>b[1].length-a[1].length);
        for(const [id,chunk] of largest){
          if(next.size===maxCachedAssets)break;
          if(bytes+chunk.length>cacheBudget)continue;
          bytes+=chunk.length;next.set(id,chunk);
        }
        cache=next;
        return body;
      }
    };
  }};
}
