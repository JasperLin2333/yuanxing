import {promises as fs} from 'node:fs';
import path from 'node:path';

const LEAF_NOISE_TYPES=new Set(['VECTOR','BOOLEAN_OPERATION','LINE','STAR','POLYGON','ELLIPSE','RECTANGLE','SLICE']);
const WRAPPER_TYPES=new Set(['FRAME','GROUP','SECTION','CANVAS']);
const AUTO_NAME_PATTERN=/^(?:frame|group|rectangle|ellipse|vector|line|polygon|star|union|subtract|intersect|exclude|image|img|mask|layer|text|component)[\s_-]*\d*$|^-+$/i;
const PLACEHOLDER_PATTERN=/^(?:[一二三四]级标题|主标题|副标题|标题文案|正文文案|按钮文案|占位(?:文案|文字|符)?|lorem\s+ipsum|placeholder|sample\s+text|label\s*\d*)$/i;
const TIME_ONLY_PATTERN=/^\d{1,2}:\d{2}(?::\d{2})?$/;

function round(value){return Number.isFinite(value)?Math.round(value):undefined;}
function cleanString(value){
  if(typeof value!=='string')return '';
  const trimmed=value.replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi,'[base64-image]').trim();
  return trimmed;
}
function extractSize(node){
  if(node?.size&&typeof node.size==='object'){
    const w=round(Number(node.size.w??node.size.width)),h=round(Number(node.size.h??node.size.height));
    if(w!==undefined&&h!==undefined)return {w,h};
  }
  const box=node?.absoluteBoundingBox||node?.bounds;
  if(box&&typeof box==='object'){
    const w=round(Number(box.width??box.w)),h=round(Number(box.height??box.h));
    if(w!==undefined&&h!==undefined)return {w,h};
  }
  if(Number.isFinite(node?.width)&&Number.isFinite(node?.height))return {w:round(node.width),h:round(node.height)};
  return null;
}
function extractText(node){
  for(const key of ['content','characters','text']){
    const value=node?.[key];
    if(typeof value==='string'){const text=cleanString(value);if(text)return text;}
    else if(value&&typeof value==='object'){
      for(const nested of ['content','characters','value','text']){
        if(typeof value[nested]==='string'){const text=cleanString(value[nested]);if(text)return text;}
      }
    }
  }
  return '';
}
function meaningfulName(name){
  const cleaned=cleanString(name);
  if(!cleaned||AUTO_NAME_PATTERN.test(cleaned))return '';
  return cleaned;
}
function extractComponentMeta(node){
  const out={};
  if(typeof node?.component==='string'&&node.component.trim())out.component=node.component.trim();
  else if(node?.component&&typeof node.component==='object'&&Object.keys(node.component).length){
    const picked={};
    for(const key of ['name','mainComponent','id','key'])if(node.component[key])picked[key]=node.component[key];
    if(Object.keys(picked).length)out.component=picked;
  }
  if(node?.componentProperties&&typeof node.componentProperties==='object'){
    const props={};
    for(const [k,v] of Object.entries(node.componentProperties)){
      const label=k.replace(/#[\d:]+$/,'');
      props[label]=v&&typeof v==='object'&&'value' in v?v.value:v;
    }
    if(Object.keys(props).length)out.properties=props;
  }
  if(node?.variantProperties&&typeof node.variantProperties==='object'&&Object.keys(node.variantProperties).length){
    out.variants=node.variantProperties;
  }
  return Object.keys(out).length?out:null;
}
function compactStyles(node){
  const out={};
  const styles=node?.styles;
  if(styles&&typeof styles==='object'){
    if(styles.bg&&typeof styles.bg==='string')out.bg=cleanString(styles.bg);
    if(styles.radius!==undefined&&styles.radius!==0&&styles.radius!=='0px')out.radius=styles.radius;
    if(styles.border)out.border=styles.border;
    if(styles.layout&&typeof styles.layout==='object')out.layout=styles.layout;
    if(styles.text&&typeof styles.text==='object'){
      const t={};
      for(const k of ['family','size','weight','align','lineHeight'])if(styles.text[k]!==undefined)t[k]=styles.text[k];
      if(Object.keys(t).length)out.text=t;
    }
  }
  if(node?.style&&typeof node.style==='object'){
    const t={};
    for(const [from,to] of [['fontFamily','family'],['fontSize','size'],['fontWeight','weight'],['textAlignHorizontal','align']])if(node.style[from]!==undefined)t[to]=node.style[from];
    if(Object.keys(t).length)out.text={...(out.text||{}),...t};
  }
  if(node?.layoutMode&&node.layoutMode!=='NONE'){
    const layout={mode:node.layoutMode};
    if(Number.isFinite(node.itemSpacing))layout.gap=round(node.itemSpacing);
    const pads=[node.paddingTop,node.paddingRight,node.paddingBottom,node.paddingLeft].map(v=>round(Number(v||0)));
    if(pads.some(Boolean))layout.padding=pads;
    out.layout=layout;
  }
  if(Array.isArray(node?.fills)){
    const solid=node.fills.find(f=>f&&f.visible!==false&&f.type==='SOLID'&&f.color);
    if(solid){
      const {r=0,g=0,b=0}=solid.color,a=solid.opacity??solid.color.a??1;
      const rgb=`rgb(${Math.round(r*255)}, ${Math.round(g*255)}, ${Math.round(b*255)})`;
      out.bg=a<0.99?`${rgb}/${Number(a.toFixed(2))}`:rgb;
    }
  }
  if(Number.isFinite(node?.cornerRadius)&&node.cornerRadius>0)out.radius=round(node.cornerRadius);
  return Object.keys(out).length?out:null;
}
function collectTexts(node,bucket=[]){
  if(!node||typeof node!=='object')return bucket;
  const text=extractText(node);
  if(text)bucket.push(text);
  for(const child of node.children||[])collectTexts(child,bucket);
  return bucket;
}
function indexIds(node,map=new Map()){
  if(!node||typeof node!=='object')return map;
  if(node.id)map.set(String(node.id),cleanString(node.name)||String(node.id));
  for(const child of node.children||[])indexIds(child,map);
  return map;
}
function extractReactions(node,idMap){
  const links=[];
  const from=cleanString(node?.name)||String(node?.id||'');
  if(Array.isArray(node?.reactions)){
    for(const reaction of node.reactions){
      const trigger=reaction?.trigger?.type||reaction?.trigger||'UNKNOWN';
      const actions=Array.isArray(reaction?.actions)?reaction.actions:(reaction?.action?[reaction.action]:[]);
      for(const action of actions){
        if(!action||typeof action!=='object')continue;
        const type=action.type||action.navigation||'ACTION';
        const destId=action.destinationId||action.transitionNodeID||action.nodeId||null;
        const to=destId?(idMap.get(String(destId))||String(destId)):(action.url||null);
        links.push({from,trigger,action:type,...(to?{to}:{})});
      }
    }
  }else if(node?.transitionNodeID){
    const dest=String(node.transitionNodeID);
    links.push({from,trigger:'ON_CLICK',action:'NAVIGATE',to:idMap.get(dest)||dest});
  }
  return links;
}
function detectRoot(raw){
  if(!raw||typeof raw!=='object')throw new Error('输入 JSON 必须是对象或节点数组');
  if(raw.structure&&typeof raw.structure==='object'){
    return {format:raw.metadata?.plugin?'community-json-exporter':'structure-json',root:raw.structure,metadata:raw.metadata||null,designTokens:raw.designTokens||null};
  }
  if(raw.document&&typeof raw.document==='object'){
    return {format:'figma-rest-file',root:raw.document,metadata:{name:raw.name,lastModified:raw.lastModified},designTokens:null};
  }
  if(raw.nodes&&typeof raw.nodes==='object'&&!Array.isArray(raw.nodes)){
    const children=Object.entries(raw.nodes).map(([id,entry])=>entry?.document?{...entry.document,id:entry.document.id||id}:entry).filter(Boolean);
    if(!children.length)throw new Error('nodes 字段为空，未找到设计节点');
    return {format:'figma-rest-nodes',root:children.length===1?children[0]:{name:raw.name||'figma-nodes',type:'DOCUMENT',children},metadata:{name:raw.name},designTokens:null};
  }
  if(Array.isArray(raw)){
    return {format:'node-list',root:{name:'design-root',type:'DOCUMENT',children:raw},metadata:null,designTokens:null};
  }
  if(raw.type||Array.isArray(raw.children)){
    return {format:'figma-node',root:raw,metadata:null,designTokens:null};
  }
  throw new Error('无法识别的设计稿 JSON 格式：缺少 structure、document、nodes 或节点树字段');
}
function summarizeTokens(rawTokens){
  if(!rawTokens||typeof rawTokens!=='object')return null;
  const out={};
  if(rawTokens.colors&&typeof rawTokens.colors==='object'){
    out.colors=[...new Set(Object.values(rawTokens.colors).map(String))].slice(0,30);
  }
  if(rawTokens.fonts&&typeof rawTokens.fonts==='object'){
    out.fonts={};
    for(const [k,v] of Object.entries(rawTokens.fonts)){
      if(v&&typeof v==='object'){
        out.fonts[v.family||k]={
          sizes:v.sizes?Object.values(v.sizes):[],
          weights:v.weights?Object.values(v.weights):[]
        };
      }
    }
  }
  if(rawTokens.spacing&&typeof rawTokens.spacing==='object'){
    out.spacing=[...new Set(Object.values(rawTokens.spacing).map(String))].slice(0,24);
  }
  if(rawTokens.effects&&typeof rawTokens.effects==='object'){
    out.effects=Object.values(rawTokens.effects).slice(0,12);
  }
  return Object.keys(out).length?out:null;
}

export function cleanDesignJson(raw,{includeTokens=false,includeStyles=false,maxDepth=24}={}){
  const {format,root,metadata,designTokens}=detectRoot(raw);
  const idMap=indexIds(root);
  const diagnostics={
    hiddenLayers:[],
    prototypeLinks:[],
    strayTopLevelFrames:[],
    duplicateTextsInScreen:[],
    placeholderTexts:[],
    screensSummary:[],
    crossScreenTextDiff:[]
  };
  const counters={rawNodes:0,retainedNodes:0,textCount:0};

  function visit(node,depth,trail,inHidden){
    if(!node||typeof node!=='object'||depth>maxDepth)return null;
    counters.rawNodes++;
    const type=String(node.type||'UNKNOWN');
    const rawName=cleanString(node.name);
    const label=rawName||type;
    const nextTrail=trail?`${trail} > ${label}`:label;
    const isHidden=node.visible===false;
    const text=extractText(node);
    if(text)counters.textCount++;

    const reactions=extractReactions(node,idMap);
    if(reactions.length)diagnostics.prototypeLinks.push(...reactions);

    if(isHidden&&!inHidden){
      const hiddenTexts=collectTexts(node,[]);
      diagnostics.hiddenLayers.push({path:nextTrail,name:rawName||type,type,texts:[...new Set(hiddenTexts)].slice(0,20)});
    }

    const rawChildren=Array.isArray(node.children)?node.children:[];
    const keptChildren=[];
    for(const child of rawChildren){
      const cleaned=visit(child,depth+1,nextTrail,inHidden||isHidden);
      if(cleaned)keptChildren.push(cleaned);
    }

    const componentMeta=extractComponentMeta(node);
    const hasInteraction=reactions.length>0;
    const isLeafNoise=LEAF_NOISE_TYPES.has(type)&&!text&&keptChildren.length===0&&!hasInteraction&&!isHidden;
    if(isLeafNoise)return null;

    const keep=depth<=1||Boolean(text)||keptChildren.length>0||Boolean(componentMeta)||hasInteraction||isHidden;
    if(!keep)return null;

    if(depth>1&&!text&&!isHidden&&!componentMeta&&!hasInteraction&&keptChildren.length===1&&WRAPPER_TYPES.has(type)){
      if(!includeStyles)return keptChildren[0];
      const ownStyle=compactStyles(node);
      if(!ownStyle)return keptChildren[0];
    }

    const out={t:type};
    if(depth<=1){
      if(rawName)out.name=rawName;
      const size=extractSize(node);
      if(size)out.size=size;
    }else{
      const semantic=meaningfulName(rawName);
      if(semantic&&(semantic!==text||isHidden||componentMeta||hasInteraction))out.name=semantic;
      if(includeStyles){
        const size=extractSize(node);
        if(size)out.size=size;
      }
    }
    if(isHidden)out.hidden=true;
    if(text)out.text=text;
    if(componentMeta)out.meta=componentMeta;
    if(hasInteraction)out.links=reactions.map(({trigger,action,to})=>({trigger,action,...(to?{to}:{})}));
    if(includeStyles){
      const styles=compactStyles(node);
      if(styles)out.s=styles;
    }
    if(keptChildren.length)out.c=keptChildren;
    counters.retainedNodes++;
    return out;
  }

  const tree=visit(root,0,'',false);
  const topScreens=Array.isArray(tree?.c)?tree.c:[];

  // 检测画布顶层中的游离小帧（如误留在多屏容器里的孤立图标帧）
  const sized=topScreens.map((screen,index)=>({index,name:screen.name||`screen-${index+1}`,w:screen.size?.w||0,h:screen.size?.h||0})).filter(item=>item.w>0&&item.h>0);
  if(sized.length>=2){
    const sortedW=[...sized].map(x=>x.w).sort((a,b)=>a-b);
    const sortedH=[...sized].map(x=>x.h).sort((a,b)=>a-b);
    const medW=sortedW[Math.floor(sortedW.length/2)],medH=sortedH[Math.floor(sortedH.length/2)];
    for(const item of sized){
      if(item.w<medW*0.4&&item.h<medH*0.4){
        diagnostics.strayTopLevelFrames.push({index:item.index,name:item.name,size:{w:item.w,h:item.h}});
      }
    }
  }

  // 按顶层页面扫描逐屏摘要、跨屏文案变化、重复长文案（可暴露叠层隐藏区）与占位文案
  function gatherCleanTexts(node,bucket=[]){
    if(!node||typeof node!=='object')return bucket;
    if(node.text)bucket.push(node.text);
    for(const child of node.c||[])gatherCleanTexts(child,bucket);
    return bucket;
  }
  function countHidden(node){
    if(!node||typeof node!=='object')return 0;
    return (node.hidden?1:0)+(node.c||[]).reduce((sum,child)=>sum+countHidden(child),0);
  }
  const strayIndices=new Set(diagnostics.strayTopLevelFrames.map(item=>item.index));
  const screensToScan=topScreens.length?topScreens:(tree?[tree]:[]);
  const mainScreenEntries=[];
  screensToScan.forEach((screen,index)=>{
    const screenLabel=`#${index+1} ${screen.name||screen.t}`;
    const texts=gatherCleanTexts(screen,[]);
    const uniqueTexts=[...new Set(texts)];
    const counts=new Map();
    const placeholders=new Set();
    for(const text of texts){
      if(PLACEHOLDER_PATTERN.test(text)){placeholders.add(text);continue;}
      if(text.length>=4&&!TIME_ONLY_PATTERN.test(text))counts.set(text,(counts.get(text)||0)+1);
    }
    const dups=[...counts.entries()].filter(([,count])=>count>=2).map(([text,count])=>({text,count}));
    if(dups.length)diagnostics.duplicateTextsInScreen.push({screen:screenLabel,duplicates:dups});
    if(placeholders.size)diagnostics.placeholderTexts.push({screen:screenLabel,texts:[...placeholders]});
    if(!strayIndices.has(index)){
      const summary={screen:screenLabel,...(screen.size?{size:screen.size}:{}),textCount:texts.length,hiddenCount:countHidden(screen),texts:uniqueTexts};
      diagnostics.screensSummary.push(summary);
      mainScreenEntries.push({label:screenLabel,set:new Set(uniqueTexts)});
    }
  });
  for(let i=1;i<mainScreenEntries.length;i++){
    const prev=mainScreenEntries[i-1],curr=mainScreenEntries[i];
    const added=[...curr.set].filter(t=>!prev.set.has(t));
    const removed=[...prev.set].filter(t=>!curr.set.has(t));
    if(added.length||removed.length){
      diagnostics.crossScreenTextDiff.push({from:prev.label,to:curr.label,added,removed});
    }
  }

  const tokens=includeTokens?summarizeTokens(designTokens):null;
  const result={
    meta:{
      format,
      ...(metadata?.componentName?{componentName:metadata.componentName}:{}),
      ...(metadata?.name?{name:metadata.name}:{}),
      ...(metadata?.plugin?{sourcePlugin:metadata.plugin}:{})
    },
    stats:{
      rawNodes:counters.rawNodes,
      retainedNodes:counters.retainedNodes,
      textCount:counters.textCount,
      hiddenCount:diagnostics.hiddenLayers.length,
      prototypeLinkCount:diagnostics.prototypeLinks.length
    },
    diagnostics,
    ...(tokens?{tokens}:{}),
    tree
  };
  return result;
}

export async function cleanDesignFile(inputPath,{outPath,includeTokens=false,includeStyles=false}={}){
  const resolvedInput=path.resolve(inputPath);
  const rawText=await fs.readFile(resolvedInput,'utf8');
  const rawBytes=Buffer.byteLength(rawText,'utf8');
  let parsed;
  try{parsed=JSON.parse(rawText);}catch(error){throw new Error(`无法解析 JSON 文件 ${resolvedInput}：${error.message}`,{cause:error});}
  const cleaned=cleanDesignJson(parsed,{includeTokens,includeStyles});
  // 一次序列化计算精确清洗体积，避免多兆设计稿重复整棵 JSON.stringify。
  cleaned.stats={...cleaned.stats,rawBytes,cleanBytes:0,reductionPercent:0};
  const baseText=JSON.stringify(cleaned,null,2)+'\n';
  const baseBytes=Buffer.byteLength(baseText,'utf8');
  let cleanBytes=baseBytes,reductionPercent=0;
  for(let iter=0;iter<4;iter++){
    const nextPct=rawBytes>0?Number(((1-cleanBytes/rawBytes)*100).toFixed(1)):0;
    const nextBytes=baseBytes+(String(cleanBytes).length-1)+(String(nextPct).length-1);
    if(nextBytes===cleanBytes&&nextPct===reductionPercent)break;
    cleanBytes=nextBytes;reductionPercent=nextPct;
  }
  cleaned.stats.cleanBytes=cleanBytes;
  cleaned.stats.reductionPercent=reductionPercent;
  const finalText=baseText.replace(/"cleanBytes": 0,\n(\s*)"reductionPercent": 0/,`"cleanBytes": ${cleanBytes},\n$1"reductionPercent": ${reductionPercent}`);
  if(outPath){
    const resolvedOut=path.resolve(outPath);
    await fs.mkdir(path.dirname(resolvedOut),{recursive:true});
    await fs.writeFile(resolvedOut,finalText,'utf8');
  }
  return {cleaned,text:finalText,outPath:outPath?path.resolve(outPath):null};
}

export function formatCleanSummary(cleaned,outPath){
  const {stats,diagnostics,meta}=cleaned;
  const lines=[
    `设计稿清洗完成（${meta.format}${meta.componentName?` · ${meta.componentName}`:meta.name?` · ${meta.name}`:''}）`,
    `体积：${stats.rawBytes.toLocaleString()} B → ${stats.cleanBytes.toLocaleString()} B（减少 ${stats.reductionPercent}%）`,
    `节点：${stats.rawNodes} → ${stats.retainedNodes}｜文案：${stats.textCount}｜显式隐藏层：${stats.hiddenCount}｜Prototype 连线：${stats.prototypeLinkCount}`
  ];
  if(diagnostics.strayTopLevelFrames.length){
    lines.push(`游离小帧：${diagnostics.strayTopLevelFrames.map(item=>`${item.name}(${item.size.w}×${item.size.h})`).join('、')}`);
  }
  if(diagnostics.duplicateTextsInScreen.length){
    lines.push(`同屏重复文案线索（疑似叠层/未标记隐藏区）：${diagnostics.duplicateTextsInScreen.map(item=>`${item.screen}[${item.duplicates.map(d=>`${d.text}×${d.count}`).join(', ')}]`).join('；')}`);
  }
  if(diagnostics.placeholderTexts.length){
    lines.push(`占位文案：${diagnostics.placeholderTexts.map(item=>`${item.screen}[${item.texts.join(', ')}]`).join('；')}`);
  }
  if(diagnostics.crossScreenTextDiff.length){
    lines.push(`相邻屏文案变化（共 ${diagnostics.crossScreenTextDiff.length} 组迁移）：`);
    for(const diff of diagnostics.crossScreenTextDiff.slice(0,10)){
      const parts=[];
      if(diff.removed.length)parts.push(`消失[${diff.removed.slice(0,5).join('、')}${diff.removed.length>5?'…':''}]`);
      if(diff.added.length)parts.push(`新增[${diff.added.slice(0,5).join('、')}${diff.added.length>5?'…':''}]`);
      lines.push(`  - ${diff.from} → ${diff.to}：${parts.join('｜')}`);
    }
  }
  if(outPath)lines.push(`输出：${outPath}`);
  lines.push('[接下来] 结合单屏 PNG 与旧 PRD 做交互对比和红队反审，先产分级清单待拍板，再回写正文与工作台。');
  return lines.join('\n');
}
