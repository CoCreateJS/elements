/********************************************************************************
 * Copyright (C) 2023 CoCreate and Contributors.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 ********************************************************************************/

import { evaluateAsync } from "@cocreate/evaluate";
import { getData, queryElements, resolveProperty } from "@cocreate/utils";
import actions from "@cocreate/actions";
import observer from "@cocreate/observer";
import "@cocreate/element-prototype";
import { getAttribute } from "@cocreate/element-prototype/src/getAttribute.js";
import { on, once, off, emit } from "@cocreate/utils";

export function createEngine(root = document, deps = {}) {
 const defaults = {toggle:['click'],click:['click'],hover:['mouseover','mouseout'],mouseover:['mouseover'],mouseout:['mouseout'],input:['input'],change:['change'],selected:['click'],onload:['onload'],observe:['observer'],intersection:['intersection'],resize:['onload','resize'],localstorage:['onload'],focus:['focus'],blur:['blur'],error:['error']};
 const plans = new WeakMap();
 const elements = new Map();
 const staticValues = new WeakMap();
 const custom = new Map();

 const query = (source, selector, prefix) => deps.queryElements ? deps.queryElements({element:source,selector,prefix:`${prefix}-`}) : root.querySelectorAll(selector);
 const evaluate = (value, node, payload) => deps.evaluateAsync ? deps.evaluateAsync({executeAST:value,node,payload,sandbox:{$this:node}}) : value;
 const resize = typeof ResizeObserver==='function'?new ResizeObserver(entries => {for(const e of entries) for(const p of plans.get(e.target)?.values() || []) if(p.events.includes('resize')&&!p.controller.signal.aborted&&!p.consumed?.has('resize')) {if(p.once.has('resize'))(p.consumed??=new Set()).add('resize');e.target.width=e.contentRect.width+'px';e.target.setAttribute(p.name+'-if-value',e.target.width);run(e.target,p);if(p.once.has('resize')&&![...plans.get(e.target).values()].some(other=>other.events.includes('resize')&&!other.controller.signal.aborted&&!other.consumed?.has('resize')))resize.unobserve(e.target);}}):null;
 function property(target,key){
  if(deps.resolveProperty){const resolved=deps.resolveProperty(target,key);if(resolved!==undefined)return resolved;}
  if(key in target)return key;
  for(let proto=target;proto;proto=Object.getPrototypeOf(proto)){const found=Object.getOwnPropertyNames(proto).find(k=>k.toLowerCase()===key.toLowerCase());if(found!==undefined)return found;}
  return key;
 }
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
 const booleanAttributes=new Set(['allowfullscreen','async','autofocus','autoplay','checked','controls','default','defer','disabled','formnovalidate','hidden','inert','ismap','itemscope','loop','multiple','muted','nomodule','novalidate','open','playsinline','readonly','required','reversed','selected']);
 const next=(values,old,deactivate)=>deactivate?'':values[(values.indexOf(old)+1)%values.length];
 function compile(el,name){
  const options={}, ops=[];
  for(const a of el.attributes){if(a.name.startsWith(name+'-'))options[a.name.slice(name.length+1)]=a.value;else if(a.name.startsWith(name+'.'))ops.push([a.name.slice(name.length+1),a.value]);else if(a.name===name&&a.value.trim().startsWith('{'))ops.push(...Object.entries(JSON.parse(a.value)).map(([k,v])=>[k,v,true]));else if(a.name===name&&a.value.trim().startsWith('$'))ops.push([null,a.value,true]);}
  for(const op of ops)if(!op[2]&&!deps.getAttribute&&typeof op[1]==='string')staticValues.set(op,op[1].split(',').map(x=>x.trim()));
  return {name,options,ops,events:[...new Set([...(options.on?.split(',').map(x=>x.trim()).filter(Boolean)??(options.once!==undefined?[]:defaults[name]||[])),...(options.once?.split(',').map(x=>x.trim()).filter(Boolean)||[])])],once:new Set(options.once?.split(',').map(x=>x.trim()).filter(Boolean)||[]),controller:new AbortController()};
 }
 function apply(el,key,raw,deactivate,source,prefix,isActive){
  const values=Array.isArray(raw)?raw:typeof raw==='string'?raw.split(',').map(x=>x.trim()):[raw];
  if(key==='class'){const old=values.find(v=>v.split(' ').every(c=>el.classList.contains(c)))||'';const value=next(values,old,deactivate);if(old)el.classList.remove(...old.split(' '));if(value)el.classList.add(...value.split(' '));return;}
  if(key==='style'){const old=values.find(v=>el.getAttribute('style')?.replace(/\s/g,'').includes(v.replace(/\s/g,'')))||'';if(old)el.style.removeProperty(old.split(':')[0].trim());const value=next(values,old,deactivate);if(value)for(const s of value.split(';')){const i=s.indexOf(':');if(i>0)el.style.setProperty(s.slice(0,i).trim(),s.slice(i+1).trim());}return;}
  if(key.toLowerCase()==='$value'&&el.setValue){const old=el.getValue();const write = value => {
    if (isActive()) {
     const dispatch = el === source && ["input", "change"].includes(prefix) ? true : undefined;
     return el.setValue(next(values, value, deactivate), { dispatch });
    }
   };return old?.then?old.then(write):write(old);}
  let target=el;const explicit=key.startsWith('$');if(explicit){const parts=key.slice(1).split('.');key=parts.pop();for(const part of parts){target=target[property(target,part)];if(target==null)return;}}
  const actual=explicit?property(target,key):key;
  if(explicit){const old=target[actual];const value=next(values,old,deactivate);if(typeof old==='function'){return old.call(target,value);}else target[actual]=value;}else if(booleanAttributes.has(key.toLowerCase())){const enabled=value=>value!==false&&value!==null&&value!==undefined&&String(value).toLowerCase()!=='false';const states=values.map(enabled);el.toggleAttribute(key,!deactivate&&next(states,el.hasAttribute(key),false)===true);}else el.setAttribute(key,next(values,el.getAttribute(key),deactivate));
 }
 async function applyEntries(target,source,eventRoot,prefix,plan,op,rawValue,eventSource,isActive){
  const [rawKey]=op;
  const entries=rawKey===null?Object.entries(rawValue||{}):[[rawKey,rawValue]];
  for(const [key,item] of entries){
   if (!isActive()) return;
   const lower=key.toLowerCase();
   let result;
   if(lower==='$insertadjacenthtml'||lower==='$insertadjacenttext'){
    const method=lower.endsWith('html')?'insertAdjacentHTML':'insertAdjacentText';
    const contentSource=plan.options.element?query(source,plan.options.element,prefix)[0]:eventSource;
    if(plan.options.value===undefined&&!contentSource)continue;
    const selected=plan.options.value??contentSource?.getValue?.()??contentSource?.value??'';
    const insertContent = content => {
     if (isActive()) return insert(target,method,String(item).toLowerCase(),content??'');
    };
    result=selected?.then?selected.then(insertContent):insertContent(selected);
   }else if(lower==='$insertadjacentelement'){
    const element=plan.options.element?query(source,plan.options.element,prefix)[0]:null;
    if(element)result=target.insertAdjacentElement(item,element);
   }else result=apply(target,key,staticValues.get(op)??item,source!==eventRoot,eventSource,prefix,isActive);
   if(result?.then)await result;
  }
 }
 async function applyOperations(target,source,eventRoot,prefix,plan,eventSource,payload,isActive){
  const data = await getData({elements:[source],prefix,normalize:false});
  if (!isActive()) return;
  const operations = Object.entries(data).map(([key,value]) => [key,value,!source.hasAttribute(prefix+"."+key) || source.getAttribute(prefix+"-key")===key]);
  for (const op of plan.ops) if (op[0]===null) operations.push(op);
  let pending;
  const schedule=task=>{
   if(pending){pending=pending.then(task);return;}
   const result=task();
   if(result?.then)pending=result;
  };
  for(const op of operations){
   const [rawKey,rawValue,ast]=op;
   schedule(() => {
    if (!isActive()) return;
    const resolved = ast || payload !== undefined || eventSource !== source
     ? evaluate(rawValue,eventSource,payload)
     : deps.getAttribute ? deps.getAttribute(source,prefix+'.'+rawKey) : rawValue;
    const applyValue = value => applyEntries(target,source,eventRoot,prefix,plan,op,value,eventSource,isActive);
    return resolved?.then ? resolved.then(applyValue) : applyValue(resolved);
   });
  }
  return pending;
 }
 async function run(el,plan,params,eventSource=el,payload){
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
   const targets=options.controls!==undefined
    ? options.controls.split(',').map(id=>document.getElementById(id.trim())).filter(Boolean)
    : options.query||params?query(source,options.query||params,plan.name):[source];
   const context=source===el?eventSource:source;
   for (const target of targets) {
    if (!isSourceActive()) break;
    const pending = applyOperations(target,source,el,plan.name,current,context,payload,isSourceActive);
    if (pending) await pending;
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
  return applyOperations(targetElement,sourceElement,rootElement,prefix,plan,sourceElement,undefined,() => !plan.controller.signal.aborted);
 }
 function cleanup(p){p.controller.abort();clearInterval(p.timer);p.io?.disconnect();p.mo?.disconnect();if(p.observerName)deps.observer?.uninit(p.observerName);}
 function dispose(el){const map=plans.get(el);if(!map)return;for(const p of map.values())cleanup(p);resize?.unobserve(el);plans.delete(el);elements.delete(el);}
 function register(name,events){if(!name)return;if(events!==undefined)defaults[name]=events;if(custom.has(name))return;custom.set(name,custom.size);deps.actions?.init({name,endEvent:name+"End",callback:({element,params})=>{const p=plans.get(element)?.get(name);if(p)return run(element,p,params);}});}
 for(const name of Object.keys(defaults))register(name);
 function discover(attributes) {
  const active = new Set();
  for (const {name} of attributes) {
   if (custom.has(name)) active.add(name);
   for (let i = 1; i < name.length; i++) {
    const delimiter = name[i];
    if (delimiter !== '-' && delimiter !== '.') continue;
    const prefix = name.slice(0,i);
    if (!custom.has(prefix)) continue;
    if (delimiter === '-' || (deps.knownTargets || []).some(target => target.toLowerCase() === name.slice(i+1))) {
     active.add(prefix);
    }
   }
  }
  return new Set([...active].sort((a,b) => custom.get(a) - custom.get(b)));
 }
 function init(el){if(!el.attributes)return;const old=plans.get(el);for(const name of (el.getAttribute('event')||'').split(',').map(x=>x.trim()).filter(Boolean))register(name);const active=discover(el.attributes);const names=new Set([...active,...(old?.keys()||[])]);for(const name of names){if(!active.has(name)){const stale=old?.get(name);if(stale){cleanup(stale);old.delete(name);if(!old.size){plans.delete(el);elements.delete(el);}if(![...old.values()].some(p=>p.events.includes('resize')))resize?.unobserve(el);}continue;}const p=compile(el,name);const previous=old?.get(name);const signature=JSON.stringify([p.options,p.ops,p.events]);if(previous?.signature===signature)continue;if(previous){cleanup(previous);if(previous.events.includes('resize')&&!p.events.includes('resize')&&![...old.values()].some(other=>other!==previous&&other.events.includes('resize')))resize?.unobserve(el);}p.signature=signature;let map=plans.get(el);if(!map)plans.set(el,map=new Map());map.set(name,p);for(const event of p.events){const consume=()=>{if(p.controller.signal.aborted||p.consumed?.has(event))return false;if(p.once.has(event))(p.consumed??=new Set()).add(event);return true;};if(event==='onload'){if(consume())run(el,p);continue;}if(event==='resize'){resize?.observe(el);continue;}if(event==='intersection'){if(typeof IntersectionObserver!=='function')continue;p.io=new IntersectionObserver(entries=>{for(const e of entries){const trigger=p.options.trigger||'both';if((trigger==='both'||(trigger==='visible')===e.isIntersecting)&&consume()){el.setAttribute(name+'-is-visible',String(e.isIntersecting));run(el,p);if(p.once.has(event))p.io.unobserve(el);}}},{root:p.options.root?root.querySelector(p.options.root):null,rootMargin:p.options['root-margin']||'0px',threshold:JSON.parse(p.options.threshold||'[0]')});p.io.observe(el);continue;}if(event==='observer'){const selector=p.options.selector||p.options.query;const types=(p.options.types|| (p.options['attribute-filter']?'attributes':'addedNodes')).split(',').map(x=>x.trim()).filter(Boolean);const attributeFilter=p.options['attribute-filter']?.split(',').map(x=>x.trim()).filter(Boolean);if(deps.observer){p.observerName=`CoCreateEventsV7:${name}:${++observerId}`;deps.observer.init({name:p.observerName,types,selector,attributeFilter,callback:mutation=>{if((!selector||mutation.target.matches?.(selector))&&root.contains?.(mutation.target)&&consume()){if(p.once.has(event))deps.observer.uninit(p.observerName);run(el,p);}}});}else{p.mo=new MutationObserver(records=>{if(records.some(r=>r.type==='attributes'?types.includes('attributes')&&(!selector||r.target.matches(selector)):types.includes('addedNodes')&&[...r.addedNodes].some(n=>n.nodeType===1&&(!selector||n.matches(selector)||n.querySelector(selector))))&&consume()){if(p.once.has(event))p.mo.disconnect();run(el,p);}});p.mo.observe(root,{subtree:true,childList:true,attributes:types.includes('attributes')||!!attributeFilter,...(attributeFilter?.length?{attributeFilter}:{})});}continue;}const eventTarget=p.options.target?root:el;let sharedListener;const release=()=>{eventTarget.removeEventListener(event,listener,!!p.options.target);if(sharedListener)off(event,sharedListener);};const listener=e=>{const origin=p.options.target?Array.from(query(el,p.options.target,name)).find(node=>node===e.target||node.contains?.(e.target)):el;if(!origin||p.consumed?.has(event))return;const selectionChanged=(origin.type==='checkbox'||origin.type==='radio')&&(p.checkedOrigin!==origin||p.checked!==origin.checked);if(e.detail?.skip===true&&p.prev===e.type&&['input','change'].includes(e.type)&&!selectionChanged){p.prev='';return;}if(p.prev===e.type&&['mouseover','mouseout'].includes(e.type))return;p.prev=e.type;p.checkedOrigin=origin;p.checked=origin.checked;if((el.getAttribute('actions')||'').includes(name))return;for(const [attr,method]of [['prevent-default','preventDefault'],['stop-propagation','stopPropagation'],['stop-immediate-propagation','stopImmediatePropagation']])if(attr in p.options&&p.options[attr]!=='false')e[method]();if(!consume())return;if(p.once.has(event))release();run(el,p,undefined,origin);};if(!p.options.target){sharedListener=payload=>{if(!consume())return;if(p.once.has(event))release();return run(el,p,undefined,el,payload);};on(event,sharedListener);p.controller.signal.addEventListener('abort',()=>off(event,sharedListener),{once:true});}eventTarget.addEventListener(event,listener,{signal:p.controller.signal,capture:!!p.options.target});}if(map.size)elements.set(el,Object.fromEntries([...map].map(([key,value])=>[key,{events:value.events}])));else elements.delete(el);}}
 function walkMany(nodes,fn){const stack=[];for(let i=nodes.length-1;i>=0;i--)stack.push(nodes[i]);while(stack.length){const node=stack.pop();if(node.nodeType!==1)continue;fn(node);for(let child=node.lastElementChild;child;child=child.previousElementSibling)stack.push(child);}}
 function walk(el,fn){walkMany([el],fn);}
 let observerId=0;
 for(const el of root.querySelectorAll('[event]'))for(const name of el.getAttribute('event').split(','))register(name.trim());for(const el of root.querySelectorAll('*'))init(el);
 const observer=new MutationObserver(records=>{for(const r of records){if(r.type==='attributes'){const a=r.attributeName;if(a==='event'||custom.has(a)||custom.has(a.split('.')[0])||(!a.endsWith('-is-visible')&&!a.endsWith('-if-value')&&[...custom.keys()].some(name=>a.startsWith(name+'-'))))init(r.target);}else{walkMany([...r.removedNodes].filter(node=>!node.isConnected),dispose);walkMany(r.addedNodes,init);}}});observer.observe(root,{subtree:true,childList:true,attributes:true});return {elements,run,init,dispose,setValue,initPrefix(name,events){register(name,events);for(const el of root.querySelectorAll('*'))init(el);},initElements(elements,name,events){register(name,events);for(const el of elements)init(el);},__updateElements(el,name,events,params){const plan=plans.get(el)?.get(name);if(plan)return run(el,plan,params);},__getNextValue(values,value,deactivate){if(deactivate)return "";const index=values.indexOf(value);return index===-1?values[0]:values[(index+1)%values.length];},getPlan(el,name){return plans.get(el)?.get(name);},disconnect(){observer.disconnect();resize?.disconnect();for(const el of elements.keys())dispose(el);}};
}

export { on, once, off, emit };

const knownTargets = [
        "class", "src", "href", "value", "hidden", "disabled", "checked",
        "selected", "aria-expanded", "aria-hidden", "aria-pressed",
        "aria-current", "save"
    ];

const engine = createEngine(document, {
    knownTargets,
    evaluateAsync,
    queryElements,
    resolveProperty,
    getAttribute,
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
    init(prefix, events) {
        if (prefix) return this.initPrefix(prefix, events);
        for (const element of document.querySelectorAll("*")) engine.init(element);
    },
    initPrefix(prefix, events) {
        return engine.initPrefix(prefix, events);
    },
    initElements(elements, prefix, events = []) {
        return engine.initElements(elements, prefix, events);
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
