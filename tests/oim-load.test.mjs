import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.mjs';
import { createApp } from '../server/main.mjs';
import { verifyFirebase, listen, close } from './helpers/classroom-http.mjs';
import { exercise, conditions, options } from '../scripts/oim-scenario.mjs';
for (const condition of conditions) test('100 simultaneous students: '+condition, {timeout:120000},async()=>{
  const store=new Store(':memory:'), teacher='synthetic-teacher', students=Array.from({length:100},(_,i)=>'student-'+i);
  const {server}=createApp({store,projectId:'synthetic-only',verifyFirebase});
  // A slow local wave can outlast the default five-second idle socket window.
  // Allow the whole cohort to finish before pooled connections expire. No retries.
  server.keepAliveTimeout = 30000;
  const {call:request}=await listen(server);
  try {
    const run='synthetic-'+condition, endpoint='/sessions/'+run;
    const call=async (label,path,who,body)=>{
      const r=await request('/api'+path,who,body);
      return {status:r.status,value:r.body};
    };
    const requireOk=r=>{ assert.ok(r.status>=200 && r.status<300,JSON.stringify(r.value.error));return r.value; };
    requireOk(await call('create','/sessions',teacher,{id:run,...options(condition)}));
    const {invites}=requireOk(await call('roster',endpoint+'/roster',teacher));
    (await Promise.all(students.map((w,i)=>call('join','/join',w,{code:invites.find(x=>x.companyId==='company-'+(1+i%11)).code})))).forEach(requireOk);
    await exercise({condition,run,students,teacher,endpoint,call,requireOk,checks:{},stored:()=>store.session(run)});
  } finally {await close(server);store.db.close();}
});
