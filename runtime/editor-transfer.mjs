import {splitImageReferences} from './artifact-codec.mjs';

const fields=['resources','fragments','images'];
const header='x-yuanxing-images';
const maxCachedImages=48;
const cacheBudget=24*1024*1024;

// 请求只声明此标签页仍持有的原图；旧客户端继续接收原有项目 JSON。
export function packEditorProject(bundle,inventory,digest){
  const known=new Set(inventory.split(',').slice(1,maxCachedImages+1));
  const indices=new Map(),assets=[],body={...bundle};
  function indexOf(image){
    if(indices.has(image))return indices.get(image);
    const index=assets.length,id=digest(image);
    assets.push(known.has(id)?[id]:[id,image]);
    indices.set(image,index);
    return index;
  }
  for(const field of fields){
    body[field]=Object.fromEntries(Object.entries(bundle[field]).map(([key,value])=>[key,splitImageReferences(value,indexOf)]));
  }
  return assets.length?{body,assets}:bundle;
}

export function createEditorImageCache(){
  let cache=new Map();
  return {request(){
    // 并发刷新可能按不同顺序返回；各响应只引用这次请求声明过的资源。
    const known=cache;
    return {
      headers:{[header]:['v1',...known.keys()].join(',')},
      decode(payload){
        if(!Array.isArray(payload.assets)||!payload.body){cache=new Map();return payload;}
        const {body,assets}=payload;
        const images=assets.map(([id,image])=>{
          const value=image??known.get(id);
          if(typeof value!=='string')throw new Error('编辑图片未完整载入');
          return value;
        });
        const resolve=part=>{
          if(typeof part==='string')return part;
          if(!Number.isInteger(part)||part<0||part>=images.length)throw new Error('编辑图片引用无效');
          return images[part];
        };
        for(const field of fields){
          for(const [key,parts] of Object.entries(body[field])){
            if(!Array.isArray(parts))continue;
            body[field][key]=parts.length===1?resolve(parts[0]):parts.map(resolve).join('');
          }
        }
        const next=new Map();
        let bytes=0;
        const largest=assets.map(([id],i)=>[id,images[i]]).sort((a,b)=>b[1].length-a[1].length);
        for(const [id,image] of largest){
          if(next.size===maxCachedImages)break;
          if(bytes+image.length>cacheBudget)continue;
          bytes+=image.length;next.set(id,image);
        }
        cache=next;
        return body;
      }
    };
  }};
}
