import assert from 'node:assert/strict';
import { catalog, assertInvariants } from '../src/engine.mjs';
import { buildOperationalReport } from '../src/operational-reports.mjs';
import { decodeState } from '../server/cloud-state.mjs';

export const conditions = ['carrier','carbon','tariffs'];
export const options = condition => ({
  productId:'earbuds', days:4, seed:100,
  companyNames:Array.from({length:11}, (_,i)=>'Synthetic firm '+(i+1)),
  courseSettings:{ phases:[{ id:condition === 'carrier' ? 'main' : condition, mode:'class' }] }
});

async function persistedState(db, id) {
  const ref = db.collection('studioSessions').doc(id), meta = (await ref.get()).data();
  const chunks = await db.getAll(...Array.from({ length:meta.chunkCount }, (_,i)=>ref.collection('stateChunks').doc(String(i))));
  return decodeState(chunks.map(d=>Buffer.from(d.data().data)),meta);
}

export async function exercise({condition, run, students, teacher, endpoint, call, requireOk, checks, db, stored}) {
  const count = 11, reps = students.slice(0,count);
  assert.equal(students.length,100);
  const api = (label, who, body) => call(condition+'-'+label, endpoint+(body?'/command':''), who, body, 90000);
  const read = async (label, group) => (await Promise.all(group.map(w=>api(label,w)))).map(r=>requireOk(r).state);
  const send = async (who, command, key, state) => {
    const {revision,course} = state || (await read('review',[who]))[0];
    return requireOk(await api('play',who,{key:run+'-'+key,command,revision,teamVersion:course.teamVersion}));
  };
  const base = catalog('earbuds');
  if (condition==='carrier') for (const route of base.routes) {
    await send(teacher,{type:'catalog',collection:'routes',id:route.id,patch:{reliability:50}},route.id);
  }
  const views = await read('opening',students);
  const first = views[0], prices = [30,10,25,25,10,0];
  assert.equal(first.productId,'earbuds');
  assert.equal(first.effects.carbonDemand,true);
  for (const [i,r] of first.catalog.routes.entries()) assert.equal(r.reliability,condition==='carrier'?50:base.routes[i].reliability);
  for (const [i,m] of first.catalog.markets.entries()) assert.equal(m.greenWeight,condition==='carbon'?65:base.markets[i].greenWeight);
  const suppliers = first.catalog.suppliers;
  suppliers.forEach((s,i)=>{
    assert.equal(s.price, Math.round(base.suppliers[i].price*(condition==='tariffs'?1+prices[i]/100:1)));
    assert.equal(s.reliability,base.suppliers[i].reliability);
  });
  const requests = views.map((v,i)=>{
    assert.equal(v.company.id,'company-'+(1+i%count));
    const s = suppliers[i%suppliers.length];
    return {key:run+'-buy-'+i, revision:v.revision, teamVersion:v.course.teamVersion,
      command:{type:'purchase',supplierId:s.id,qty:s.min}};
  });
  const submit = (label,i)=>api(label,students[i],requests[i]);
  const burst = await Promise.all(students.map((_,i)=>submit('burst',i)));
  burst.forEach(r=>{ if(r.status!==409) requireOk(r); });
  const pending = reps.map((_,team)=>requests.map((_,i)=>i).filter(i=>i%count===team && burst[i].status===409));
  pending.forEach((q,i)=>assert.equal(q.length,views.filter((_,j)=>j%count===i).length-1));
  while (pending.some(q=>q.length)) {
    const ids = pending.filter(q=>q.length).map(q=>q.shift());
    const reviewed = await read('review',ids.map(i=>students[i]));
    const replies = await Promise.all(ids.map((i,j)=>{
      Object.assign(requests[i],{revision:reviewed[j].revision,teamVersion:reviewed[j].course.teamVersion});
      return submit('resubmit',i);
    }));
    replies.forEach(requireOk);
  }
  (await Promise.all(students.map((_,i)=>submit('duplicate',i)))).forEach(requireOk);
  const after = await read('after',students);
  after.forEach((v,i)=>{
    assert.equal(v.revision,first.revision+100);
    assert.deepEqual(v.company,after[i%count].company);
    const expected = requests.filter((_,j)=>j%count===i%count).map(({command:a})=>{
      const s = suppliers.find(row=>row.id===a.supplierId);
      return [s.name,a.qty,s.price*a.qty+s.fee];
    });
    assert.deepEqual(v.company.purchases.map(p=>[p.supplier,p.qty,p.cost]).sort(),expected.sort());
  });
  console.log(condition,'100 purchases reconciled');
  await send(teacher,{type:'step',hours:24},'day1');
  const trading = await read('trading',reps);
  const dispatches = await Promise.all(trading.map((v,i)=>{
    const c=v.company, order=c.orders.find(o=>o.remaining);
    assert.ok(order && c.inventory.panel.qty>0);
    return send(reps[i],{type:'dispatch',orderId:order.id,routeId:'rail',qty:Math.min(order.remaining,c.inventory.panel.qty)},'ship-'+i,v);
  }));
  assert.equal(dispatches.length,count);
  await send(teacher,{type:'step',hours:72},'finish');
  const final = await read('final',students);
  const state = stored ? await stored() : await persistedState(db,run);
  assertInvariants(state);
  assert.equal(state.hour,96);
  assert.equal(state.status,'completed');
  assert.equal(state.course.results.length,count);
  let onTime=0;
  final.forEach((v,i)=>{
    const c=state.companies[i%count];
    assert.equal(v.revision,state.revision);
    assert.equal(v.hour,96);
    assert.equal(v.status,'completed');
    assert.equal(v.company.id,c.id);
    assert.equal(v.course.results.length,1);
    assert.deepEqual(v.company.accounts,c.accounts);
    assert.deepEqual(v.company.shipments,c.shipments);
    assert.equal(c.purchases.length,i%count===0?10:9);
    const a=c.accounts, profit=-(a.revenue||0)-(a.interestIncome||0)-(a.expense||0)-(a.cogs||0);
    const emissions=c.energyKwh*base.energy[0].carbon+c.purchases.reduce((n,p)=>n+(p.receivedAt==null?0:p.carbon),0)+c.shipments.reduce((n,p)=>n+p.carbon,0);
    assert.ok(Math.abs(emissions-c.emissions)<1e-6);
    const score=v.course.results[0], key=buildOperationalReport(v,'keyFigures').rows.at(-1);
    assert.deepEqual([score.companyId,score.profit,score.emissions,key[0],key[2],key[7]],[c.id,profit,c.emissions,96,profit,c.emissions]);
    assert.equal(c.shipments.length,1);
    const ship=c.shipments[0], gap=c.orders.find(o=>o.id===ship.orderId).dueAt-ship.receivedAt;
    assert.ok(ship.receivedAt!=null);
    const good=Number(gap>=0 && gap<=24);
    if(i<count) onTime+=good;
    const rows=buildOperationalReport(v,'reliability').rows;
    assert.deepEqual([1,2].map(j=>rows.reduce((n,r)=>n+r[j],0)),[1,good]);
  });
  checks[condition]={students:100, purchases:100, reviewed:89, duplicateReceipts:100, arrivals:11, onTime, revision:state.revision};
  console.log('PASS',condition,checks[condition]);
}
