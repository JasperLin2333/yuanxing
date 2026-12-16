// 仅处理常见的 8 位静态 RGB/RGBA PNG。其他格式、动画和不认识的块交还原图。
import zlib,{inflateSync,deflateSync} from 'node:zlib';
import {isMainThread,parentPort,workerData} from 'node:worker_threads';

const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const metadata=new Set(['sRGB','gAMA','cHRM','iCCP','pHYs','eXIf','tEXt','zTXt','iTXt','tIME','bKGD','cICP']);
const droppableChunks=new Set(['iDOT']);
const nativeCrc32=typeof zlib.crc32==='function'?zlib.crc32:null;
const crcTable=nativeCrc32?null:Uint32Array.from({length:256},(_,i)=>{
  for(let bit=0;bit<8;bit++)i=(i>>>1)^((i&1)?0xedb88320:0);
  return i>>>0;
});
function checksum(bytes){
  if(nativeCrc32)return nativeCrc32(bytes)>>>0;
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function makeChunk(type,data){
  const chunk=Buffer.allocUnsafe(data.length+12);
  chunk.writeUInt32BE(data.length);chunk.write(type,4,4,'ascii');data.copy(chunk,8);
  chunk.writeUInt32BE(checksum(chunk.subarray(4,-4)),chunk.length-4);
  return chunk;
}
function decodeRows(packed,width,height,channels){
  const stride=width*channels,rowSize=stride+1;
  const bytes=inflateSync(packed,{maxOutputLength:rowSize*height});
  if(bytes.length!==rowSize*height)return;
  const pixels=Buffer.allocUnsafe(stride*height);
  for(let y=0;y<height;y++){
    const row=y*rowSize,srcBase=row+1,start=y*stride,filter=bytes[row];
    if(filter===0){
      bytes.copy(pixels,start,srcBase,srcBase+stride);
    }else if(filter===1){
      for(let x=0;x<channels;x++)pixels[start+x]=bytes[srcBase+x];
      for(let x=channels;x<stride;x++)pixels[start+x]=(bytes[srcBase+x]+pixels[start+x-channels])&255;
    }else if(filter===2){
      if(!y)bytes.copy(pixels,start,srcBase,srcBase+stride);
      else{const upBase=start-stride;for(let x=0;x<stride;x++)pixels[start+x]=(bytes[srcBase+x]+pixels[upBase+x])&255;}
    }else if(filter===3){
      if(!y){
        for(let x=0;x<channels;x++)pixels[start+x]=bytes[srcBase+x];
        for(let x=channels;x<stride;x++)pixels[start+x]=(bytes[srcBase+x]+(pixels[start+x-channels]>>>1))&255;
      }else{
        const upBase=start-stride;
        for(let x=0;x<channels;x++)pixels[start+x]=(bytes[srcBase+x]+(pixels[upBase+x]>>>1))&255;
        for(let x=channels;x<stride;x++)pixels[start+x]=(bytes[srcBase+x]+((pixels[start+x-channels]+pixels[upBase+x])>>>1))&255;
      }
    }else if(filter===4){
      if(!y){
        for(let x=0;x<channels;x++)pixels[start+x]=bytes[srcBase+x];
        for(let x=channels;x<stride;x++)pixels[start+x]=(bytes[srcBase+x]+pixels[start+x-channels])&255;
      }else{
        const upBase=start-stride;
        for(let x=0;x<channels;x++)pixels[start+x]=(bytes[srcBase+x]+pixels[upBase+x])&255;
        for(let x=channels;x<stride;x++){
          const a=pixels[start+x-channels],b=pixels[upBase+x],c=pixels[upBase+x-channels];
          const p=a+b-c;
          let da=p-a;if(da<0)da=-da;
          let db=p-b;if(db<0)db=-db;
          let dc=p-c;if(dc<0)dc=-dc;
          const pr=da<=db&&da<=dc?a:db<=dc?b:c;
          pixels[start+x]=(bytes[srcBase+x]+pr)&255;
        }
      }
    }else return;
  }
  return pixels;
}

// 对每行计算 PNG 五种滤波方式的残差，选绝对值之和最小的一行交给 DEFLATE。
const byteCost=Uint8Array.from({length:256},(_,v)=>Math.min(v,256-v));
const quantLevels=Uint8Array.from({length:256},(_,v)=>Math.min(255,Math.round(v/16)*16));
function filterRows(pixels,width,height,channels){
  const stride=width*channels,rows=Buffer.allocUnsafe((stride+1)*height);
  const sub=Buffer.allocUnsafe(stride),up=Buffer.allocUnsafe(stride),avg=Buffer.allocUnsafe(stride),paethRow=Buffer.allocUnsafe(stride);
  for(let y=0;y<height;y++){
    const start=y*stride,upBase=start-stride;
    let s0=0,s1=0,s2=0,s3=0,s4=0;
    if(!y){
      for(let x=0;x<channels;x++){
        const v=pixels[start+x],c=byteCost[v];
        sub[x]=v;up[x]=v;avg[x]=v;paethRow[x]=v;
        s0+=c;s1+=c;s2+=c;s3+=c;s4+=c;
      }
      for(let x=channels;x<stride;x++){
        const v=pixels[start+x],left=pixels[start+x-channels];
        const dSub=(v-left)&255,dAvg=(v-(left>>>1))&255;
        sub[x]=dSub;up[x]=v;avg[x]=dAvg;paethRow[x]=dSub;
        s0+=byteCost[v];s1+=byteCost[dSub];s2+=byteCost[v];s3+=byteCost[dAvg];s4+=byteCost[dSub];
      }
    }else{
      for(let x=0;x<channels;x++){
        const v=pixels[start+x],above=pixels[upBase+x];
        const dUp=(v-above)&255,dAvg=(v-(above>>>1))&255;
        sub[x]=v;up[x]=dUp;avg[x]=dAvg;paethRow[x]=dUp;
        s0+=byteCost[v];s1+=byteCost[v];s2+=byteCost[dUp];s3+=byteCost[dAvg];s4+=byteCost[dUp];
      }
      for(let x=channels;x<stride;x++){
        const v=pixels[start+x],left=pixels[start+x-channels],above=pixels[upBase+x],corner=pixels[upBase+x-channels];
        const dSub=(v-left)&255,dUp=(v-above)&255,dAvg=(v-((left+above)>>>1))&255;
        const p=left+above-corner;
        let da=p-left;if(da<0)da=-da;
        let db=p-above;if(db<0)db=-db;
        let dc=p-corner;if(dc<0)dc=-dc;
        const pr=da<=db&&da<=dc?left:db<=dc?above:corner;
        const dPaeth=(v-pr)&255;
        sub[x]=dSub;up[x]=dUp;avg[x]=dAvg;paethRow[x]=dPaeth;
        s0+=byteCost[v];s1+=byteCost[dSub];s2+=byteCost[dUp];s3+=byteCost[dAvg];s4+=byteCost[dPaeth];
      }
    }
    let filter=0,best=s0;
    if(s1<best){best=s1;filter=1;}
    if(s2<best){best=s2;filter=2;}
    if(s3<best){best=s3;filter=3;}
    if(s4<best){filter=4;}
    const offset=y*(stride+1);
    rows[offset]=filter;
    if(filter===0)pixels.copy(rows,offset+1,start,start+stride);
    else if(filter===1)sub.copy(rows,offset+1);
    else if(filter===2)up.copy(rows,offset+1);
    else if(filter===3)avg.copy(rows,offset+1);
    else paethRow.copy(rows,offset+1);
  }
  return rows;
}

export function isStaticPng(input){
  if(input.length<16384||input.length>32*1024*1024||!input.subarray(0,8).equals(signature))return false;
  let hasIhdr=false,hasIdat=false,ended=false;
  for(let at=8;at+12<=input.length;){
    const length=input.readUInt32BE(at),end=at+12+length;
    if(end>input.length)return false;
    const type=input.toString('ascii',at+4,at+8);
    if(checksum(input.subarray(at+4,end-4))!==input.readUInt32BE(end-4))return false;
    if(type==='IHDR'){if(at!==8||length!==13)return false;hasIhdr=true;}
    else if(type==='acTL'||type==='fcTL'||type==='fdAT')return false;
    else if(type==='IDAT'){if(!hasIhdr)return false;hasIdat=true;}
    else if(type==='IEND'){if(length||end!==input.length)return false;ended=true;break;}
    at=end;
  }
  return ended&&hasIhdr&&hasIdat;
}

export function optimizePng(input,{lightweight=false}={}){
  if(input.length<16384||input.length>32*1024*1024||!input.subarray(0,8).equals(signature))return input;
  const before=[],after=[],idat=[];
  let header,ended=false;
  for(let at=8;at+12<=input.length;){
    const length=input.readUInt32BE(at),end=at+12+length;
    if(end>input.length)return input;
    const type=input.toString('ascii',at+4,at+8),data=input.subarray(at+8,end-4);
    if(checksum(input.subarray(at+4,end-4))!==input.readUInt32BE(end-4))return input;
    if(type==='IHDR'){
      if(at!==8||length!==13)return input;
      header=Buffer.from(data);
    }else if(type==='IDAT'){if(!header||after.length)return input;idat.push(data);}
    else if(type==='IEND'){if(length||end!==input.length)return input;ended=true;break;}
    else if(metadata.has(type))(idat.length?after:before).push(input.subarray(at,end));
    else if(droppableChunks.has(type)){}
    else return input;
    at=end;
  }
  if(!ended||!header||!idat.length||header[8]!==8||![2,6].includes(header[9])||header[10]||header[11]||header[12])return input;
  const width=header.readUInt32BE(0),height=header.readUInt32BE(4),channels=header[9]===6?4:3;
  if(!width||!height||width*channels>512*1024||width*height>16*1024*1024)return input;
  let pixels;
  try{pixels=decodeRows(Buffer.concat(idat),width,height,channels);}catch{return input;}
  if(!pixels)return input;
  // 小色集保留全部颜色，含大量颜色的截图仅在轻量导出时合并相邻色阶。
  const colors=new Set();
  if(lightweight)for(let i=0;i<pixels.length&&colors.size<=1024;i+=channels)colors.add((pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2]);
  const simplify=colors.size>1024;
  let opaque=true;
  if(channels===4)for(let i=3;i<pixels.length;i+=4)if(pixels[i]!==255){opaque=false;break;}
  const outChannels=opaque?3:channels;
  const rgb=outChannels===channels?pixels:Buffer.allocUnsafe(width*height*outChannels);
  if(rgb!==pixels){
    for(let i=0,j=0;i<pixels.length;i+=channels,j+=outChannels){
      rgb[j]=pixels[i];rgb[j+1]=pixels[i+1];rgb[j+2]=pixels[i+2];
    }
  }
  header[9]=outChannels===3?2:6;
  const encode=()=>deflateSync(filterRows(rgb,width,height,outChannels),{level:9});
  let compressed=encode();
  if(simplify){
    for(let i=0;i<rgb.length;i+=outChannels){
      rgb[i]=quantLevels[rgb[i]];rgb[i+1]=quantLevels[rgb[i+1]];rgb[i+2]=quantLevels[rgb[i+2]];
    }
    const quantized=encode();
    // 平滑渐变原本就很好压缩，有损处理只有在文件更小时才采用。
    if(quantized.length<compressed.length)compressed=quantized;
  }
  const result=Buffer.concat([signature,makeChunk('IHDR',header),...before,makeChunk('IDAT',compressed),...after,makeChunk('IEND',Buffer.alloc(0))]);
  return result.length<input.length?result:input;
}

if(!isMainThread&&workerData?.sharePng){
  const results=workerData.images.map(bytes=>{
    const original=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const smaller=optimizePng(original,{lightweight:workerData.lightweight});
    return smaller===original?null:smaller;
  });
  parentPort.postMessage({type:'yuanxing:compressed-png',images:results});
}
