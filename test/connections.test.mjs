import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {connectionKey,removeConnections,clone,looseConnectionSide,connectionPoint,connectionDirections,connectionTarget,connectionDisplayPath,connectionPathSamples,connectionPathProject,connectionCrossArcs,previewConnection,routeConnections,overviewEdges,createLineBranch,lineBranchSplit,connectNodes,reconnectEdge,isBranch,moveCanvasNodes,snapNodePosition,validate,canvasNodeWidth,canvasNodeHeight,placeConnectionLabels,History} from '../runtime/core.mjs';

const source=await readFile(new URL('../runtime/app.mjs',import.meta.url),'utf8');
const page=(id,x,y)=>({id,module:'flow',kind:'note',title:id,x,y,width:1280,height:800,description:''});
const fixture=()=>({version:1,title:'连线',modules:[{id:'flow',title:'流程'}],nodes:[page('a',0,0),page('b',1000,0),page('c',1000,700)],edges:[{id:'ab',from:'a',to:'b',fromSide:'right',toSide:'left',label:'打开',selector:'#open'}],annotations:[]});
const splitLine=model=>{const line=routeConnections(model.nodes,overviewEdges(model),{scope:'split-fixture'})[0],split=lineBranchSplit(line.route.points);return {line,split,route:{points:line.route.points,from:line.from.id,fromSide:line.fromSide,toSide:line.toSide,edgeIds:[line.edge.id],module:'flow'}};};

test('吸附在端点附近生效，卡片内部选择最近一侧，排除来源并适应缩放',()=>{
  const nodes=fixture().nodes;
  assert.equal(connectionTarget(nodes,[982,145],{exclude:['a']}).node.id,'b');assert.equal(connectionTarget(nodes,[982,145],{exclude:['a']}).side,'left');
  assert.equal(connectionTarget(nodes,[975,145],{exclude:['a']}),null);
  assert.equal(connectionTarget(nodes,[975,145],{exclude:['a'],tolerance:48}).node.id,'b');
  assert.equal(connectionTarget(nodes,[1390,270]).side,'right');assert.equal(connectionTarget(nodes,[400,145],{exclude:['a']}),null);
});
test('普通连线、改接起点和分叉的预览与最终路径一致',()=>{
  const m=fixture();
  for(const endpoint of ['from','to']){
    const line=previewConnection(m.nodes,m.nodes[0],'right',m.nodes[1],'left',{endpoint});
    const saved=routeConnections(m.nodes,[{...line.edge,id:'saved'}],{scope:'saved-'+endpoint})[0];assert.deepEqual(saved.route.points,line.route.points);
  }
  const {split,route}=splitLine(m),draft={id:'draft',kind:'note',presentation:'branch',x:split.point[0]-8,y:split.point[1]-8};
  const preview=previewConnection(m.nodes,draft,split.side,m.nodes[2],'left',{branch:true});
  const result=createLineBranch(m,'ab','c',split.point,'left',{...route,branchSide:preview.fromSide});
  const saved=routeConnections(m.nodes,overviewEdges(m),{scope:'saved-fork'}).find(l=>l.edge.id===result.edgeId);
  assert.deepEqual(saved.route.points,preview.route.points);assert.deepEqual(validate(m),[]);
});
test('圆角只改变显示，保留端点，短线无溢出，贴住节点时保留安全直角',()=>{
  const points=[[0,0],[100,0],[100,100]],before=clone(points),rounded=connectionDisplayPath(points);
  assert.match(rounded,/^M0,0 L92,0 Q100,0 100,8 L100,100$/);assert.deepEqual(points,before);
  assert.equal(connectionDisplayPath([[0,0],[2,0],[2,2]],8),'M0,0 L1,0 Q2,0 2,1 L2,2');
  assert(!connectionDisplayPath(points,8,[page('touch',-300,1)]).includes('Q'));
  assert.equal(connectionDisplayPath([]),'');assert(!connectionDisplayPath([[0,0],[0,0],[1,0]]).includes('NaN'));
});
test('共用一条可见线的不同按钮一并分叉，保留实际跳转、条件与标记',()=>{
  const m=fixture();m.edges.push({...clone(m.edges[0]),id:'other-button',selector:'#other',when:{role:'admin'}});m.annotations.push({id:'memo',edge:'other-button',text:'保留说明'});
  const before=clone(m),{split,route}=splitLine(m);route.edgeIds=['ab','other-button'];
  const result=createLineBranch(m,'ab','c',split.point,'left',route);assert(result);assert.equal(m.nodes.filter(isBranch).length,1);
  for(const id of route.edgeIds){const edge=m.edges.find(e=>e.id===id),old=before.edges.find(e=>e.id===id);for(const key of ['from','to','selector','when','label'])assert.deepEqual(edge[key],old[key]);assert.equal(edge.canvasFrom,result.groupId);}
  assert.deepEqual(m.annotations,before.annotations);assert.deepEqual(m.nodes.slice(0,3),before.nodes);assert.deepEqual(validate(m),[]);
  const invalid=clone(before);invalid.edges.push({id:'unrelated',from:'a',to:'c'});const untouched=clone(invalid);assert.equal(createLineBranch(invalid,'ab','c',split.point,'left',{...route,edgeIds:['ab','unrelated']}),null);assert.deepEqual(invalid,untouched);
});
test('分叉支持从实际指定线段拆分；移动对齐端点且拒绝把分叉拖进页面',()=>{
  const path=[[400,145],[700,145],[700,500],[1000,500]],point=[700,400],split=lineBranchSplit(path,point);assert.deepEqual(split.point,point);assert.equal(split.side,'bottom');
  const m=fixture(),original=splitLine(m),result=createLineBranch(m,'ab','c',original.split.point,'left',original.route),branch=m.nodes.find(n=>n.id===result.groupId),oldNodes=clone(m.nodes.filter(n=>!isBranch(n))),before=clone(branch);
  const snapped=snapNodePosition(branch,[branch.x+3,141],m.nodes.filter(n=>n.id!==branch.id));assert.equal(snapped.y,137);assert(snapped.guides.length);
  assert.deepEqual(moveCanvasNodes(m,'flow',[{id:branch.id,x:100,y:100}]),[]);assert.deepEqual(branch,before);
  assert.deepEqual(moveCanvasNodes(m,'flow',[{id:branch.id,x:branch.x,y:branch.y+80}]),[branch.id]);assert.equal(branch.y,before.y+80);assert.deepEqual(m.nodes.filter(n=>!isBranch(n)),oldNodes);assert.deepEqual(validate(m),[]);
});

function controllerFixture(){
  const model=fixture(),listeners=new Map(),frames=new Map();let frameId=0;
  const classList=()=>{const names=new Set();return {add:n=>names.add(n),remove:n=>names.delete(n),contains:n=>names.has(n),toggle(n,on){if(on)names.add(n);else names.delete(n);}};};
  const element=()=>({dataset:{},attrs:{},style:{},classList:classList(),setAttribute(k,v){this.attrs[k]=v;},append(){},remove(){this.removed=true;},focus(){}});
  const svg=element(),world=element(),viewport=element(),cards=new Map(model.nodes.map(n=>[n.id,element()]));
  const state={model,connectionKey,highlightCards(){},selected:null,spacePressed:false,readonly:false,camera:{scale:1},cancelConnection:null,activeCanvasGesture:null,connectionTarget,looseConnectionSide,notices:[],notice(text){state.notices.push(text);},connectionDisplayPath,previewConnection,connectionPoint,connectionDirections,overviewEdges,createLineBranch,connectNodes,reconnectEdge,clone,
    activeCanvasNodes:()=>state.model.nodes,canvasPoint:e=>[e.clientX,e.clientY],closeMenus(){},renderInspector(){},drawLines(){},writes:0,undo:[],edit(fn){state.undo.push(clone(state.model));fn(state.model);state.writes++;},
    requestAnimationFrame(fn){frames.set(++frameId,fn);return frameId;},cancelAnimationFrame(id){frames.delete(id);},
    $:selector=>selector==='#lines'?svg:selector==='#canvas-world'?world:viewport,
    document:{createElementNS:element,elementFromPoint:()=>({closest:()=>null}),querySelector:selector=>cards.get(selector.match(/data-id="([^"]+)"/)?.[1]),querySelectorAll:()=>[...cards.values()],addEventListener(name,fn){listeners.set(name,fn);},removeEventListener(name,fn){if(listeners.get(name)===fn)listeners.delete(name);}}};
  vm.runInContext(source.slice(source.indexOf('function dragConnection('),source.indexOf('function editConnectionLabel(')),vm.createContext(state));
  const event=(type,x,y,extra={})=>({type,clientX:x,clientY:y,pointerId:1,button:0,target:{closest:selector=>selector==='#canvas-viewport'?viewport:null},preventDefault(){},stopPropagation(){},stopImmediatePropagation(){},...extra});
  const beginFork=()=>{const {split,route}=splitLine(state.model),fixed={id:'draft-fork',kind:'note',presentation:'branch',x:split.point[0]-8,y:split.point[1]-8};state.dragConnection(event('pointerdown',split.point[0],split.point[1]-28),fixed,split.side,null,'to',{edgeId:'ab',point:split.point,route});return {split,fixed};};
  return {state,listeners,event,beginFork,viewport,frames,svg};
}
test('分叉既能拖拽松手提交，也能点击再选目标；取消与无目标不写入数据',()=>{
  for(const mode of ['drag','click','cancel','outside']){
    const {state:s,listeners,event,beginFork}=controllerFixture(),before=clone(s.model),{split}=beginFork();
    if(mode==='drag'){listeners.get('pointermove')(event('pointermove',1000,845));listeners.get('pointerup')(event('pointerup',1000,845));}
    if(mode==='click'){listeners.get('pointerup')(event('pointerup',split.point[0],split.point[1]-28));assert(s.cancelConnection);listeners.get('pointerdown')(event('pointerdown',1000,845));}
    if(mode==='cancel')s.cancelConnection();
    if(mode==='outside')listeners.get('pointerup')(event('pointerup',3000,3000));
    if(['drag','click'].includes(mode)){assert.equal(s.writes,1);assert.equal(s.model.nodes.filter(isBranch).length,1);assert.deepEqual(s.undo[0],before);assert.deepEqual(validate(s.model),[]);}
    else{assert.equal(s.writes,0);assert.deepEqual(s.model,before);}
    assert.equal(s.notices.length,mode==='outside'?1:0,mode);
    assert.equal(s.cancelConnection,null);assert.equal(listeners.size,0);
  }
});
test('扩展已有分叉不再插入连接点；重复连线与原地改接不增加记录或丢失折点',()=>{
  const {state:s,listeners,event,beginFork}=controllerFixture();beginFork();listeners.get('pointerup')(event('pointerup',1000,845));const branch=s.model.nodes.find(isBranch),edge=overviewEdges(s.model).find(e=>e.from===branch.id&&e.to==='c');
  s.dragConnection(event('pointerdown',branch.x+8,branch.y+8),branch,edge.fromSide);listeners.get('pointerup')(event('pointerup',1000,845));assert.equal(s.writes,1);assert.equal(s.model.nodes.filter(isBranch).length,1);
  s.model.nodes.push(page('d',1700,700));s.dragConnection(event('pointerdown',branch.x+8,branch.y+8),branch,'right');listeners.get('pointerup')(event('pointerup',1700,845));assert.equal(s.writes,2);assert.equal(s.model.nodes.filter(isBranch).length,1);
  const display=overviewEdges(s.model).find(e=>e.id==='ab'),original=clone(s.model.edges.find(e=>e.id==='ab'));
  s.dragConnection(event('pointerdown',1000,145),branch,display.fromSide,display);listeners.get('pointerup')(event('pointerup',1000,145));assert.equal(s.writes,2);assert.deepEqual(s.model.edges.find(e=>e.id==='ab'),original);
});
test('换端口、反向拖线或把第三条线改到已有节点对时只选中原线，不写历史',()=>{
  for(const reverse of [true,false]){
    const {state:s,listeners,event}=controllerFixture(),before=clone(s.model);
    const [a,b]=s.model.nodes;
    s.dragConnection(event('pointerdown',reverse?1200:200,0),reverse?b:a,'top');
    listeners.get('pointerup')(event('pointerup',reverse?200:1200,0));
    assert.equal(s.writes,0);assert.equal(s.selected.id,'ab');assert.deepEqual(s.model,before);
    assert.equal(connectNodes(s.model,reverse?'b':'a',reverse?'a':'b','bottom','top'),null);
  }
  const {state:s,listeners,event}=controllerFixture();
  const id=connectNodes(s.model,'b','c','bottom','top'),edge=s.model.edges.find(e=>e.id===id),before=clone(s.model);
  s.dragConnection(event('pointerdown',1200,700),s.model.nodes[1],'bottom',edge);
  listeners.get('pointerup')(event('pointerup',400,145));
  assert.equal(s.writes,0);assert.equal(s.selected.id,'ab');
  assert.equal(reconnectEdge(s.model,id,'to','a','right'),false);assert.deepEqual(s.model,before);
});
test('隐藏的返回操作不占用画布，别名改锚点不改真实来源或绑定',()=>{
  const m=fixture();m.nodes.push({...page('detail',0,0),canvas:false,overviewAlias:'a'});
  m.edges[0].from='detail';
  assert.equal(connectNodes(m,'b','a','left','right'),null);
  assert(reconnectEdge(m,'ab','from','a','bottom'));
  assert.equal(m.edges[0].from,'detail');assert.equal(m.edges[0].selector,'#open');
  m.edges[0].navigation=true;assert(connectNodes(m,'b','a','left','right'));
});
test('更新一条连线时保留 SVG 和其他路径对象，移除连线只移除对应视图',()=>{
  let writes=0;const element=()=>({dataset:{},style:{},attrs:{},childNodes:[],classList:{add(){},remove(){},toggle(){}},setAttribute(k,v){this.attrs[k]=v;},append(...children){for(const child of children){this.childNodes.push(child);child.parent=this;}},replaceChildren(){this.childNodes=[];},remove(){this.parent.childNodes=this.parent.childNodes.filter(n=>n!==this);}});
  const svg=element();Object.defineProperty(svg,'innerHTML',{set(){writes++;svg.childNodes=[element()];}});
  const m=fixture();m.edges[0].label='';m.nodes.push(page('d',0,1400),page('e',1000,1400));m.edges.push({id:'de',from:'d',to:'e',fromSide:'right',toSide:'left'});
  const s={model:m,current:null,camera:{scale:1},cancelConnection:null,recycleOpen:false,linesHidden:false,moduleId:'flow',selected:null,readonly:true,lastLinesSignature:null,lineTextContext:null,renderSections(){},activeCanvasNodes:()=>m.nodes,overviewEdges,canvasNodeWidth,canvasNodeHeight,routeConnections,placeConnectionLabels,connectionDisplayPath,isBranch,
    connectionKey,$:()=>svg,getComputedStyle:()=>({fontFamily:'sans-serif'}),document:{createElement:()=>({getContext:()=>({measureText:()=>({width:12})})}),createElementNS:element}};
  vm.runInContext(source.slice(source.indexOf('function paintLines(){'),source.indexOf('function edgeGeometryGesture(')),vm.createContext(s));s.paintLines();
  const first=svg.yuanxingLayers.views.get('ab'),other=svg.yuanxingLayers.views.get('de'),original=other.path.attrs.d;
  m.nodes[0].y=100;s.paintLines();assert.equal(writes,1);assert.equal(svg.yuanxingLayers.views.get('ab').path,first.path);assert.equal(svg.yuanxingLayers.views.get('de').path,other.path);assert.equal(other.path.attrs.d,original);
  m.edges=m.edges.filter(e=>e.id!=='ab');s.paintLines();assert.equal(svg.yuanxingLayers.views.has('ab'),false);assert.equal(svg.yuanxingLayers.views.get('de').path,other.path);assert.equal(writes,1);
});
test('直接编辑名称只在保存时写入，Esc 放弃，按钮绑定与流程条件保留',()=>{
  for(const save of [true,false]){
    const model=fixture(),before=clone(model);let input,writes=0;
    const event={clientX:200,clientY:200,preventDefault(){},stopPropagation(){}};
    const state={model,readonly:false,node:id=>model.nodes.find(n=>n.id===id),isBranch,innerWidth:1000,innerHeight:800,$:()=>({focus(){}}),edit(fn){writes++;fn(model);},document:{querySelector:()=>null,body:{append(el){input=el;}},createElement:()=>({style:{},setAttribute(){},focus(){},select(){},remove(){}})}};
    vm.runInContext(source.slice(source.indexOf('function editConnectionLabel('),source.indexOf('function drawAlignmentGuides(')),vm.createContext(state));state.editConnectionLabel('ab',event);input.value='查看详情';input.onkeydown({...event,key:save?'Enter':'Escape'});
    assert.equal(writes,save?1:0);assert.equal(model.edges[0].label,save?'查看详情':'打开');assert.equal(model.edges[0].selector,'#open');assert.deepEqual(model.nodes,before.nodes);
  }
});

test('落在页面内部且不靠近端点时，选面向来源的一侧；靠近端点仍吸附到端点',()=>{
  const nodes=[page('a',0,0),page('b',1000,0),page('c',1000,700),page('d',0,700)],a=nodes[0];
  assert.equal(connectionTarget(nodes,[1200,145],{exclude:['a'],toward:a}).side,'left');
  assert.equal(connectionTarget(nodes,[1200,145],{exclude:['a'],toward:a}).node.id,'b');
  assert.equal(connectionTarget(nodes,[200,845],{exclude:['a'],toward:a}).side,'top');assert.equal(connectionTarget(nodes,[200,845],{exclude:['a'],toward:a}).node.id,'d');
  assert.equal(connectionTarget(nodes,[1200,145],{exclude:['a']}).node.id,'b');
  assert.equal(connectionTarget(nodes,[1390,145],{exclude:['a'],toward:a,tolerance:32}).side,'right');
  assert.equal(connectionTarget(nodes,[1200,145],{exclude:['a'],toward:a,side:'bottom'}).side,'bottom');
});
test('游离端朝向只在主方向明显改变时切换，不在对角线附近来回跳',()=>{
  const fixed=page('a',0,0);
  assert.equal(looseConnectionSide(fixed,[700,145]),'left');assert.equal(looseConnectionSide(fixed,[200,700]),'top');
  let side=looseConnectionSide(fixed,[700,300]);assert.equal(side,'left');
  const flips=new Set();for(let y=300;y<=420;y+=4){const next=looseConnectionSide(fixed,[700,y],side);if(next!==side)flips.add(y);side=next;}
  assert(flips.size<=1,'对角线附近至多切换一次');
  assert.equal(looseConnectionSide(fixed,[200,-300],'left'),'bottom');
});
test('页面交叉或重叠时仍能生成完整顺滑连线不阻塞，且支持卡片边框轮廓任意贴靠',()=>{
  const nodes=[page('a',0,0),page('b',1000,0),page('cover',350,0)];
  const line=routeConnections(nodes,[{id:'ab',from:'a',to:'b',fromSide:'right',toSide:'left'}],{scope:'overlay'})[0];
  assert.equal(line.route.blocked,undefined);assert.ok(line.route.points.length>=2);
  assert.deepEqual(line.route.points[0],line.start);assert.deepEqual(line.route.points.at(-1),line.end);
  const preview=previewConnection(nodes,nodes[0],'right',nodes[1],'left');assert.equal(preview.route.blocked,undefined);assert.ok(preview.route.points.length>=2);
  const contour=connectionTarget(nodes,[988,220],{exclude:['a']});
  assert.equal(contour.node.id,'b');assert.equal(contour.side,'left');assert.equal(contour.snapped,'contour');assert.equal(contour.point[0],1000);assert.equal(contour.point[1],220);
});
test('拖线松手：空白处取消并提示，轻点端口不提示，改接来源清绑定时提示',()=>{
  let c=controllerFixture(),s=c.state,before=clone(s.model);
  s.dragConnection(c.event('pointerdown',400,145),s.model.nodes[0],'right');c.listeners.get('pointermove')(c.event('pointermove',700,600));c.listeners.get('pointerup')(c.event('pointerup',700,600));
  assert.equal(s.writes,0);assert.deepEqual(s.model,before);assert.equal(s.notices.length,1);assert.match(s.notices[0],/连接点/);
  c=controllerFixture();s=c.state;s.dragConnection(c.event('pointerdown',400,145),s.model.nodes[0],'right');c.listeners.get('pointerup')(c.event('pointerup',400,145));assert.equal(s.notices.length,0);assert.equal(s.writes,0);
  c=controllerFixture();s=c.state;const edge=overviewEdges(s.model)[0];
  s.dragConnection(c.event('pointerdown',0,145),s.model.nodes[1],'left',edge,'from');c.listeners.get('pointermove')(c.event('pointermove',1200,845));c.listeners.get('pointerup')(c.event('pointerup',1200,845));
  assert.equal(s.writes,1);assert.equal(s.model.edges[0].from,'c');assert.equal(s.model.edges[0].selector,undefined);assert.equal(s.notices.length,1);assert.match(s.notices[0],/绑定已清除/);
});
test('选中连线常显端点与胶囊线段把手（含曲线拐点及吸附点样式），拖线时候选页面都显示连接点',async()=>{
  const css=await readFile(new URL('../runtime/style.css',import.meta.url),'utf8');
  assert.match(css,/\.node:hover \.node-port/);assert.match(css,/\.connecting \.node:not\(\.branch\) \.node-port\{opacity:\.35;visibility:visible\}/);
  assert(!/\.edge-endpoint\{[^}]*opacity:0/.test(css));assert.match(css,/\.edge-bend\{[^}]*opacity:1/);assert.match(css,/\.edge-curve-handle/);assert.match(css,/\.edge-curve-mid/);assert.match(css,/\.connection-snap-dot/);
});
test('移动主干来源页面时，分叉点和主干折点一起平移，分支目标不被带动',()=>{
  const m=fixture(),original=splitLine(m),result=createLineBranch(m,'ab','c',original.split.point,'left',original.route),branch=m.nodes.find(n=>n.id===result.groupId);
  const trunk=m.edges.find(e=>e.to===branch.id),before={branch:[branch.x,branch.y],b:[m.nodes[1].x,m.nodes[1].y],c:[m.nodes[2].x,m.nodes[2].y],way:clone(trunk.waypoints||[])};
  const moved=moveCanvasNodes(m,'flow',[{id:'a',x:0,y:100}]);
  assert(moved.includes('a')&&moved.includes(branch.id));assert.deepEqual([branch.x,branch.y],[before.branch[0],before.branch[1]+100]);
  assert.deepEqual([m.nodes[1].x,m.nodes[1].y],before.b);assert.deepEqual([m.nodes[2].x,m.nodes[2].y],before.c);
  assert.deepEqual(trunk.waypoints||[],before.way.map(([x,y])=>[x,y+100]));assert.deepEqual(validate(m),[]);
  const other=moveCanvasNodes(m,'flow',[{id:'b',x:1000,y:60}]);assert.deepEqual(other,['b']);
});
test('画布连线不再显示「＋」分叉控件，改由卡片直接拖出多条分支',async()=>{
  const css=await readFile(new URL('../runtime/style.css',import.meta.url),'utf8');
  assert.equal(css.includes('.edge-fork-control'),false);
  assert.equal(source.includes('edge-fork-control'),false);
  const created=[];
  const element=()=>{const classes=new Set();return {dataset:{},style:{},attrs:{},childNodes:[],classList:{add:(...a)=>a.forEach(c=>{classes.add(c);created.push(c);}),remove:(...a)=>a.forEach(c=>classes.delete(c)),toggle:(c,f)=>f?classes.add(c):classes.delete(c),contains:c=>classes.has(c)},setAttribute(k,v){this.attrs[k]=v;},append(...children){for(const child of children){this.childNodes.push(child);child.parent=this;}},replaceChildren(){this.childNodes=[];},remove(){this.parent.childNodes=this.parent.childNodes.filter(n=>n!==this);}};};
  const svg=element();Object.defineProperty(svg,'innerHTML',{set(){svg.childNodes=[element()];}});
  const m=fixture();const s={model:m,current:null,camera:{scale:1},cancelConnection:null,recycleOpen:false,linesHidden:false,moduleId:'flow',selected:{type:'edge',id:'ab'},readonly:false,lastLinesSignature:null,lineTextContext:null,renderSections(){},activeCanvasNodes:()=>m.nodes,overviewEdges,canvasNodeWidth,canvasNodeHeight,routeConnections,placeConnectionLabels,connectionDisplayPath,isBranch,handleUnit:()=>1,positionArrow(){},positionEndpoint(){},positionBend(){},
    connectionKey,$:()=>svg,getComputedStyle:()=>({fontFamily:'sans-serif'}),document:{createElement:()=>({getContext:()=>({measureText:()=>({width:12})})}),createElementNS:element}};
  vm.runInContext(source.slice(source.indexOf('function paintLines(){'),source.indexOf('function edgeGeometryGesture(')),vm.createContext(s));s.paintLines();
  assert.equal(created.includes('edge-fork-control'),false);
});

test('拖动连线文字只沿连线轨迹滑动，不脱离到空白画布',()=>{
  const model=fixture();model.edges[0].labelPosition=[520,400];
  const listeners=new Map();
  const state={model,requestAnimationFrame:()=>1,cancelAnimationFrame(){},draggingLabelEdge:null,readonly:false,spacePressed:false,selected:null,dirty:false,camera:{scale:1},activeCanvasGesture:null,history:new History(),clone,overviewEdges,activeCanvasNodes:()=>state.model.nodes,routeConnections,connectionPathSamples,connectionPathProject,connectionKey,canvasPoint:e=>[e.clientX,e.clientY],drawLines(){},drawAlignmentGuides(){},renderInspector(){},updateHistoryButtons(){},scheduleSave(){},document:{addEventListener(name,fn){listeners.set(name,fn);},removeEventListener(name,fn){if(listeners.get(name)===fn)listeners.delete(name);}}};
  vm.runInContext(source.slice(source.indexOf('function edgeGeometryGesture('),source.indexOf('function dragEdgeSegment(')),vm.createContext(state));
  state.dragEdgeLabel({button:0,clientX:700,clientY:145,preventDefault(){},stopPropagation(){}},'ab');
  listeners.get('pointermove')({clientX:550,clientY:500});
  listeners.get('pointerup')({type:'pointerup',clientX:550,clientY:500});
  assert.equal(state.model.edges[0].labelPosition,undefined);
  assert.ok(Math.abs(state.model.edges[0].labelT-.25)<1e-3);
  state.dragEdgeLabel({button:0,clientX:550,clientY:145,preventDefault(){},stopPropagation(){}},'ab');
  listeners.get('pointermove')({clientX:704,clientY:220});
  listeners.get('pointerup')({type:'pointerup',clientX:704,clientY:220});
  assert.equal(state.model.edges[0].labelT,.5);
});

test('对齐飞书样式：外置悬停连接点、连线虚线/双向/无箭头、跨线跳弧、无内缩端点且无悬浮工具栏',async()=>{
  const css=await readFile(new URL('../runtime/style.css',import.meta.url),'utf8');
  assert.match(css,/\.node:not\(\.branch\) \.node-port\[data-side="top"\]\{left:50%;top:calc\(-14px \* var\(--port-scale,1\)\)\}/);
  assert.match(css,/\.connecting \.node:not\(\.branch\) \.node-port\[data-side="top"\]\{left:50%;top:0\}/);
  assert.match(css,/#lines path\.flow\.dashed,#lines \.connection-preview\.dashed\{stroke-dasharray:6 4\}/);
  assert.equal(css.includes('edge-floating-bar'),false);
  assert.equal(source.includes('edge-toolbar'),false);
  assert.equal(source.includes('updateEdgeFloatingBar'),false);
  const element=()=>{const classes=new Set();return {dataset:{},style:{},attrs:{},childNodes:[],classList:{add:(...a)=>a.forEach(c=>classes.add(c)),remove:(...a)=>a.forEach(c=>classes.delete(c)),toggle:(c,f)=>f?classes.add(c):classes.delete(c),contains:c=>classes.has(c)},setAttribute(k,v){this.attrs[k]=v;},append(...children){for(const child of children){this.childNodes.push(child);child.parent=this;}},replaceChildren(){this.childNodes=[];},remove(){this.parent.childNodes=this.parent.childNodes.filter(n=>n!==this);}};};
  const svg=element();Object.defineProperty(svg,'innerHTML',{set(){svg.childNodes=[element()];}});
  const m=fixture();m.edges[0].lineStyle='dashed';m.edges[0].arrow='both';m.nodes.push(page('d',500,-350),page('e',500,350));m.edges.push({id:'de',from:'d',to:'e',fromSide:'bottom',toSide:'top',arrow:'none'});
  const s={model:m,current:null,camera:{scale:1},cancelConnection:null,recycleOpen:false,linesHidden:false,moduleId:'flow',selected:null,readonly:true,lastLinesSignature:null,lineTextContext:null,renderSections(){},activeCanvasNodes:()=>m.nodes,overviewEdges,canvasNodeWidth,canvasNodeHeight,routeConnections,placeConnectionLabels,connectionDisplayPath,connectionCrossArcs,isBranch,
    connectionKey,$:()=>svg,getComputedStyle:()=>({fontFamily:'sans-serif'}),document:{createElement:()=>({getContext:()=>({measureText:()=>({width:12})})}),createElementNS:element}};
  vm.runInContext(source.slice(source.indexOf('function paintLines(){'),source.indexOf('function edgeGeometryGesture(')),vm.createContext(s));s.paintLines();
  const ab=svg.yuanxingLayers.views.get('ab').path,de=svg.yuanxingLayers.views.get('de').path;
  assert.equal(ab.classList.contains('dashed'),true);
  assert.equal(ab.attrs['marker-start'],'url(#arrow-start)');assert.equal(ab.attrs['marker-end'],'url(#arrow)');
  assert.equal(de.attrs['marker-start'],'none');assert.equal(de.attrs['marker-end'],'none');
  assert.match(de.attrs.d,/A6,6 0 0,[01]/);
  const geometry=svg.yuanxingLayers.geometry;
  s.selected={type:'node',id:'a'};s.paintLines();
  assert.equal(svg.yuanxingLayers.geometry,geometry);
  assert(ab.classList.contains('selected'));assert(de.classList.contains('muted'));
  s.selected={type:'node',id:'c'};s.paintLines();
  assert(!ab.classList.contains('selected'));assert(!de.classList.contains('muted'));
  s.selected=null;s.paintLines();
  delete m.edges[0].arrow;
  m.edges.push({id:'ba',from:'b',to:'a',label:'返回',selector:'#back',fromSide:'bottom',toSide:'bottom'});
  m.annotations.push({id:'tag',edge:'ab',text:'保留'});
  const before=clone(m);
  s.paintLines();assert.equal(svg.yuanxingLayers.views.size,2);assert.equal(ab.attrs['marker-start'],'url(#arrow-start)');
  s.selected={type:'edge',id:'ba'};s.paintLines();
  assert.equal(ab.dataset.edge,'ba');assert.equal(svg.yuanxingLayers.geometry.routes.get(connectionKey(m.edges[2])).edge.id,'ba');
  assert.deepEqual(m,before);
  Object.assign(s,{readonly:false,removeConnections,edit:fn=>fn(m)});svg.focus=()=>{};
  vm.runInContext(source.slice(source.indexOf('function deleteSelectedConnection(){'),source.indexOf('function closeNotice(){')),s);
  s.deleteSelectedConnection();assert.equal(m.edges.length,2);assert.deepEqual(m.edges[0],before.edges[0]);assert.deepEqual(m.annotations,before.annotations);

  const epCtx={camera:{scale:1}};
  vm.runInContext(source.slice(source.indexOf('function handleUnit('),source.indexOf('function canvasPoint(')),vm.createContext(epCtx));
  const hit=element(),dot=element(),h={dataset:{side:'right',x:'400',y:'145',branch:'false'},querySelector:sel=>sel==='.edge-endpoint-hit'?hit:dot};
  epCtx.positionEndpoint(h);assert.equal(dot.attrs.cx,400);assert.equal(dot.attrs.cy,145);
});

test('精简右侧连线说明，移除绑定点击区域/左下角删线/整理连线，并让直接编辑与画布字号位置一致',async()=>{
  const index=await readFile(new URL('../runtime/index.html',import.meta.url),'utf8');
  const core=await readFile(new URL('../runtime/core.mjs',import.meta.url),'utf8');
  const zoomTools=index.match(/<div class="zoom-tools">[\s\S]*?<\/details><\/div>/)[0];
  assert.equal(zoomTools.includes('data-action="delete-edge"'),false);
  assert.equal(zoomTools.includes('data-action="tidy-lines"'),false);
  assert.equal(source.includes('tidy-lines'),false);
  assert.equal(core.includes('tidyConnections'),false);
  assert.equal(source.includes('绑定点击区域'),false);
  const el=tag=>({tag,textContent:'',innerHTML:'',children:[],value:'',oninput:null,onblur:null,onpaste:null,className:'',type:'',onclick:null,style:{},attrs:{},
    setAttribute(k,v){this.attrs[k]=v;},append(...items){for(const item of items)if(item&&typeof item==='object')this.children.push(item);},
    replaceChildren(){this.children=[];},insertAdjacentHTML(_,html){this.html=(this.html||'')+html;},focus(){},select(){},remove(){}});
  const m={version:1,title:'t',modules:[{id:'flow',title:'flow'}],nodes:[{...page('list',0,0),title:'已有客户列表'},{...page('perm',800,0),title:'普通成员提示'},{...page('ok',800,500),title:'分配完成'},{id:'br',module:'flow',kind:'note',presentation:'branch',title:'',width:16,height:16,x:400,y:250,description:''}],edges:[{id:'e1',from:'list',to:'br',diagram:true,label:''},{id:'e2',from:'br',to:'perm',diagram:true,label:'分支1'},{id:'e3',from:'br',to:'ok',diagram:true,label:'分支2'}],annotations:[]};
  for(const [edgeId,expectedSummary] of [['e2','已有客户列表 <span aria-hidden="true">→</span> 普通成员提示'],['e1','已有客户列表 <span aria-hidden="true">→</span> 普通成员提示 / 分配完成']]){
    const pane=el('aside');
    const state={model:clone(m),overviewEdges,connectionKey,readonly:false,selected:{type:'edge',id:edgeId},moduleId:'flow',esc:v=>v||'',isBranch,node:id=>state.model.nodes.find(n=>n.id===id),
      canvasText:()=>'',selectionTools(){},deleteIconButton:(title)=>({tag:'btn',title}),deleteSelectedConnection(){},pointExplanations(){},
      editInspectedValue(){},drawLines(){},sidebar(){},pasteTextAreaImages(){},document:{createElement:el,querySelector:()=>null},$:sel=>sel==='#inspector'?pane:el('div')};
    vm.runInContext(source.slice(source.indexOf('function field('),source.indexOf('function explanationText('))+source.slice(source.indexOf('function renderInspector(){'),source.indexOf('function deleteAnnotation(')),vm.createContext(state));
    state.renderInspector();
    assert.ok(pane.html.includes(expectedSummary),expectedSummary);assert.match(pane.html,/画布示意，不触发页面跳转/);
    const labels=pane.children.filter(c=>c.tag==='label').map(c=>c.textContent);
    assert.deepEqual(labels,['操作名称','说明正文']);
    const buttons=pane.children.filter(c=>c.tag==='button').map(c=>c.textContent);
    assert.deepEqual(buttons,[]);
    assert.equal(pane.children[0].children.some(c=>c.tag==='btn'&&c.title==='删除连线及其标记'),true);
  }
  const editorDoc={created:[],querySelector:()=>null,body:{append(){}},createElement(t){const item={tag:t,style:{},attrs:{},focus(){},select(){},setSelectionRange(){},remove(){},setAttribute(k,v){this.attrs[k]=v;}};this.created.push(item);return item;}};
  const lModel=clone(fixture());lModel.edges[0].label='原文字';
  let writes=0;
  const eState={model:lModel,readonly:false,node:id=>lModel.nodes.find(n=>n.id===id),isBranch,innerWidth:1000,innerHeight:800,$:()=>({focus(){}}),edit(fn){writes++;fn(lModel);},document:editorDoc};
  vm.runInContext(source.slice(source.indexOf('function editConnectionLabel('),source.indexOf('function drawAlignmentGuides(')),vm.createContext(eState));
  eState.editConnectionLabel('ab',{preventDefault(){},stopPropagation(){}},{anchorAtPath:false,initialInput:'分'});
  const input=editorDoc.created[0];
  assert.equal(input.placeholder,'输入连线说明...');
  assert.equal(input.value,'分');
  assert.equal(eState.connectionLabelEditor.initial,'原文字');
  input.value='分支一';
  input.onkeydown({key:'Enter',stopPropagation(){},preventDefault(){}});
  assert.equal(writes,1);
  assert.equal(lModel.edges[0].label,'分支一');

  const classes=new Set(),pillRect={getBoundingClientRect:()=>({left:200,top:100,width:60,height:20.8})};
  const group={classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)},querySelector:sel=>sel==='rect'?pillRect:null};
  const scaledDoc={created:[],querySelector:sel=>sel.includes('.edge-label')?group:null,body:{append(){}},createElement(t){const item={tag:t,style:{},attrs:{},focus(){},select(){},setSelectionRange(){},remove(){},setAttribute(k,v){this.attrs[k]=v;}};this.created.push(item);return item;}};
  const scaledModel=clone(fixture());scaledModel.edges[0].label='原文字';
  const scaledState={model:scaledModel,readonly:false,camera:{x:0,y:0,scale:.8},node:id=>scaledModel.nodes.find(n=>n.id===id),isBranch,innerWidth:1000,innerHeight:800,$:()=>({focus(){}}),edit(){},document:scaledDoc};
  vm.runInContext(source.slice(source.indexOf('function editConnectionLabel('),source.indexOf('function drawAlignmentGuides(')),vm.createContext(scaledState));
  scaledState.editConnectionLabel('ab',{preventDefault(){},stopPropagation(){}},{anchorAtPath:false});
  const ed=scaledDoc.created[0];
  assert.equal(ed.style.fontSize,'9.6px');
  assert.equal(ed.style.height,'20.8px');
  assert.equal(ed.style.borderRadius,'4.8px');
  assert.equal(classes.has('editing'),true);
  const firstLeft=parseFloat(ed.style.left),firstWidth=parseFloat(ed.style.width);
  assert.ok(Math.abs(firstLeft+firstWidth/2-230)<=1);
  ed.value='一段较长的分支说明文字测试';ed.oninput();
  const nextLeft=parseFloat(ed.style.left),nextWidth=parseFloat(ed.style.width);
  assert.ok(nextWidth>firstWidth);
  assert.ok(Math.abs(nextLeft+nextWidth/2-230)<=1);
  ed.onkeydown({key:'Escape',stopPropagation(){},preventDefault(){}});
  assert.equal(classes.has('editing'),false);
});

test('同帧的卡片拖动合并，分叉跟随，最后一个指针位置在松手时同步提交',()=>{
  const model=fixture(),start=model.nodes[0],branch={...page('fork',500,500),presentation:'branch',width:16,height:16};
  model.nodes.push(branch);model.edges.push({id:'trunk',from:'a',to:'fork'});
  const cards=new Map(model.nodes.map(node=>[node.id,{dataset:{id:node.id},style:{},setPointerCapture(){},hasPointerCapture:()=>false}]));
  const listeners=new Map(),frames=new Map();
  let writes=0,serial=0,saves=0;
  const state={model,readonly:false,camera:{scale:1},activeCanvasGesture:null,activeCanvasNodes:()=>model.nodes,selectedNodeIds:()=>['a'],history:new History(),
    snapNodeGroup:(nodes,ids,[x,y])=>({positions:[{id:'a',x,y}],guides:[]}),
    recycleOpen:false,$:()=>({}),moveActiveNodes:(model,positions)=>{writes++;return moveCanvasNodes(model,'flow',positions);},
    requestAnimationFrame:fn=>{frames.set(++serial,fn);return serial;},cancelAnimationFrame:id=>frames.delete(id),
    document:{querySelectorAll:()=>cards.values(),addEventListener:(key,fn)=>listeners.set(key,fn),removeEventListener:key=>listeners.delete(key)},
    paintLines(){},drawAlignmentGuides(){},drawLines(){},updateHistoryButtons(){},scheduleSave(){saves++;},nodeOpenAfter:0,dirty:false,performance};
  vm.runInContext(source.slice(source.indexOf('function dragNode('),source.indexOf('function renderImagePreview(')),vm.createContext(state));
  const pointer=(type,x,y,id=1)=>({type,button:0,pointerId:id,clientX:x,clientY:y,preventDefault(){},stopPropagation(){}});
  state.dragNode(pointer('pointerdown',0,0),start,cards.get('a'));
  const move=listeners.get('pointermove');
  move(pointer('pointermove',9,9,2));assert.equal(frames.size,0);
  for(let i=10;i<30;i++)move(pointer('pointermove',i,i));
  assert.equal(writes,0);assert.equal(frames.size,1);
  const [[id,fn]]=[...frames];frames.delete(id);fn();
  assert.equal(writes,1);assert.equal(start.x,29);assert.equal(cards.get('fork').style.left,'529px');
  move(pointer('pointermove',35,35));
  listeners.get('pointerup')(pointer('pointerup',41,43));
  assert.equal(start.x,41);assert.equal(start.y,43);assert.equal(frames.size,0);assert.equal(writes,2);assert.equal(saves,1);
  assert.equal(cards.get('fork').style.top,'543px');assert.equal(state.history.past.length,1);
});

test('点选起点和目标可跨指针完成，点空白和外部均取消，轻点改接端不改写',()=>{
  for(const mode of ['click','empty','outside','endpoint']){
    const {state:s,event,listeners}=controllerFixture(),before=clone(s.model),a=s.model.nodes[0];
    const edit=mode==='endpoint',x=edit?1000:400;
    s.dragConnection(event('pointerdown',x,145),a,'right',edit?s.model.edges[0]:null);
    listeners.get('pointerup')(event('pointerup',x,145));
    if(!edit){
      assert.equal(typeof s.cancelConnection,'function');
      listeners.get('pointerdown')(event('pointerdown',mode==='empty'?600:1200,845,{pointerId:7,...(mode==='outside'?{target:{closest:()=>null}}:{})}));
    }
    if(mode==='click'){assert.equal(s.writes,1);assert.equal(s.model.edges.at(-1).to,'c');assert.deepEqual(s.undo[0],before);}
    else{assert.equal(s.writes,0);assert.deepEqual(s.model,before);}
    assert.equal(s.cancelConnection,null);assert.equal(listeners.size,0);
  }
});

test('小幅错位吸附成直线，Alt 可自由落点，端口附近小幅抖动仍保留吸附',()=>{
  for(const scale of [.5,1,2]){
    const {state:s,event,listeners}=controllerFixture();
    s.camera.scale=scale;s.model.edges=[];s.model.nodes[1].y=8/scale;
    s.dragConnection(event('pointerdown',400,145),s.model.nodes[0],'right');
    listeners.get('pointerup')(event('pointerup',1100,145));
    const line=routeConnections(s.model.nodes,s.model.edges)[0];
    assert.equal(line.route.points.length,2);assert.equal(line.end[1],145);
  }
  const {state:s,event,listeners}=controllerFixture();s.model.edges=[];
  s.dragConnection(event('pointerdown',400,145),s.model.nodes[0],'right');
  listeners.get('pointerup')(event('pointerup',1000,150,{altKey:true}));
  assert.equal(s.model.edges[0].toAnchor[1],150/290);
  const b=s.model.nodes[1],previous=connectionTarget([b],[1000,145],{tolerance:14});
  assert.equal(connectionTarget([b],[1000,163],{tolerance:14,previous}).snapped,'magnet');
  assert.equal(connectionTarget([b],[1000,170],{tolerance:14,previous}).snapped,'contour');
});

test('拖到边缘持续平移，离开视口或取消释放动画帧，点选模式不平移',()=>{
  const {state:s,event,listeners,viewport,frames}=controllerFixture();
  viewport.getBoundingClientRect=()=>({left:0,right:800,top:0,bottom:600});
  Object.assign(s.camera,{x:0,y:0});s.pauseCanvasHeavyWork=()=>{};s.transform=()=>{};
  const tick=time=>{const [[key,fn]]=[...frames];frames.delete(key);fn(time);};
  const begin=()=>s.dragConnection(event('pointerdown',400,145),s.model.nodes[0],'right');
  begin();listeners.get('pointermove')(event('pointermove',798,145));tick(16);
  const first=s.camera.x;assert(first<0);tick(32);assert(s.camera.x<first);
  listeners.get('pointermove')(event('pointermove',802,145));tick(48);assert.equal(frames.size,0);
  listeners.get('pointermove')(event('pointermove',5,145));tick(64);s.cancelConnection();
  assert.equal(frames.size,0);assert.equal(s.writes,0);
  begin();listeners.get('pointerup')(event('pointerup',400,145));
  const x=s.camera.x;listeners.get('pointermove')(event('pointermove',799,145));tick(80);
  assert.equal(s.camera.x,x);assert.equal(frames.size,0);s.cancelConnection();
});
