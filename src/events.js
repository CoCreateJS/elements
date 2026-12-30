/********************************************************************************
 * Copyright (C) 2023 CoCreate and Contributors.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 ********************************************************************************/

import evaluate from "@cocreate/evaluate";
import { getData, queryElements, setData } from "@cocreate/utils";
import actions from "./actions.js";
import "./prototype/index.js";
import observer from "@cocreate/observer";
import { getAttributeAsync } from "./prototype/getAttribute.js";
import { on, once, off, emit } from "@cocreate/utils";

export function createEngine(root = document, deps = {}) {
 const defaults = {toggle:['click'],click:['click'],hover:['mouseover','mouseout'],mouseover:['mouseover'],mouseout:['mouseout'],input:['input'],change:['change'],selected:['click'],onload:['onload'],observe:['observer'],intersection:['intersection'],resize:['onload','resize'],localstorage:['onload'],focus:['focus'],blur:['blur'],error:['error']};
 const plans = new WeakMap();
 const elements = new Map();
 const custom = new Map();
 const predicates = new Map();
 const callbacks = new Map();

 const query = (source, selector, prefix) => deps.queryElements ? deps.queryElements({element:source,selector,prefix:`${prefix}-`}) : root.querySelectorAll(selector);
 const evaluateValue = (value, node, payload) => deps.evaluate ? deps.evaluate({executeAST:value,node,payload,sandbox:{$this:node}}) : value;
 const resize = typeof ResizeObserver==='function'?new ResizeObserver(entries => {for(const e of entries) for(const p of plans.get(e.target)?.values() || []) if(p.events.includes('resize')&&!p.controller.signal.aborted&&!p.consumed?.has('resize')) {if(p.once.has('resize'))(p.consumed??=new Set()).add('resize');e.target.width=e.contentRect.width+'px';e.target.setAttribute(p.name+'-if-value',e.target.width);run(e.target,p);if(p.once.has('resize')&&![...plans.get(e.target).values()].some(other=>other.events.includes('resize')&&!other.controller.signal.aborted&&!other.consumed?.has('resize')))resize.unobserve(e.target);}}):null;
 async function insert(target,method,position,content){
  if(deps.insert)return deps.insert(target,method,position,content);
  const current=target.editor;
  const stored=deps.getEditorDetails?.(target);
  const details=typeof current?.getStart==='function'?current:target.editorDetails||stored;
  const detail=Array.isArray(details)?details.find(item=>item.liveNode===target||item.element===target):details;
  const sourceDetails=detail||details;
  const editorElement=sourceDetails?.element||sourceDetails?.editorElement||target.closest?.('[editor], [contenteditable]');
  if(!editorElement?.editor?.updateText)return target[method](position,content);
  const point=sourceDetails.getInsertionPoint?.(position);
  if(point)return point.editor.updateText({start:point.offset,length:0,value:String(content)});
  if(typeof sourceDetails.getInsertionPoint==='function')throw new RangeError('Invalid editor insertion position');
  const outer=sourceDetails.getOuterRange?.(),inner=sourceDetails.getContentRange?.();
  const start=({beforebegin:outer?.start??sourceDetails.start,afterbegin:inner?.start??sourceDetails.contentStart,beforeend:inner?.end??sourceDetails.contentEnd,afterend:outer?.end??sourceDetails.end})[position];
  if(!Number.isInteger(start))throw new RangeError('Editor insertion requires a current source range');
  return editorElement.editor.updateText({start,length:0,value:String(content)});
 }
 function compile(el,name){
  const options={}, ops=[];
  for(const a of el.attributes){
   if(attributePrefix(a.name)!==name)continue;
   if(a.name.startsWith(name+'-'))options[a.name.slice(name.length+1)]=a.value;
   else if(a.name===name||a.name.startsWith(name+'.'))ops.push([a.name,a.value]);
  }
  if(options.controls!==undefined)options.controls=[...new Set(options.controls.split(/\s+/).filter(Boolean))];
  return {name,options,ops,events:[...new Set([...(options.on?.split(',').map(x=>x.trim()).filter(Boolean)??(options.once!==undefined?[]:defaults[name]||[])),...(options.once?.split(',').map(x=>x.trim()).filter(Boolean)||[])])],once:new Set(options.once?.split(',').map(x=>x.trim()).filter(Boolean)||[])};
 }
 async function applyEntries(target,source,eventRoot,prefix,options,op,rawValue,eventSource,isActive,assignments){
  const [rawKey]=op;
  const entries=rawKey===null?Object.entries(rawValue||{}):[[rawKey,rawValue]];
  for(const [key,item] of entries){
   if (!isActive()) return;
   const lower=key.toLowerCase();
   let result;
   if(lower==='$insertadjacenthtml'||lower==='$insertadjacenttext'){
    const method=lower.endsWith('html')?'insertAdjacentHTML':'insertAdjacentText';
    const contentSource=options.element&&source?query(source,options.element,prefix)[0]:eventSource;
    if(options.value===undefined&&!contentSource)continue;
    const selected=options.value??contentSource?.getValue?.()??contentSource?.value??'';
    const insertContent = content => {
     if (isActive()) return insert(target,method,String(item).toLowerCase(),content??'');
    };
    result=selected?.then?selected.then(insertContent):insertContent(selected);
   }else if(lower==='$insertadjacentelement'){
    const element=options.element&&source?query(source,options.element,prefix)[0]:null;
    if(element)result=target.insertAdjacentElement(item,element);
   }else{
    assignments.push(...await setData({
     elements:[target],
     data:{[key]:item},
     toggle:options.toggle!==false,
     deactivate:options.toggle!==false&&!!source&&source!==eventRoot,
     dispatch:target===eventSource&&["input","change"].includes(prefix)?true:undefined,
     isActive
    }));
    continue;
   }
   if(result?.then)await result;
  }
 }
 async function collectOperations(source,prefix){
  const data = await getData({elements:[source],prefix,normalize:false});
  const explicitKey=source.getAttribute(prefix+"-key");
  const operations = Object.entries(data).map(([key,value]) => [key,value,explicitKey===key||explicitKey===key+"[]" ? "value" : !source.hasAttribute(prefix+"."+key) || source.getAttribute(prefix+"."+key)!==value]);
  const expression=source.getAttribute(prefix);
  if(expression?.trim().startsWith('$') && !source.closest?.('[template]') && source.getAttribute(prefix+'-get-data')!=='false' && source.getAttribute('get-data')!=='false') operations.push([null,expression,true]);
  return operations;
 }
 async function applyOperations(target,source,eventRoot,prefix,options,eventSource,payload,isActive,operations){
  const assignments=[];
  for(const op of operations){
   if (!isActive()) return assignments;
   const [rawKey,rawValue,ast]=op;
   const resolved = ast === "value" ? rawValue : ast || payload !== undefined || eventSource !== source
    ? evaluateValue(rawValue,eventSource,payload)
    : source && deps.getAttributeAsync && source.getAttribute(prefix+'.'+rawKey)===rawValue
     ? typeof rawValue === 'string' && !rawValue.includes('$') && !(rawValue.startsWith('`') && rawValue.indexOf('`',1)===rawValue.length-1)
      ? rawValue : deps.getAttributeAsync(source,prefix+'.'+rawKey) : !source && ast===false ? rawValue : evaluateValue(rawValue,eventSource,payload);
   const value = resolved?.then ? await resolved : resolved;
   if (!isActive()) return assignments;
   await applyEntries(target,source,eventRoot,prefix,options,op,value,eventSource,isActive,assignments);
  }
  return assignments;
 }
 function resolveTargets(source,options,params,prefix){
  if(options.controls!==undefined){
   if(!Array.isArray(options.controls))throw new TypeError('Event controls must be an array');
   const doc=source?.ownerDocument||(root.nodeType===9?root:root.ownerDocument);
   const targets=[];
   for(const id of options.controls){
    const target=doc?.getElementById(id);
    if(target)targets.push(target);
   }
   return targets;
  }
  return options.query||params?query(source||root,options.query||params,prefix):source?[source]:[];
 }
 async function execute(declaration,context={}){
  const {name,ops,...options}=declaration||{};
  if(typeof name!=='string'||!Array.isArray(ops))throw new TypeError('Expected an event declaration with name and normalized ops');
  const source=context.source??declaration.element??null;
  const eventRoot=context.eventRoot??source;
  const eventSource=context.eventSource??source;
  const payload=context.payload;
  const params=context.params;
  const isActive=context.isActive||(()=>true);
  const targets=Object.hasOwn(context,'destinations')?context.destinations:resolveTargets(source,options,params,name);
  const declarations=[];
  const collectedAssignments=context.assignments;
  for(const target of targets){
   if(!isActive())break;
   const assignments=await applyOperations(target,source,eventRoot,name,options,eventSource,payload,isActive,ops);
   if(collectedAssignments)collectedAssignments.push(...assignments);
   if(target.id&&assignments.length)declarations.push({name,controls:[target.id],toggle:false,ops:assignments.map(({key,value})=>[key,value,"value"])});
  }
  return declarations;
 }
 async function run(el,plan,params,eventSource=el,payload,event){
  const callback=callbacks.get(plan.name);
  const eventTarget=event?.target??eventSource;
  const isActive = () => el.isConnected && !plan.controller.signal.aborted;
  if (!isActive()) return;
  const group=plan.options.group;
  const sources=group?root.querySelectorAll('['+plan.name+'-group="'+CSS.escape(group)+'"]'):[el];
  for(const source of sources){
   if (!isActive()) return;
   const current=plans.get(source)?.get(plan.name)||plan;
   const options=current.options;
   if(+options['set-timeout']>0)await new Promise(resolve=>setTimeout(resolve,+options['set-timeout']));
   const isSourceActive = () => isActive() && source.isConnected && !current.controller.signal.aborted;
   if (!isSourceActive()) continue;
   if(+options['set-interval']>0&&!current.timer)current.timer=setInterval(()=>{
    if(!el.isConnected||!source.isConnected){clearInterval(current.timer);current.timer=null;return;}
    run(el,plan,params,eventSource,payload);
   },+options['set-interval']);
   const targets=resolveTargets(source,options,params,plan.name);
   const context=source===el?eventSource:source;
   const operations = await collectOperations(source,plan.name);
   const assignments=callback?[]:undefined;
   const declarations=await execute({...options,name:plan.name,ops:operations},{source,eventRoot:el,eventSource:context,payload,params,isActive:isSourceActive,destinations:targets,assignments});
   if(callback){
    try {
     Promise.resolve(callback({...options,name:plan.name,ops:operations},{event,target:eventTarget,element:source,declarations,assignments})).catch(error=>console.error(error));
    } catch(error){console.error(error);}
   }
  }
  if (isActive()) el.dispatchEvent(new CustomEvent(plan.name+'End',{detail:{}}));
 }
 async function setValue(rootElement,sourceElement,targetElement,prefix,events){
  if(events?.includes('mouseout')&&targetElement.matches?.(':hover')){
   targetElement.addEventListener('mouseout',()=>setValue(rootElement,sourceElement,targetElement,prefix,events),{once:true});
   return;
  }
  const plan=plans.get(sourceElement)?.get(prefix)||compile(sourceElement,prefix);
  const operations = await collectOperations(sourceElement,prefix);
  return applyOperations(targetElement,sourceElement,rootElement,prefix,plan.options,sourceElement,undefined,() => !plan.controller?.signal.aborted,operations);
 }
 function cleanup(p){p.controller.abort();clearInterval(p.timer);p.io?.disconnect();p.mo?.disconnect();if(p.observerName)deps.observer?.uninit(p.observerName);}
 function dispose(el){const map=plans.get(el);if(!map)return;for(const p of map.values())cleanup(p);resize?.unobserve(el);plans.delete(el);elements.delete(el);}
 function register(name,events,callback,executionCallback){if(!name)return;if(executionCallback!==undefined){if(typeof executionCallback!=='function')throw new TypeError('Event callback must be a function');callbacks.set(name,executionCallback);}if(callback!==undefined){if(typeof callback!=='function')throw new TypeError('Event predicate must be a function');predicates.set(name,callback);}if(events!==undefined)defaults[name]=events;if(custom.has(name))return;custom.set(name,custom.size);deps.actions?.init({name,endEvent:name+"End",callback:({element,params})=>{const p=plans.get(element)?.get(name);if(p)return run(element,p,params);}});}
 for(const name of Object.keys(defaults))register(name);
    const positions = new WeakMap();
    const measurements = new WeakMap();

    function getScrollState(event, target) {
        if (!event || typeof event !== "object" || event.type !== "scroll") return {};
        const element = target?.nodeType === 9 ? target.scrollingElement : target;
        if (!element) return {};

        const cached = measurements.get(event);
        if (cached?.element === element) return cached.state;

        const position = element.scrollTop;
        const previous = positions.get(element) ?? position;
        const top = position <= 3;
        const bottom = position + element.clientHeight >= element.scrollHeight - 3;
        const state = {
            top,
            bottom,
            middle: !top && !bottom,
            up: position < previous,
            down: position > previous
        };

        positions.set(element, position);
        measurements.set(event, { element, state });
        return state;
    }

 register('scroll',['scroll']);
 register('scroll-end',['scrollend']);
 for(const direction of ['up','down','top','middle','bottom'])
  register(`scroll-${direction}`,['scroll'],(event,target)=>getScrollState(event,target)[direction]);
 function attributePrefix(name){
  if(custom.has(name))return name;
  const dot=name.indexOf('.');
  if(dot!==-1)return dot<name.length-1&&custom.has(name.slice(0,dot))?name.slice(0,dot):undefined;
  for(let i=name.lastIndexOf('-');i>0;i=name.lastIndexOf('-',i-1)){
   const prefix=name.slice(0,i);
   if(custom.has(prefix))return prefix;
  }
 }
 function discover(attributes){
  const active=new Set();
  for(const {name} of attributes){
   const prefix=attributePrefix(name);
   if(prefix!==undefined)active.add(prefix);
  }
  return new Set([...active].sort((a,b)=>custom.get(a)-custom.get(b)));
 }
 function init(el){if(!el.attributes)return;const old=plans.get(el);for(const name of (el.getAttribute('event')||'').split(',').map(x=>x.trim()).filter(Boolean))register(name);const active=discover(el.attributes);const names=new Set([...active,...(old?.keys()||[])]);for(const name of names){if(!active.has(name)){const stale=old?.get(name);if(stale){cleanup(stale);old.delete(name);if(!old.size){plans.delete(el);elements.delete(el);}if(![...old.values()].some(p=>p.events.includes('resize')))resize?.unobserve(el);}continue;}const p=compile(el,name);const previous=old?.get(name);const signature=JSON.stringify([p.options,p.ops,p.events]);if(previous?.signature===signature)continue;if(previous){cleanup(previous);if(previous.events.includes('resize')&&!p.events.includes('resize')&&![...old.values()].some(other=>other!==previous&&other.events.includes('resize')))resize?.unobserve(el);}p.signature=signature;p.controller=new AbortController();let map=plans.get(el);if(!map)plans.set(el,map=new Map());map.set(name,p);for(const event of p.events){const consume=()=>{if(p.controller.signal.aborted||p.consumed?.has(event))return false;if(p.once.has(event))(p.consumed??=new Set()).add(event);return true;};if(event==='onload'){if(consume())run(el,p);continue;}if(event==='resize'){resize?.observe(el);continue;}if(event==='intersection'){if(typeof IntersectionObserver!=='function')continue;p.io=new IntersectionObserver(entries=>{for(const e of entries){const trigger=p.options.trigger||'both';if((trigger==='both'||(trigger==='visible')===e.isIntersecting)&&consume()){el.setAttribute(name+'-is-visible',String(e.isIntersecting));run(el,p);if(p.once.has(event))p.io.unobserve(el);}}},{root:p.options.root?root.querySelector(p.options.root):null,rootMargin:p.options['root-margin']||'0px',threshold:JSON.parse(p.options.threshold||'[0]')});p.io.observe(el);continue;}if(event==='observer'){const selector=p.options.selector||p.options.query;const types=(p.options.types|| (p.options['attribute-filter']?'attributes':'addedNodes')).split(',').map(x=>x.trim()).filter(Boolean);const attributeFilter=p.options['attribute-filter']?.split(',').map(x=>x.trim()).filter(Boolean);if(deps.observer){p.observerName=`CoCreateEventsV7:${name}:${++observerId}`;deps.observer.init({name:p.observerName,types,selector,attributeFilter,callback:mutation=>{if(root.contains?.(mutation.target)&&consume()){if(p.once.has(event))deps.observer.uninit(p.observerName);run(el,p);}}});}else{p.mo=new MutationObserver(records=>{if(records.some(r=>r.type==='attributes'?types.includes('attributes')&&(!selector||r.target.matches(selector)):types.includes('addedNodes')&&[...r.addedNodes].some(n=>n.nodeType===1&&(!selector||n.matches(selector)||n.querySelector(selector))))&&consume()){if(p.once.has(event))p.mo.disconnect();run(el,p);}});p.mo.observe(root,{subtree:true,childList:true,attributes:types.includes('attributes')||!!attributeFilter,...(attributeFilter?.length?{attributeFilter}:{})});}continue;}const eventTarget=p.options.target?root:el;let sharedListener;const release=()=>{eventTarget.removeEventListener(event,listener,!!p.options.target);if(sharedListener)off(event,sharedListener);};const preventDefault='prevent-default' in p.options&&p.options['prevent-default']!=='false';const stopPropagation='stop-propagation' in p.options&&p.options['stop-propagation']!=='false';const stopImmediatePropagation='stop-immediate-propagation' in p.options&&p.options['stop-immediate-propagation']!=='false';const exact=event==='scroll'||event==='scrollend';const directTarget=p.options.target?.trim()==='$document'?el.ownerDocument:null;const listener=e=>{let origin;if(!p.options.target){if(!exact||el===e.target)origin=el;}else if(directTarget){if(directTarget===e.target||(!exact&&directTarget.contains?.(e.target)))origin=directTarget;}else{for(const node of query(el,p.options.target,name)){if(node===e.target||(!exact&&node.contains?.(e.target))){origin=node;break;}}}if(!origin||p.consumed?.has(event))return;const selectionChanged=(origin.type==='checkbox'||origin.type==='radio')&&(p.checkedOrigin!==origin||p.checked!==origin.checked);if(e.detail?.skip===true&&p.prev===e.type&&['input','change'].includes(e.type)&&!selectionChanged){p.prev='';return;}if(p.prev===e.type&&['mouseover','mouseout'].includes(e.type))return;p.prev=e.type;p.checkedOrigin=origin;p.checked=origin.checked;if((el.getAttribute('actions')||'').includes(name))return;if(preventDefault)e.preventDefault();if(stopPropagation)e.stopPropagation();if(stopImmediatePropagation)e.stopImmediatePropagation();const predicate=predicates.get(name);if(predicate&&!predicate(e,origin,el))return;if(!consume())return;if(p.once.has(event))release();run(el,p,undefined,origin,undefined,e);};if(!p.options.target){sharedListener=payload=>{const predicate=predicates.get(name);if(predicate&&!predicate(payload,el,el))return;if(!consume())return;if(p.once.has(event))release();return run(el,p,undefined,el,payload);};on(event,sharedListener);p.controller.signal.addEventListener('abort',()=>off(event,sharedListener),{once:true});}eventTarget.addEventListener(event,listener,{signal:p.controller.signal,capture:!!p.options.target});}if(map.size)elements.set(el,Object.fromEntries([...map].map(([key,value])=>[key,{events:value.events}])));else elements.delete(el);}}
 function walkMany(nodes,fn){const stack=[];for(let i=nodes.length-1;i>=0;i--)stack.push(nodes[i]);while(stack.length){const node=stack.pop();if(node.nodeType!==1)continue;fn(node);for(let child=node.lastElementChild;child;child=child.previousElementSibling)stack.push(child);}}
 function walk(el,fn){walkMany([el],fn);}
 let observerId=0;
 for(const el of root.querySelectorAll('[event]'))for(const name of el.getAttribute('event').split(','))register(name.trim());for(const el of root.querySelectorAll('*'))init(el);
 const observer=new MutationObserver(records=>{for(const r of records){if(r.type==='attributes'){const a=r.attributeName;if(a==='event'||custom.has(a)||(attributePrefix(a)!==undefined&&(a.includes('.')||(!a.endsWith('-is-visible')&&!a.endsWith('-if-value')))))init(r.target);}else{walkMany([...r.removedNodes].filter(node=>!node.isConnected),dispose);walkMany(r.addedNodes,init);}}});observer.observe(root,{subtree:true,childList:true,attributes:true});return {elements,run,execute,init,dispose,setValue,initPrefix(name,events,callback){if(name&&typeof name==='object'){for(const [prefix,config] of Object.entries(name))register(prefix,config.events,config.callback,config.execute);}else register(name,events,callback);for(const el of root.querySelectorAll('*'))init(el);},initElements(elements,name,events,callback){register(name,events,callback);for(const el of elements)init(el);},__updateElements(el,name,events,params){const plan=plans.get(el)?.get(name);if(plan)return run(el,plan,params);},__getNextValue(values,value,deactivate){if(deactivate)return "";const index=values.indexOf(value);return index===-1?values[0]:values[(index+1)%values.length];},getPlan(el,name){return plans.get(el)?.get(name);},disconnect(){observer.disconnect();resize?.disconnect();for(const el of elements.keys())dispose(el);}};
}

export { on, once, off, emit };

const knownTargets = [
        "class", "src", "href", "value", "hidden", "disabled", "checked",
        "selected", "aria-expanded", "aria-hidden", "aria-pressed",
        "aria-current", "save"
    ];

const engine = createEngine(document, {
    knownTargets,
    evaluate,
    queryElements,
    getAttributeAsync,
    actions,
    observer,
    getEditorDetails(element) {
        const editorElement = element.closest?.("[editor], [contenteditable]") || element;
        return globalThis.CoCreate?.editor?.getStoredEditorDetails?.(editorElement);
    }
});

const CoCreateEvents = {
    elements: engine.elements,
    knownTargets,
    init(prefix, events, callback) {
        if (prefix) return this.initPrefix(prefix, events, callback);
        for (const element of document.querySelectorAll("*")) engine.init(element);
    },
    initPrefix(prefix, events, callback) {
        return engine.initPrefix(prefix, events, callback);
    },
    execute(declaration, context) {
        return engine.execute(declaration, context);
    },
    initElements(elements, prefix, events = [], callback) {
        return engine.initElements(elements, prefix, events, callback);
    },
    _initObserver(element, prefix) {
        return engine.init(element, prefix);
    },
    _initResizeObserver(element, prefix) {
        return engine.init(element, prefix);
    },
    _initIntersectionObserver(element, prefix) {
        return engine.init(element, prefix);
    },
    __updateElements(rootElement, prefix, events, params) {
        return engine.__updateElements(rootElement, prefix, events, params);
    },
    setValue(rootElement, sourceElement, targetElement, prefix, events) {
        return engine.setValue(rootElement, sourceElement, targetElement, prefix, events);
    },
    __getNextValue(values, value, deactivate) {
        if (deactivate) return "";
        const index = values.indexOf(value);
        return index === -1 ? values[0] : values[(index + 1) % values.length];
    },
    disconnect() {
        engine.disconnect();
    }
};

Object.assign(CoCreateEvents, { on, once, off, emit });
if (typeof globalThis !== "undefined") {
    globalThis.CoCreate = globalThis.CoCreate || {};
    Object.assign(globalThis.CoCreate, { on, once, off, emit });
}

export default CoCreateEvents;

/** @name event @kind attribute @environment client */
/** @name style @kind attribute @environment client */
/** @name type @kind attribute @environment client */
