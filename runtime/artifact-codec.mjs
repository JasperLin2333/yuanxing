export function splitImageReferences(value,indexOf){
  if(typeof value!=='string'||value.length<4096)return value;
  const parts=[];
  let end=0;
  for(const match of value.matchAll(/data:image\/[\w.+-]+;base64,[a-z0-9+/]+=*/gi)){
    const image=match[0];
    if(image.length<4096)continue;
    const index=indexOf(image);
    if(match.index>end)parts.push(value.slice(end,match.index));
    parts.push(index);
    end=match.index+image.length;
  }
  if(!parts.length)return value;
  if(end<value.length)parts.push(value.slice(end));
  return parts;
}

// 压缩前把页面和说明中重复的 Base64 图片提取出来，解码时恢复原始字符串。
function shareArtifactImages(artifact){
  const assets=[],indices=new Map();
  let reused=0;
  function split(value){
    return splitImageReferences(value,image=>{
      let index=indices.get(image);
      if(index===undefined){index=assets.length;assets.push(image);indices.set(image,index);}
      else reused+=image.length;
      return index;
    });
  }
  const splitFields=fields=>Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,split(value)]));
  if(!artifact.files)return null;
  const body={...artifact,files:splitFields(artifact.files)};
  if(artifact.yuanxing?.images)body.yuanxing={...artifact.yuanxing,images:splitFields(artifact.yuanxing.images)};
  return reused>=4096?{body,assets}:null;
}

export function artifactEncodingCandidates(artifact,{legacy=false}={}){
  const encoder=new TextEncoder(),raw=encoder.encode(JSON.stringify(artifact));
  if(raw.length<65536)return [];
  const candidates=[{encoding:'gzip-base64',bytes:raw}];
  const shared=!legacy&&shareArtifactImages(artifact);
  if(shared)candidates.push({encoding:'gzip-base64-assets-v1',bytes:encoder.encode(JSON.stringify(shared))});
  return candidates;
}

// Base64 长度可以从压缩字节数精确得到，只为最后采用的编码分配字符串。
export function smallestArtifactEncoding(artifact,candidates,compressed,toBase64){
  let best=-1,min=candidates[0]?.bytes.length;
  for(let i=0;i<candidates.length;i++){
    const header=JSON.stringify({encoding:candidates[i].encoding,data:''}).length;
    const size=header+4*Math.ceil(compressed[i].length/3);
    if(size<min){min=size;best=i;}
  }
  return best<0?artifact:{encoding:candidates[best].encoding,data:toBase64(compressed[best])};
}

export function decodeExportArtifact(artifact,gunzip=globalThis.fflate?.gunzipSync){
  if(!artifact?.encoding)return artifact;
  const shared=artifact.encoding==='gzip-base64-assets-v1';
  if((!shared&&artifact.encoding!=='gzip-base64')||typeof artifact.data!=='string')throw new Error('离线数据编码不支持');
  if(typeof gunzip!=='function')throw new Error('离线解压器缺失');
  let bytes;
  if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(artifact.data);
  else{
    const binary=atob(artifact.data);bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  }
  const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(gunzip(bytes)));
  if(!shared)return payload;
  const {body,assets}=payload;
  if(!body?.files||!Array.isArray(assets)||!assets.every(value=>typeof value==='string'))throw new Error('离线共享图片数据无效');
  for(const fields of [body.files,body.yuanxing?.images||{}]){
    for(const [key,parts] of Object.entries(fields)){
      if(typeof parts==='string')continue;
      if(!Array.isArray(parts))throw new Error('离线共享图片分段无效');
      fields[key]=parts.map(part=>{
        if(typeof part==='string')return part;
        if(!Number.isInteger(part)||part<0||part>=assets.length)throw new Error('离线共享图片引用无效');
        return assets[part];
      }).join('');
    }
  }
  return body;
}

export function encodeOfflineArtifact(artifact,options){
  const candidates=artifactEncodingCandidates(artifact,options);
  const compressed=candidates.map(({bytes})=>globalThis.fflate.gzipSync(bytes,{level:9}));
  return smallestArtifactEncoding(artifact,candidates,compressed,browserBase64);
}

function browserBase64(zipped){
  if(typeof zipped.toBase64==='function')return zipped.toBase64();
  const chunks=[];
  for(let i=0;i<zipped.length;i+=8192)chunks.push(String.fromCharCode(...zipped.subarray(i,i+8192)));
  return btoa(chunks.join(''));
}
