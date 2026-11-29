// 仅处理常见的 8 位静态 RGB/RGBA PNG。其他格式、动画和不认识的块交还原图。
import {inflateSync,deflateSync} from 'node:zlib';
import {isMainThread,parentPort,workerData} from 'node:worker_threads';

const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const metadata=new Set(['sRGB','gAMA','cHRM','iCCP','pHYs','eXIf','tEXt','zTXt','iTXt','tIME','bKGD']);
const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let bit=0;bit<8;bit++)i=(i>>>1)^((i&1)?0xedb88320:0);
  return i>>>0;
});
function checksum(bytes){
  let crc=0xffffffff;
  for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function makeChunk(type,data){
  const chunk=Buffer.allocUnsafe(data.length+12);
  chunk.writeUInt32BE(data.length);chunk.write(type,4,4,'ascii');data.copy(chunk,8);
  chunk.writeUInt32BE(checksum(chunk.subarray(4,-4)),chunk.length-4);
  return chunk;
}
function paeth(a,b,c){
  const p=a+b-c,da=Math.abs(p-a),db=Math.abs(p-b),dc=Math.abs(p-c);
  return da<=db&&da<=dc?a:db<=dc?b:c;
}
function decodeRows(packed,width,height,channels){
  const stride=width*channels,rowSize=stride+1;
  const bytes=inflateSync(packed,{maxOutputLength:rowSize*height});
  if(bytes.length!==rowSize*height)return;
  const pixels=Buffer.allocUnsafe(stride*height);
  for(let y=0;y<height;y++){
    const row=y*rowSize,start=y*stride,filter=bytes[row];
    if(filter>4)return;
    for(let x=0;x<stride;x++){
      const at=start+x;
      const left=x>=channels?pixels[at-channels]:0;
      const up=y?pixels[at-stride]:0;
      const corner=y&&x>=channels?pixels[at-stride-channels]:0;
      let predictor=0;
      switch(filter){
        case 1: predictor=left;break;
        case 2: predictor=up;break;
        case 3: predictor=(left+up)>>>1;break;
        case 4: predictor=paeth(left,up,corner);break;
      }
      pixels[at]=bytes[row+1+x]+predictor;
    }
  }
  return pixels;
}

// 对每行计算 PNG 五种滤波方式的残差，选绝对值之和最小的一行交给 DEFLATE。
const byteCost=Uint8Array.from({length:256},(_,v)=>Math.min(v,256-v));
function filterRows(pixels,width,height,channels){
  const stride=width*channels,rows=Buffer.allocUnsafe((stride+1)*height);
  const candidates=Array.from({length:5},()=>Buffer.allocUnsafe(stride));
  const [none,sub,up,average,paethRow]=candidates;
  for(let y=0;y<height;y++){
    const start=y*stride,scores=[0,0,0,0,0];
    for(let x=0;x<stride;x++){
      const at=start+x,value=pixels[at];
      const left=x>=channels?pixels[at-channels]:0;
      const above=y?pixels[at-stride]:0;
      const corner=y&&x>=channels?pixels[at-stride-channels]:0;
      none[x]=value;
      sub[x]=value-left;
      up[x]=value-above;
      average[x]=value-((left+above)>>>1);
      paethRow[x]=value-paeth(left,above,corner);
      scores[0]+=byteCost[value];
      scores[1]+=byteCost[sub[x]];
      scores[2]+=byteCost[up[x]];
      scores[3]+=byteCost[average[x]];
      scores[4]+=byteCost[paethRow[x]];
    }
    const filter=scores.indexOf(Math.min(...scores)),offset=y*(stride+1);
    rows[offset]=filter;
    candidates[filter].copy(rows,offset+1);
  }
  return rows;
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
    else return input;
    at=end;
  }
  if(!ended||!header||!idat.length||header[8]!==8||![2,6].includes(header[9])||header[10]||header[11]||header[12])return input;
  const width=header.readUInt32BE(0),height=header.readUInt32BE(4),channels=header[9]===6?4:3;
  if(!width||!height||width*channels>512*1024||width*height>16*1024*1024)return input;
  let pixels;
  try{pixels=decodeRows(Buffer.concat(idat),width,height,channels);}catch{return input;}
  if(!pixels)return input;
  // 小色集保留全部颜色，含大量颜色的截图仅在显式轻量导出时合并相邻色阶。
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
    const levels=Uint8Array.from({length:256},(_,v)=>Math.min(255,Math.round(v/16)*16));
    for(let i=0;i<rgb.length;i+=outChannels){
      rgb[i]=levels[rgb[i]];rgb[i+1]=levels[rgb[i+1]];rgb[i+2]=levels[rgb[i+2]];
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
