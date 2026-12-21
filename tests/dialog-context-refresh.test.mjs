import { supplierEvidence } from '../src/supply-performance.mjs';
import { operationalReports, buildOperationalReport, businessUpdates } from '../src/operational-reports.mjs';
import { createMessageSounds } from '../src/message-sounds.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

const source=readFileSync(new URL('../app.mjs',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').split('\nawait startWorkspace();')[0];
function storage(){const data=new Map();return{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};}
function control(value=''){return{value,innerHTML:'',textContent:'',validationMessage:'',setCustomValidity(message){this.validationMessage=message;}};}
function harness(){
 const fields={'[name=qty]':control('30'),'[name=routeId]':control('rail'),'#dispatch-context':control(),'#dispatch-deadline':control(),'#dispatch-route-timing':control(),'#dispatch-terms':control(),'#dispatch-quote':control(),'#purchase-context':control(),'#purchase-quote':control()};
 const listeners={},form={querySelector:s=>fields[s],addEventListener:(type,fn)=>{listeners[type]=fn;}},dialog={open:true,querySelector:()=>form,close(){this.open=false;}};
 const document={activeElement:fields['[name=qty]'],querySelector:s=>s==='#dialog'?dialog:s==='#app'?{}:null,addEventListener(){}};
 const ctx=vm.createContext({ supplierEvidence, operationalReports, buildOperationalReport, businessUpdates, createMessageSounds,document,URL,AbortSignal,location:{hostname:'localhost',href:'http://localhost/'},localStorage:storage(),sessionStorage:storage(),crypto:{randomUUID},setTimeout:()=>1,clearTimeout(){},firebaseConfig:{},classroomBackend:'',FormData:class extends Map{constructor(){super([['qty',fields['[name=qty]'].value],['routeId',fields['[name=routeId]'].value]]);}},itemName:()=> 'frame',renders:0});
 vm.runInContext(source,ctx);
 const run=code=>vm.runInContext(code,ctx);
 run(`actor={id:'synthetic-student',role:'student',companyId:'company-1'};user=actor;sessionId='synthetic-session';
  render=()=>{renders++;};updateConnectionNotice=()=>{};ensureSessionUpdates=()=>{};toast=()=>{};
  modal=(title,content,submit)=>{dialog.open=true;globalThis.lastTitle=title;globalThis.lastContent=content;globalThis.lastSubmit=submit;};`);
 const state={revision:1,hour:24,startDate:'2026-01-01T00:00:00Z',company:{id:'company-1',purchases:[],inventory:{panel:{qty:372}},orders:[{id:'order-110',originalQty:90,remaining:90,dueAt:84,payment:72}]},catalog:{routes:[{id:'rail',name:'Rail',enabled:true,hours:48,fixed:8000,unit:80,term:48,carbonFixed:30,carbonUnit:.2,reliability:95,maxDelay:6},{id:'road',name:'Road',enabled:true,hours:24,fixed:5000,unit:100,term:24,carbonFixed:40,carbonUnit:.3,reliability:90,maxDelay:4}],suppliers:[{id:'frame-circular',name:'Circular frames',item:'frame',enabled:true,price:1800,fee:4500,min:10,lot:1,stock:1000,lead:48,term:120,carbon:2,freight:.3}]}};
 ctx.initial=state;run('state=initial;');
 return{ctx,run,state,fields,form,dialog,document,listeners};
}

test('409 refresh updates dispatch facts and current quote without replacing quantity or route draft',async()=>{
 const h=harness(),qty=h.fields['[name=qty]'],route=h.fields['[name=routeId]'];
 h.run("openDispatch('order-110')");
 assert.match(h.fields['#dispatch-context'].textContent,/Stock available: 372/);
 assert.match(h.fields['#dispatch-quote'].innerHTML,/104\.00/);
 assert.match(h.fields['#dispatch-deadline'].textContent,/60h remaining/);
 assert.match(h.fields['#dispatch-quote'].innerHTML,/deadline-early[^>]*>\(Arriving 12h before the deadline\)/);
 const fresh=structuredClone(h.state);fresh.revision=2;fresh.hour=48;fresh.company.inventory.panel.qty=341;fresh.company.orders[0].remaining=59;fresh.catalog.routes[0].unit=100;
 h.ctx.apiImplementation=async path=>{if(path.endsWith('/command'))throw Object.assign(new Error('Session changed. Review refreshed state.'),{status:409});return{state:fresh,actor:{id:'synthetic-student',role:'student',companyId:'company-1'}};};
 h.run('api=apiImplementation;');
 await assert.rejects(h.run("command({type:'dispatch',orderId:'order-110',qty:30,routeId:'rail'})"),{status:409});
 assert.equal(h.run('state.revision'),2);assert.equal(h.dialog.open,true);assert.equal(h.ctx.renders,0);
 assert.equal(h.fields['[name=qty]'],qty);assert.equal(h.fields['[name=routeId]'],route);assert.equal(qty.value,'30');assert.equal(route.value,'rail');
 assert.equal(qty.max,'59');assert.match(h.fields['#dispatch-context'].textContent,/Still to dispatch: 59\. Stock available: 341/);
 assert.match(h.fields['#dispatch-quote'].innerHTML,/110\.00/);assert.match(h.fields['#dispatch-quote'].innerHTML,/Expected late/);
 assert.match(h.fields['#dispatch-deadline'].textContent,/36h remaining/);
 assert.match(h.fields['#dispatch-quote'].innerHTML,/deadline-late[^>]*>\(Arriving 12h after the deadline\)/);
 assert.equal(h.document.activeElement,qty);
});

test('route comparison distinguishes nominal margin, delay risk, exact deadline and overdue orders',()=>{
 const h=harness();h.state.hour=32;h.state.company.orders[0].dueAt=84;
 h.state.catalog.routes[0].hours=36;h.state.catalog.routes[0].maxDelay=8;
 h.run("openDispatch('order-110')");
 assert.match(h.fields['#dispatch-deadline'].textContent,/52h remaining/);
 assert.match(h.fields['#dispatch-route-timing'].innerHTML,/Arriving 16h before the deadline/);
 assert.match(h.fields['#dispatch-route-timing'].innerHTML,/full 8h carrier delay.*Arriving 8h before the deadline/);
 assert.match(h.fields['[name=routeId]'].innerHTML,/\(Arriving 16h before the deadline\)/);
 h.state.hour=45;h.form.refreshContext();
 assert.match(h.fields['#dispatch-route-timing'].innerHTML,/deadline-early[^>]*>\(Arriving 3h before/);
 assert.match(h.fields['#dispatch-route-timing'].innerHTML,/deadline-late[^>]*>\(Arriving 5h after/);
 h.state.hour=48;h.form.refreshContext();
 assert.match(h.fields['#dispatch-quote'].innerHTML,/deadline-exact[^>]*>\(Arriving exactly at the deadline\)/);
 h.fields['[name=routeId]'].value='road';h.listeners.input();
 assert.match(h.fields['#dispatch-quote'].innerHTML,/Arriving 12h before/);
 h.state.hour=90;h.form.refreshContext();
 assert.match(h.fields['#dispatch-deadline'].textContent,/Deadline passed 6h ago/);
 h.state.catalog.routes[0].enabled=false;h.form.refreshContext();
 assert.doesNotMatch(h.fields['#dispatch-route-timing'].innerHTML,/<strong>Rail/);
 h.state.company.orders=[];h.form.refreshContext();
 assert.equal(h.fields['#dispatch-deadline'].textContent,'');assert.equal(h.fields['#dispatch-route-timing'].innerHTML,'');
});

test('depleted stock and unavailable routes preserve draft values and prevent invalid resubmission',()=>{
 const h=harness();h.run("openDispatch('order-110')");
 h.state.company.inventory.panel.qty=0;h.state.company.orders[0].remaining=0;h.state.catalog.routes[0].enabled=false;
 h.form.refreshContext();
 assert.equal(h.fields['[name=qty]'].value,'30');assert.equal(h.fields['[name=routeId]'].value,'rail');
 assert.equal(h.fields['[name=qty]'].max,'0');assert.match(h.fields['[name=qty]'].validationMessage,/no remaining/);
 assert.match(h.fields['[name=routeId]'].validationMessage,/available/);assert.match(h.fields['[name=routeId]'].innerHTML,/Previously selected route unavailable/);
 assert.match(h.fields['#dispatch-context'].textContent,/Stock available: 0/);assert.match(h.fields['#dispatch-quote'].textContent,/unavailable/);
 h.state.company.orders=[];h.form.refreshContext();assert.match(h.fields['#dispatch-context'].textContent,/no longer available/);
});

test('purchase context refresh uses current supplier terms, stock and time while preserving entered quantity',async()=>{
 const h=harness();h.fields['[name=qty]'].value='100';h.run("openPurchase('frame-circular')");
 const fresh=structuredClone(h.state);fresh.revision=2;fresh.hour=48;
 fresh.company.purchases.push({id:'other',item:'cell',qty:200},{id:'rival-source',item:'frame',qty:35,supplier:'Express'});
 Object.assign(fresh.catalog.suppliers[0],{price:2000,fee:6000,stock:50,min:5,lot:5,lead:24});
 h.ctx.apiImplementation=async path=>{if(path.endsWith('/command'))throw Object.assign(new Error('Stale purchase'),{status:409});return{state:fresh,actor:{id:'synthetic-student',role:'student',companyId:'company-1'}};};h.run('api=apiImplementation;');
 await assert.rejects(h.run("command({type:'purchase',supplierId:'frame-circular',qty:100})"),{status:409});
 assert.equal(h.fields['[name=qty]'].value,'100');assert.equal(h.fields['[name=qty]'].max,'50');assert.equal(h.fields['[name=qty]'].min,'5');assert.equal(h.fields['[name=qty]'].step,'5');
 assert.match(h.fields['#purchase-context'].textContent,/20\.00 per unit/);assert.match(h.fields['#purchase-context'].textContent,/Supplier stock available: 50/);
 assert.match(h.fields['#purchase-context'].textContent,/firm ordered 35 more units/);
 h.form.refreshContext();
 assert.equal(h.fields['#purchase-context'].textContent.match(/firm ordered/g).length,1);
 assert.match(h.fields['#purchase-quote'].textContent,/2,060\.00/);
 fresh.catalog.suppliers[0].enabled=false;h.form.refreshContext();assert.match(h.fields['[name=qty]'].validationMessage,/unavailable/);
});

test('background refresh during editing remains deferred until an explicit authoritative refresh',async()=>{
 const h=harness();h.run("openDispatch('order-110')");
 const fresh=structuredClone(h.state);fresh.revision=2;fresh.company.inventory.panel.qty=341;
 h.ctx.apiImplementation=async()=>({state:fresh,actor:{id:'synthetic-student',role:'student',companyId:'company-1'}});h.run('api=apiImplementation;');
 await h.run('load(false)');assert.equal(h.run('state.revision'),1);assert.match(h.fields['#dispatch-context'].textContent,/Stock available: 372/);
 await h.run('load(false,true)');assert.equal(h.run('state.revision'),2);assert.match(h.fields['#dispatch-context'].textContent,/Stock available: 341/);
 assert.equal(h.fields['[name=qty]'].value,'30');assert.equal(h.fields['[name=routeId]'].value,'rail');
});

test('live completion retires an open decision draft and renders the final report workspace',async()=>{
 const h=harness();h.run("openDispatch('order-110')");
 const fresh=structuredClone(h.state);fresh.revision=2;fresh.status='completed';
 h.ctx.apiImplementation=async()=>({state:fresh,actor:{id:'synthetic-student',role:'student',companyId:'company-1'}});h.run('api=apiImplementation;');
 await h.run('load(false)');
 assert.equal(h.run('state.status'),'completed');assert.equal(h.dialog.open,false);assert.equal(h.ctx.renders,1);
 assert.equal(h.run("permitted('offers')"),false);
});

test('a rival purchase can exhaust shared stock without a team revision conflict', async () => {
  const h = harness();
  h.run("openPurchase('frame-circular')");
  const fresh = structuredClone(h.state);
  fresh.revision++;
  fresh.catalog.suppliers[0].stock = 1;
  let attempts = 0;
  h.ctx.apiImplementation = async path => {
    if (path.endsWith('/command')) {
      attempts++;
      throw Object.assign(new Error('Insufficient stock'), { status:400 });
    }
    return {state:fresh,actor:{id:'synthetic-student',role:'student',companyId:'company-1'}};
  };
  h.run('api=apiImplementation');
  await assert.rejects(h.run("command({type:'purchase',supplierId:'frame-circular',qty:30})"),{status:400});
  const qty=h.fields['[name=qty]'];
  assert.equal(qty.value,'30');
  assert.equal(qty.max,'1');
  assert.match(qty.validationMessage,/another supplier/);
  assert.match(h.fields['#purchase-quote'].textContent,/below the minimum/);
  assert.equal(attempts,1);
  fresh.catalog.suppliers[0].stock=45;
  h.form.refreshContext();
  assert.equal(qty.max,'45');
  assert.equal(qty.validationMessage,'');
});

test('midnight closes the last simulated day without adding a day to the result', () => {
  const h=harness();
  assert.equal(h.run("state.hour=288;state.status='completed';simulationDay()"),12);
  assert.equal(h.run("state.status='archived';simulationDay()"),12);
  assert.equal(h.run("state.hour=0;simulationDay()"),1);
  assert.equal(h.run("state.hour=24;state.status='running';simulationDay()"),2);
  assert.equal(h.run("state.hour=25;state.status='completed';simulationDay()"),2);
});
