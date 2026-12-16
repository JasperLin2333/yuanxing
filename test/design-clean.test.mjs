import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {cleanDesignJson,cleanDesignFile} from '../runtime/design-clean.mjs';

const rootDir=fileURLToPath(new URL('../',import.meta.url));

function makeVectorNoise(count){
  return Array.from({length:count},(_,i)=>({
    name:`Vector ${i}`,
    type:'VECTOR',
    size:{w:16,h:16},
    styles:{bg:'rgb(120, 128, 144)'},
    pathData:'M0 0 L100 100 '.repeat(12)
  }));
}

test('清洗社区 JSON Exporter 导出：大幅降噪、保留完整文案并识别游离小帧与同屏重复文案',async t=>{
  const sample={
    metadata:{componentName:'Mobile Flow',plugin:'Figma to JSON Exporter'},
    designTokens:{
      colors:{c1:'rgb(255, 255, 255)',c2:'rgb(0, 195, 71)'},
      fonts:{pf:{family:'PingFang SC',sizes:{s1:'16px',s2:'13px'},weights:{w1:'400',w2:'500'}}},
      spacing:{p1:'12px',p2:'16px'}
    },
    structure:{
      name:'mobile-flow',
      type:'COMPONENT',
      size:{w:1200,h:812},
      children:[
        {
          name:'screen-home',
          type:'FRAME',
          size:{w:375,h:812},
          children:[
            ...makeVectorNoise(40),
            {name:'Frame 101',type:'FRAME',children:[{name:'Frame 102',type:'FRAME',children:[{name:'title',type:'TEXT',content:'请选择筛选范围',styles:{text:{family:'PingFang SC',size:16,weight:'500'}}}]}]},
            {name:'Frame 103',type:'FRAME',children:[{name:'chip-1',type:'TEXT',content:'二级标题'},{name:'chip-2',type:'TEXT',content:'二级标题'}]},
            {name:'Frame 104',type:'FRAME',children:[{name:'input-1',type:'TEXT',content:'输入关键词开始检索'}]},
            {name:'Frame 105',type:'FRAME',children:[{name:'input-2',type:'TEXT',content:'输入关键词开始检索'}]}
          ]
        },
        {
          name:'frame-floating-icon',
          type:'FRAME',
          size:{w:48,h:20},
          children:makeVectorNoise(5)
        },
        {
          name:'screen-detail',
          type:'FRAME',
          size:{w:375,h:812},
          children:[
            ...makeVectorNoise(35),
            {name:'detail-title',type:'TEXT',content:'查看订单履约明细'}
          ]
        }
      ]
    }
  };
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yuanxing-design-clean-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const input=path.join(dir,'raw.json'),output=path.join(dir,'clean.json');
  await fs.writeFile(input,JSON.stringify(sample,null,2));

  const {cleaned,outPath}=await cleanDesignFile(input,{outPath:output,includeTokens:true});
  assert.equal(outPath,path.resolve(output));
  assert(cleaned.stats.reductionPercent>75,`预期压缩率 > 75%，实际 ${cleaned.stats.reductionPercent}%`);
  assert.equal(cleaned.stats.textCount,6);
  assert.equal(cleaned.diagnostics.strayTopLevelFrames.length,1);
  assert.equal(cleaned.diagnostics.strayTopLevelFrames[0].name,'frame-floating-icon');
  assert.equal(cleaned.diagnostics.duplicateTextsInScreen.length,1);
  assert.equal(cleaned.diagnostics.duplicateTextsInScreen[0].duplicates[0].text,'输入关键词开始检索');
  assert.equal(cleaned.diagnostics.placeholderTexts.length,1);
  assert.deepEqual(cleaned.diagnostics.placeholderTexts[0].texts,['二级标题']);
  assert.equal(cleaned.diagnostics.screensSummary.length,2);
  assert.equal(cleaned.diagnostics.crossScreenTextDiff.length,1);
  assert.deepEqual(cleaned.diagnostics.crossScreenTextDiff[0].added,['查看订单履约明细']);
  assert(cleaned.diagnostics.crossScreenTextDiff[0].removed.includes('二级标题'));
  assert.deepEqual(cleaned.tokens.colors,['rgb(255, 255, 255)','rgb(0, 195, 71)']);

  const cli=spawnSync(process.execPath,[path.join(rootDir,'scripts/yuanxing.mjs'),'design-clean','--input',input,'--out',output,'--tokens'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  assert(cli.stdout.includes('设计稿清洗完成'));
  assert(cli.stdout.includes('同屏重复文案线索'));
  assert(cli.stdout.includes('游离小帧'));
  assert(cli.stdout.includes('相邻屏文案变化'));
  assert(cli.stdout.includes('[接下来]'));
});

test('清洗 Figma REST/Plugin 节点树：识别显式隐藏层、组件变体与 Prototype 跳转连线',()=>{
  const sample={
    name:'Checkout Flow',
    document:{
      id:'0:1',
      name:'Checkout',
      type:'CANVAS',
      children:[
        {
          id:'1:1',
          name:'订单确认页',
          type:'FRAME',
          absoluteBoundingBox:{x:0,y:0,width:390,height:844},
          layoutMode:'VERTICAL',
          itemSpacing:12,
          children:[
            {id:'1:2',name:'bg-shape',type:'RECTANGLE',absoluteBoundingBox:{x:0,y:0,width:390,height:844}},
            {
              id:'1:3',
              name:'PrimaryButton',
              type:'INSTANCE',
              componentProperties:{'State#1:0':{value:'Disabled'}},
              reactions:[{trigger:{type:'ON_CLICK'},actions:[{type:'NODE',destinationId:'2:1'}]}],
              children:[{id:'1:4',name:'label',type:'TEXT',characters:'提交订单',style:{fontFamily:'Inter',fontSize:15,fontWeight:600}}]
            },
            {
              id:'1:5',
              name:'ErrorBanner',
              type:'FRAME',
              visible:false,
              children:[{id:'1:6',name:'err-msg',type:'TEXT',characters:'库存不足，请调整数量'}]
            }
          ]
        },
        {
          id:'2:1',
          name:'支付结果页',
          type:'FRAME',
          absoluteBoundingBox:{x:450,y:0,width:390,height:844},
          children:[{id:'2:2',name:'done',type:'TEXT',characters:'支付成功'}]
        }
      ]
    }
  };
  const cleaned=cleanDesignJson(sample,{includeStyles:true});
  assert.equal(cleaned.meta.format,'figma-rest-file');
  assert.equal(cleaned.stats.hiddenCount,1);
  assert.equal(cleaned.diagnostics.hiddenLayers[0].name,'ErrorBanner');
  assert.deepEqual(cleaned.diagnostics.hiddenLayers[0].texts,['库存不足，请调整数量']);
  assert.equal(cleaned.stats.prototypeLinkCount,1);
  assert.deepEqual(cleaned.diagnostics.prototypeLinks[0],{from:'PrimaryButton',trigger:'ON_CLICK',action:'NODE',to:'支付结果页'});

  const button=cleaned.tree.c[0].c.find(n=>n.name==='PrimaryButton');
  assert.equal(button.meta.properties.State,'Disabled');
  assert.equal(button.c[0].s.text.size,15);
  const hidden=cleaned.tree.c[0].c.find(n=>n.name==='ErrorBanner');
  assert.equal(hidden.hidden,true);
});

test('CLI 无效输入报错清晰',()=>{
  const cli=spawnSync(process.execPath,[path.join(rootDir,'scripts/yuanxing.mjs'),'design-clean'],{encoding:'utf8'});
  assert.notEqual(cli.status,0);
  assert(cli.stderr.includes('--input'));
});
