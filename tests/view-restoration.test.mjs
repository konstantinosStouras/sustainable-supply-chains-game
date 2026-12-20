import { supplierEvidence } from '../src/supply-performance.mjs';
import { operationalReports, buildOperationalReport, businessUpdates } from '../src/operational-reports.mjs';
import { createMessageSounds } from '../src/message-sounds.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as engine from '../src/engine.mjs';
const source = readFileSync(new URL('../app.mjs', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '').split('\nawait startWorkspace();')[0];
function setup(values = new Map(), { id = 'teacher', sessionId = 'class-one', unavailable = false, role = 'instructor' } = {}) {
  const session = engine.createSession({ id: sessionId });
  const teacher = { id, role, name: 'Test actor', ...(role === 'student' ? {companyId:'company-1'} : {}) };
  engine.applyCommand(session, {id:'teacher',role:'instructor'}, { type: 'step', hours: 48 });
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => { if(unavailable) throw new Error('Storage blocked'); values.set(k,v); } };
  const root = { innerHTML: '', panes: [], querySelectorAll(selector) {
    if (selector !== '.student-pane') return [];
    this.panes = [...this.innerHTML.matchAll(/data-pane-id="([^"]+)"/g)].map(match => ({dataset:{paneId:match[1]},style:{cssText:''}}));
    return this.panes;
  } }, requests = [];
  const location = { hostname: 'localhost', href: 'https://example.test/simulation/?session=' + sessionId };
  const context = vm.createContext({ supplierEvidence, operationalReports, buildOperationalReport, businessUpdates, createMessageSounds, ...engine, URL, URLSearchParams, location, history: { replaceState: (_,__,href) => { location.href=href; } },
    localStorage: storage, sessionStorage: storage, classroomBackend: '', firebaseConfig: {},
    document: { querySelector: s => s === '#app' ? root : { open: false }, addEventListener() {}, activeElement: { closest: () => null } },
    testView: {actor:teacher,state:engine.publicView(session,teacher)},
    testApi: async path => { requests.push(path); if(path === '/me') return {user:teacher,sessions:[{id:sessionId}]}; if(path === '/enter') return {}; const url=new URL(path,'https://example.test'); return {actor:teacher,state:engine.publicView(session,teacher,url.searchParams.get('company'))}; }
  });
  vm.runInContext(source,context); vm.runInContext('api = testApi;',context);
  return { values, root, requests, run: code => vm.runInContext(code,context) };
}

test('refresh restores every instructor page and company preview before the first state request', async () => {
  for(const page of ['overview','orders','supply','production','finance','energy','reports','messages','admin']) {
    for(const preview of page === 'admin' ? [null] : [null,'company-1','company-2','company-3']) {
      const original=setup(); await original.run('enter()');
      await original.run(`page=${JSON.stringify(page)}; preview=${JSON.stringify(preview)}; awaitLoad = load();`);
      await original.run('awaitLoad');
      const refreshed=setup(original.values); await refreshed.run('enter()');
      assert.equal(refreshed.run('page'),page);
      assert.equal(refreshed.run('preview') || null,preview);
      assert.equal(refreshed.requests.length,2,'only /me and the selected view are fetched');
      assert.equal(refreshed.requests[1],'/sessions/class-one'+(preview?'?company='+preview:''));
      assert.doesNotMatch(refreshed.root.innerHTML,/firebase-login-form/);
    }
  }
});

test('panel sizes and order survive refresh without storing simulation records', async () => {
  const original = setup(new Map(), {role:'student'}); await original.run('enter()');
  original.run("page='workspace';openPanels.add('inventory');openPanels.add('report-orders');panelLayouts.set('inventory',{width:750,height:480});panelLayouts.set('report-orders',{full:true});render();");
  const refreshed = setup(original.values, {role:'student'}); await refreshed.run('enter()');
  assert.equal(refreshed.run("panelLayouts.get('inventory').width"),750);
  assert.equal(refreshed.run("panelLayouts.get('inventory').height"),480);
  assert.equal(refreshed.run("panelLayouts.get('report-orders').full"),true);
  assert.equal(refreshed.run('[...openPanels].join()'),'inventory,report-orders');
  assert.match(refreshed.root.innerHTML,/data-pane-resize="width"/);
  assert.equal(refreshed.root.panes.find(p => p.dataset.paneId === 'inventory').style.cssText,'--pane-width:750px;height:480px;');
  assert.equal(refreshed.root.panes.find(p => p.dataset.paneId === 'report-orders').style.cssText,'--pane-width:100%;');
  assert.doesNotMatch(refreshed.root.innerHTML, /class="student-pane"[^>]+style=/);
});

test('refresh retains report and conversation selections without caching classroom data', async () => {
  const original=setup();await original.run('enter()');
  original.run("page='reports'; report='emissions'; reportRange=7; selectedCompanies=new Set(['company-2']); channel='teacher:company-2'; render();");
  const refreshed=setup(original.values);await refreshed.run('enter()');
  assert.equal(refreshed.run('report'),'emissions');assert.equal(refreshed.run('reportRange'),7);
  assert.equal(refreshed.run('[...selectedCompanies].join()'),'company-2');
  assert.equal(refreshed.run('channel'),'teacher:company-2');
  const stored=[...original.values.values()].join();assert.doesNotMatch(stored,/cash|messages|token|Test instructor/);
});

test('view preferences do not cross accounts or sessions', async () => {
  const original=setup();await original.run('enter()');original.run("page='reports';preview='company-2';rememberWorkspaceView();");
  for(const options of [{id:'another-teacher'},{sessionId:'another-class'}]) {
    const other=setup(original.values,options);await other.run('enter()');
    assert.equal(other.run('page'),'admin');assert.equal(other.run('preview'),undefined);
  }
});

test('invalid preferences and unavailable storage cannot break classroom loading', async () => {
  const original=setup();await original.run('enter()');const key=original.run('workspaceViewKey()');
  for(const value of ['{invalid', JSON.stringify({version:1,page:'__proto__',report:'invalid',preview:'removed-company',channel:'unknown',reportRange:-1,selectedCompanies:['removed-company']})]) {
    const values=new Map([[key,value]]);const refreshed=setup(values);await refreshed.run('enter()');
    assert.equal(refreshed.run('page'),'admin');assert.equal(refreshed.run('preview'),undefined);
    assert.equal(refreshed.run('report'),'profit');assert.equal(refreshed.run('selectedCompanies.size'),0);
  }
  const blocked=setup(new Map(),{unavailable:true});await blocked.run('enter()');assert.match(blocked.root.innerHTML,/<h1 tabindex="-1">Session control<\/h1>/);
});

for (const temporary of [false, true]) {
  test(`student refresh restores pages and ordered workspace panels (${temporary ? 'temporary' : 'server'} classroom)`, async () => {
    const enter = temporary ? "enterTest({credentials:{roomId:'class-one',key:'temporary-key'},call:async () => testView,subscribe:listener => { testListener=listener; return () => {}; }})" : 'enter()';
    for (const page of ['overview','orders','supply','production','finance','energy','reports','messages','workspace']) {
      const options={id:'student-one',role:'student'};
      const original=setup(new Map(),options); await original.run(enter);
      if(temporary) assert.equal(original.run('typeof testListener'), 'function');
      original.run(`page=${JSON.stringify(page)}; openPanels.add('inventory'); openPanels.add('finance'); openPanels.add('messages'); inventoryCategories.delete('finished'); report='emissions'; reportRange=7; channel='team:company-1'; render();`);
      const refreshed=setup(original.values,options); await refreshed.run(enter);
      assert.equal(refreshed.run('page'),page);
      assert.equal(refreshed.run('[...openPanels].join()'),'inventory,finance,messages');
      assert.equal(refreshed.run('[...inventoryCategories].join()'),'component');
      assert.equal(refreshed.run('report'),'emissions');
      assert.equal(refreshed.run('reportRange'),7);
      assert.equal(refreshed.run('channel'),'team:company-1');
      assert.doesNotMatch(refreshed.root.innerHTML,/firebase-login-form|Sign in to your workspace/);
      if(page==='workspace') assert.ok(refreshed.root.innerHTML.indexOf('pane-inventory') < refreshed.root.innerHTML.indexOf('pane-finance'));
      assert.doesNotMatch([...original.values.values()].join(),/temporary-key|Test actor|cash/);
      if(!temporary) assert.deepEqual(refreshed.requests,['/me','/enter','/sessions/class-one']);
    }
  });
}

test('student preferences cannot restore admin access, invalid panels, or another account/session view', async () => {
  const options={id:'student-one',role:'student'};
  const original=setup(new Map(),options);await original.run('enter()');
  const key=original.run('workspaceViewKey()');
  original.values.set(key,JSON.stringify({version:1,page:'admin',preview:'company-2',openPanels:['__proto__','unknown','inventory','inventory'],inventoryCategories:['invalid','component']}));
  const refreshed=setup(original.values,options);await refreshed.run('enter()');
  assert.equal(refreshed.run('page'),'overview');assert.equal(refreshed.run('preview'),undefined);
  assert.equal(refreshed.run('[...openPanels].join()'),'inventory');
  refreshed.run("page='workspace';render()");
  for(const other of [{...options,id:'student-two'},{...options,sessionId:'class-two'}]) {
    const isolated=setup(original.values,other);await isolated.run('enter()');
    assert.equal(isolated.run('page'),'overview');assert.equal(isolated.run('openPanels.size'),0);
  }
  refreshed.run("state.features.finance.visible=false;page='finance';render()");
  assert.equal(refreshed.run('page'),'overview');
});
