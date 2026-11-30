import {describeError} from './errors.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {parseSSH,connectionFields} from './ssh.mjs';
import {createTranslator} from './i18n.mjs';
import {canAdvance,periodValid,splitValid} from './state.mjs';
import {boundary,systemZone,zones} from './timezone.mjs';
test('SSH grammar: options, Windows paths, aliases and IPv6',()=>{
 for(const text of ['pi@host','ssh pi@host','ssh -l pi host'])assert.deepEqual(parseSSH(text),{host:'host',user:'pi',port:'',identity_file:'',auth_mode:'existing'});
 assert.deepEqual(parseSSH('ssh -p 2222 pi@host -i "C:\\日本語\\a b"'),{host:'host',user:'pi',port:'2222',identity_file:'C:\\日本語\\a b',auth_mode:'key'});
 for(const host of ['alias','192.0.2.1','[2001:db8::1]','2001:db8::1','fe80::1%eth0'])assert.ok(parseSSH('ssh pi@'+host).host);
 assert.equal(connectionFields({ssh_host:'pi@host',ssh_port:2222}).user,'pi');
});
test('SSH grammar refuses ambiguous and executable input',()=>{
 for(const text of ['', 'ssh', 'ssh -p 0 host','ssh -p 65536 host','ssh -p 1.5 host','ssh -p 22 -p 23 host','ssh -l pi pi@host','ssh -l pi -l pi host','ssh -o ProxyCommand=bad host','ssh host ls','ssh host;echo bad','ssh host | cat','ssh host >file','ssh $(bad)','ssh `bad`','ssh "host','a@b@c','ssh -x host','ssh @host','ssh pi@-host','ssh pi@::::','ssh pi@[bad]','ssh host\nwhoami'])assert.throws(()=>parseSSH(text),text);
});
const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');const source=readFileSync(new URL('./app.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'');
async function app(invoke){const {window:w}=new JSDOM(html,{url:'http://localhost',runScripts:'outside-only',pretendToBeVisual:true});w.scrollTo=()=>{};Object.assign(w,{parseSSH,connectionFields,createTranslator,describeError,canAdvance,periodValid,splitValid,boundary,systemZone,zones});w.__TAURI__={core:{invoke:(name,args)=>name==='confirm'?w.confirm(args.message):invoke(name,args)}};w.eval(source+"\nwindow.setTestCatalog=value=>{catalog=value};window.setTestSSH=value=>{sshOK=value;refreshButtons()};window.setTestStep=value=>{step=value;show()};window.setTestCounts=(rows,records)=>{exportEstimate=rows===null?null:{rows,bytes:1,time:Date.now()};scanResult=records===null?null:{records};refreshButtons()};window.setTestBusy=value=>{busy=value;refreshButtons()};");await new Promise(r=>setImmediate(r));w.document.querySelectorAll("#workspace-nav button")[1].click();return w;}
test('command apply, edit, invalid atomicity and legacy roundtrip',async()=>{
 const w=await app(async()=>({})),el=id=>w.document.getElementById(id);
 el('ssh-command').value='ssh -p 2222 pi@host';await el('apply-ssh').onclick();assert.equal(el('ssh_user').value,'pi');assert.equal(el('ssh_host').value,'host');assert.equal(el('ssh_port').value,'2222');
 el('ssh-command').value='ssh bad extra';await el('apply-ssh').onclick();assert.equal(el('ssh_host').value,'host');assert.match(el('notice').textContent,/ODC-CONFIG-001/);
 w.eval('fill({ssh_host:"pi@legacy",ssh_port:23,auth_mode:"password"})');assert.equal(el('ssh_user').value,'pi');assert.equal(w.eval('profile().ssh_host'),'pi@legacy');
 w.eval('fill(profile())');assert.equal(w.eval('profile().ssh_host'),'pi@legacy');w.close();
});
test('history restores no secrets, no automatic connection, deletes and toggles',async()=>{
 let h={enabled:true,entries:[{ssh_host:'pi@host',auth_mode:'key',identity_file:'C:/a b',ssh_port:2222,last_success:1}]};const calls=[];
 const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='connection_history'){if(args.action==='clear')h.entries=[];if(args.action==='enabled')h.enabled=args.value;return h;}return {};});const el=id=>w.document.getElementById(id);
 el('ssh_secret').value='old secret';el('dbpass').value='old db';el('history-list').value='0';await el('history-load').onclick();assert.equal(el('ssh_secret').value,'');assert.equal(el('dbpass').value,'');assert.equal(el('identity_file').value,'C:/a b');assert.equal(el('ssh_host').value,'host');assert.ok(!calls.some(c=>c[0]==='inspect'));
 el('history-search').value='missing';el('history-search').oninput();assert.equal(el('history-list').options.length,0);
 el('history-enabled').checked=false;await el('history-enabled').onchange();assert.equal(h.enabled,false);
 w.confirm=async()=>false;await el('history-clear').onclick();assert.equal(h.entries.length,1);w.confirm=async()=>true;await el('history-clear').onclick();assert.equal(h.entries.length,0);w.close();
});
test('SSH success needs no Python; history failures remain nonfatal',async()=>{
 const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='connection_history')throw Error('unavailable');if(name==='inspect'){if(args.action==='connect')return {connected:true,history_warning:'failed'};throw Error('Python unavailable');}return {};});const el=id=>w.document.getElementById(id);
 el('ssh_host').value='example-host';await el('test-ssh').onclick();assert.equal(el('ssh-status').textContent,'SSH authentication verified');assert.equal(el('environment-status').textContent,'Python-free; database forwarding not yet checked');assert.match(el('history-warning').textContent,/SSH authentication succeeded/);assert.equal(el('test-db').disabled,false);
 assert.deepEqual(calls.filter(c=>c[0]==='inspect').map(c=>c[1].action),['connect']);w.close();
});

test('input changes invalidate both stages and history switches language',async()=>{
 const w=await app(async(name,args)=>name==='connection_history'?{enabled:true,entries:[{ssh_host:'pi@host',auth_mode:'existing',last_success:1}]}:{});const el=id=>w.document.getElementById(id);
 el('ssh_host').value='example-host';await el('test-ssh').onclick();assert.equal(el('test-db').disabled,false);el('ssh_user').value='other';el('ssh_user').dispatchEvent(new w.Event('input'));assert.equal(el('test-db').disabled,true);assert.equal(el('ssh-status').textContent,'Not checked');
 el('language').value='ja';el('language').onchange();assert.match(el('history-list').textContent,/SSH設定を使用/);el('language').value='en';el('language').onchange();assert.match(el('history-list').textContent,/Use SSH configuration/);w.close();
});

test('action failures are adjacent, accessible, safe and cleared on retry',async()=>{
 let fail=true;const w=await app(async(name)=>{if(name==='profiles'||name==='connection_history')return {};if(fail)throw Error('<img src=x onerror=bad> connection refused');return null;});const el=id=>w.document.getElementById(id);let scrolled;w.HTMLElement.prototype.scrollIntoView=function(){scrolled=this.id};
 el('ssh_host').value='example-host';el('auth').value='key';el('identity_file').value='key';w.eval('visibility()');
 for(const id of ['test-ssh','test-db','preview','pick-key','pick-output','save','estimate','pick-csv','pick-parent','split-execute']){
  if(id==='pick-key'){w.document.querySelectorAll('#connection-tabs button')[0].click();}if(id==='test-db'){w.setTestSSH(true);w.document.querySelectorAll('#connection-tabs button')[2].click();}if(['pick-csv','pick-parent','split-execute'].includes(id)){el('operation').value='local';el('operation').onchange();}if(['pick-parent','split-execute'].includes(id)){el('split-input').value='test.csv';w.setTestBusy(false);w.document.querySelectorAll('#local-tabs button')[2].click();}w.setTestStep(['preview'].includes(id)?1:['pick-output','save','estimate'].includes(id)?3:0);await el(id).onclick();const message=el(`${id}-error`);assert.ok(message,id);assert.equal(message.previousElementSibling,el(id).closest('.actions,.inline')||el(id).closest('label')||el(id));assert.equal(message.getAttribute('role'),'alert');assert.equal(w.document.activeElement,message,`focus ${id}: ${w.document.activeElement?.id}, hidden=${el("db-card").hidden}`);assert.equal(scrolled,message.id);assert.equal(message.querySelector('img'),null);assert.ok(el(id).getAttribute('aria-describedby').includes(message.id));
 }
 fail=false;await el('pick-output').onclick();assert.equal(el('pick-output-error'),null);assert.equal(el('pick-output').getAttribute('aria-describedby'),null);
 el('ssh_host').dispatchEvent(new w.Event('input',{bubbles:true}));assert.equal(el('test-ssh-error'),null);assert.equal(el('ssh_host').value,'example-host');w.close();
});

test('local errors translate; polling repeats do not steal focus; cancellation can retry',async()=>{
 let statusFails=true,cancelFails=true;const w=await app(async(name)=>{if(name==='status'){if(statusFails)throw Error('status unavailable');return {running:true,received_bytes:0};}if(name==='cancel'&&cancelFails)throw Error('cancel unavailable');return {};});const el=id=>w.document.getElementById(id);let scrolls=0;w.HTMLElement.prototype.scrollIntoView=()=>scrolls++;
 el('ssh-command').value='ssh bad extra';await el('apply-ssh').onclick();assert.match(el('apply-ssh-error').textContent,/Check the SSH input/);el('language').value='ja';el('language').onchange();assert.match(el('apply-ssh-error').textContent,/SSH/);
 el('output').value='test.csv';w.setTestStep(4);await el('execute').onclick();await w.eval('poll()');const first=scrolls,originalTextNode=el('run-status-error').firstChild;el('cancel').focus();await w.eval('poll()');assert.equal(el('run-status-error').firstChild,originalTextNode);assert.equal(scrolls,first);assert.equal(w.document.activeElement,el('cancel'));
 statusFails=false;await w.eval('poll()');assert.equal(el('run-status-error'),null);
 await el('cancel').onclick();assert.ok(el('cancel-error'));assert.equal(el('cancel').disabled,false);cancelFails=false;await el('cancel').onclick();assert.equal(el('cancel-error'),null);assert.equal(el('cancel').disabled,true);w.close();
});

test('export and local split share the run lifecycle without clearing selected paths', async () => {
 for (const language of ['en', 'ja']) {
  const ja = language === 'ja';
  const calls = [];
  let status = {running: true, received_bytes: 20_000_000};
  const w = await app(async (name, args) => {
   calls.push([name, args]);
   if (name === 'destination') return {exists: false};
   if (name === 'status') return status;
   return {};
  });
  try {
   const el = id => w.document.getElementById(id);
   el('language').value = language;
   el('language').onchange();
   el('output').value = 'C:/out.csv';
   w.setTestStep(4);
   assert.equal(el('run-hint').hidden, true);
   await el('execute').onclick();
   assert.equal(el('run-intro').textContent, ja ? '接続、受信・保存、検証、完了の順に処理します。' : 'Connect, receive and save, validate, then complete.');
   assert.equal(el('run-hint').hidden, false);
   assert.equal(el('run-status').textContent, ja ? '接続・件数確認中' : 'Connecting & checking row count');
   assert.equal(el('open-output').hidden, true);
   assert.equal(el('output').disabled, true);
   assert.equal(el('cancel').disabled, false);
   await w.eval('poll()');
   assert.equal(el('run-status').textContent, ja ? '受信・保存・検証中' : 'Receiving, saving & validating');
   assert.equal(el('received').textContent, '20.00 MB');
   await el('cancel').onclick();
   await w.eval('poll()');
   assert.equal(el('run-status').textContent, ja ? '中止処理中' : 'Cancelling');
   assert.equal(el('cancel').disabled, true);
   status = {running: false, received_bytes: 20_000_000, completion: {status: 'failed', error: 'ODC-CANCEL-001: Cancelled'}};
   await w.eval('poll()');
   assert.equal(el('run-status').textContent, ja ? '未完了' : 'Incomplete');
   assert.equal(el('run-hint').hidden, true);
   assert.ok(el('run-status-error'));
   assert.equal(el('output').disabled, false);
   assert.equal(el('output').value, 'C:/out.csv');

   el('operation').value = 'local';
   el('operation').onchange();
   el('split-input').value = 'source.csv';
   el('split-parent').value = 'C:/folder';
   await el('split-execute').onclick();
   assert.equal(el('run-intro').textContent, ja ? 'CSVを読み込み、指定した行数で分割して保存します。' : 'Read the CSV, split by the selected row limit, and save the results.');
   assert.equal(el('run-hint').hidden, false);
   assert.equal(el('run-status').textContent, ja ? '受信・保存・検証中' : 'Receiving, saving & validating');
   assert.equal(el('run-status-error'), null);
   assert.equal(el('cancel').disabled, false);
   assert.equal(el('open-output').hidden, true);
   assert.equal(el('split-input').disabled, true);
   status = {running: false, received_bytes: 12, completion: {status: 'complete', result: {rows: 1, bytes: 12, files: 1, total_seconds: 1, output: 'C:/folder/split'}}};
   await w.eval('poll()');
   assert.equal(el('run-status').textContent, ja ? '完了' : 'Complete');
   assert.equal(el('run-hint').hidden, true);
   assert.match(el('result').textContent, /C:\/folder\/split/);
   assert.equal(el('cancel').disabled, true);
   assert.equal(el('open-output').hidden, false);
   assert.equal(el('split-input').value, 'source.csv');
   assert.equal(el('split-parent').value, 'C:/folder');
   assert.deepEqual(calls.filter(([name]) => ['begin_export', 'cancel', 'begin_split'].includes(name)).map(([name]) => name), ['begin_export', 'cancel', 'begin_split']);
  } finally {
   w.close();
  }
 }
});

test('successful CSV scans clear their old banner and preserve a different action error', async () => {
 let finishScan;
 let delay = false;
 const w = await app(async (name, args) => {
  if (name === 'csv_metadata') {
   if (args.input === 'missing.csv') throw Error('file not found');
   return {name: args.input, bytes: 127};
  }
  if (name === 'scan_csv') {
   if (delay) return new Promise(resolve => { finishScan = resolve; });
   return {records: 6, bytes: 127};
  }
  if (name === 'choose') throw Error('ODC-SAVE-001: destination unavailable');
  return {};
 });
 try {
  const el = id => w.document.getElementById(id);
  el('operation').value = 'local';
  el('operation').onchange();
  el('split-input').value = 'missing.csv';
  await el('scan-refresh').onclick();
  assert.ok(el('scan-refresh-error'));
  assert.equal(el('notice').classList.contains('error'), true);

  el('split-input').value = 'valid.csv';
  await el('scan-refresh').onclick();
  assert.equal(el('scan-refresh-error'), null);
  assert.equal(el('notice').classList.contains('error'), false);
  assert.equal(el('notice').textContent, '');
  assert.match(el('csv-scan-status').textContent, /Count complete/);

  delay = true;
  const scan = el('scan-refresh').onclick();
  await new Promise(resolve => setImmediate(resolve));
  await el('pick-parent').onclick();
  const error = el('notice').textContent;
  assert.match(error, /ODC-SAVE-001/);
  finishScan({records: 6, bytes: 127});
  await scan;
  assert.equal(el('notice').textContent, error);
  assert.equal(el('notice').classList.contains('error'), true);
 } finally {
  w.close();
 }
});

test('coded details stay collapsed and redacted; offline help preserves the input',async()=>{
 const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='inspect')throw 'ODC-DB-002: private-test-secret <img src=x>';if(name==='open_error_help')throw 'offline';return {};});const el=id=>w.document.getElementById(id);
 el('ssh_host').value='example-host';el('dbpass').value='private-test-secret';await el('test-db').onclick();const message=el('test-db-error');assert.match(message.querySelector('strong').textContent,/ODC-DB-002/);assert.equal(message.querySelector('details').open,false);assert.ok(!message.textContent.includes('private-test-secret'));assert.equal(message.querySelector('img'),null);
 await message.querySelector('button').onclick();assert.deepEqual(calls.find(c=>c[0]==='open_error_help')[1].code,'ODC-DB-002');assert.match(message.querySelector('button').textContent,/bundled advice/);assert.equal(el('ssh_host').value,'example-host');assert.equal(el('dbpass').value,'private-test-secret');
 el('language').value='ja';el('language').onchange();assert.match(message.querySelector('strong').textContent,/認証に失敗/);assert.match(message.querySelector('strong').textContent,/ODC-DB-002/);w.close();
});


test('CSV info shows size before counting, updates header limits, rejects stale results and cancels',async()=>{
 const pending=[];const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='csv_metadata')return {name:args.input,bytes:169729582};if(name==='scan_csv')return new Promise((resolve,reject)=>pending.push({resolve,reject}));return {};});const el=id=>w.document.getElementById(id);
 el('operation').value='local';el('operation').onchange();el('split-input').value='first.csv';const first=el('scan-refresh').onclick();await new Promise(r=>setImmediate(r));
 assert.match(el('csv-info-values').textContent,/169.73 MB/);assert.match(el('csv-scan-status').textContent,/Counting/);assert.equal(el('split-limit').disabled,false);
 el('split-input').value='second.csv';const second=el('scan-refresh').onclick();await new Promise(r=>setImmediate(r));pending[0].resolve({records:900000,bytes:9});await first;assert.doesNotMatch(el('csv-info-values').textContent,/900,000/);
 pending[1].resolve({records:647463,bytes:169729582});await second;assert.match(el('csv-info-values').textContent,/647,462/);assert.match(el('csv-info-values').textContent,/Files after splitting7/);assert.match(el('csv-info-values').textContent,/99,999/);
 el('split-limit').value='647462';el('split-limit').dispatchEvent(new w.Event('input'));assert.match(el('csv-info-values').textContent,/Files after splitting2/);el('split-count').checked=false;el('split-count').dispatchEvent(new w.Event('input'));assert.match(el('csv-info-values').textContent,/Files after splitting1/);assert.equal(pending.length,2);
 el('language').value='ja';el('language').onchange();assert.match(el('csv-info-values').textContent,/データ件数/);assert.match(el('csv-info-values').textContent,/647,462/);
 const third=el('scan-refresh').onclick();await new Promise(r=>setImmediate(r));el('scan-cancel').onclick();pending[2].resolve({records:999,bytes:1});await third;assert.match(el('csv-scan-status').textContent,/中止/);assert.equal(el('csv-info-values').querySelectorAll('dd')[2].textContent,'—');assert.ok(calls.some(([name])=>name==='cancel_csv_scan'));
 const fourth=el('scan-refresh').onclick();await new Promise(r=>setImmediate(r));pending[3].reject(Error('invalid encoding'));await fourth;assert.ok(el('scan-refresh-error'));assert.match(el('csv-scan-status').textContent,/集計できません/);
 const fifth=el('scan-refresh').onclick();await new Promise(r=>setImmediate(r));el('split-input').value='';el('split-input').dispatchEvent(new w.Event('input'));assert.equal(el('scan-cancel').hidden,true);pending[4].resolve({records:3,bytes:1});await fifth;w.close();
});


test('PostgreSQL split estimates update without queries and invalidate on source changes',async()=>{
 let rows=647462,fail=false,pending=null,delay=false;const calls=[];
 const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='inspect'&&args.action==='estimate'){if(fail)throw Error('DB unavailable');if(delay)return new Promise(resolve=>pending=resolve);return {rows,estimated_bytes:169729582};}if(name==='destination')return {free_bytes:10};if(name==='inspect'&&args.action==='list')throw Error('list unavailable');return {};});const el=id=>w.document.getElementById(id),values=()=>[...el('export-info-values').querySelectorAll('dd')].map(e=>e.textContent);
 el('ssh_host').value='example-host';el('export-split').checked=true;el('export-split').onchange();w.setTestStep(3);assert.equal(values()[0],'—');el('output').value='C:/out';await el('estimate').onclick();assert.deepEqual(values().slice(0,4),['647,462','169.73 MB','7','99,999 + 1 header record']);assert.match(el('estimate-result').textContent,/not be enough/);
 el('export-limit').value='647462';el('export-limit').dispatchEvent(new w.Event('input'));assert.equal(values()[2],'2');el('export-count').checked=false;el('export-count').dispatchEvent(new w.Event('input'));assert.equal(values()[2],'1');assert.equal(calls.filter(([n,a])=>n==='inspect'&&a.action==='estimate').length,1);
 el('output').value='C:/other';el('output').oninput();assert.equal(values()[0],'647,462');assert.doesNotMatch(el('estimate-result').textContent,/not be enough/);
 el('language').value='ja';el('language').onchange();assert.match(el('export-info-values').textContent,/対象データ件数/);assert.match(values()[3],/ヘッダー1行/);
 el('export-limit').value='0';el('export-limit').dispatchEvent(new w.Event('input'));assert.equal(values()[2],'—');el('export-limit').value='1';el('export-limit').dispatchEvent(new w.Event('input'));assert.equal(values()[2],'647,462');el('export-count').checked=true;el('export-count').dispatchEvent(new w.Event('input'));assert.equal(values()[2],'—');
 el('export-limit').value='100000';rows=0;await el('estimate').onclick();assert.equal(values()[0],'0');assert.equal(values()[2],'0');
 rows=10;await el('estimate').onclick();el('period').dispatchEvent(new w.Event('input'));assert.equal(values()[0],'—');await el('estimate').onclick();el('no-columns').onclick();assert.equal(values()[0],'—');
 await el('estimate').onclick();fail=true;await el('estimate').onclick();assert.equal(values()[0],'—');assert.ok(el('estimate-error'));fail=false;
 delay=true;const request=el('estimate').onclick();await new Promise(r=>setImmediate(r));el('start').dispatchEvent(new w.Event('input'));pending({rows:200,estimated_bytes:100});await request;assert.equal(values()[0],'—');delay=false;
 await el('estimate').onclick();await el('database_name').onchange();assert.equal(values()[0],'—');
 await el('estimate').onclick();el('ssh_host').dispatchEvent(new w.Event('input'));assert.equal(values()[0],'—');w.close();
});

test('row controls use source count, preserve arbitrary integers and stay near estimates',async()=>{
 const w=await app(async name=>name==='profiles'?{}:name==='history'?[]:{}),el=id=>w.document.getElementById(id);
 for(const [rows,expected] of [[null,1],[0,1],[99,1],[100,10],[999,10],[1000,100],[9999,100],[10000,1000],[99999,1000],[100000,10000],[647462,10000],[1000000,100000]])assert.equal(w.eval(`rowIncrement(${rows})`),expected);
 assert.ok(el('estimate').compareDocumentPosition(el('export-limit'))&w.Node.DOCUMENT_POSITION_FOLLOWING);
 assert.ok(el('export-info-values').compareDocumentPosition(el('export-limit'))&w.Node.DOCUMENT_POSITION_FOLLOWING);
 w.setTestCounts(647462,647463);
 for(const prefix of ['export','split']){
  const input=el(prefix+'-limit');input.value='100000';el(prefix+'-increase').click();assert.equal(input.value,'110000');el(prefix+'-decrease').click();assert.equal(input.value,'100000');
  input.value='123456';input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}));assert.equal(input.value,'133456');assert.equal(input.validity.stepMismatch,false);
  input.value='2';el(prefix+'-decrease').click();assert.equal(input.value,'2');
  assert.match(el(prefix+'-increment').textContent,/10,000/);
 }
 el('export-count').checked=false;el('export-count').dispatchEvent(new w.Event('input'));el('export-decrease').click();assert.equal(el('export-limit').value,'1');
 el('language').value='ja';el('language').onchange();assert.match(el('export-increment').textContent,/10,000行ずつ/);
 w.setTestBusy(true);el('export-increase').click();assert.equal(el('export-limit').value,'1');
 w.setTestBusy(false);w.setTestCounts(null,null);el('export-increase').click();assert.equal(el('export-limit').value,'2');assert.match(el('split-increment').textContent,/1行ずつ/);
 w.close();
});

test('split toggle preserves separate destinations and derives only a first-time target',async()=>{
 let choice=null;const requests=[];
 const w=await app(async(name,args)=>{requests.push([name,args]);return name==='choose'?choice:{};}),el=id=>w.document.getElementById(id);
 const toggle=value=>{el('export-split').checked=value;el('export-split').onchange()};
 el('output').value='C:\\CSV\\日本語.csv';toggle(true);assert.equal(el('output').value,'C:\\CSV');toggle(false);assert.equal(el('output').value,'C:\\CSV\\日本語.csv');
 toggle(true);el('output').value='D:\\分割先';toggle(false);assert.equal(el('output').value,'C:\\CSV\\日本語.csv');toggle(true);assert.equal(el('output').value,'D:\\分割先');
 await el('pick-output').onclick();assert.equal(el('output').value,'D:\\分割先');choice='E:/chosen';await el('pick-output').onclick();toggle(false);toggle(true);assert.equal(el('output').value,'E:/chosen');
 el('language').value='ja';el('language').onchange();assert.equal(el('output').value,'E:/chosen');
 w.eval('fill({output_path:"Z:/new",split_options:{limit:100}})');toggle(false);assert.equal(el('output').value,'Z:/new/sensors.csv');toggle(true);assert.equal(el('output').value,'Z:/new');
 for(const [file,folder]of [['C:/a.csv','C:/'],['C:\\a.csv','C:\\'],['\\\\server\\share\\a.csv','\\\\server\\share'],['a.csv','.'],['/a.csv','/']]){
  w.eval(`fill(${JSON.stringify({output_path:file})})`);toggle(true);assert.equal(el('output').value,folder);toggle(false);assert.equal(el('output').value,file);
 }
 w.eval('fill({})');toggle(true);assert.equal(el('output').value,'');assert.equal(requests.filter(([name])=>name==='begin_export').length,0);w.close();
});

test('MySQL connection fields, datetime column and profile round trip',async()=>{
 let seen;const w=await app(async(name,args)=>{if(name==='inspect'){seen=args.profile;if(args.action==='databases')return {names:['example'],current:'example'};if(args.action==='list')return [['example','measurements','measured_at','datetime']];return {connected:true};}return {};});
 const $=id=>w.document.getElementById(id);$('db-type').value='mysql';$('db-type').dispatchEvent(new w.Event('change'));assert.equal($('dbport').value,'3306');assert.equal($('db-mode').value,'direct');assert.equal($('db-mode').disabled,true);
 $('ssh_host').value='example-host';$('dbuser').value='reader';$('mysql-ca').value='C:/certs/ca.pem';await $('test-db').onclick();assert.equal(seen.db_type,'mysql');assert.equal(seen._database.tls_ca,'C:/certs/ca.pem');assert.equal($('time_column').value,'measured_at');
 w.eval("fill({db_type:'mysql',ssh_host:'host',_database:{host:'localhost',port:3306,user:'r',tls_ca:'saved.pem'}})");assert.equal($('mysql-ca').value,'saved.pem');assert.equal($('db-type').value,'mysql');
 w.eval("fill({ssh_host:'old',_database:{host:'localhost',port:5432,user:'p'}})");assert.equal($('db-type').value,'postgres');assert.equal($('db-mode').disabled,false);w.close();
});

test('MySQL mode remains locked after success, failure, cancellation and navigation',async()=>{
 let failure='';const w=await app(async(name,args)=>{if(name==='status')return {running:false,received_bytes:0,completion:{status:'failed',error:'ODC-CANCEL-001: Cancelled'}};if(name==='inspect'){if(failure)throw Error(failure);if(args.action==='databases')return {names:['example'],current:'example'};if(args.action==='list')return [['example','measurements','measured_at','datetime']];}return {};});
 const el=id=>w.document.getElementById(id);
 el('db-type').value='mysql';el('db-type').dispatchEvent(new w.Event('change'));
 el('ssh_host').value='example-host';
 const locked=()=>{assert.equal(el('db-mode').disabled,true);assert.equal(el('db-mode').value,'direct');};
 for(const error of ['', 'ODC-DB-002: Authentication failed', 'ODC-CANCEL-001: Cancelled']){failure=error;await el('test-ssh').onclick();locked();await el('test-db').onclick();locked();if(!error){assert.equal(el('test-ssh-error'),null);assert.equal(el('test-db-error'),null);}}
 w.eval('running=true;refreshButtons()');await el('cancel').onclick();locked();await w.eval('poll()');locked();
 w.setTestBusy(true);w.eval('visibility()');locked();w.setTestBusy(false);locked();
 for(const step of [1,2,3,4,0]){w.setTestStep(step);locked();}
 el('db-type').value='postgres';el('db-type').dispatchEvent(new w.Event('change'));assert.equal(el('db-mode').disabled,false);
 w.setTestBusy(true);w.eval('visibility()');assert.equal(el('db-mode').disabled,true);w.setTestBusy(false);assert.equal(el('db-mode').disabled,false);w.close();
});


test('GUI connects SSH before discovery, scopes users, authenticates before remembering',async()=>{
 const calls=[];let authFails=false;
 const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='database_accounts'){if(args.action==='list')return ['reader'];if(args.action==='load')return {password:'stored-secret',saved_password:true};return {}}if(name==='inspect'){if(args.action==='connect')return {connected:true};if(args.action==='servers')return {candidates:[{host:'127.0.0.1',port:53306,db_type:'mysql'}]};if(args.action==='databases'){if(authFails)throw Error('Access denied');return {names:['sensors'],current:'sensors'}}if(args.action==='list')return [['sensors','readings','id','integer']];}return {}});
 const el=id=>w.document.getElementById(id);assert.equal(el('db-card').hidden,true);assert.equal(el('discover-servers').disabled,true);
 el('ssh_host').value='test-host';await el('test-ssh').onclick();assert.equal(el('db-card').hidden,true);assert.equal(el('server-card').hidden,false);assert.equal(calls.some(([n,a])=>n==='inspect'&&a.action==='databases'),false);
 await el('discover-servers').onclick();el('server-list').value='0';await el('server-list').onchange();assert.equal(el('dbport').value,'53306');assert.equal(el('db-type').value,'mysql');assert.equal(el('test-db').disabled,false);assert.equal(el('dbpass').value,'');assert.equal(el('db-account').options[1].textContent,'reader');
 el('db-account').value='reader';await el('db-account').onchange();assert.equal(el('dbpass').value,'stored-secret');
 authFails=true;await el('test-db').onclick();assert.equal(calls.some(([n,a])=>n==='database_accounts'&&a.action==='save'),false);
 authFails=false;await el('test-db').onclick();const saved=calls.find(([n,a])=>n==='database_accounts'&&a.action==='save')[1];assert.equal(saved.savePassword,true);assert.equal(saved.profile._database.port,53306);assert.equal(el('database_name').value,'sensors');
 el('dbport').value='3306';el('dbport').dispatchEvent(new w.Event('input'));await new Promise(r=>setImmediate(r));assert.equal(el('dbpass').value,'');assert.equal(el('dbuser').value,'');assert.equal(el('remember-db-password').checked,false);assert.equal(el('test-db').disabled,false);assert.equal(el('next').disabled,true);
 el('dbpass').value='old';el('ssh_host').dispatchEvent(new w.Event('input'));assert.equal(el('dbpass').value,'');assert.equal(el('db-card').hidden,true);w.close();
});

test('registered user response cannot restore credentials after endpoint changes; new user has no password',async()=>{
 let resolve;const w=await app(async(name,args)=>{if(name==='database_accounts'){if(args.action==='list')return ['reader'];if(args.action==='load')return new Promise(r=>resolve=r)}return {}});const el=id=>w.document.getElementById(id);
 el('ssh_host').value='test-host';await el('test-ssh').onclick();el('db-account').value='reader';const pending=el('db-account').onchange();await new Promise(r=>setImmediate(r));el('dbport').value='5555';el('dbport').dispatchEvent(new w.Event('input'));resolve({password:'wrong-server-secret',saved_password:true});await pending;assert.equal(el('dbpass').value,'');assert.equal(el('remember-db-password').checked,false);
 el('db-account').value='';await el('db-account').onchange();assert.equal(el('dbuser').value,'');assert.equal(el('dbpass').value,'');w.close();
});


test('unknown or unavailable discovery preserves manual fallback and username opt-out',async()=>{
 const calls=[];let candidates=[{db_type:'unknown',host:'127.0.0.1',port:55432}];
 const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='database_accounts')return [];if(name==='inspect'){if(args.action==='connect')return {connected:true};if(args.action==='servers')return {available:false,candidates};if(args.action==='databases')return {names:['postgres'],current:'postgres'};if(args.action==='list')return [];}return {}});const el=id=>w.document.getElementById(id);
 el('ssh_host').value='test-host';await el('test-ssh').onclick();await el('discover-servers').onclick();el('server-list').value='0';await el('server-list').onchange();assert.equal(el('db-type').value,'');assert.equal(el('test-db').disabled,true);assert.equal(el('dbport').value,'55432');
 el('db-type').value='postgres';el('db-type').onchange();assert.equal(el('test-db').disabled,false);assert.equal(el('dbport').value,'55432');el('dbuser').value='reader';el('remember-db-user').checked=false;await el('test-db').onclick();assert.equal(calls.some(([n,a])=>n==='database_accounts'&&a.action==='save'),false);
 candidates=[];await el('discover-servers').onclick();assert.equal(el('server-list').options.length,1);assert.equal(el('dbport').value,'55432');assert.equal(el('test-db').disabled,false);w.close();
});

test('workspace routes preserve inputs, search never connects, and busy blocks navigation',async()=>{
 const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='connection_history')return {enabled:true,entries:Array.from({length:5},(_,i)=>({ssh_host:`host-${i}`,auth_mode:'existing',last_success:i+1}))};return {}});
 const el=id=>w.document.getElementById(id),nav=w.document.querySelectorAll('#workspace-nav button');
 el('ssh_host').value='unsaved-host';el('output').value='C:/retain.csv';nav[0].click();assert.equal(el('workspace-home').hidden,false);assert.equal(w.document.querySelectorAll('.recent-list')[0].querySelectorAll('button').length,3);
 el('workspace-search').value='host-0';el('workspace-search').dispatchEvent(new w.Event('input'));assert.match(w.document.querySelectorAll('.recent-list')[0].textContent,/host-0/);assert.equal(calls.some(([n])=>n==='inspect'),false);
 nav[1].click();assert.equal(el('ssh_host').value,'unsaved-host');assert.equal(el('output').value,'C:/retain.csv');w.setTestBusy(true);nav[0].click();assert.equal(el('workspace-home').hidden,true);w.setTestBusy(false);
 nav[0].click();w.confirm=async()=>true;await w.document.querySelector('.home-search button').onclick();assert.equal(el('ssh_host').value,'');assert.equal(el('dbpass').value,'');assert.equal(el('output').value,'');assert.equal(calls.some(([n])=>n==='inspect'),false);w.close();
});

test('local stages retain input and destination and translate their navigation',async()=>{
 const w=await app(async()=>({})),el=id=>w.document.getElementById(id);w.document.querySelectorAll('#workspace-nav button')[2].click();
 const tabs=w.document.querySelectorAll('#local-tabs button');assert.equal(tabs[1].disabled,true);el('split-input').value='C:/sample.csv';w.setTestBusy(false);tabs[1].click();assert.equal(el('split-limit').closest('div').hidden,false);
 tabs[2].click();el('split-parent').value='C:/output';tabs[0].click();assert.equal(el('split-input').value,'C:/sample.csv');tabs[2].click();assert.equal(el('split-parent').value,'C:/output');
 el('language').value='ja';el('language').onchange();assert.match(tabs[2].textContent,/保存先/);w.close();
});

test('new connection recall is opt-in and stores passwords only through the credential-backed profile API',async()=>{
 let fail=true;const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='profiles')return {};if(name==='inspect'){if(args.action==='databases'){if(fail)throw Error('denied');return {names:['sensors'],current:'sensors'}}if(args.action==='list')return [['public','readings','id','integer']];}return {}}),el=id=>w.document.getElementById(id);
 el('ssh_host').value='host';el('dbpass').value='private-password';w.setTestSSH(true);await el('test-db').onclick();assert.equal(calls.some(([n])=>n==='save_profile'),false);fail=false;await el('test-db').onclick();assert.equal(calls.some(([n])=>n==='save_profile'),false);
 el('save-secrets').checked=true;await el('save-secrets').onchange();const saved=calls.find(([n])=>n==='save_profile');assert.ok(saved);assert.equal(saved[1].saveSecrets,true);assert.equal(saved[1].profile.table,'readings');assert.equal(w.localStorage.getItem('odc.database-history.v1'),null);w.close();
});

test('remembered identity separates authentication and database accounts without hashing passwords',async()=>{
 const w=await app(async()=>({}));
 const base={ssh_host:'same-host',ssh_port:22,auth_mode:'existing',db_type:'postgres',database_name:'sensors',schema:'public',table:'readings',_database:{host:'127.0.0.1',port:5432,user:'reader',password:'first-secret'}};
 w.fixture=base;const first=w.eval('rememberedName(window.fixture)');base._database.password='changed-secret';assert.equal(w.eval('rememberedName(window.fixture)'),first);
 base._database.user='other-reader';assert.notEqual(w.eval('rememberedName(window.fixture)'),first);base._database.user='reader';base.auth_mode='key';base.identity_file='C:/keys/other';assert.notEqual(w.eval('rememberedName(window.fixture)'),first);w.close();
});

test('history opt-out and unavailable storage do not prevent authenticated table selection',async()=>{
 let enabled=false;const w=await app(async(name,args)=>{if(name==='connection_history')return {enabled,entries:[]};if(name==='inspect'){if(args.action==='databases')return {names:['sensors'],current:'sensors'};if(args.action==='list')return [['public','readings','id','integer']];}return {}}),el=id=>w.document.getElementById(id);
 el('ssh_host').value='host';w.setTestSSH(true);await el('test-db').onclick();assert.equal(w.localStorage.getItem('odc.database-history.v1'),null);assert.equal(el('table').value,'readings');
 el('history-enabled').checked=true;w.Storage.prototype.setItem=()=>{throw Error('storage unavailable')};await el('test-db').onclick();assert.equal(el('table').value,'readings');assert.equal(w.localStorage.getItem('odc.database-history.v1'),null);w.close();
});

test('saved local wall time and zone restore without double conversion',async()=>{
 const w=await app(async()=>({})),el=id=>w.document.getElementById(id);
 w.setTestCatalog([['public','readings','measured_at','timestamp with time zone']]);
 el('schema').innerHTML='<option>public</option>';el('table').innerHTML='<option>readings</option>';el('time_column').innerHTML='<option>measured_at</option>';
 el('period').value='range';el('input-timezone').value='Asia/Tokyo';el('start').value='2026-01-01T09:00';el('end').value='2026-01-01T10:00';
 const first=w.eval('profile()');assert.equal(first.start,'2026-01-01T00:00:00.000Z');assert.equal(first.range_start_local,'2026-01-01T09:00');
 w.testProfile=first;w.eval('fill(window.testProfile)');
 w.setTestCatalog([['public','readings','measured_at','timestamp with time zone']]);el('schema').innerHTML='<option>public</option>';el('table').innerHTML='<option>readings</option>';el('time_column').innerHTML='<option>measured_at</option>';
 assert.equal(el('start').value,'2026-01-01T09:00');assert.equal(w.eval('profile().start'),first.start);w.close();
});

test('search type tabs and history tabs separate destinations without connecting',async()=>{
 const calls=[];const w=await app(async(n,a)=>{calls.push([n,a]);return {}}),el=id=>w.document.getElementById(id);w.document.querySelectorAll('#workspace-nav button')[0].click();
 const filters=el('workspace-home').querySelectorAll('.actions button');filters[2].click();const cols=el('workspace-home').querySelectorAll('.recent-grid>div');assert.equal(cols[0].hidden,true);assert.equal(cols[1].hidden,false);filters[0].click();assert.equal(cols[0].hidden,false);
 el('workspace-home').querySelectorAll('[data-workspace-all]')[1].click();assert.equal(el('database-history-list').hidden,false);assert.equal(el('history-list').closest('details').hidden,true);assert.equal(calls.some(([n])=>n==='inspect'),false);w.close();
});

test('home deduplicates recent hosts and host-scoped databases, and restore waits for verification',async()=>{
 const entries={
  'remembered-a':{ssh_host:'host-a',database_name:'sensor',schema:'public',table:'first',db_type:'postgres',auth_mode:'existing',remembered_at:4},
  'remembered-b':{ssh_host:'host-a',database_name:'sensor',schema:'public',table:'second',db_type:'postgres',auth_mode:'existing',remembered_at:3},
  'remembered-c':{ssh_host:'host-b',database_name:'sensor',schema:'public',table:'first',db_type:'postgres',auth_mode:'existing',remembered_at:2}
 };
 const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='profiles')return entries;if(name==='connection_history')return {enabled:true,entries:[{ssh_host:'host-a',auth_mode:'existing',last_success:1}]};if(name==='load_profile')return entries[args.name];return {}}),el=id=>w.document.getElementById(id);
 await new Promise(r=>setImmediate(r));w.document.querySelector('#workspace-nav button').click();
 const lists=el('workspace-home').querySelectorAll('.recent-list');assert.equal(lists[0].querySelectorAll('button').length,2);assert.equal(lists[1].querySelectorAll('button').length,2);
 lists[1].querySelector('button').click();assert.equal(el('restore-picker').hidden,false);assert.equal(el('restore-picker').querySelectorAll('option').length,2);
 el('restore-picker').querySelector('button').click();await new Promise(r=>setImmediate(r));assert.equal(calls.some(([n])=>n==='inspect'),false);assert.equal(el('table').value,'');
 const nav=el('workspace-nav').querySelector('button');assert.ok(nav.querySelector('svg'));el('workspace-collapse').click();assert.equal(w.document.body.classList.contains('workspace-collapsed'),true);assert.ok(nav.getAttribute('aria-label'));w.close();
});

test('remembered table advances only after SSH, DB and table checks succeed',async()=>{
 const saved={'remembered-one':{ssh_host:'host-a',database_name:'sensor',schema:'public',table:'readings',db_type:'postgres',auth_mode:'existing',remembered_at:4}};
 let hasTable=true;const calls=[];const w=await app(async(name,args)=>{calls.push([name,args]);if(name==='profiles')return saved;if(name==='load_profile')return saved[args.name];if(name==='connection_history')return {enabled:true,entries:[]};if(name==='inspect'){if(args.action==='connect')return {connected:true};if(args.action==='servers')return {candidates:[]};if(args.action==='databases')return {names:['sensor'],current:'sensor'};if(args.action==='list')return hasTable?[['public','readings','id','integer']]:[];}return {}}),el=id=>w.document.getElementById(id);
 await new Promise(r=>setImmediate(r));w.document.querySelector('#workspace-nav button').click();el('workspace-home').querySelectorAll('.recent-list')[1].querySelector('button').click();await el('restore-picker').querySelector('button').onclick();
 assert.equal(calls.some(([name])=>name==='inspect'),false);
 await el('test-ssh').onclick();
 assert.equal(el('db-status').textContent,'Not checked');
 await el('test-db').onclick();
 assert.equal(el('table').value,'readings');
 assert.equal(w.document.querySelector('[data-step="2"]').hidden,false);
 assert.equal(calls.some(([name])=>name==='start_export'),false);
 w.close();
 hasTable=false;const w2=await app(async(name,args)=>{if(name==='profiles')return saved;if(name==='load_profile')return saved[args.name];if(name==='connection_history')return {enabled:true,entries:[]};if(name==='inspect'){if(args.action==='connect')return {connected:true};if(args.action==='servers')return {candidates:[]};if(args.action==='databases')return {names:['sensor'],current:'sensor'};if(args.action==='list')return [];}return {}}),e=id=>w2.document.getElementById(id);
 await new Promise(r=>setImmediate(r));w2.document.querySelector('#workspace-nav button').click();e('workspace-home').querySelectorAll('.recent-list')[1].querySelector('button').click();await e('restore-picker').querySelector('button').onclick();await e('test-ssh').onclick();await e('test-db').onclick();assert.equal(w2.document.querySelector('[data-step="2"]').hidden,true);assert.match(e('notice').textContent,/table|テーブル/i);w2.close();
});

test('sidebar uses registered logo, centered icon-only collapse, and distinct terminal and gear icons',async()=>{
 const asset=readFileSync(new URL('./ours-labs-logo.png',import.meta.url));
 assert.equal(createHash('sha256').update(asset).digest('hex'),'520dbbc1d5b17121f39b36b7acebd63a5a5b6ad4cd6632a7aea20d62a7a9924c');
 const css=readFileSync(new URL('./workspace.css',import.meta.url),'utf8');
 const baseCss=readFileSync(new URL('./style.css',import.meta.url),'utf8');
 assert.match(css,/\.workspace-collapsed #workspace-nav button\{[^}]*gap:0/);
 assert.match(css,/\.workspace-nav-label\{[^}]*overflow-wrap:anywhere/);
 assert.match(css,/@media\(min-width:651px\) and \(max-width:950px\)\{aside\{width:224px\}/);
 assert.match(css,/@media\(max-width:650px\)\{#workspace-nav\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
 assert.match(css,/\.workspace-collapsed aside\{[^}]*padding:30px 6px/);
 assert.match(css,/#workspace-nav button\{[^}]*height:48px/);
 assert.match(css,/aside h1\{height:18px;line-height:18px;white-space:nowrap;overflow:hidden\}/);
 assert.match(css,/\.workspace-collapsed aside h1\{display:block;visibility:hidden\}/);
 assert.match(css,/aside \.brand img\{[^}]*height:48px/);
 assert.match(css,/\.workspace-collapsed aside \.brand img\{[^}]*max-width:100%[^}]*flex-shrink:1/);
 assert.doesNotMatch(css,/\.workspace-collapsed aside \.brand img\{[^}]*[;{]height:/);
 assert.match(css,/\.workspace-collapsed #workspace-nav button\{[^}]*width:100%/);
 assert.match(css,/\.workspace-collapsed \.workspace-nav-label\{display:none\}/);
 assert.doesNotMatch(css,/content:'O'/);
 const w=await app(async()=>({})),doc=w.document,nav=doc.querySelectorAll('#workspace-nav button'),collapse=doc.getElementById('workspace-collapse');
 const search=doc.getElementById('workspace-search'),language=doc.getElementById('language'),workspaceNav=doc.getElementById('workspace-nav');
 assert.equal(workspaceNav.getAttribute('aria-label'),'Workspace');
 assert.equal(nav[4].querySelector('.workspace-nav-label').textContent,'Saved profiles');assert.equal(nav[4].title,'Saved profiles');assert.equal(nav[4].getAttribute('aria-label'),'Saved profiles');
 assert.equal(doc.querySelector('[data-workspace-title="profiles"]').textContent,'Saved profiles');assert.equal(doc.getElementById('saved').closest('label').firstChild.nodeValue,'Saved profiles');assert.equal(doc.getElementById('saved').getAttribute('aria-label'),'Saved profiles');assert.equal(doc.getElementById('saved').title,'Saved profiles');
 assert.equal(search.getAttribute('aria-label'),search.placeholder);assert.equal(search.title,search.placeholder);
 assert.equal(language.closest('label').textContent.trim().startsWith('Language'),true);
 assert.equal(language.getAttribute('aria-label'),'Language');assert.equal(language.title,'Language');
 for(const source of [baseCss,css]){const style=doc.createElement('style');style.textContent=source;doc.head.append(style)}
 const vertical=()=>[w.getComputedStyle(doc.querySelector('aside')).paddingTop,w.getComputedStyle(doc.querySelector('aside .brand img')).height,w.getComputedStyle(doc.querySelector('aside h1')).height,w.getComputedStyle(doc.getElementById('workspace-nav')).marginTop,w.getComputedStyle(nav[0]).height];
 const expandedVertical=vertical();
 assert.equal(doc.querySelector('aside .brand img').getAttribute('src'),'ours-labs-logo.png');
 assert.equal(doc.querySelector('aside .brand img').alt,'OURS Labs');
 assert.match(nav[1].querySelector('svg path').getAttribute('d'),/M4 5h16v13H4z M7 9l3 3-3 3/);
 assert.match(nav[5].querySelector('svg path').getAttribute('d'),/M10 2h4.*M12 9a3 3/);
 assert.equal(collapse.textContent,'＜');assert.equal(collapse.title,'Collapse sidebar');assert.equal(collapse.getAttribute('aria-label'),'Collapse sidebar');
 collapse.click();assert.deepEqual(vertical(),expandedVertical);assert.equal(collapse.textContent,'＞');assert.equal(collapse.title,'Expand sidebar');assert.equal(nav[1].querySelector('.workspace-nav-label').textContent,'SSH connection');
 language.value='ja';language.onchange();
 assert.equal(nav[4].querySelector('.workspace-nav-label').textContent,'登録済み設定');assert.equal(nav[4].title,'登録済み設定');assert.equal(nav[4].getAttribute('aria-label'),'登録済み設定');
 assert.equal(doc.querySelector('[data-workspace-title="profiles"]').textContent,'登録済み設定');assert.equal(doc.getElementById('saved').closest('label').firstChild.nodeValue,'登録済み設定');assert.equal(doc.getElementById('saved').getAttribute('aria-label'),'登録済み設定');assert.equal(doc.getElementById('saved').title,'登録済み設定');
 assert.equal(workspaceNav.getAttribute('aria-label'),'ワークスペース');
 assert.equal(search.placeholder,'SSH接続先・DB名を検索…');assert.equal(search.getAttribute('aria-label'),search.placeholder);assert.equal(search.title,search.placeholder);
 assert.equal(language.closest('label').firstChild.nodeValue,'言語');assert.equal(language.getAttribute('aria-label'),'言語');assert.equal(language.title,'言語');
 assert.equal(collapse.getAttribute('aria-label'),'サイドバーを開く');collapse.click();assert.equal(collapse.textContent,'＜');assert.equal(collapse.title,'サイドバーを縮小');
 language.value='en';language.onchange();
 assert.equal(nav[4].querySelector('.workspace-nav-label').textContent,'Saved profiles');assert.equal(doc.querySelector('[data-workspace-title="profiles"]').textContent,'Saved profiles');
 assert.equal(workspaceNav.getAttribute('aria-label'),'Workspace');assert.equal(search.getAttribute('aria-label'),search.placeholder);assert.equal(search.title,search.placeholder);
 assert.equal(language.closest('label').firstChild.nodeValue,'Language');assert.equal(language.getAttribute('aria-label'),'Language');assert.equal(language.title,'Language');
 w.close();
});

test('scope and destination changes invalidate only the previous export result', async()=>{
 const result={status:'complete',result:{rows:42,bytes:1024,total_seconds:1.5,output:'saved.csv'}};
 const w=await app(async(name)=>name==='status'?{running:false,received_bytes:1024,completion:result}:{});
 const el=id=>w.document.getElementById(id);
 el('output').value='saved.csv';
 w.setTestStep(4);
 await el('execute').onclick();
 await w.eval('poll()');
 assert.equal(el('run-status').textContent,'Complete');
 assert.equal(el('open-output').hidden,false);
 el('back').onclick();await el('next').onclick();
 assert.equal(el('run-status').textContent,'Complete');
 el('language').value='ja';el('language').onchange();
 assert.equal(el('run-status').textContent,'完了');
 w.setTestStep(2);
 el('period').value='range';el('period').dispatchEvent(new w.Event('input',{bubbles:true}));
 w.setTestStep(4);
 assert.equal(el('run-status').textContent,'実行準備ができました。');
 assert.equal(el('result').textContent,'');
 assert.equal(el('open-output').hidden,true);
 assert.equal(el('notice').textContent,'');
 assert.equal(el('received').textContent,'0.00 MB');

 await el('execute').onclick();
 await w.eval('poll()');
 w.eval("actionError('preview','unavailable')");
 el('output').value='another.csv';el('output').dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.equal(el('open-output').hidden,true);
 assert.match(el('notice').textContent,/ODC-DB-001/);
 assert.ok(el('preview-error'));
 w.close();
});
test('cancelled split reports the cancellation code in both languages',async()=>{
 const w=await app(async(name)=>name==='status'
  ?{running:false,received_bytes:1024,completion:{status:'failed',error:'ODC-CANCEL-001: Cancelled\nIncomplete folder: partial'}}:{});
 const el=id=>w.document.getElementById(id);
 el('output').value='out';el('export-split').checked=true;
 w.setTestStep(4);await el('execute').onclick();await el('cancel').onclick();await w.eval('poll()');
 assert.match(el('notice').textContent,/ODC-CANCEL-001/);
 assert.equal(el('run-status').textContent,'Incomplete');
 assert.equal(el('open-output').hidden,true);
 el('language').value='ja';el('language').onchange();
 assert.match(el('notice').textContent,/処理を中止しました。.*ODC-CANCEL-001/);
 assert.equal(el('run-status').textContent,'未完了');
 w.close();
});

test('asynchronous native confirmation rejects or sends an exact overwrite boolean', async () => {
 const calls=[];
 let exists=true;
 const w=await app(async(name,args)=>{
  if(name==='destination')return {exists};
  if(name==='begin_export')calls.push(args.overwrite);
  return {};
 });
 try {
  const el=id=>w.document.getElementById(id);
  el('output').value='C:/out.csv';
  w.setTestStep(4);
  let resolve;
  w.confirm=()=>new Promise(r=>{resolve=r});
  let pending=el('execute').onclick();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls,[]);
  resolve(false);
  await pending;
  assert.deepEqual(calls,[]);
  w.confirm=async()=>{throw new Error('Native confirmation unavailable')};
  await el('execute').onclick();
  assert.deepEqual(calls,[]);
  assert.ok(el('execute-error'));
  w.confirm=()=>new Promise(r=>{resolve=r});
  pending=el('execute').onclick();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls,[]);
  resolve(true);
  await pending;
  assert.deepEqual(calls,[true]);
  await w.eval('poll()');
  exists=false;
  w.confirm=()=>{throw new Error('No confirmation for a new destination')};
  await el('execute').onclick();
  assert.deepEqual(calls,[true,false]);
 } finally {w.close();}
});

test('confirming removal or a connection reset waits for the native answer', async () => {
 const calls=[];
 const w=await app(async(name,args)=>{
  if(name==='profiles')return {fixture:{}};
  if(name==='delete_profile')calls.push(args.name);
  return {};
 });
 try {
  const el=id=>w.document.getElementById(id);
  const saved=el('saved');
  saved.append(new w.Option('fixture','fixture'));
  saved.value='fixture';
  w.confirm=async()=>false;
  await el('remove').onclick();
  assert.deepEqual(calls,[]);
  w.confirm=async()=>true;
  await el('remove').onclick();
  assert.deepEqual(calls,['fixture']);
  const add=w.document.querySelector('.home-search button');
  el('ssh_host').value='original';
  w.confirm=async()=>false;
  await add.onclick();
  assert.equal(el('ssh_host').value,'original');
  w.confirm=async()=>true;
  await add.onclick();
  assert.equal(el('ssh_host').value,'');
 } finally {w.close();}
});
