// 页面目录与模块管理界面，业务修改由工作台传入的回调完成。
import {isDeletedNode} from './core.mjs';
const librarySvgNS='http://www.w3.org/2000/svg';
const libraryIconPaths={
  plus:['M12 5v14M5 12h14'],
  search:['M20 20l-4-4','M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z'],
  module:['M3 6h7l2 2h9v12H3Z','M3 6V4h7l2 2'],
  delete:['M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7'],
  grip:['M8 5h.01M16 5h.01M8 12h.01M16 12h.01M8 19h.01M16 19h.01']
};
function libraryElement(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el;}
function libraryIcon(name){const svg=document.createElementNS(librarySvgNS,'svg');for(const [key,value] of Object.entries({width:'16',height:'16',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':name==='grip'?'3':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value);for(const d of libraryIconPaths[name]||[]){const path=document.createElementNS(librarySvgNS,'path');path.setAttribute('d',d);svg.append(path);}return svg;}
function libraryButton(label,onclick,className=''){const b=libraryElement('button',className,label);b.type='button';if(label)b.title=label;b.onclick=onclick;return b;}
function libraryIconButton(name,label,onclick,className=''){const b=libraryButton(undefined,onclick,`library-icon ${className}`);b.title=label;b.setAttribute('aria-label',label);b.append(libraryIcon(name));return b;}
const libraryIsPage=n=>!(n.kind==='note'&&n.presentation==='branch');
const libraryCompareNodes=(a,b)=>(a.y||0)-(b.y||0)||(a.x||0)-(b.x||0);
const librarySearchable=(value,query)=>String(value||'').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
const toggleClass=(el,name,on)=>{if(el?.classList)el.classList.toggle(name,on);else if(el){const set=new Set(String(el.className||'').split(/\s+/).filter(Boolean));if(on)set.add(name);else set.delete(name);el.className=[...set].join(' ');}};

// 缩略图只渲染进入时的状态；此函数不安装事件，也不修改真实页面。
export function initializeCanvasThumbnail(doc,context={}){
  for(const element of doc.querySelectorAll('[data-yx-bind]')){
    const key=element.dataset.yxBind;if(!(key in context))continue;
    if(element.type==='checkbox')element.checked=!!context[key];
    else if(element.type==='radio')element.checked=element.value===String(context[key]);
    else element.value=String(context[key]);
  }
  for(const element of doc.querySelectorAll('[data-yx-initial-visible]'))element.hidden=String(context[element.dataset.yxInitialVisible]??'')!==element.dataset.yxValue;
  for(const element of doc.querySelectorAll('[data-yx-text]'))element.textContent=String(context[element.dataset.yxText]??'');
  for(const element of doc.querySelectorAll('[data-yx-visible]'))element.hidden=String(context[element.dataset.yxVisible]??'')!==element.dataset.yxValue;
}

// 保留仍在画布上的节点 DOM；移动已有 iframe 会让浏览器重新加载原型。
export function reconcileCanvasCards(host,nodes,render){
  const existing=new Map([...host.children].map(card=>[card.dataset.id,card])),wanted=new Set(nodes.map(n=>n.id));
  for(const [id,card] of existing)if(!wanted.has(id))card.remove();
  for(const n of nodes){const card=render(n,existing.get(n.id));if(card.parentNode!==host)host.append(card);}
}

export function searchCanvasPages(model,query){
  if(!query.trim())return [];
  const byId=new Map(model.nodes.map(n=>[n.id,n])),rank=new Map(model.modules.map((m,i)=>[m.id,i])),matches=new Map();
  for(const n of model.nodes){
    if(isDeletedNode(model,n)||!libraryIsPage(n)||!librarySearchable(n.title,query))continue;
    const target=n.overview===false?byId.get(n.overviewAlias):n;
    if(target&&!isDeletedNode(model,target)&&target.overview!==false&&libraryIsPage(target)&&rank.has(target.module))matches.set(target.id,target);
  }
  return [...matches.values()].sort((a,b)=>rank.get(a.module)-rank.get(b.module)||libraryCompareNodes(a,b));
}

export function createLibrary({getModel,getModule,getCurrent,getSelected,getRecycleOpen,openRecycle,readonly=false,rename,openPage,locateNode,selectModule,removeModule,moveModule,addModule}){
  let sidebarQuery='',dragging=null,sidebar=null,shell=null;
  const model=()=>getModel(),moduleId=()=>{const value=getModule?.();return typeof value==='object'?value?.id:value;};
  const currentId=()=>{const value=getCurrent?.();return typeof value==='object'?value?.id:value;};
  const moduleTitle=id=>model().modules.find(m=>m.id===id)?.title||'未归属模块';
  const selectedIds=()=>{const selection=getSelected?.();return selection?.type==='nodes'?selection.ids:selection?.type==='node'?[selection.id]:[];};
  let folds,previousModule,followed,lastModuleOrder='',lastResultsSig='',lastRecycleCount=-1,lastRecycleActive=null;
  const moduleEntries=new Map(),pageElById=new Map(),resultElById=new Map();
  let activePageIds=new Set();
  const foldKey=()=>'yuanxing-folds:'+location.pathname+':'+model().title;
  function storeFolds(){try{localStorage.setItem(foldKey(),JSON.stringify([...folds]));}catch{}}
  function visit(table,id,event,anchor){
    const page=table==='nodes',single=()=>page?locateNode?.(id):selectModule(id);
    if(!event?.detail){if(page&&openPage)openPage(id);else single();return;}
    if(event.detail===2){
      if(!readonly&&rename)rename(table,id,anchor);
      else if(page)openPage?.(id);
      return;
    }
    if(event.detail===1)single();
  }
  const pageHint=readonly?'单击定位，双击打开':'单击定位，双击改名，回车打开';
  function highlight(el){
    const text=el.textContent,term=sidebarQuery.trim().toLocaleLowerCase();
    if(!term)return;
    const lower=text.toLocaleLowerCase();let pos=0,index=lower.indexOf(term);
    if(index<0)return;
    el.replaceChildren();
    while(index>=0){
      el.append(text.slice(pos,index),libraryElement('mark','',text.slice(index,index+term.length)));
      pos=index+term.length;index=lower.indexOf(term,pos);
    }
    el.append(text.slice(pos));
  }
  function pageRow(n){
    const row=libraryElement('div','library-page'),main=libraryButton(undefined,event=>visit('nodes',n.id,event,main),'library-page-main');row.dataset.node=n.id;main.title=pageHint;
    const title=libraryElement('span','library-page-title',n.title||'未命名页面');main.append(title);
    const metadata=libraryElement('span','library-page-meta',moduleTitle(n.module));
    highlight(title);highlight(metadata);main.append(metadata);row.append(main);
    const active=model().nodes.find(item=>item.id===currentId())?.overviewAlias||currentId();row.classList.toggle('active',active===n.id||selectedIds().includes(n.id));return row;
  }
  function sidebarResults(host){
    const query=sidebarQuery.trim();
    if(!query){
      if(lastResultsSig){host.replaceChildren();resultElById.clear();lastResultsSig='';}
      return;
    }
    const matchedModules=model().modules.filter(m=>librarySearchable(m.title,query));
    const nodes=searchCanvasPages(model(),query);
    const sig=query+'\0'+matchedModules.map(m=>m.id+':'+m.title).join('\x01')+'\0'+nodes.map(n=>n.id+':'+n.title+':'+n.module).join('\x01');
    if(sig===lastResultsSig)return;
    lastResultsSig=sig;
    host.replaceChildren();resultElById.clear();
    for(const m of matchedModules){
      const b=libraryButton(m.title,()=>selectModule(m.id),'library-page-main module');
      highlight(b);host.append(b);
    }
    for(const n of nodes){const row=pageRow(n);resultElById.set(n.id,row);host.append(row);}
    if(!host.children.length)host.append(libraryElement('p','library-empty','未找到模块或页面'));
  }
  function mountShell(nav){
    moduleEntries.clear();pageElById.clear();resultElById.clear();activePageIds=new Set();
    lastModuleOrder='';lastResultsSig='';lastRecycleCount=-1;lastRecycleActive=null;
    nav.replaceChildren();
    const tools=libraryElement('div','library-sidebar-tools');
    const search=libraryElement('input','library-search');search.type='search';search.placeholder='搜索模块或页面';search.setAttribute('aria-label',search.placeholder);search.value=sidebarQuery;
    const commands=libraryElement('div','library-sidebar-commands');commands.append(libraryElement('span','library-module-heading','模块'));
    if(!readonly&&addModule)commands.append(libraryIconButton('plus','新增模块',()=>{sidebarQuery='';addModule();}));
    const searchWrap=libraryElement('div','library-search-wrap');searchWrap.append(libraryIcon('search'),search);tools.append(searchWrap,commands);nav.append(tools);
    const results=libraryElement('div','library-sidebar-results'),modules=libraryElement('div','library-modules');nav.append(results,modules);
    let cursor=-1;
    const updateSearch=()=>{
      cursor=-1;sidebarQuery=search.value;modules.hidden=!!sidebarQuery.trim();
      sidebarResults(results);results.scrollTop=0;
    };
    search.oninput=updateSearch;search.onsearch=()=>{if(search.value!==sidebarQuery)updateSearch();};
    search.onkeydown=event=>{
      if(event.isComposing||event.keyCode===229)return;
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();search.value='';updateSearch();syncSelection(true);return;}
      const items=[...results.querySelectorAll('button')];if(!items.length)return;
      if(event.key==='Enter'){
        event.preventDefault();const item=items[Math.max(0,cursor)],id=item.parentElement.dataset.node;
        if(id)openPage?.(id);else item.click();return;
      }
      if(!['ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();
      cursor=cursor<0?(event.key==='ArrowDown'?0:items.length-1):(cursor+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
      items.forEach((item,i)=>item.classList.toggle('keyboard-current',i===cursor));
      items[cursor].scrollIntoView({block:'nearest'});
    };
    let endDrop=null;
    if(!readonly&&moveModule){endDrop=libraryElement('div','library-end-drop','移到最后');endDrop.ondragover=event=>{if(dragging){event.preventDefault();event.dataTransfer.dropEffect='move';}};endDrop.ondrop=event=>{event.preventDefault();if(dragging){const id=dragging;dragging=null;moveModule(id,null);}nav.classList.remove('library-dragging');};}
    let recycleBtn=null,recycleCountEl=null;
    if(openRecycle){const footer=libraryElement('div','library-sidebar-footer');recycleBtn=libraryButton(undefined,openRecycle,'library-recycle');recycleCountEl=libraryElement('span','library-recycle-count','0');recycleBtn.title='回收站：查看已删除的内容';recycleBtn.append(libraryIcon('delete'),libraryElement('span','','回收站'),recycleCountEl);footer.append(recycleBtn);nav.append(footer);}
    shell={nav,search,results,modules,endDrop,recycleBtn,recycleCountEl};
  }
  function createModuleEntry(nav,m){
    const group=libraryElement('div','library-module'),row=libraryElement('div','library-module-row');row.dataset.module=m.id;
    if(!readonly&&moveModule){
      const handle=libraryIconButton('grip','调整模块顺序（↑ / ↓）',()=>{},'library-module-handle');handle.draggable=true;
      handle.ondragstart=event=>{dragging=m.id;nav.classList.add('library-dragging');event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',m.id);};
      handle.ondragend=()=>{dragging=null;nav.classList.remove('library-dragging');nav.querySelectorAll('.library-drop-before').forEach(el=>el.classList.remove('library-drop-before'));};
      handle.onkeydown=event=>{const list=model().modules,index=list.findIndex(item=>item.id===m.id);if(event.key==='ArrowUp'&&index>0){event.preventDefault();moveModule(m.id,list[index-1].id);}else if(event.key==='ArrowDown'&&index<list.length-1){event.preventDefault();moveModule(m.id,list[index+2]?.id||null);}};
      row.append(handle);
      row.ondragover=event=>{if(dragging&&dragging!==m.id){event.preventDefault();event.dataTransfer.dropEffect='move';row.classList.add('library-drop-before');}};
      row.ondragleave=event=>{if(!row.contains(event.relatedTarget))row.classList.remove('library-drop-before');};
      row.ondrop=event=>{event.preventDefault();if(dragging&&dragging!==m.id){const id=dragging;dragging=null;moveModule(id,m.id);}nav.classList.remove('library-dragging');row.classList.remove('library-drop-before');};
    }
    const title=libraryButton(undefined,event=>visit('modules',m.id,event,title),'module');
    const titleSpan=libraryElement('span','library-module-title',m.title);
    const pages=libraryElement('div','library-pages');
    const arrow=libraryButton(undefined,()=>entry.expand(!folds.has(m.id)),'library-fold');
    arrow.removeAttribute?.('title');
    title.append(titleSpan);title.title=readonly?m.title:'双击修改模块名称';row.append(title,arrow);
    if(!readonly&&removeModule){
      const menu=libraryElement('div','library-context');menu.popover='auto';
      const del=libraryButton('删除模块',()=>{menu.hidePopover();removeModule(m.id);},'danger');
      menu.append(del);row.append(menu);
      title.setAttribute('aria-haspopup','true');
      title.onkeydown=event=>{
        if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')row.oncontextmenu(event);
      };
      menu.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();menu.hidePopover();title.focus();}};
      row.oncontextmenu=event=>{
        event.preventDefault();if(menu.matches(':popover-open'))menu.hidePopover();
        menu.showPopover();
        const rect=row.getBoundingClientRect();
        menu.style.left=Math.max(4,Math.min(event.clientX||rect.left,innerWidth-menu.offsetWidth-6))+'px';
        menu.style.top=Math.max(4,Math.min(event.clientY||rect.bottom,innerHeight-menu.offsetHeight-6))+'px';
        del.focus({preventScroll:true});
      };
    }
    group.append(row,pages);
    const entry={
      id:m.id,mod:m,group,row,title,titleSpan,arrow,pages,own:[],active:null,open:null,
      lastTitle:m.title,structSig:null,buttons:new Map(),
      expand(open){
        if(open)folds.add(entry.id);else folds.delete(entry.id);
        entry.open=open;
        if(open)entry.syncPages();
        pages.hidden=!open;arrow.setAttribute('aria-expanded',String(open));
        arrow.setAttribute('aria-label',(open?'收起':'展开')+entry.mod.title);storeFolds();
      },
      syncPages(){
        const nodes=entry.own.slice().sort(libraryCompareNodes);
        const sections=entry.mod.sections||[];
        const secTitle=id=>sections.find(s=>s.id===id)?.title||'';
        const structSig=nodes.map(n=>n.id+'\x02'+(n.section?secTitle(n.section):'')).join('\x01');
        if(structSig===entry.structSig){
          for(const n of nodes){
            const b=entry.buttons.get(n.id);
            if(b&&b.textContent!==n.title)b.textContent=n.title;
          }
          return;
        }
        for(const id of entry.buttons.keys())if(pageElById.get(id)===entry.buttons.get(id))pageElById.delete(id);
        entry.buttons.clear();pages.replaceChildren();entry.structSig=structSig;
        let section;
        if(!nodes.length){pages.append(libraryElement('div','state-section','暂无页面'));return;}
        const sel=new Set(selectedIds()),cur=currentId();
        for(const n of nodes){
          if(n.section&&n.section!==section){section=n.section;const name=secTitle(section);if(name)pages.append(libraryElement('div','state-section',name));}else if(!n.section)section=null;
          const page=libraryElement('div','library-sidebar-page'),b=libraryButton(n.title,event=>visit('nodes',n.id,event,b),`state ${cur===n.id||sel.has(n.id)?'active':''}`);b.dataset.node=n.id;b.title=pageHint;
          if(section)page.className+=' grouped';
          page.append(b);pages.append(page);
          entry.buttons.set(n.id,b);pageElById.set(n.id,b);
        }
      }
    };
    return entry;
  }
  function renderSidebar(nav){
    sidebar=nav;
    const curMod=moduleId();
    if(!folds){
      try{folds=new Set(JSON.parse(localStorage.getItem(foldKey())||'null')??[curMod]);}
      catch{folds=new Set([curMod]);}
    }
    if(previousModule!==undefined&&previousModule!==curMod){folds.add(curMod);storeFolds();}
    previousModule=curMod;
    if(!shell||shell.nav!==nav)mountShell(nav);
    if(shell.search.value!==sidebarQuery)shell.search.value=sidebarQuery;
    const hasQuery=!!sidebarQuery.trim();
    shell.modules.hidden=hasQuery;
    sidebarResults(shell.results);
    const m=model(),moduleIds=new Set(m.modules.map(item=>item.id)),grouped=new Map();
    let recycledCount=0;
    for(const n of m.nodes){
      if(isDeletedNode(m,n)){if(libraryIsPage(n)&&moduleIds.has(n.module))recycledCount++;continue;}
      if(n.overview===false||!libraryIsPage(n))continue;
      let list=grouped.get(n.module);if(!list){list=[];grouped.set(n.module,list);}
      list.push(n);
    }
    const inRecycle=!!getRecycleOpen?.();
    const orderKey=m.modules.map(item=>item.id).join('\0');
    for(const mod of m.modules){
      let entry=moduleEntries.get(mod.id);
      if(!entry){entry=createModuleEntry(nav,mod);moduleEntries.set(mod.id,entry);}
      else{
        entry.mod=mod;
        if(entry.lastTitle!==mod.title){
          entry.lastTitle=mod.title;
          entry.titleSpan.textContent=mod.title;
          entry.title.title=readonly?mod.title:'双击修改模块名称';
          entry.arrow.setAttribute('aria-label',(entry.open?'收起':'展开')+mod.title);
        }
      }
      entry.own=grouped.get(mod.id)||[];
      const isActive=mod.id===curMod&&!inRecycle;
      if(entry.active!==isActive){
        entry.active=isActive;
        toggleClass(entry.title,'active',isActive);
        if(isActive)entry.row.setAttribute('aria-current','true');
        else entry.row.removeAttribute?.('aria-current');
      }
      const open=folds.has(mod.id);
      if(entry.open!==open){
        entry.open=open;
        entry.pages.hidden=!open;
        entry.arrow.setAttribute('aria-expanded',String(open));
        entry.arrow.setAttribute('aria-label',(open?'收起':'展开')+mod.title);
      }
      if(open)entry.syncPages();
    }
    if(orderKey!==lastModuleOrder){
      for(const [id,entry] of moduleEntries){
        if(!moduleIds.has(id)){
          for(const pageId of entry.buttons.keys())if(pageElById.get(pageId)===entry.buttons.get(pageId))pageElById.delete(pageId);
          moduleEntries.delete(id);
        }
      }
      shell.modules.replaceChildren();
      for(const mod of m.modules)shell.modules.append(moduleEntries.get(mod.id).group);
      if(shell.endDrop)shell.modules.append(shell.endDrop);
      lastModuleOrder=orderKey;
    }
    if(shell.recycleBtn){
      if(lastRecycleActive!==inRecycle){lastRecycleActive=inRecycle;toggleClass(shell.recycleBtn,'active',inRecycle);}
      if(lastRecycleCount!==recycledCount){lastRecycleCount=recycledCount;shell.recycleCountEl.textContent=String(recycledCount);}
    }
    if(nav.querySelectorAll)syncSelection();
  }
  function syncSelection(force=false){
    if(!sidebar)return;
    const m=model(),sel=new Set(selectedIds()),cur=currentId();
    let curNode;
    if(cur)for(const item of m.nodes)if(item.id===cur){curNode=item;break;}
    const active=curNode?.overviewAlias||cur;
    const id=active||sel.values().next().value;
    const follow=id&&!sidebarQuery.trim()&&!sidebar.hidden&&(force||followed!==id);
    if(follow){
      let targetNode=curNode?.id===id?curNode:null;
      if(!targetNode)for(const item of m.nodes)if(item.id===id){targetNode=item;break;}
      const entry=targetNode&&moduleEntries.get(targetNode.module);
      if(entry&&entry.pages.hidden)entry.expand(true);
    }
    const nextActive=new Set(sel);if(active)nextActive.add(active);
    for(const prevId of activePageIds){
      if(!nextActive.has(prevId)){
        pageElById.get(prevId)?.classList.toggle('active',false);
        resultElById.get(prevId)?.classList.toggle('active',false);
      }
    }
    for(const nextId of nextActive){
      pageElById.get(nextId)?.classList.toggle('active',true);
      resultElById.get(nextId)?.classList.toggle('active',true);
    }
    activePageIds=nextActive;
    const target=id?pageElById.get(id):null;
    if(follow&&target)target.scrollIntoView({block:'nearest'});
    if(!sidebar.hidden)followed=id;
  }
  function focusSearch(){const search=shell?.search||sidebar?.querySelector('.library-search');search?.focus();search?.select();}
  return {renderSidebar,focusSearch,syncSelection};
}

export const libraryStyles=`
#sidebar .library-sidebar-tools{position:sticky;top:0;z-index:3;padding:0 0 12px;background:var(--surface);box-shadow:0 -16px 0 var(--surface)}
.library-search-wrap{display:flex;align-items:center;gap:8px;height:32px;padding:0 8px;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface);color:var(--subtle)}
.library-search-wrap:hover{border-color:var(--subtle)}
.library-search-wrap:focus-within{border-color:var(--green);outline:2px solid var(--selected);outline-offset:1px}
.library-search-wrap>svg{flex:none}
#sidebar .library-search{flex:1;min-width:0;min-height:28px;height:28px;margin:0;padding:4px 0;border:0;background:transparent;color:var(--ink);font-size:13px;line-height:20px;outline:none}
.library-sidebar-commands{display:flex;align-items:center;gap:8px;margin-top:12px}
#sidebar .library-sidebar-commands button{width:auto;display:inline-flex;align-items:center;justify-content:center;font-size:13px}
.library-module-heading{flex:1;padding:4px 8px;color:var(--muted);font-size:12px;font-weight:600}
.library-icon{display:inline-flex!important;align-items:center;justify-content:center;flex:none;width:28px!important;height:28px;min-height:28px;padding:4px!important;border:1px solid transparent;border-radius:var(--radius);color:var(--muted)}
.library-icon.danger{color:var(--danger)}
.library-module{margin:0 0 4px}
.library-module-row{position:relative;display:flex;align-items:center;gap:2px;height:36px;padding:0 5px 0 24px;border-radius:6px}
#sidebar .library-module-row .module{display:flex;align-items:center;justify-content:flex-start;flex:1;gap:8px;min-width:0;height:32px;min-height:0;width:auto;padding:0 5px;font-size:13px;line-height:20px;font-weight:600;text-align:left}
.library-module-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#sidebar .library-module-handle{position:absolute;left:4px;top:50%;transform:translateY(-50%);width:20px!important;height:24px;min-height:0;padding:0!important;cursor:grab;opacity:0}
#sidebar .library-module-row:hover .library-module-handle,#sidebar .library-module-row:focus-within .library-module-handle{opacity:1}
.library-module-row.library-drop-before::before{content:"";position:absolute;inset:0 4px auto;height:2px;background:var(--green);pointer-events:none}
.library-sidebar-page{position:relative;display:flex;align-items:center;min-width:0;margin-left:22px;padding-left:9px;border-left:1px solid var(--line)}
#sidebar .library-sidebar-page .state{flex:1;min-width:0;min-height:32px;width:auto;padding:5px 8px;font-size:13px;line-height:20px;text-align:left}
.library-end-drop{display:none;margin-top:12px;padding:8px;border:1px dashed var(--border);border-radius:var(--radius);color:var(--muted);text-align:center;font-size:12px}
.library-dragging .library-end-drop{display:block}
.library-page{position:relative;display:flex;align-items:center;margin-bottom:4px;border-radius:var(--radius)}
#sidebar .library-page-main{display:block;flex:1;min-width:0;width:100%;padding:8px;text-align:left}
#sidebar .library-sidebar-page .state,#sidebar .state-section,#sidebar .library-page-main,.library-page-title,.library-page-meta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.library-page-title{display:block;font-size:13px;line-height:20px}
.library-page-meta{display:block;margin-top:4px;color:var(--muted);font-size:12px;line-height:18px}
.library-page.active{background:var(--focus-wash)}
.library-page.active .library-page-title{color:var(--focus-text)}
.library-empty{margin:0;padding:24px 8px;color:var(--muted);text-align:center;font-size:12px}
#sidebar{display:flex;flex-direction:column;overflow:hidden}
#sidebar .library-sidebar-tools{flex:none}
.library-modules,.library-sidebar-results{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
.library-sidebar-results:empty{display:none}
.library-sidebar-footer{flex:none;margin:12px -12px -16px;padding:8px 12px 12px;border-top:1px solid var(--line);background:var(--surface)}
#sidebar .library-recycle{display:flex;align-items:center;gap:8px;width:100%;padding:5px 8px;color:var(--muted)}
#sidebar .library-recycle.active{background:var(--selected);color:var(--selected-ink)}
.library-recycle-count{margin-left:auto;font-size:12px;font-variant-numeric:tabular-nums}

#sidebar .library-fold{display:grid;place-items:center;flex:none;width:24px;height:24px;min-height:0;padding:0;color:var(--muted)}
#sidebar .library-fold::after{content:'';width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateX(-1px) rotate(-45deg)}
#sidebar .library-fold[aria-expanded=true]::after{transform:translateY(-1px) rotate(45deg)}
#sidebar .library-fold:is(:hover,:active){background:transparent;color:var(--focus-text)}
#sidebar .library-module-handle:is(:hover,:active){background:transparent;color:var(--focus-text)}
@media(hover:hover) and (pointer:fine){
  #sidebar .library-module-row:not(:hover):not(:focus-within) .library-fold{opacity:0}
}
#sidebar .state-section{margin:10px 8px 4px 38px;color:var(--subtle);font-size:12px}
#sidebar .state.active{background:var(--focus-wash);color:var(--focus-text);font-weight:400}
#sidebar .library-sidebar-page.grouped{padding-left:24px}
#sidebar .library-module-row:hover{background:var(--hover)}
#sidebar .library-module-row .module:hover{background:transparent}
#sidebar .library-module-row[aria-current="true"]{background:var(--focus-wash)}
#sidebar .library-module-row[aria-current="true"]::after{content:"";position:absolute;left:0;top:8px;bottom:8px;width:2px;border-radius:2px;background:var(--focus-edge);pointer-events:none}
#sidebar .library-module-row .module.active{background:transparent;color:var(--focus-text);font-weight:600}
#sidebar .library-module-row:has(.title-editor){background:transparent}
#sidebar .library-module-row:has(.title-editor)::after{display:none}
#sidebar .library-module-row:has(.title-editor) :is(.library-fold,.library-module-handle){visibility:hidden}
#sidebar .library-page:has(.title-editor){background:transparent}
#sidebar .library-context{position:fixed;inset:auto;margin:0;padding:4px;border:1px solid var(--line);border-radius:8px;box-shadow:var(--floating-shadow);min-width:130px}
#sidebar .library-context:not(:popover-open){display:none}
#sidebar mark{background:#fff0b4;color:inherit;border-radius:2px}
#sidebar .keyboard-current{background:var(--selected);box-shadow:inset 0 0 0 1px var(--green)}
`;
