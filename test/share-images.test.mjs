import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {deflateSync,inflateSync,gunzipSync} from 'node:zlib';
import {optimizePng} from '../runtime/share-png.mjs';
import {optimizeShareImages} from '../runtime/share-images.mjs';
import {standalone} from '../runtime/server.mjs';
import {decodeExportArtifact,restoreExportBoot} from '../runtime/export-data.mjs';

const width=160,height=48,prefix='data:image/png;base64,';
function chunk(type,data){
  const body=Buffer.concat([Buffer.from(type),data]),out=Buffer.alloc(data.length+12);
  out.writeUInt32BE(data.length);body.copy(out,4);
  let crc=0xffffffff;
  for(const byte of body){
    crc^=byte;
    for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  out.writeUInt32BE((~crc)>>>0,out.length-4);
  return out;
}
function sample({diagram=false,animated=false,gradient=false}={}){
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  const rows=Buffer.alloc(height*(1+4*width));
  let seed=41;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const offset=y*(4*width+1)+1+4*x;
    rows.set(diagram?[x%2?123:245,12,27,255]:gradient?[x,y,x*y%256,(2*x+y)%256]:[seed>>>24,(seed>>>16)&255,(seed>>>8)&255,(2*x+y)%256],offset);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),...(animated?[chunk('acTL',Buffer.from('0000000100000000','hex'))]:[]),chunk('IDAT',deflateSync(rows,{level:0})),chunk('IEND',Buffer.alloc(0))]);
}
function rgba(png){
  let idat;
  for(let i=8;i<png.length;){
    const size=png.readUInt32BE(i);
    if(png.toString('ascii',i+4,i+8)==='IDAT')idat=png.subarray(i+8,i+8+size);
    i+=size+12;
  }
  const data=inflateSync(idat),channels=png[25]===6?4:3,stride=width*channels,rgba=[];
  for(let y=0;y<height;y++){
    const base=y*(stride+1),filter=data[base];
    for(let x=0;x<stride;x++){
      const at=base+x+1,left=x>=channels?data[at-channels]:0,up=y?data[at-stride-1]:0,corner=y&&x>=channels?data[at-stride-1-channels]:0;
      const p=left+up-corner,choices=[left,up,corner],distance=choices.map(value=>Math.abs(p-value));
      const paeth=choices[distance.indexOf(Math.min(...distance))];
      data[at]+=[0,left,up,Math.floor((left+up)/2),paeth][filter];
      rgba.push(data[at]);
      if(channels===3&&x%3===2)rgba.push(255);
    }
  }
  return rgba;
}
test('原画质逐像素可还原，轻量版限制色差并保留透明度、简单图与动画',()=>{
  const png=sample(),exact=optimizePng(png),light=optimizePng(png,{lightweight:true});
  assert.ok(exact.length<png.length);assert.ok(light.length<exact.length);
  const original=rgba(png);assert.deepEqual(rgba(exact),original);
  const deltas=rgba(light).map((v,i)=>Math.abs(v-original[i]));
  assert.ok(deltas.includes(8));assert.ok(deltas.every((d,i)=>d<=(i%4===3?0:8)));
  const diagram=sample({diagram:true}),small=optimizePng(diagram,{lightweight:true});
  assert.equal(small[25],2);assert.deepEqual(rgba(small),rgba(diagram));
  const gradient=sample({gradient:true});assert.deepEqual(optimizePng(gradient,{lightweight:true}),optimizePng(gradient));
  const animation=sample({animated:true});assert.equal(optimizePng(animation,{lightweight:true}),animation);
  const damaged=Buffer.from(png);damaged[42]^=1;assert.equal(optimizePng(damaged),damaged);
});
test('仅替换展示图片，HTML 脚本、注释、事件和开发数据保留原文',async()=>{
  const png=sample(),url=prefix+png.toString('base64');
  const untouched='<script>const image=\'<img src="'+url+'">\';</script><!-- <img src="'+url+'"> --><textarea><img src="'+url+'"></textarea><button data-src="'+url+'" onclick=\'show("'+url+'")\'>查看</button>';
  const show=value=>'<img src="'+value+'"><style>.photo{background:url('+value+')}</style><div style="background:url('+value+')"></div>';
  const section={direct:url,html:untouched+show(url)};
  await optimizeShareImages([section],true);
  assert.match(section.direct,/^data:image\/(png|webp);base64,/);
  assert.ok(section.direct.length<url.length);
  assert.ok(section.html===untouched+show(section.direct));
});
test('默认轻量、原画质及旧版导出从同一素材生成，原件可由旧版导出取回',async()=>{
  const png=sample(),url=prefix+png.toString('base64');
  const bundle={model:{version:1,title:'图片',modules:[{id:'main',title:'首页',entry:'n'}],nodes:[{id:'n',module:'main',kind:'image',path:'assets/p.png',title:'图',x:0,y:0,width,height}],edges:[],annotations:[]},resources:{n:url},fragments:{},images:{}};
  const results={};
  for(const [name,flags] of [['default',{}],['lossless',{lightweight:false}],['lightweight',{lightweight:true}],['legacy',{legacy:true}]]){
    const html=await standalone(bundle,flags);
    const artifact=decodeExportArtifact(JSON.parse(html.match(/<script[^>]*id="yuanxing-artifact"[^>]*>(.*?)<\/script>/s)[1]),gunzipSync);
    const boot=restoreExportBoot(JSON.parse(html.match(/<script>globalThis.YUANXING_BOOT=(.*?);<\/script>/s)[1]),artifact);
    results[name]=boot.bundle.resources.n;
    assert.ok(bundle.resources.n===url);
  }
  assert.equal(results.legacy,url);
  assert.equal(results.default,results.lightweight);
  assert.match(results.lightweight,/^data:image\/(png|webp);base64,/);
  assert.match(results.lossless,/^data:image\/(png|webp);base64,/);
  assert.ok(results.lightweight.length<url.length);
  assert.ok(results.lossless.length<url.length);
  assert.ok(results.lightweight.length<=results.lossless.length);
});
test('禁用 cwebp 时自动回退到纯 JS 并行 PNG 压缩并保留完全等价结果',()=>{
  const moduleURL=new URL('../runtime/share-images.mjs',import.meta.url);
  const pngURL=new URL('../runtime/share-png.mjs',import.meta.url);
  const script=`import fs from 'node:fs';import {optimizeShareImages} from ${JSON.stringify(moduleURL.href)};import {optimizePng} from ${JSON.stringify(pngURL.href)};
    const url=fs.readFileSync(0,'utf8'),buf=Buffer.from(url.slice('data:image/png;base64,'.length),'base64');
    const expected='data:image/png;base64,'+optimizePng(buf,{lightweight:true}).toString('base64');
    const section={image:url};await optimizeShareImages([section],true);
    if(section.image!==expected)process.exitCode=1;`;
  const result=spawnSync(process.execPath,['--input-type=module','--eval',script],{
    env:{...process.env,YUANXING_DISABLE_CWEBP:'1',YUANXING_NO_DISK_CACHE:'1'},input:prefix+sample().toString('base64'),encoding:'utf8'
  });
  assert.equal(result.status,0,result.stderr);
});

test('工作台自动重载时，依赖通告不能代替图片压缩结果',()=>{
  const moduleURL=new URL('../runtime/share-images.mjs',import.meta.url);
  const script=`import fs from 'node:fs';import {optimizeShareImages} from ${JSON.stringify(moduleURL.href)};
    const before=fs.readFileSync(0,'utf8'),section={image:before};
    await optimizeShareImages([section],true);
    if(section.image===before)process.exitCode=1;`;
  const result=spawnSync(process.execPath,['--input-type=module','--eval',script],{
    env:{...process.env,WATCH_REPORT_DEPENDENCIES:'1'},input:prefix+sample().toString('base64'),encoding:'utf8'
  });
  assert.equal(result.status,0,result.stderr);
});
