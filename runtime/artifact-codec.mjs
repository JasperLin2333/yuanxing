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

// 压缩前把跨页重复的图片、样式、公共 HTML 块、SVG 及研发清单/PRD 重复段落提取进共享资产池（突破 gzip 32KB 窗口），解码协议保持 gzip-base64-assets-v1 不变。
function shareArtifactImages(artifact){
  if(!artifact.files)return null;
  const assets=[],indices=new Map();
  let reused=0;
  const intern=chunk=>{
    let index=indices.get(chunk);
    if(index===undefined){index=assets.length;assets.push(chunk);indices.set(chunk,index);}
    else reused+=chunk.length;
    return index;
  };
  const blobRe=/data:image\/[\w.+-]+;base64,[a-z0-9+/]+=*|<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
  const svgRe=/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi;
  const tagSplitRe=/(?=<\/?(?:div|section|header|footer|nav|aside|main|dialog|article|ul|ol|li|table|thead|tbody|tr|td|th|form|fieldset|label|button|template|script|p|h[1-6])\b)/i;
  const splitUnits=str=>{
    const out=[];
    for(const line of str.split(/(?<=\n)/)){
      if(!line)continue;
      if(line.length>512){
        for(const sub of line.split(tagSplitRe))if(sub)out.push(sub);
      }else out.push(line);
    }
    return out;
  };
  // Pass 1：先拆分大图片与 <style>（不提前切碎 <svg>，保留完整可合并的 HTML 块）。
  const firstPass={};
  const fileEntries=Object.entries(artifact.files);
  for(const [key,value] of fileEntries){
    if(typeof value!=='string'||value.length<256){firstPass[key]=[value];continue;}
    const parts=[];let end=0;
    for(const match of value.matchAll(blobRe)){
      const chunk=match[0];
      if(chunk.length<128)continue;
      if(match.index>end)parts.push(value.slice(end,match.index));
      parts.push(intern(chunk));
      end=match.index+chunk.length;
    }
    if(!parts.length)firstPass[key]=[value];
    else{if(end<value.length)parts.push(value.slice(end));firstPass[key]=parts;}
  }
  // Pass 2：跨文件整块/整行超长连续段去重（如整段侧边栏、会话列、导航栏连同内嵌 SVG 一次性折叠为单个索引）。
  const secondPass={};
  if(fileEntries.length>=2){
    const freq=new Map(),segLists={};
    for(const [key,parts] of Object.entries(firstPass)){
      const list=[];
      for(const part of parts){
        if(typeof part!=='string'){list.push(part);continue;}
        for(const seg of splitUnits(part)){
          list.push(seg);
          if(seg.length>=24)freq.set(seg,(freq.get(seg)||0)+1);
        }
      }
      segLists[key]=list;
    }
    const superFreq=new Map(),grouped={};
    for(const [key,list] of Object.entries(segLists)){
      const out=[];let run='';
      const flush=()=>{if(!run)return;out.push({run});superFreq.set(run,(superFreq.get(run)||0)+1);run='';};
      for(const item of list){
        if(typeof item==='number'){flush();out.push(item);continue;}
        if(item.length>=24&&(freq.get(item)||0)>=2){run+=item;}
        else{flush();if(out.length&&typeof out[out.length-1]==='string')out[out.length-1]+=item;else out.push(item);}
      }
      flush();
      grouped[key]=out;
    }
    for(const [key,list] of Object.entries(grouped)){
      const out=[];
      const pushStr=s=>{if(out.length&&typeof out[out.length-1]==='string')out[out.length-1]+=s;else out.push(s);};
      for(const item of list){
        if(typeof item==='number')out.push(item);
        else if(typeof item==='string')pushStr(item);
        else if((superFreq.get(item.run)||0)>=2&&item.run.length>=64)out.push(intern(item.run));
        else for(const seg of splitUnits(item.run)){
          if(seg.length>=64&&(freq.get(seg)||0)>=2)out.push(intern(seg));
          else pushStr(seg);
        }
      }
      secondPass[key]=out;
    }
  }else{
    for(const [key,parts] of Object.entries(firstPass))secondPass[key]=parts;
  }
  // Pass 3：仅对未命中的剩余 HTML 字符串提取跨页重复的 <svg>。
  const svgFreq=new Map();
  for(const parts of Object.values(secondPass)){
    for(const part of parts){
      if(typeof part!=='string'||part.length<128||!part.includes('<svg'))continue;
      for(const match of part.matchAll(svgRe)){
        const chunk=match[0];
        if(chunk.length>=128)svgFreq.set(chunk,(svgFreq.get(chunk)||0)+1);
      }
    }
  }
  const finalFiles={};
  for(const [key,parts] of Object.entries(secondPass)){
    const out=[];
    const pushStr=s=>{if(!s)return;if(out.length&&typeof out[out.length-1]==='string')out[out.length-1]+=s;else out.push(s);};
    for(const part of parts){
      if(typeof part!=='string'){out.push(part);continue;}
      if(part.length<128||!part.includes('<svg')){pushStr(part);continue;}
      let end=0;
      for(const match of part.matchAll(svgRe)){
        const chunk=match[0];
        if(chunk.length<128||(svgFreq.get(chunk)||0)<2)continue;
        if(match.index>end)pushStr(part.slice(end,match.index));
        out.push(intern(chunk));
        end=match.index+chunk.length;
      }
      if(end<part.length)pushStr(part.slice(end));
    }
    finalFiles[key]=out.length===1&&typeof out[0]==='string'?out[0]:out;
  }
  const body={...artifact,files:finalFiles};
  // Pass 4：对研发清单 logic.text、需求正文 documentSources 与规则 rules 做跨条段落去重，消除 PRD 章节被多节点重复打包。
  const textSlots=[];
  if(Array.isArray(artifact.manifest?.requirements)){
    body.manifest={...artifact.manifest,requirements:artifact.manifest.requirements.map(req=>{
      if(!Array.isArray(req?.logic))return req;
      const logic=req.logic.map(item=>item&&typeof item==='object'?{...item}:item);
      for(const item of logic)if(item&&typeof item.text==='string'&&item.text.length>=128)textSlots.push({get:()=>item.text,set:v=>{item.text=v;}});
      return {...req,logic};
    })};
  }
  if(artifact.yuanxing){
    const yx={...artifact.yuanxing};
    if(artifact.yuanxing.images){
      const imgFields={};
      for(const [key,value] of Object.entries(artifact.yuanxing.images)){
        if(typeof value==='string'&&value.length>=128&&/^data:image\//i.test(value))imgFields[key]=[intern(value)];
        else imgFields[key]=value;
      }
      yx.images=imgFields;
    }
    if(artifact.yuanxing.documentSources){
      const ds={...artifact.yuanxing.documentSources};
      for(const [key,value] of Object.entries(ds))if(typeof value==='string'&&value.length>=128)textSlots.push({get:()=>ds[key],set:v=>{ds[key]=v;}});
      yx.documentSources=ds;
    }
    if(artifact.yuanxing.model?.rules){
      const rules={...artifact.yuanxing.model.rules};
      for(const [key,value] of Object.entries(rules))if(typeof value==='string'&&value.length>=128)textSlots.push({get:()=>rules[key],set:v=>{rules[key]=v;}});
      yx.model={...artifact.yuanxing.model,rules};
    }
    body.yuanxing=yx;
  }
  if(textSlots.length>=2){
    const lineFreq=new Map();
    const slotLines=textSlots.map(slot=>{
      const lines=slot.get().split(/(?<=\n)/);
      for(const line of lines)if(line.length>=20)lineFreq.set(line,(lineFreq.get(line)||0)+1);
      return lines;
    });
    const runFreq=new Map();
    const slotGrouped=slotLines.map(lines=>{
      const out=[];let run='';
      const flush=()=>{if(!run)return;out.push({run});runFreq.set(run,(runFreq.get(run)||0)+1);run='';};
      for(const line of lines){
        if(line.length>=20&&(lineFreq.get(line)||0)>=2)run+=line;
        else{flush();if(out.length&&typeof out[out.length-1]==='string')out[out.length-1]+=line;else out.push(line);}
      }
      flush();return out;
    });
    slotGrouped.forEach((list,idx)=>{
      const out=[];let changed=false;
      const pushStr=s=>{if(out.length&&typeof out[out.length-1]==='string')out[out.length-1]+=s;else out.push(s);};
      for(const item of list){
        if(typeof item==='string')pushStr(item);
        else if((runFreq.get(item.run)||0)>=2&&item.run.length>=64){out.push(intern(item.run));changed=true;}
        else{
          for(const line of item.run.split(/(?<=\n)/)){
            if(line.length>=64&&(lineFreq.get(line)||0)>=2){out.push(intern(line));changed=true;}
            else pushStr(line);
          }
        }
      }
      if(changed)textSlots[idx].set(out);
    });
  }
  return reused>=4096?{body,assets}:null;
}

export function artifactEncodingCandidates(artifact,{legacy=false}={}){
  const encoder=new TextEncoder(),raw=encoder.encode(JSON.stringify(artifact));
  if(raw.length<65536)return [];
  const shared=!legacy&&shareArtifactImages(artifact);
  if(shared){
    const sharedBytes=encoder.encode(JSON.stringify(shared));
    if(sharedBytes.length<raw.length*.9){
      return [{encoding:'gzip-base64-assets-v1',bytes:sharedBytes,rawLength:raw.length}];
    }
    return [{encoding:'gzip-base64',bytes:raw,rawLength:raw.length},{encoding:'gzip-base64-assets-v1',bytes:sharedBytes,rawLength:raw.length}];
  }
  return [{encoding:'gzip-base64',bytes:raw,rawLength:raw.length}];
}

// Base64 长度可以从压缩字节数精确得到，只为最后采用的编码分配字符串。
export function smallestArtifactEncoding(artifact,candidates,compressed,toBase64){
  let best=-1,min=candidates[0]?.rawLength??candidates[0]?.bytes.length;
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
  const restoreParts=parts=>{
    if(typeof parts==='string')return parts;
    if(!Array.isArray(parts))throw new Error('离线共享图片分段无效');
    return parts.map(part=>{
      if(typeof part==='string')return part;
      if(!Number.isInteger(part)||part<0||part>=assets.length)throw new Error('离线共享图片引用无效');
      return assets[part];
    }).join('');
  };
  for(const fields of [body.files,body.yuanxing?.images||{},body.yuanxing?.documentSources||{},body.yuanxing?.model?.rules||{}]){
    for(const [key,parts] of Object.entries(fields))if(typeof parts!=='string')fields[key]=restoreParts(parts);
  }
  if(Array.isArray(body.manifest?.requirements)){
    for(const req of body.manifest.requirements){
      if(!Array.isArray(req?.logic))continue;
      for(const item of req.logic)if(item&&Array.isArray(item.text))item.text=restoreParts(item.text);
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
