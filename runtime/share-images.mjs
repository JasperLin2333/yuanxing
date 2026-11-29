// 仅在导出副本中改写显示图片的地址。脚本、文档正文与项目文件保留原文。
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';

const prefix='data:image/png;base64,';
const direct=/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;
const cache=new Map();
const cacheLimit=16*1024*1024;
let cachedBytes=0;
let queue=Promise.resolve();

function visitImages(text,visit){
  if(typeof text!=='string'||!text.includes(prefix))return text;
  const display=url=>url.length>=21848&&url.length<45_000_000&&direct.test(url)?visit(url):url;
  if(text.startsWith(prefix))return display(text);
  const css=style=>style.replace(/\/\*[\s\S]*?\*\/|url\(\s*(["']?)(data:image\/png;base64,[A-Za-z0-9+/]+=*)\1\s*\)/gi,(full,quote,url)=>url?full.replace(url,()=>display(url)):full);
  // 成对跳过原始文本元素，避免把脚本字符串或注释里的 <img> 当成页面元素。
  const tokens=/<!--[\s\S]*?(?:-->|$)|<(script|textarea|title|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)(?:<\/\1\s*>|$)|<([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  return text.replace(tokens,(tag,raw,body,name)=>{
    if(raw)return raw.toLowerCase()==='style'?tag.replace(body,()=>css(body)):tag;
    if(!name||!tag.includes(prefix))return tag;
    return tag.replace(/(\s+)([^\s=<>/]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,(attr,space,key,equals,double,single,bare)=>{
      const value=double??single??bare;
      if(!value.includes(prefix))return attr;
      key=key.toLowerCase();
      if(key==='src'&&name.toLowerCase()==='img')return attr.replace(value,()=>display(value));
      if(key==='style')return attr.replace(value,()=>css(value));
      return attr;
    });
  });
}

function encode(images,lightweight){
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

async function compress(urls,lightweight){
  const replacements=new Map(),missing=[];
  for(const url of urls){
    const key=(lightweight?'share:':'exact:')+createHash('sha256').update(url).digest('hex');
    if(cache.has(key)){
      const value=cache.get(key);
      cache.delete(key);cache.set(key,value);
      replacements.set(url,value||url);
    }else missing.push({key,url});
  }
  if(!missing.length)return replacements;
  const inputs=missing.map(({url})=>Buffer.from(url.slice(prefix.length),'base64'));
  const outputs=await encode(inputs,lightweight);
  for(const [index,{key,url}] of missing.entries()){
    const value=outputs[index]?prefix+Buffer.from(outputs[index]).toString('base64'):'';
    replacements.set(url,value||url);
    if(value.length>cacheLimit)continue;
    cache.set(key,value);cachedBytes+=value.length;
    while(cachedBytes>cacheLimit||cache.size>128){
      const oldest=cache.keys().next().value;
      cachedBytes-=cache.get(oldest).length;cache.delete(oldest);
    }
  }
  return replacements;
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
