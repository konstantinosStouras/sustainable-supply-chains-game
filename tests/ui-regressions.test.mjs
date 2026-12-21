import { defaultPhases, phaseNames } from '../src/phases.mjs';
import { operationalReports, buildOperationalReport, businessUpdates } from '../src/operational-reports.mjs';
import { createMessageSounds } from '../src/message-sounds.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { products, catalog, applyCommand, createSession, itemName, productionRecipe } from '../src/engine.mjs';

// Unit harness for the original UI functions. It does not open a browser or
// access a real service. The coordinator separately verifies rendered behavior.
const appSource = readFileSync(new URL(process.env.UI_TEST_SOURCE || '../app.mjs', import.meta.url), 'utf8');
const definitions = appSource.replace(/^import .*;\r?\n/gm, '').split("\nawait startWorkspace();")[0];
const storage = () => { const values = new Map(); return { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k) }; };
function harness(hostname = 'localhost') {
  const handlers = {}, root = {}, dialog = { open: false }, toast = {};
  const document = {
    activeElement: { closest: () => null },
    querySelector: selector => ({ '#app': root, '#dialog': dialog, '#toast': toast })[selector] || null,
    addEventListener: (type, handler) => { handlers[type] = handler; }
  };
  const context = vm.createContext({ defaultPhases, phaseNames,
    document, localStorage: storage(), sessionStorage: storage(), crypto: { randomUUID },
    setTimeout: () => 1, clearTimeout: () => {}, URL, AbortSignal,
    FormData: class extends Map { constructor(form) { super(form.values); } },
    operationalReports, buildOperationalReport, businessUpdates, createMessageSounds, products, catalog, applyCommand, createSession, itemName, productionRecipe, INVESTMENTS: {}, FEATURES: [], firebaseConfig: {}, classroomBackend: 'https://classroom.example', location: { hostname, href: 'https://' + hostname + '/' }, renderCount: 0,
    activeTestForm: null
  });
  context.history = { replaceState: (_, __, href) => { context.location.href = href; } };
  vm.runInContext(definitions, context);
  const run = code => vm.runInContext(code, context);
  run(`render = () => { renderCount++; if (activeTestForm) activeTestForm.isConnected = false; };
    state = { revision: 1, hour: 72, startDate: '2026-01-01T00:00:00Z' };
    actor = { id: 'test-user', role: 'instructor' }; sessionId = 'test-session';`);
  const form = {
    id: 'message-form', isConnected: true, dataset: {}, values: [['text', 'Preserve this draft']],
    submit: { disabled: false }, error: { textContent: '' },
    querySelector(selector) { return selector === '.error' ? this.error : this.submit; }
  };
  form.error.focus = () => { document.activeElement = form.error; };
  form.error.closest = () => form;
  context.activeTestForm = form;
  return { context, run, form, toast, handlers, document };
}

test('simulation timestamps use am/pm and the icon explains the next working shift', () => {
  const h = harness();
  assert.equal(h.run('simDate(1.5)'), '1 Jan, 1:30am');
  assert.equal(h.run('simDate(16.5)'), '1 Jan, 4:30pm');
  assert.equal(h.run('simDate(12)'), '1 Jan, 12:00pm');
  assert.equal(h.run('simDate(24)'), '2 Jan, 12:00am');
  h.run('state.company = { shifts: [true, false, true], workers: 8 }; state.hour = 8;');
  assert.match(h.run('shiftIndicator()'), /Day · 8am–4pm/);
  assert.match(h.run('shiftIndicator()'), /Shift off/);
  h.run('state.hour = 16;');
  assert.match(h.run('shiftIndicator()'), /Evening/);
  assert.match(h.run('shiftIndicator()'), /8 workers scheduled/);
});

test('pane resize bounds fit narrow screens and full-width layout can be restored', () => {
  const h = harness();
  assert.equal(h.run('constrainPaneSize(900, 5, 220).width'), 220);
  assert.equal(h.run('constrainPaneSize(900, 5, 220).height'), 180);
  assert.equal(h.run('constrainPaneSize(200, 2000, 1200).width'), 280);
  h.run("panelLayouts.set('inventory', {width:720,height:430});");
  assert.equal(h.run("paneLayoutStyle('inventory')"), '--pane-width:720px;height:430px;');
  h.run("panelLayouts.set('inventory', {full:true,height:430});");
  assert.equal(h.run("paneLayoutStyle('inventory')"), '--pane-width:100%;height:430px;');
});
test('live updates defer during menu browsing and resize, then render after the interaction', async () => {
  for (const interaction of ['expandedWorkspaceMenu', 'activePaneResize', 'draggingPanel']) {
    const h = harness();
    h.context.apiImplementation = async () => ({ state: { revision: 2, hour: 73 }, actor: { id: 'test-user', role: 'instructor' } });
    h.run(`api = apiImplementation; ${interaction} = 'active';`);
    await h.run('load(false)');
    assert.equal(h.run('state.revision'), 1);
    assert.equal(h.run('refreshDeferred'), true);
    assert.equal(h.context.renderCount, 0);
    h.run(`${interaction} = null;`);
    await h.run('load(false)');
    assert.equal(h.run('state.revision'), 2);
    assert.equal(h.context.renderCount, 1);
  }
});

test('business updates are read-only and never become a recipient channel', () => {
  const h = harness();
  h.run(`actor={id:'s',role:'student',companyId:'c1'};state.status='paused';state.features={messaging:{allowed:true}};state.companies=[{id:'c1',name:'One'}];state.company={id:'c1',orders:[],shipments:[],notices:[{id:'n1',hour:20,kind:'outcome',text:'Components arrived.'}]};state.messages=[];channel='business';`);
  const html = h.run('messagesPage()');
  assert.match(html, /Components arrived/); assert.doesNotMatch(html, /id="message-form"|name="recipient"/);
  h.run("channel='all';");
  const conversation = h.run('messagesPage()');
  const recipients = conversation.match(/<select name="recipient">([\s\S]*?)<\/select>/)[1];
  assert.doesNotMatch(recipients, /business/);
});

test('operational pagination sorts the full filtered dataset and CSV exports all rows', async () => {
  const h = harness();
  h.run(`state=createSession();state.company=state.companies[0];state.company.profit=0;state.company.forecast=[];actor={id:'s',role:'student',companyId:'company-1'};state.hour=300;
    state.company.orders=Array.from({length:205},(_,i)=>({id:'o'+i,marketId:'local',customer:'Customer '+i,originalQty:i+1,remaining:i+1,received:0,price:100,createdAt:i,dueAt:i+60,payment:24}));
    const data=buildOperationalReport(state,'orders');tableSorts.set(tableKey(data.columns.map(c=>esc(c.label)),'operational-orders'),{column:5,direction:'descending'});`);
  const html = h.run("operationalReportPanel('orders')");
  assert.equal((html.match(/data-sort-original=/g) || []).length, 100);
  assert.match(html, /Page 1 of 3/);
  h.run('csv=(name,rows)=>{globalThis.exportedRows=rows;};');
  await h.run("action('operational-csv','orders')");
  assert.equal(h.run('exportedRows.length'), 206);
  assert.equal(h.run('exportedRows[1][5]'), 205);
  assert.equal(h.run('exportedRows.at(-1)[5]'), 1);
});

test('409 refresh preserves the connected draft and exposes an accessible error', async () => {
  const h = harness();
  h.context.apiImplementation = async path => {
    if (path.endsWith('/command')) throw Object.assign(new Error('Session changed. Review and retry.'), { status: 409 });
    return { state: { revision: 2, hour: 72 }, actor: { id: 'test-user', role: 'instructor' } };
  };
  h.run('api = apiImplementation;');
  await h.handlers.submit({ target: h.form, preventDefault() {} });
  assert.equal(h.context.renderCount, 0);
  assert.equal(h.form.isConnected, true);
  assert.equal(h.form.values[0][1], 'Preserve this draft');
  assert.match(h.form.error.textContent, /Session changed/);
  assert.equal(h.document.activeElement, h.form.error);
  assert.equal(h.form.error.tabIndex, -1);
  assert.equal(h.form.submit.disabled, false);
  assert.equal(h.run('state.revision'), 2);
  assert.equal(h.run('submittingForms.size'), 0);
});

test('unknown response keeps the draft and retry reuses the original request key', async () => {
  const h = harness(), keys = [];
  let recovery;
  h.form.error.insertAdjacentHTML = (position, html) => { recovery = {position, html}; };
  let fail = true;
  h.context.apiImplementation = async (path, body) => {
    if (path.endsWith('/command')) {
      keys.push(body.key);
      if (fail) throw new Error('Connection interrupted');
      return { message: 'Message sent.' };
    }
    return { state: { revision: 2, hour: 72 }, actor: { id: 'test-user', role: 'instructor' } };
  };
  h.run('api = apiImplementation;');
  await h.handlers.submit({ target: h.form, preventDefault() {} });
  assert.equal(h.context.renderCount, 0);
  assert.equal(h.form.isConnected, true);
  assert.match(h.form.error.textContent, /Connection interrupted/);
  assert.equal(recovery.position, 'beforebegin');
  assert.match(recovery.html, /type="button".*data-action="retry-decision"/);
  fail = false;
  await h.handlers.submit({ target: h.form, preventDefault() {} });
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.equal(h.context.renderCount, 1);
});

test('a transient cloud 503 retains the decision key for a safe retry', async () => {
  const h = harness(), keys = []; let unavailable = true;
  h.context.apiImplementation = async (path, body) => {
    if (path.endsWith('/command')) { keys.push(body.key); if (unavailable) throw Object.assign(new Error('Result not confirmed. Retry safely.'), {status: 503}); return {message:'Confirmed'}; }
    return {state:{revision:2,hour:72},actor:{id:'test-user',role:'instructor'}};
  };
  h.run('api = apiImplementation;');
  await h.handlers.submit({target:h.form,preventDefault(){}});
  unavailable = false;
  await h.handlers.submit({target:h.form,preventDefault(){}});
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
});

test('removing a chart series does not change the remaining company colors', () => {
  const h = harness();
  h.run(`state.companies = [1,2,3].map(i => ({ id: 'company-'+i, name: 'Company '+i }));
    state.snapshots = [{ hour: 72, companies: state.companies.map((c,i) => ({ ...c, profit: i*100 })) }];`);
  const all = h.run("chart('profit', 'EUR', {selected: true})");
  h.run("selectedCompanies = new Set(['company-1','company-3']);");
  const some = h.run("chart('profit', 'EUR', {selected: true})");
  assert.deepEqual([...all.matchAll(/chart-line color-(\d+)/g)].map(m => m[1]), ['0','1','2']);
  assert.deepEqual([...some.matchAll(/chart-line color-(\d+)/g)].map(m => m[1]), ['0','2']);
});

test('last-series guard explains why one company stays selected', async () => {
  const h = harness();
  h.run("state.companies = [{id:'company-1'}]; selectedCompanies = new Set(['company-1']);");
  await h.handlers.change({ target: { name: 'series-company-1', checked: false } });
  assert.match(h.toast.textContent, /at least one company/);
  assert.equal(h.run("selectedCompanies.has('company-1')"), true);
});

test('dispatch with no routes gives an explanation instead of building an invalid quote', () => {
  const h = harness();
  h.run("state.company = {orders:[{id:'order-1'}]}; state.catalog = { routes:[] }; modal = (title, body) => { modalResult = {title,body}; }; openDispatch('order-1');");
  assert.match(h.run('modalResult.title'), /No transport routes/);
  assert.match(h.run('modalResult.body'), /order remains open/);
});

test('dispatch with no finished stock gives an explanation instead of a zero-quantity form', () => {
  const h = harness();
  h.run("state.company = {orders:[{id:'order-1'}],inventory:{panel:{qty:0}}}; state.catalog = { routes:[{enabled:true}] }; modal = (title, body) => { modalResult = {title,body}; }; openDispatch('order-1');");
  assert.match(h.run('modalResult.title'), /No units available/);
  assert.match(h.run('modalResult.body'), /order remains open/);
});

test('settings that complete a session do not attempt a rejected follow-up clock command', async () => {
  const h = harness();
  h.run("state=createSession({name:'Test'}); health={atomicSessionSettings:true}; state.status='paused'; state.hour=312; state.endHour=720; state.secondsPerHour=4; submitted=[]; modal=(title, body, submit)=>{ settingsSubmit=submit; }; command=async cmd=>{submitted.push(cmd); applyCommand(state, actor, cmd);};");
  await h.run("action('settings', '')");
  h.context.settingsFields = new Map([['name','Test'],['days','13'],['speed','4']]);
  await h.run('settingsSubmit(settingsFields)');
  assert.equal(h.run('submitted.length'), 1);
  assert.equal(h.run('submitted[0].type'), 'configure');
  assert.equal(h.run('submitted[0].secondsPerHour'), 4);
  assert.equal(h.run('state.endHour'), 312);
  assert.equal(h.run('state.status'), 'completed');
});

test('truck badge counts each order with units left to dispatch', () => {
  const h = harness();
  h.run('state.company = { orders: [{ remaining: 10 }, { remaining: 2 }, { remaining: 0 }] }');
  const navigation = h.run('workspaceNavigation(false, () => true)');
  assert.match(navigation, /class="dispatch-count" aria-hidden="true">2<\/span>/);
  assert.match(navigation, /2 orders waiting to be dispatched/);
  assert.doesNotMatch(h.run("workspaceNavigation(false, key => key !== 'orders')"), /dispatch-count/);
  h.run('state.company.orders.forEach(order => { order.remaining = 0; })');
  assert.doesNotMatch(h.run('workspaceNavigation(false, () => true)'), /dispatch-count/);
});

test('sidebar selects only the current panel and gives orders a single category owner', () => {
  const h = harness();
  h.run("actor.role='student';page='workspace';state.company={orders:[]};['offers','production','finance','messages','inventory'].forEach(id=>openPanels.add(id));selectedPanel='offers';");
  let html = h.run('workspaceNavigation(false, () => true)');
  assert.equal((html.match(/class="active"/g)||[]).length,1);
  assert.match(html, /data-id="operations"[^>]*aria-current="true"[^>]*class="active"/);
  assert.doesNotMatch(html, /data-id="(?:inbox|chat)"/);
  h.run("selectedPanel='orders';openPanels.add('orders');");
  assert.equal(h.run('selectedWorkspaceTool(false, () => true)'), 'logistics');
  h.run("openPanels.delete('orders');selectedPanel='messages';");
  assert.equal(h.run('selectedWorkspaceTool(false, () => true)'), 'messages');
  h.run("openPanels.delete('messages');");
  assert.equal(h.run('selectedWorkspaceTool(false, () => true)'), 'operations');
  h.run("page='reports';");
  html=h.run('workspaceNavigation(false, () => true)');
  assert.equal((html.match(/class="active"/g)||[]).length,1);
  assert.match(html,/data-id="reports"[^>]*aria-current="page"/);
  h.run("page='workspace';selectedPanel='finance';");
  assert.equal(h.run("selectedWorkspaceTool(false, key => key !== 'finance')"),'operations');
});

test('unified messages show all authorized conversations and label recipients separately', () => {
  const h=harness();h.run(`actor={id:'s',role:'student',companyId:'c1'};state.status='paused';state.features={messaging:{allowed:true}};state.companies=[{id:'c1',name:'One'},{id:'c2',name:'Two'}];channel='all';
    state.messages=[['announcements','Class notice'],['team:c1','Team discussion'],['teacher:c1','Instructor reply'],['team:c2','Private other team']].map(([channel,text],i)=>({channel,text,senderName:'Sender',role:'student',hour:24,realAt:'2026-01-02T00:00:00.123Z'}));`);
  const html=h.run('messagesPage()');
  for(const text of ['Class notice','Team discussion','Instructor reply','All messages','Send to'])assert.ok(html.includes(text));
  assert.doesNotMatch(html,/Private other team/);
  const recipient=html.match(/<select name="recipient">([\s\S]*?)<\/select>/)[1];
  assert.match(recipient,/team:c1/);assert.match(recipient,/teacher:c1/);assert.doesNotMatch(recipient,/announcements|team:c2|value="all"/);
  h.run("channel='announcements'");
  assert.doesNotMatch(h.run('messagesPage()'),/<p>Team discussion<\/p>/);
  h.run("actor.role='instructor';channel='all'");
  const teacher=h.run('messagesPage()');
  assert.match(teacher,/value="announcements" selected/);assert.match(teacher,/value="teacher:c2"/);
  assert.doesNotMatch(teacher,/<p>Team discussion<\/p>|Private other team/);
});

test('instructor formatting renders for students while student text stays literal', () => {
  const h = harness();
  h.run(`actor={id:'s',role:'student',companyId:'c1'};state.status='paused';state.features={messaging:{allowed:true}};state.companies=[{id:'c1',name:'One'}];channel='all';
    state.messages=[{channel:'announcements',text:'**Review** your *plan*',role:'instructor'},{channel:'team:c1',text:'**literal**',role:'student'}].map(m=>({...m,senderName:'Test',hour:24,realAt:'2026-01-02T00:00:00Z'}));`);
  const html = h.run('messagesPage()');
  assert.match(html, /<strong>Review<\/strong> your <em>plan<\/em>/);
  assert.match(html, /<p>\*\*literal\*\*<\/p>/);
  assert.doesNotMatch(html, /data-ready-message|data-message-tool/);
  h.run("actor.role='instructor'");
  assert.match(h.run('messagesPage()'), /data-ready-message="3"/);
});

test('message formatting supports blocks, images and links without executing supplied HTML or URLs', () => {
  const h = harness(), render = text => h.run(`renderMessageText(${JSON.stringify(text)})`);
  const html = render('# Heading\n## Smaller\n### Smallest\n> Quote\n- One\n- Two\n1. First\n2. Second\n\n| Topic | Next |\n| --- | --- |\n| **Plan** | Review |');
  for (const tag of ['h3', 'h4', 'h5', 'blockquote', 'ul', 'ol', 'table', 'strong']) assert.match(html, new RegExp(`<${tag}(?:\\s[^>]*)?>`), tag);
  assert.match(render('***Both*** ~~old~~'), /<strong><em>Both<\/em><\/strong> <s>old<\/s>/);
  assert.match(render('[Meet](https://example.com/meeting)'), /rel="noopener noreferrer"/);
  assert.match(render('![Diagram](https://example.com/image.png)'), /<img.*alt="Diagram".*referrerpolicy="no-referrer"/);
  for (const text of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[click](javascript:alert)', '![x](data:image/svg+xml,test)', '[x](vbscript:test)', '[x](https://user:pass@example.com/)']) {
    assert.doesNotMatch(render(text), /<(?:script|img|a)\b/);
  }
  assert.match(render('[x](https://example.com/"onclick="test)'), /&quot;onclick=&quot;/);
});

test('format controls edit selected text, ready messages append, and oversized inserts preserve drafts', () => {
  const h = harness(); h.context.Event = Event;
  const input = { value: 'Review plan', selectionStart: 7, selectionEnd: 11, maxLength: 2000,
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); this.selectionStart = this.selectionEnd = start + text.length; },
    setSelectionRange(start, end) { this.selectionStart=start; this.selectionEnd=end; }, focus() {}, dispatchEvent() {} };
  const error = {textContent:''}, preview = {hidden:true,innerHTML:''};
  const form = { querySelector: s => s === 'textarea' ? input : s === '.error' ? error : preview };
  h.context.control = {dataset:{messageTool:'bold'},closest:()=>form,setAttribute(){}};
  h.run('editMessage(control)'); assert.equal(input.value, 'Review **plan**');
  h.context.control.dataset = {readyMessage:'1'};
  h.run('editMessage(control)'); assert.equal(input.value, 'Review **plan**\n\nClock will be stopped in 10 minutes');
  h.context.control.dataset = {messageTool:'preview'};
  h.run('editMessage(control)'); assert.equal(preview.hidden,false); assert.match(preview.innerHTML, /<strong>plan<\/strong>/);
  input.value='x'.repeat(1999); h.context.control.dataset={readyMessage:'0'};
  h.run('editMessage(control)'); assert.equal(input.value.length,1999); assert.match(error.textContent,/2,000/);
  input.value='Heading';input.selectionStart=0;input.selectionEnd=7;h.context.control.dataset={messageTool:'h1'};
  h.run('editMessage(control)');assert.equal(input.value,'# Heading');
});

test('message submission uses the selected recipient rather than the all-messages filter', async () => {
  const h=harness();h.form.values.push(['recipient','teacher:c1']);h.run("channel='all';command=async c=>{globalThis.sent=c;}");
  await h.handlers.submit({target:h.form,preventDefault(){}});
  assert.equal(h.context.sent.channel,'teacher:c1');assert.equal(h.context.sent.text,'Preserve this draft');
});

test('message headers retain full names without repeating roles or internal labels', () => {
  const h=harness();
  h.run(`actor={id:'s',role:'student',companyId:'c1'};state.status='paused';state.features={messaging:{allowed:true}};state.companies=[];channel='all';
    state.messages=[{channel:'announcements',senderId:'t',senderName:'Taylor Morgan',role:'instructor',text:'Review your plan.'},{channel:'team:c1',senderId:'s',senderName:'Alex Parker',role:'student',text:'Ready.'}].map(m=>({...m,hour:24,realAt:'2026-11-15T10:00:00Z'}));`);
  const html=h.run('messagesPage()');
  const headers=[...html.matchAll(/<div class="message-header">(.*?)<\/div>/g)].map(m=>m[1]);
  assert.equal(headers[0],'<span>Instructor announcement</span><span>Taylor Morgan</span>');
  assert.equal(headers[1],'<span>Alex Parker</span>');
  assert.doesNotMatch(html,/internal|· student|· instructor/);
});

test('fresh authorized messages reach sound detection even while a draft defers rendering', async () => {
  const h=harness(), observed=[];
  h.context.soundObserver=(...args)=>observed.push(args);
  h.context.apiImplementation=async()=>({state:{revision:2,status:'paused',messages:[{id:'new',senderId:'teammate'}]},actor:{id:'test-user',role:'student',companyId:'c1'}});
  h.document.activeElement={closest:()=>h.form};
  h.run('messageSounds={observe:soundObserver};api=apiImplementation;');
  await h.run('load(false)');
  assert.equal(observed.length,1);
  assert.equal(observed[0][1][0].id,'new');
  assert.equal(observed[0][2],'test-user');
  assert.equal(h.context.renderCount,0,'sound must not replace the active draft');
});

test('typing sends only a flag, clears on blur and ignores results after leaving a team view', async () => {
  const h=harness(), calls=[], notice={innerHTML:'',dataset:{}}, textarea={value:'Private draft'}, recipient={value:'team:c1'};
  const nodes={'[data-team-typing]':notice,'#message-form textarea':textarea,'#message-form [name=recipient]':recipient};
  h.context.document.querySelector('#app').querySelector=selector=>nodes[selector];
  h.context.document.activeElement=textarea;
  h.context.fetch=async (url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({typing:true})};};
  h.run("actor={id:'s',role:'student',companyId:'c1'};state.status='paused';state.features={messaging:{allowed:true,visible:true}};health={typingPresence:true};channel='all';typingInputAt=Date.now();");
  await h.run('syncTyping(true)');
  assert.deepEqual(JSON.parse(calls[0].options.body),{active:true});
  assert.match(notice.innerHTML,/typing-bubble/);
  assert.match(notice.innerHTML,/A teammate is typing/);
  await h.run('syncTyping(true)');assert.equal(calls.length,1,'input is throttled');
  h.context.document.activeElement=null;
  await h.run('syncTyping(true)');assert.deepEqual(JSON.parse(calls[1].options.body),{active:false});
  let resolve;
  h.context.fetch=()=>new Promise(r=>{resolve=r;});
  const pending=h.run('syncTyping()');
  delete nodes['[data-team-typing]'];notice.innerHTML='';
  resolve({ok:true,json:async()=>({typing:true})});await pending;
  assert.equal(notice.innerHTML,'','late response cannot restore a typing indicator after navigation');
});

test('decision timing separates students, excludes non-decisions and preserves millisecond timestamps', () => {
  const h=harness();h.context.audit=[0,500,1000,1500].map((ms,i)=>({id:'a'+i,role:'student',actorId:'s1',actorName:'Student',companyId:'c1',realAt:new Date(Date.UTC(2026,0,1)+ms).toISOString(),hour:0,command:{type:'offer'},result:'Saved'}));
  h.context.audit.push({role:'student',actorId:'s2',realAt:'2026-01-01T00:00:00.250Z',command:{type:'purchase'}},{role:'student',actorId:'s1',realAt:'bad',command:{type:'staff'}},{role:'student',actorId:'s1',realAt:'2026-01-01T00:00:00.100Z',command:{type:'message'}},{role:'instructor',actorId:'teacher',realAt:'2026-01-01T00:00:00.000Z',command:{type:'offer'}});
  const before=JSON.stringify(h.context.audit),rows=h.run('decisionTiming(audit)');
  assert.equal(rows.length,2);assert.equal(rows[0].review,true);assert.equal(rows[0].peak2,4);assert.equal(rows[0].minimumGap,500);assert.equal(rows[0].rapidPairs,3);assert.equal(rows[0].missing,1);
  assert.equal(rows[1].review,false);assert.equal(rows[1].minimumGap,null);assert.equal(JSON.stringify(h.context.audit),before);
  h.context.player=rows[0];assert.equal(h.run('decisionTimingRows(player)[1][0]'),'2026-01-01T00:00:00.500Z');
});

test('timing thresholds require a burst, handle boundary cases, and remain instructor-only', () => {
  const h=harness();const audit=times=>times.map(ms=>({role:'student',actorId:'s',actorName:'Student',companyId:'c1',realAt:new Date(ms).toISOString(),hour:0,command:{type:'dispatch'}}));
  for(const [times,expected] of [[[0,500],false],[[0,700,1400,2000],true],[[0,700,1400,2001],false],[[0,2000,4000,6000,8000,10000],true],[[0,2000,4000,6000,8000,10001],false]]){h.context.audit=audit(times);assert.equal(h.run('decisionTiming(audit)[0].review'),expected);}
  h.context.audit=audit([0,100,200,300]);h.run("state.audit=audit;state.companies=[{id:'c1',name:'One'}]");
  assert.match(h.run('decisionTimingPanel()'),/review signal, not proof of AI use/);
  h.run("actor.role='student'");assert.equal(h.run('decisionTimingPanel()'),'');
});

test('student workspace exposes seven categories and shows filtered live stock with one Inventory heading', () => {
  const h = harness();
  // These assertions cover inventory values independently of responsive labels.
  const stockHTML = () => h.run('studentWorkspace(() => true)')
    .replace(/<span class="table-cell-label" aria-hidden="true">[^]*?<\/span><div class="table-cell-value">/g, '')
    .replace(/<\/div><\/td>/g, '</td>');
  h.run(`actor.role = 'student'; page = 'workspace';
    state.recipe = {cell:32,frame:1,controller:2};
    state.company = {
      inventory:{
        cell:{qty:64,capacity:128,value:6400,carbon:32},
        frame:{qty:6,capacity:12,value:600,carbon:6},
        controller:{qty:8,capacity:16,value:800,carbon:8},
        panel:{qty:2,capacity:4,value:25000,carbon:120}
      },
      purchases:[
        {id:'later',item:'cell',qty:224,expectedAt:75,receivedAt:null},
        {id:'first',item:'cell',qty:16,expectedAt:73,receivedAt:null},
        {id:'received',item:'controller',qty:100,expectedAt:70,receivedAt:70}
      ]
    };
    openPanels.add('inventory');`);
  const navigation = h.run('workspaceNavigation(false, () => true)');
  assert.equal((navigation.match(/data-action="workspace-tool"/g) || []).length, 7);
  assert.match(navigation, /data-id="operations"[\s\S]*data-id="logistics"[\s\S]*data-id="help"/);
  const workspace = stockHTML();
  assert.equal((workspace.match(/<h2[^>]*>Inventory<\/h2>/g) || []).length, 1);
  assert.match(workspace, /Solar panel[\s\S]*Photo cell[\s\S]*240/);
  assert.match(workspace, /Needed \/ solar panel/);
  assert.match(workspace, /Solar panel<\/td><td[^>]*>[^]*?\/ 4<\/span><\/td><td[^>]*>—<\/td>/);
  assert.match(workspace, /2 solar panels from stock on hand/);
  assert.match(workspace, /After incoming orders: 4 solar panels \(2 more\)/);
  assert.match(workspace, /Limiting after receipt: Junction box<\/span>/);
  assert.match(workspace, /data-sort-label="Total buildable"[^]*data-sort-label="Limiting components"/);
  assert.match(workspace, /first<small><\/small><\/td><td[^>]*>16 × Photo cell<\/td><td[^>]*>4 Jan, 1:00am<\/td><td[^>]*>0<\/td><td[^>]*>2<\/td><td[^>]*>Photo cell<\/td>.*later<small><\/small><\/td><td[^>]*>224 × Photo cell<\/td><td[^>]*>4 Jan, 3:00am<\/td><td[^>]*>\+2<\/td><td[^>]*>4<\/td><td[^>]*>Junction box<\/td>/);
  assert.doesNotMatch(workspace, /received<small>/);
  assert.match(workspace, /Limiting: Photo cell<\/span>/);
  assert.match(workspace, /Photo cell<\/td><td[^>]*>[^]*?\/ 128<\/span><\/td><td[^>]*><span class="quantity-status"><span>32<\/span><span class="badge amber">Limiting<\/span><\/span><\/td>/);
  assert.match(workspace, /Recycled frame<\/td><td[^>]*>[^]*?\/ 12<\/span><\/td><td[^>]*><span class="quantity-status"><span>1<\/span><\/span><\/td>/);
  assert.match(workspace, /Junction box<\/td><td[^>]*>[^]*?\/ 16<\/span><\/td><td[^>]*><span class="quantity-status"><span>2<\/span><\/span><\/td>/);
  h.run('delete state.recipe');
  const legacy = stockHTML();
  assert.match(legacy, /Needed \/ solar module/);
  assert.match(legacy, /2 solar modules from stock on hand/);
  assert.match(legacy, /After incoming orders: 6 solar modules \(4 more\)/);
  assert.match(legacy, /Limiting after receipt: Recycled frame<\/span>/);
  assert.match(legacy, /16 × PV cell<\/td><td[^>]*>4 Jan, 1:00am<\/td><td[^>]*>\+1<\/td><td[^>]*>3<\/td><td[^>]*>PV cell<\/td>/);
  assert.match(legacy, /224 × PV cell<\/td><td[^>]*>4 Jan, 3:00am<\/td><td[^>]*>\+3<\/td><td[^>]*>6<\/td><td[^>]*>Recycled frame<\/td>/);
  assert.match(legacy, /PV cell<\/td><td[^>]*>[^]*?\/ 128<\/span><\/td><td[^>]*><span class="quantity-status"><span>24<\/span><span class="badge amber">Limiting<\/span><\/span><\/td>/);
  assert.match(legacy, /Controller<\/td><td[^>]*>[^]*?\/ 16<\/span><\/td><td[^>]*><span class="quantity-status"><span>1<\/span><\/span><\/td>/);
  h.run('state.recipe = {cell:32,frame:1,controller:2}');
  h.run('state.company.inventory.controller.qty = 4');
  const tied = stockHTML();
  assert.match(tied, /Limiting: Photo cell, Junction box<\/span>/);
  assert.match(tied, /After incoming orders: 2 solar panels \(0 more\)/);
  assert.match(tied, /16 × Photo cell<\/td><td[^>]*>4 Jan, 1:00am<\/td><td[^>]*>0<\/td><td[^>]*>2<\/td><td[^>]*>Photo cell, Junction box<\/td>/);
  h.run('state.company.inventory.cell.qty = 0');
  assert.match(h.run('studentWorkspace(() => true)'), /0 solar panels from stock on hand/);
  h.run("inventoryCategories.delete('component')");
  const finishedOnly = stockHTML();
  assert.doesNotMatch(finishedOnly, /aria-label="Component"/);
  assert.match(finishedOnly, /224 × Photo cell<\/td>/);
  assert.match(finishedOnly, /Limiting: Photo cell<\/span>/);
  assert.doesNotMatch(h.run("studentWorkspace(key => key !== 'supply')"), /Solar panel/);
});

test('pending energy and shift decisions retain the accepted choice and effective time', () => {
  const h = harness();
  h.run(`actor.role = 'student'; state.status = 'paused'; state.features = {energy:{allowed:true},investments:{allowed:true},production:{allowed:true}};
    state.effects = {carbonDemand:true}; state.snapshots = []; state.companies = [{id:'company-1'}];
    const provider = (id,name) => ({id,name,enabled:true,rates:[17,22,14],daily:1800,fee:0,delay:24,carbon:0.035});
    state.catalog = {energy:[provider('grid','Grid'),provider('wind','Wind'),provider('solar','Solar')]};
    state.company = {id:'company-1',energy:'grid',energyTerms:state.catalog.energy[0],investments:[],quality:1,research:0,marketing:0,shifts:[true,false,false],machines:2,workers:8,production:12,energyKwh:36,efficiency:1,lastBottleneck:'Materials'};
    state.events = [{companyId:'company-1',type:'energy',status:'pending',at:120,data:{energyId:'wind',terms:state.catalog.energy[1]}}, {companyId:'company-1',type:'shifts',status:'pending',at:80,data:{shifts:[false,true,true]}}];`);
  const energy = h.run('energyPage()'), shifts = h.run('productionPage()');
  assert.match(energy, /Switch to Wind pending/);
  assert.match(energy, /Effective 6 Jan/);
  assert.match(energy, /data-action="energy-switch" data-id="solar" disabled/);
  assert.match(energy, /Switch pending/);
  assert.match(energy, /0.035/);
  assert.match(shifts, /Active schedule:<\/strong> 12:00am–8:00am/);
  assert.match(shifts, /Saved schedule pending: 8:00am–4:00pm, 4:00pm–12:00am/);
  assert.match(shifts, /Effective 4 Jan/);
  assert.match(shifts, /name="shift1" type="checkbox" checked disabled/);
  assert.match(shifts, /Shift change pending/);
});

test('startup waits for restored authentication without showing login for either role', async () => {
  for (const role of ['student', 'instructor']) {
    const h = harness('classroom.example');
    let resolveAuth;
    h.context.restoreAuth = () => new Promise(resolve => { resolveAuth = resolve; });
    h.run(`getFirebase = restoreAuth; api = async () => ({ auth: 'firebase' });
      renderWelcome = () => { throw new Error('Login must not render'); };
      enterFirebase = async () => { renderCount++; };`);
    const started = h.run('startWorkspace()');
    await Promise.resolve(); await Promise.resolve();
    assert.equal(h.context.renderCount, 0);
    resolveAuth({ user: { role } });
    await started;
    assert.equal(h.context.renderCount, 1);
  }
});

test('confirmed signed-out startup shows login once', async () => {
  const h = harness();
  h.run(`api = async () => ({ auth: 'firebase' }); getFirebase = async () => ({ user: null });
    renderWelcome = () => { renderCount++; };`);
  await h.run('startWorkspace()');
  assert.equal(h.context.renderCount, 1);
});

test('transient startup failures preserve the existing session', async () => {
  const h = harness();
  h.run(`token = 'test-token'; sessionStorage.setItem('studio-token', token);
    api = async () => ({ auth: 'local' }); enter = async () => { throw new Error('Offline'); };
    renderWelcome = () => { renderCount++; };`);
  await h.run('startWorkspace()');
  assert.equal(h.context.renderCount, 0);
  assert.equal(h.run('token'), 'test-token');
  assert.match(h.run('root.innerHTML'), /Try again/);
});

test('late refresh responses cannot overwrite newer state or a different preview', async () => {
  const h = harness(), requests = [];
  h.context.respond = () => new Promise(resolve => requests.push(resolve));
  h.run('api = respond;');
  const old = h.run('load(false)'), latest = h.run('load(false)');
  requests[1]({ state: { revision: 3 }, actor: { role: 'instructor' } }); await latest;
  requests[0]({ state: { revision: 2 }, actor: { role: 'instructor' } }); await old;
  assert.equal(h.run('state.revision'), 3);
  const previousPreview = h.run('load(false)');
  h.run("preview = 'another-company';");
  requests[2]({ state: { revision: 4 }, actor: { role: 'student' } }); await previousPreview;
  assert.equal(h.run('state.revision'), 3);
  assert.equal(h.run('pendingLoads'), 0);
});

for (const mode of ['inline', 'modal']) for (const choice of ['oslo', 'custom']) {
  test(mode + ' creation preserves every draft field after duplicate ' + choice + ' ID and retries', async () => {
    const h = harness();
    h.form.id = mode === 'modal' ? 'modal-form' : 'create-session-form';
    h.form.values = [['name', 'Preserve class draft'], ['sessionCity', choice], ['customSessionId', 'QA-Custom-731'], ['days', '17'], ['companies', 'Draft Solar\nDraft Energy'], ['seed', '73'], ['revenueAt', 'dispatch'], ['corporateOverhead', '12.34']];
    h.form.values.push(['include-main','on'],['mode-main','class'],['trainingHours','48']);
    const original = structuredClone(h.form.values), requests = [];
    let duplicate = true;
    h.context.apiImplementation = async (path, body) => {
      assert.equal(path, '/sessions'); requests.push(body);
      if (duplicate) throw Object.assign(new Error('Session ID is already taken. Choose another city or a custom ID.'), { status: 409 });
      return { id: body.id.toLowerCase() };
    };
    h.run('health = { classroomAccounting: true }; api = apiImplementation; enter = async () => {};');
    let submit;
    const dialog = h.document.querySelector('#dialog');
    if (mode === 'modal') {
      dialog.querySelectorAll = () => [];
      dialog.querySelector = () => h.form;
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; };
      h.run("modal('Create a classroom session', createSessionFields(), createClassroom, 'Create session')");
      submit = () => h.form.onsubmit({ preventDefault() {} });
    } else submit = () => h.handlers.submit({ target: h.form, preventDefault() {} });
    await submit();
    assert.deepEqual(h.form.values, original);
    assert.equal(h.form.isConnected, true);
    assert.equal(h.context.renderCount, 0);
    assert.equal(h.form.submit.disabled, false);
    assert.match(h.form.error.textContent, /already taken.*another city or a custom ID/);
    assert.equal(h.document.activeElement, h.form.error);
    if (mode === 'modal') assert.equal(dialog.open, true);
    assert.equal(requests[0].id, choice === 'custom' ? 'QA-Custom-731' : 'oslo');
    assert.equal(requests[0].dailyCorporateOverhead, 1234);
    duplicate = false;
    h.form.values.find(([key]) => key === 'sessionCity')[1] = 'custom';
    h.form.values.find(([key]) => key === 'customSessionId')[1] = 'fresh-class-731';
    await submit();
    assert.equal(requests[1].id, 'fresh-class-731');
    for (const key of ['name', 'seed', 'days', 'revenueAt', 'dailyCorporateOverhead']) assert.equal(requests[1][key], requests[0][key]);
    assert.deepEqual(requests[1].companyNames, requests[0].companyNames);
    assert.equal(h.run("new URL(location.href).searchParams.get('session')"), 'fresh-class-731');
    if (mode === 'modal') assert.equal(dialog.open, false);
  });
}

test('revoked temporary access removes decisions and reconnects when access reopens', async () => {
  const h = harness(), dialog = h.document.querySelector('#dialog');
  dialog.open = true; dialog.close = () => { dialog.open = false; };
  let denied = true;
  h.context.apiImplementation = async () => {
    if (denied) throw Object.assign(new Error('Session closed'), {status:403});
    return {state:{revision:3,hour:72},actor:{id:'student',role:'student'}};
  };
  h.run("testRoom = {}; user = {id:'student',role:'student'}; api = apiImplementation;");
  await h.run('load(false)');
  assert.equal(h.run('state'), null);
  assert.equal(h.run('actor'), null);
  assert.equal(dialog.open, false);
  assert.equal(h.run('sessionId'), 'test-session');
  assert.equal(h.run('testAccessClosed'), true);
  assert.match(h.document.querySelector('#app').innerHTML, /Test classroom access is closed/);
  assert.match(h.document.querySelector('#app').innerHTML, /test-retry/);
  denied = false;
  await h.run('load(false)');
  assert.equal(h.run('testAccessClosed'), false);
  assert.equal(h.run('state.revision'), 3);
  assert.equal(h.run('actor.id'), 'student');
  assert.equal(h.context.renderCount, 1);
});

test('temporary decision access rejection refreshes and removes stale controls', async () => {
  const h = harness();
  h.context.deniedCall = async () => { throw Object.assign(new Error('Access closed'), {status:403}); };
  h.run('testRoom = {call:deniedCall};');
  await assert.rejects(h.run("command({type:'budget',research:0,marketing:0})"), {status:403});
  assert.equal(h.run('state'), null);
  assert.equal(h.run('testAccessClosed'), true);
  assert.equal(h.run('testPending'), null);
});

test('temporary throttling keeps the original request key for an exact retry', async () => {
  const h = harness(), requests = []; let throttled = true;
  h.context.callImplementation = async (action, payload) => {
    if (action === 'command') {
      requests.push(payload.key);
      if (throttled) throw Object.assign(new Error('Try again'), {status:429});
      return {message:'Accepted'};
    }
    return {state:{revision:2,hour:72},actor:{id:'test-user',role:'instructor'}};
  };
  h.run('testRoom = {call:callImplementation};');
  await assert.rejects(h.run("command({type:'step',hours:1})"), {status:429});
  throttled = false;
  await h.run("command({type:'step',hours:1})");
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
});

test('twelve competing companies have distinct stable chart and legend colors', () => {
  const h = harness();
  h.run(`state.companies = Array.from({length:12},(_,i)=>({id:'company-'+(i+1),name:'Team '+(i+1)}));
    state.snapshots = [{hour:72,companies:state.companies.map((c,i)=>({...c,profit:i*100}))}];`);
  const all = h.run("chart('profit','EUR',{selected:true})");
  const colors = [...all.matchAll(/chart-line color-(\d+)/g)].map(m=>m[1]);
  assert.equal(new Set(colors).size, 12);
  assert.deepEqual([...all.matchAll(/legend-dot c(\d+)/g)].map(m=>m[1]), colors);
  h.run("selectedCompanies = new Set(['company-4','company-12']);");
  assert.deepEqual([...h.run("chart('profit','EUR',{selected:true})").matchAll(/chart-line color-(\d+)/g)].map(m=>m[1]), ['3','11']);
  const css = readFileSync(new URL('../styles.css',import.meta.url),'utf8');
  const dark = readFileSync(new URL('../theme.css',import.meta.url),'utf8');
  for(let i=0;i<12;i++) {
    assert.ok(css.includes(`.color-${i}{stroke:var(--chart-${i})}`));
    assert.ok(css.includes(`.chart circle.c${i}{fill:var(--chart-${i})}`));
    assert.match(dark, new RegExp(`--chart-${i}:#[a-f0-9]{6}`));
  }
});


test('help uses current recipe and accounting and keeps guidance inside the app', () => {
  const h=harness();
  h.run("actor.role='student';state.recipe={cell:32,frame:1,controller:2};state.accounting={revenueAt:'dispatch'};");
  const help=h.run('helpPage()');
  assert.match(help,/32 × Photo cell/);
  assert.match(help,/recognizes sales at dispatch/);
  assert.match(help,/Team responsibilities and planning/);
  assert.match(help,/real data collected from several suppliers/);
  assert.match(help,/data-action="nav" data-id="orders"/);
  assert.doesNotMatch(help,/independently authored|notes\/model\.md|Instructor controls and decision timing/);
  h.run("actor.role='instructor';state.accounting.revenueAt='receipt'");
  assert.match(h.run('helpPage()'),/recognizes sales at customer receipt/);
  assert.match(h.run('helpPage()'),/Instructor controls and decision timing/);
});

test('instructor timing CSV exports each accepted decision and protects student access', async () => {
  const h=harness();
  h.run("state.companies=[{id:'c1',name:'One'}];state.audit=[{role:'student',actorId:'s1',actorName:'Student',companyId:'c1',realAt:'2026-01-01T00:00:00.125Z',hour:2,command:{type:'offer'},result:'Saved'}];");
  h.context.exports=[];h.run('csv=(name,rows)=>exports.push({name,rows})');
  await h.run("action('decision-timing-csv','')");
  assert.equal(h.context.exports.length,1);
  const output=h.context.exports[0];
  assert.equal(output.rows.length,2);
  assert.equal(output.rows[1][0],'s1');
  assert.equal(output.rows[1][3],'2026-01-01T00:00:00.125Z');
  assert.equal(output.rows[1][5],'offer');
  assert.equal(output.rows[1][7],'Saved');
  h.run("actor.role='student'");
  await h.run("action('decision-timing-csv','')");
  assert.equal(h.context.exports.length,1);
});

test('market editor submits fractional hourly λ and explains shared live demand', async () => {
  const h = harness();
  h.run("state = createSession(); modal = (title, body, submit) => { marketModal = {title,body,submit}; }; command = async cmd => { marketCommand = cmd; };");
  await h.run("action('catalog-edit', 'markets:local')");
  const body = h.run('marketModal.body');
  assert.match(body, /Demand rate λ \(units \/ simulation hour\)/);
  assert.match(body, /step="any"/);
  assert.match(body, /across all teams/);
  assert.match(body, /next simulation hour/);
  assert.doesNotMatch(body, /name="volume"/);
  h.context.rateForm = new Map([['lambda', '12.5'], ['referencePrice', '28500'], ['greenWeight', '25'], ['enabled', 'on']]);
  await h.run('marketModal.submit(rateForm)');
  assert.equal(h.run('marketCommand.patch.lambda'), 12.5);
  assert.equal(h.run('marketCommand.patch.enabled'), true);
  assert.equal(h.run('Object.hasOwn(marketCommand.patch, "volume")'), false);
});

test('legacy market editor labels conversion and preserves the expected daily rate', async () => {
  const h = harness();
  h.run("state = createSession(); delete state.catalog.markets[0].lambda; state.catalog.markets[0].volume = 120; modal = (title, body, submit) => { marketModal = {title,body,submit}; };");
  await h.run("action('catalog-list', 'markets')");
  assert.match(h.run('marketModal.body'), /Legacy/);
  await h.run("action('catalog-edit', 'markets:local')");
  assert.match(h.run('marketModal.body'), /Saving this form switches it/);
  assert.match(h.run('marketModal.body'), /name="lambda"[^>]*value="20"/);
});

test('panel title drops select all four edges and stack on narrow screens', () => {
  const h = harness();
  h.run('const bounds = {left:0, top:0, width:800, height:400, bottom:400}');
  for (const [x,y,edge] of [[5,150,'left'],[780,150,'right'],[40,8,'above'],[400,350,'below']]) {
    assert.equal(h.run('panelDropEdge(bounds,' + x + ',' + y + ',800)'), edge);
  }
  assert.equal(h.run('panelDropEdge(bounds,5,150,500)'), 'above');
});

test('docking full reports persists the new order, widths and existing height', () => {
  const h = harness();
  h.run(`user={id:'student',role:'student'};openPanels.clear();
    const panes=['finance','energy'].map(paneId=>({dataset:{paneId},style:{}}));
    panes.forEach(p=>openPanels.add(p.dataset.paneId));
    root.querySelector=()=>null;
    panelLayouts.set('energy',{height:420,full:true});
    dockPanel(panes[1],panes[0],'left');
    restoreWorkspaceView();`);
  assert.equal(h.run("[...openPanels].join()"),'energy,finance');
  assert.match(h.run("paneLayoutStyle('energy')"),/50%.*height:420px/);
  assert.match(h.run("paneLayoutStyle('finance')"),/50%/);
  h.run("dockPanel(panes[1],panes[0],'below')");
  assert.equal(h.run("[...openPanels].join()"),'finance,energy');
  assert.equal(h.run("panelLayouts.get('energy').rowStart"),true);
});

test('each product uses its own opening quotes, finished footprint, help and feasible replenishment lots', () => {
  const h = harness();
  for (const [productId, kg] of [['ebike',124.08],['shoes',11.64],['earbuds',72]]) {
    const s = createSession({productId}), c = s.companies[0];
    h.run('state=' + JSON.stringify(s));
    const fields = h.run('pricingInventoryFields(state.productId)');
    assert.ok(Math.abs(c.inventory.panel.carbon / c.inventory.panel.qty - kg) < 1e-8);
    for (const {marketId,price} of c.offers) assert.ok(fields.split('name="price-' + marketId + '"')[1].split('>')[0].includes('placeholder="' + price/100 + '"'));
    for (const [key, stock] of Object.entries(c.inventory)) {
      assert.ok(fields.includes(itemName(s,key)));
      assert.ok(fields.split('name="cost-' + key + '"')[1].split('>')[0].includes('placeholder="' + stock.value/stock.qty/100 + '"'));
      if (key === 'panel') continue;
      const defaults = h.run("reorderDefaults('" + key + "')");
      assert.ok(defaults.point <= stock.capacity && defaults.qty <= stock.capacity);
      for (const supplier of s.catalog.suppliers.filter(x => x.item === key)) {
        assert.equal(defaults.qty % supplier.lot, 0);
        assert.ok(defaults.qty >= supplier.min && defaults.qty <= supplier.stock);
      }
    }
    assert.ok(h.run('helpPage()').includes('per ' + itemName(s,'panel') + '.'));
  }
});

test('all active products isolate catalogs, instructor and student views, and operational export rows', async () => {
  const { advance, publicView } = await import('../src/engine.mjs');
  const stale = /solar (?:panel|module|cell)|photovoltaic|PV cell|photo cell|junction box|recycled frame/i;
  assert.doesNotMatch(readFileSync(new URL('../notes/model.md', import.meta.url), 'utf8'), stale);
  const h = harness();
  Object.assign(h.context, await import('../src/supply-performance.mjs'));
  const worlds = Object.keys(products).map(productId => createSession({productId}));
  for (const s of worlds) {
    const others = worlds.filter(x => x !== s);
    const before = JSON.stringify(others);
    advance(s, 48);
    const student = publicView(s, {role:'student',id:'test-user',companyId:s.companies[0].id});
    h.context.current = student;
    h.context.teacher = publicView(s, {role:'instructor',id:'test-user'});
    const admin = h.run("actor.role='instructor'; state=teacher; pricingInventoryFields(state.productId)+adminPage()");
    const workspace = h.run("actor.role='student'; actor.companyId=current.companies[0].id; state=current; page='workspace'; studentWorkspace(()=>true)+helpPage()+suppliersPanel()+inventoryPanel()+productionPage()+reportsPage()");
    const reports = Object.keys(operationalReports).map(id => buildOperationalReport(student,id));
    const rendered = [admin,workspace,JSON.stringify(reports),JSON.stringify(student),JSON.stringify(h.context.teacher)].join(' ');
    assert.equal(rendered.match(stale)?.[0], undefined);
    for (const other of others) {
      const p = products[other.productId];
      for (const term of [p.name,p.unit,...p.components.map(c=>c.name)]) {
        assert.equal(rendered.includes(term),false,s.productId+' leaked '+term);
      }
    }
    assert.equal(JSON.stringify(others),before);
  }
});

test('student overview separates shipping from receipt and respects closed and hidden tools', () => {
  const h = harness();
  h.run(`actor.role='student'; state.company={ orders:[{remaining:9}], inventory:{panel:{qty:4}},
    dispatched:8, received:3, demandUnits:17, emissions:12, profit:200, notices:[] };`);
  const brief = h.run('studentBrief(()=>true)');
  assert.match(brief,/4 units available to dispatch/);
  assert.match(brief,/5 units in transit/);
  assert.doesNotMatch(h.run("studentBrief(key => key !== 'orders')"),/Review orders|Order journey|in transit/);
  const closed = h.run("state.status='completed'; studentBrief(()=>true)");
  assert.match(closed,/3 of 17 units reached customers/);
  assert.doesNotMatch(closed,/Review orders/);
});

test('dispatch starts with six earliest due and keeps full order history accessible', () => {
  const h = harness();
  h.run(`actor.role='student';state.features={offers:{allowed:true}};
    state.company={orders:Array.from({length:9},(_,i)=>({id:'job-'+i,createdAt:i,dueAt:30-i,remaining:i,originalQty:10,received:0,price:200,customer:'Demo'}))}`);
  const queue = h.run('ordersPanel(true)');
  assert.equal((queue.match(/data-action="dispatch"/g)||[]).length,6);
  assert.match(queue,/job-8[^]*job-3/);
  assert.doesNotMatch(queue,/job-2/);
  assert.match(h.run('showOrderHistory=true;ordersPanel(true)'),/job-0/);
  assert.equal(h.run('state.company.orders[0].id'),'job-0');
});

async function studentDecisions() {
  const h = harness();
  Object.assign(h.context, await import('../src/supply-performance.mjs'));
  const { publicView } = await import('../src/engine.mjs');
  const player = { role: 'student', id: 'test-user', companyId: 'company-1' };
  h.context.current = publicView(createSession({ productId: 'earbuds' }), player);
  h.context.player = player;
  h.run('actor = player; state = current; page = "workspace"');
  return h;
}

test('component and shift comparisons use the selected inputs without changing company state', async () => {
  const h = await studentDecisions();
  const before = JSON.stringify(h.context.current.company);
  const choices = h.run("purchaseItem = 'frame'; supplierChoices()");
  assert.match(choices, /Earbud battery/);
  assert.equal(choices.match(/data-action="purchase"/g)?.length, 2);
  assert.match(h.run("tariffShift = 1; energyPage('comparison')"), /€0\.48/);
  assert.match(h.run("tariffShift = 0; energyPage('comparison')"), /€0\.57/);
  assert.equal(JSON.stringify(h.context.current.company), before);
});

test('cash brief excludes blocked payments and dates outside the next day', async () => {
  const h = await studentDecisions();
  h.run('state.company.forecast = [{hour:state.hour+24,amount:12300},{hour:state.hour+25,amount:100},{hour:state.hour+1,amount:-500,blocked:true}]');
  assert.match(h.run('financePage()'), /€123 scheduled in, €0 scheduled out/);
});

test('unsaved shifts survive repaint and expire when the active schedule changes', async () => {
  const h = await studentDecisions();
  h.run('state.company.shifts = [true,false,false]; state.features.production.allowed = true; shiftDraft = {key:scheduleKey(company()),shifts:[true,true,false]}');
  assert.match(h.run('productionPage()'), /Unsaved · 16 scheduled hours/);
  assert.doesNotMatch(h.run('state.company.shifts[2] = true; productionPage()'), /Unsaved/);
  assert.equal(h.run('shiftDraft'), undefined);
});

test('all operational reports render with guidance and preserve an empty service denominator', async () => {
  const h = await studentDecisions();
  for (const id of Object.keys(operationalReports)) {
    const html = h.run("operationalReportPanel('" + id + "')");
    assert.match(html, /How to read this report/, id);
    assert.match(html, /data-action="operational-csv"/, id);
    assert.doesNotMatch(html, /NaN|Infinity/, id);
  }
  assert.match(h.run("operationalReportPanel('servicePerformance')"), /No orders due/);
});

test('trend summary follows the selected company and distinguishes percentage points from percent', async () => {
  const h = await studentDecisions();
  h.run(`state.snapshots = [24,48].map(hour => ({hour, companies:state.companies.map((c,i) =>
    ({id:c.id,name:c.name,marketShare:hour/2+i,revenue:hour*hour*100}))}));
    selectedCompanies = new Set([state.companies[1].id]); report='marketShare'`);
  const summary = h.run('trendLesson(state.snapshots, "%")');
  assert.ok(summary.includes(h.context.current.companies[1].name));
  assert.match(summary, /Up 12 percentage points/);
  assert.match(h.run("report='dailySales'; trendLesson(state.snapshots, 'EUR')"), /Up €1,152.00/);
  assert.match(h.run("trendLesson(state.snapshots.slice(1), 'EUR')"), /First close in view/);
  assert.equal(h.run('trendLesson([], "EUR")'), '');
});

test('final reflection separates shipments in transit and uses daily changes for the busiest day', async () => {
  const h = await studentDecisions();
  h.run(`state.status='completed'; Object.assign(company(),{dispatched:13,received:10,demandUnits:15,orders:[{remaining:2}]});
    state.snapshots = [8,10].map((received,i) => ({hour:(i+1)*24,companies:[{id:company().id,received}]}))`);
  const html = h.run('studentBrief(()=>true)');
  assert.match(html, /Customers received 8 units/);
  assert.match(html, />3<\/strong>In transit/);
  assert.match(html, />2<\/strong>Awaiting dispatch/);
  assert.doesNotMatch(h.run("studentBrief(key => key !== 'orders')"), /finish-track|in transit|Customers received|dispatching one shift/);
});

test('reachable orders use enabled routes and include both edges of the arrival window', async () => {
  const h = await studentDecisions();
  h.run('state.hour = 24; state.catalog.routes = [{enabled:true,hours:6},{enabled:false,hours:2}]');
  for (const [dueAt, expected] of [[26,false],[29,false],[30,true],[54,true],[55,false]]) {
    assert.equal(h.run('canArriveNow({dueAt:' + dueAt + '}, state.catalog.routes)'), expected);
  }
  assert.equal(h.run('canArriveNow({dueAt:30}, [])'), false);
});

test('route preview charges once per shipment, rejects invalid quantities and never changes stock', async () => {
  const h = await studentDecisions();
  const before = JSON.stringify(h.context.current.company);
  assert.match(h.run('routeCosts(20)'), /€86\.00/);
  assert.match(h.run('routeCosts(20)'), /28 kg CO₂e/);
  assert.match(h.run('routeCosts(0.5)'), /whole number/);
  assert.match(h.run('state.catalog.routes=[]; routeCosts(10)'), /No transport routes/);
  assert.equal(JSON.stringify(h.context.current.company), before);
});

test('tracking separates received, paid and moving shipments and follows the accounting setting', async () => {
  const h = await studentDecisions();
  h.run(`state.accounting={revenueAt:'dispatch'}; state.company.shipments = ['moving','unpaid','paid'].map((id,i)=>({
    id:'test-'+id,orderId:'demo',route:'Rail',qty:i+1,dispatchedAt:0,expectedAt:24,
    receivedAt:i ? 24 : null,paidAt:i===2 ? 48 : null
  }))`);
  for (const mode of ['moving','unpaid','paid']) {
    const html = h.run("shipmentFilter='" + mode + "'; shipmentsPanel(true)");
    assert.match(html, /Sales are recorded at dispatch/);
    assert.deepEqual([...new Set(html.match(/test-(?:moving|unpaid|paid)/g))], ['test-' + mode]);
    assert.match(html,/1 unit in transit/);
  }
  assert.match(h.run("state.accounting.revenueAt='receipt'; shipmentsPanel(true)"), /when the customer receives/);
});

test('guide respects hidden shortcuts, and archived chat has no composer', async () => {
  const h = await studentDecisions();
  const first = h.run("state.features.production.visible=false; helpPage().split('Look up a rule')[0]");
  assert.doesNotMatch(first,/Plan production/);
  assert.match(first,/20 × Earbud battery/);
  assert.doesNotMatch(h.run("state.status='archived';messagesPage()"), /id="message-form"/);
});

test('monitor counts distinct contributors and accepted decisions without counting messages or bots', () => {
  const h = harness();
  h.run(`state.companies = [{id:'a',name:'A'}, {id:'b',name:'B'}, {id:'benchmark',name:'Bot'}];
    state.audit = ['deposit','message','offer','teamStep'].map(type => ({actorId:'s',role:'student',companyId:'a',command:{type}}));
    state.audit.push({actorId:'t',role:'instructor',companyId:'b',command:{type:'offer'}})`);
  assert.equal(h.run('classActivity().length'), 2);
  assert.equal(h.run('classActivity()[0].people.size'), 1);
  assert.equal(h.run('classActivity()[0].count'), 2);
  assert.equal(h.run('classActivity()[1].count'), 0);
});

test('instructor trends use the selected range and convert cents once', () => {
  const h = harness();
  h.run(`state.companies = ['a','b','c'].map((id,i)=>({id,name:id,profit:[-150,10050,900000][i]}));
    state.snapshots = [{hour:24,companies:state.companies}]; selectedCompanies=new Set(['a','b']);report='profit'`);
  assert.match(h.run('trendLesson(state.snapshots,"EUR")'), /-€1\.50 to €100\.50/);
});

test('debrief compares only completed student results and exports the selected phase including partial rows', () => {
  const h = harness();
  h.run(`state.course = {plan:[{id:'training'},{id:'main'}],results:
    ['company-1','company-2','company-3','opponent-company-1','benchmark'].map((companyId,i) => ({
      companyId,name:companyId,phase:'main',profit:[1200,200,9000,8000,7000][i],hour:24,received:10,emissions:8,partial:i===2
    }))}; csv = (name,rows)=>globalThis.out=rows;`);
  const html = h.run('debriefPage()');
  assert.match(html,/€10\.00 separates/);
  assert.match(html,/company-3 \(partial\)/);
  assert.doesNotMatch(html,/opponent-|benchmark/);
  h.run('exportDiscussion()');
  assert.equal(h.context.out.length,4);
  assert.equal(h.context.out[1][4],12);
  assert.equal(h.context.out[3][3],'Partial');
  h.run("actor.role='student'; out=null; exportDiscussion()");
  assert.equal(h.context.out,null);
  assert.equal(h.run('debriefPage()+studentActivityTable()+instructorOverview()'),'');
});

test('independent team monitoring shows individual elapsed hours without a shared zero-hour counter', async () => {
  const h = harness();
  const {publicView} = await import('../src/engine.mjs');
  const session = createSession({days:1,companyNames:['A','B'],courseSettings:{trainingHours:24}});
  applyCommand(session,{id:'s',name:'Student',role:'student',companyId:'company-1'},{type:'teamStep',hours:8});
  h.context.current = publicView(session,{id:'t',role:'instructor'});
  h.run("state=current;page='overview'");
  assert.match(h.run('instructorOverview()'),/Training · 8 \/ 24 h/);
  assert.doesNotMatch(h.run('teachingHeader()'),/finish-team-block|0 \/ 24 hours/);
  assert.match(h.run('debriefPage()'),/Start with a prediction/);
});

test('private drafts survive rendering only in their original session and conversation', () => {
  const h = harness();
  h.run(`actor={id:'i',role:'instructor'};state.status='paused';state.features={messaging:{allowed:true}};
    state.companies=[{id:'c1',name:'One'}];state.messages=[];channel='all';
    globalThis.compose=()=>rememberMessage({id:'message-form',elements:{text:{value:'Private </textarea><img>'},recipient:{value:'teacher:c1'}}});`);
  for (const change of ["sessionId+='2'", "actor.id+='2'", "state.features.messaging.allowed=false", "state.companies=[]"]) {
    h.run("state.features.messaging.allowed=true;compose()");
    const html = h.run('messagesPage()');
    assert.match(html,/value="teacher:c1" selected/);
    assert.match(html,/Private &lt;\/textarea&gt;&lt;img&gt;/);
    assert.doesNotMatch(html,/Send announcement/);
    assert.doesNotMatch(h.run(change+';messagesPage()'),/Private/);
    assert.equal(h.run('heldMessage'),undefined);
  }
  assert.match(h.run('messagesPage()'),/Send announcement/);
});

test('sending clears only the submitted draft and keeps the recipient', async () => {
  const h = harness();
  h.form.values.push(['recipient','teacher:c1']);
  h.run("heldMessage={key:conversationKey(),draft:'Preserve this draft',recipient:'teacher:c1'};command=async()=>true");
  await h.handlers.submit({target:h.form,preventDefault(){}});
  assert.equal(h.run('heldMessage.draft'),'');
  assert.equal(h.run('heldMessage.recipient'),'teacher:c1');
  h.run("command=async()=>{heldMessage={...heldMessage,draft:'Next message'}}");
  await h.handlers.submit({target:h.form,preventDefault(){}});
  assert.equal(h.run('heldMessage.draft'),'Next message');
});

test('interrupted profile fetch after sign-in offers a retry without another login', async () => {
  const { run } = harness('classroom.example');
  run(`
    health = {auth:'firebase'};
    firebaseClient = {user:{emailVerified:true}, token:async ()=>'test-token'};
    let attempts = 0;
    api = async path => {
      if (path === '/health') return health;
      if (path !== '/me') throw Error('Unexpected request');
      if (++attempts === 1) throw Error('Connection lost');
      return { user:{role:'student',name:'Test'}, sessions:[] };
    };
    renderLobby = () => { root.innerHTML = 'Ready'; };
  `);
  await assert.rejects(run('enterFirebase()'), /Connection lost/);
  assert.match(run('root.innerHTML'), /data-action="retry-start"/);
  await run('startWorkspace()');
  assert.equal(run('root.innerHTML'), 'Ready');
  assert.equal(run('attempts'), 2);
});
