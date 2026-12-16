// 仅在导出副本中改写显示图片的地址。脚本、文档正文与项目文件保留原文。
import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {isStaticPng} from './share-png.mjs';

const pngPrefix='data:image/png;base64,';
const webpPrefix='data:image/webp;base64,';
const direct=/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;
const cache=new Map();
const cacheLimit=24*1024*1024;
const diskCacheLimit=128*1024*1024;
const cacheVersion='v4';
let cachedBytes=0;
let queue=Promise.resolve();
let cwebpChecked=false,cwebpAvailable=false;

function hasCwebp(){
  if(process.env.YUANXING_DISABLE_CWEBP==='1')return false;
  if(!cwebpChecked){
    cwebpChecked=true;
    try{const r=spawnSync('cwebp',['-version'],{stdio:'ignore',timeout:1500});cwebpAvailable=r.status===0;}
    catch{cwebpAvailable=false;}
  }
  return cwebpAvailable;
}

function diskCacheDir(){
  if(process.env.YUANXING_NO_DISK_CACHE==='1')return null;
  return process.env.YUANXING_CACHE_DIR||path.join(os.homedir(),'.yuanxing','cache','png');
}

function visitImages(text,visit){
  if(typeof text!=='string'||!text.includes(pngPrefix))return text;
  const display=url=>url.length>=21848&&url.length<45_000_000&&direct.test(url)?visit(url):url;
  if(text.startsWith(pngPrefix))return display(text);
  const css=style=>style.replace(/\/\*[\s\S]*?\*\/|url\(\s*(["']?)(data:image\/png;base64,[A-Za-z0-9+/]+=*)\1\s*\)/gi,(full,quote,url)=>url?full.replace(url,()=>display(url)):full);
  // 成对跳过原始文本元素，避免把脚本字符串或注释里的 <img> 当成页面元素。
  const tokens=/<!--[\s\S]*?(?:-->|$)|<(script|textarea|title|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)(?:<\/\1\s*>|$)|<([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  return text.replace(tokens,(tag,raw,body,name)=>{
    if(raw)return raw.toLowerCase()==='style'?tag.replace(body,()=>css(body)):tag;
    if(!name||!tag.includes(pngPrefix))return tag;
    return tag.replace(/(\s+)([^\s=<>/]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,(attr,space,key,equals,double,single,bare)=>{
      const value=double??single??bare;
      if(!value.includes(pngPrefix))return attr;
      key=key.toLowerCase();
      if(key==='src'&&name.toLowerCase()==='img')return attr.replace(value,()=>display(value));
      if(key==='style')return attr.replace(value,()=>css(value));
      return attr;
    });
  });
}

function runCwebp(input,args){
  return new Promise(resolve=>{
    const child=spawn('cwebp',[...args,'-quiet','-o','-','--','-'],{stdio:['pipe','pipe','ignore']});
    const chunks=[];let bytes=0,settled=false;
    const finish=val=>{if(settled)return;settled=true;resolve(val);};
    child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes<input.length)chunks.push(chunk);});
    child.once('error',()=>finish(null));
    child.once('close',code=>{
      if(code!==0||bytes===0||bytes>=input.length)return finish(null);
      const out=Buffer.concat(chunks,bytes);
      if(out.length<12||out.subarray(0,4).toString('ascii')!=='RIFF'||out.subarray(8,12).toString('ascii')!=='WEBP')return finish(null);
      finish(out);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}

function encodePngWorker(images,lightweight){
  const worker=new Worker(new URL('./share-png.mjs',import.meta.url),{execArgv:[],workerData:{sharePng:true,images,lightweight}});
  return new Promise((resolve,reject)=>{
    // Node 的 --watch 也会在这个端口上报依赖，只接收编码器自己的回复。
    worker.on('message',message=>{
      if(message?.type==='yuanxing:compressed-png')resolve(message.images);
    });
    worker.once('error',reject);
    worker.once('exit',()=>reject(new Error('图片压缩进程未返回结果')));
  });
}

async function encodePngParallel(inputs,lightweight){
  if(!inputs.length)return [];
  const cores=Math.max(1,(os.availableParallelism?os.availableParallelism():os.cpus().length)-1);
  const workers=Math.min(inputs.length,cores,6);
  if(workers<=1)return encodePngWorker(inputs,lightweight);
  const buckets=Array.from({length:workers},()=>({indices:[],images:[]}));
  inputs.forEach((buf,i)=>{const b=buckets[i%workers];b.indices.push(i);b.images.push(buf);});
  const results=new Array(inputs.length).fill(null);
  await Promise.all(buckets.map(async b=>{
    const out=await encodePngWorker(b.images,lightweight);
    b.indices.forEach((origIdx,j)=>{results[origIdx]=out[j];});
  }));
  return results;
}

async function mapPool(items,limit,fn){
  const out=new Array(items.length);let next=0;
  const run=async()=>{while(next<items.length){const i=next++;out[i]=await fn(items[i],i);}};
  await Promise.all(Array.from({length:Math.min(limit,items.length)},run));
  return out;
}

async function readDiskCache(dir,key){
  if(!dir)return undefined;
  try{
    const raw=await fs.readFile(path.join(dir,key+'.cache'),'utf8');
    return raw;
  }catch{return undefined;}
}

let pruneScheduled=false;
async function writeDiskCache(dir,key,value){
  if(!dir)return;
  try{
    await fs.mkdir(dir,{recursive:true});
    const target=path.join(dir,key+'.cache');
    const tmp=target+'.'+process.pid+'.'+Math.random().toString(36).slice(2,8)+'.tmp';
    await fs.writeFile(tmp,value,{mode:0o600});
    await fs.rename(tmp,target);
    if(!pruneScheduled){
      pruneScheduled=true;
      setTimeout(()=>{pruneScheduled=false;pruneDiskCache(dir).catch(()=>{});},2000).unref?.();
    }
  }catch{}
}

async function pruneDiskCache(dir){
  const names=(await fs.readdir(dir)).filter(n=>n.endsWith('.cache'));
  if(names.length<32)return;
  const stats=await Promise.all(names.map(async n=>{try{const s=await fs.stat(path.join(dir,n));return {n,size:s.size,mtime:s.mtimeMs};}catch{return null;}}));
  const valid=stats.filter(Boolean).sort((a,b)=>a.mtime-b.mtime);
  let total=valid.reduce((s,e)=>s+e.size,0);
  for(const e of valid){if(total<=diskCacheLimit)break;total-=e.size;await fs.rm(path.join(dir,e.n),{force:true}).catch(()=>{});}
}

async function encodeBatch(inputs,lightweight){
  const useWebp=hasCwebp();
  if(!useWebp){
    const pngs=await encodePngParallel(inputs,lightweight);
    return pngs.map(buf=>buf?pngPrefix+Buffer.from(buf).toString('base64'):'');
  }
  const cores=Math.max(2,Math.min(6,(os.availableParallelism?os.availableParallelism():os.cpus().length)));
  const fallbackIndices=[],fallbackInputs=[];
  const results=await mapPool(inputs,cores,async(buf,idx)=>{
    if(!isStaticPng(buf))return '';
    // 轻量导出并行比较 WebP 高清锐利模式(q90 + sharp_yuv)与无损，兼顾 UI 文字清晰度与极限体积；原画质仅用无损 WebP 并与无损 PNG 取最小。
    if(lightweight){
      const [lossy,lossless]=await Promise.all([runCwebp(buf,['-q','90','-m','4','-sharp_yuv']),runCwebp(buf,['-lossless','-z','4'])]);
      const best=lossy&&lossless?(lossy.length<=lossless.length?lossy:lossless):(lossy||lossless);
      if(best&&best.length<buf.length)return webpPrefix+best.toString('base64');
    }else{
      const lossless=await runCwebp(buf,['-lossless','-z','4']);
      if(lossless&&lossless.length<buf.length)return webpPrefix+lossless.toString('base64');
    }
    fallbackIndices.push(idx);fallbackInputs.push(buf);
    return '';
  });
  if(fallbackInputs.length){
    const pngs=await encodePngParallel(fallbackInputs,lightweight);
    fallbackIndices.forEach((idx,j)=>{if(pngs[j])results[idx]=pngPrefix+Buffer.from(pngs[j]).toString('base64');});
  }
  return results;
}

async function compress(urls,lightweight){
  const replacements=new Map(),missing=[];
  const useWebp=hasCwebp(),dir=diskCacheDir();
  const modeTag=`${cacheVersion}:${useWebp?'webp':'png'}:${lightweight?'share':'exact'}`;
  for(const url of urls){
    const hash=createHash('sha256').update(url).digest('hex');
    const key=`${modeTag}:${hash}`;
    if(cache.has(key)){
      const value=cache.get(key);
      cache.delete(key);cache.set(key,value);
      replacements.set(url,value||url);
    }else{
      const diskKey=createHash('sha256').update(key).digest('hex').slice(0,32);
      const diskValue=await readDiskCache(dir,diskKey);
      if(diskValue!==undefined){
        replacements.set(url,diskValue||url);
        rememberInMemory(key,diskValue);
      }else{
        missing.push({key,diskKey,url});
      }
    }
  }
  if(!missing.length)return replacements;
  const inputs=missing.map(({url})=>Buffer.from(url.slice(pngPrefix.length),'base64'));
  const outputs=await encodeBatch(inputs,lightweight);
  await Promise.all(missing.map(async({key,diskKey,url},index)=>{
    const value=outputs[index]||'';
    replacements.set(url,value||url);
    rememberInMemory(key,value);
    if(value.length<=cacheLimit)await writeDiskCache(dir,diskKey,value);
  }));
  return replacements;
}

function rememberInMemory(key,value){
  if(value.length>cacheLimit)return;
  cache.set(key,value);cachedBytes+=value.length;
  while(cachedBytes>cacheLimit||cache.size>160){
    const oldest=cache.keys().next().value;
    cachedBytes-=cache.get(oldest).length;cache.delete(oldest);
  }
}

export async function optimizeShareImages(sections,lightweight){
  const urls=new Set();
  for(const section of sections)for(const text of Object.values(section))visitImages(text,url=>{urls.add(url);return url;});
  if(!urls.size)return;
  // 多个项目同时导出时，复用近期结果并限制正在解码的图片批次。
  const job=queue.then(()=>compress(urls,lightweight));
  queue=job.then(()=>{},()=>{});
  const replacements=await job;
  for(const section of sections)for(const [key,text] of Object.entries(section)){
    section[key]=visitImages(text,url=>replacements.get(url)??url);
  }
}
