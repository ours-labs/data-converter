import {describeError} from './errors.mjs';
import {parseSSH,connectionFields} from './ssh.mjs';
import {createTranslator} from './i18n.mjs';
import {canAdvance,periodValid,splitValid} from './state.mjs';
import {boundary,systemZone,zones} from './timezone.mjs';
const $=id=>document.getElementById(id);
let languageStorage;try{languageStorage=window.localStorage}catch{/* English remains the default. */}
const i18n=createTranslator(document,languageStorage);
const {setText}=i18n;
$('language').value=i18n.language;
let languageChanged=false;
$('language').onchange=()=>{languageChanged=true;invoke('language_preference',{value:$('language').value}).catch(()=>{});i18n.change($('language').value);for(const e of document.querySelectorAll('.action-error'))renderError(e,e.id.slice(0,-6),e.dataset.errorText);visibility();show();};
const invoke=(name,args={})=>window.__TAURI__.core.invoke(name,args);
let localMode=false,historyRows=[],completedRunMode=null;
let serverCandidates=[],accountGeneration=0;
let exportEstimate=null,estimateGeneration=0;
let destinationMode=false,destinations={file:'',folder:''};
let scanId=0,scanTimer=null,scanActive=false,scanResult=null,scanMeta=null,scanState='idle';
let step=0,sshOK=false,dbOK=false,busy=false,running=false,catalog=[],hostExpected='',lastProfile={},started=0,timer=null,cancelRequested=false,displayedStep=-1;
let pendingRestore=false;
let noticeAction=null;
function notify(text,error=false,action=null){
 noticeAction=action;
 setText($('notice'),text);
 $('notice').classList.toggle('error',error);
}
const format=n=>`${(n/1e6).toFixed(2)} MB`;
const selectedColumns=()=>[...document.querySelectorAll('#columns input:checked')].map(e=>e.value);
const timeType=()=>catalog.find(r=>r[0]===$('schema').value&&r[1]===$('table').value&&r[2]===$('time_column').value)?.[3]||'';
const isAwareTime=()=>timeType()==='timestamp with time zone'||($('db-type').value==='mysql'&&timeType().toLowerCase().startsWith('timestamp'));
const canConvertNaive=()=>!isAwareTime()&&/timestamp|datetime/i.test(timeType());
const selectedStoredZone=()=>canConvertNaive()?$('stored-timezone').value:'';
function validTimeRange(){
 if($('period').value==='all')return true;
 if(!$('time_column').value||!($('start').value||$('end').value)||!periodValid($('start').value,$('end').value))return false;
 try{
  const a=boundary($('start').value,timeType(),$('db-type').value,$('input-timezone').value,selectedStoredZone());
  const b=boundary($('end').value,timeType(),$('db-type').value,$('input-timezone').value,selectedStoredZone());
  return !a||!b||a<b;
 }catch{return false}
}
for(const zone of zones()){
 for(const id of ['input-timezone','stored-timezone']){const option=document.createElement('option');option.value=zone;option.textContent=zone;$(id).append(option)}
}
$('input-timezone').value=systemZone();
function profile(){
 const p={ssh_host:$('ssh_user').value?`${$('ssh_user').value}@${$('ssh_host').value}`:$('ssh_host').value,database_env:$('database_env').value,timezone:'Asia/Tokyo',timeout_ms:300000};
 p.db_type=$('db-type').value;p.timezone=p.db_type==='mysql'?'UTC':'Asia/Tokyo';
 p.input_timezone=$('input-timezone').value;p.stored_timezone=selectedStoredZone();
 p._remember_connection=$('save-secrets').checked;
 p.auth_mode=$('auth').value;
 if($('ssh_port').value)p.ssh_port=Number($('ssh_port').value);
 if($('auth').value==='key')p.identity_file=$('identity_file').value;
 if($('auth').value!=='existing')p._ssh_secret=$('ssh_secret').value;
 if(hostExpected)p._host_expected=hostExpected;
 if($('db-mode').value==='env')p.env_file=$('env_file').value;
 else p._database={host:$('dbhost').value,port:Number($('dbport').value),dbname:$('dbname').value,user:$('dbuser').value,password:$('dbpass').value,tls_ca:$('mysql-ca').value};
 if($('database_name').value)p.database_name=$('database_name').value;
 p.schema=$('schema').value||lastProfile.schema||'public';p.table=$('table').value||lastProfile.table;
 const columns=selectedColumns();if(columns.length)p.columns=columns;
 if($('period').value==='range'){
  p.time_column=$('time_column').value;
  const type=timeType();
  for(const key of ['start','end'])if($(key).value){p[`range_${key}_local`]=$(key).value;p[key]=boundary($(key).value,type,p.db_type,p.input_timezone,p.stored_timezone)}
 }
 if($('export-split').checked)p.split_options={limit:Number($('export-limit').value),header:true,count_header:$('export-count').checked,delimiter:',',encoding:'utf8'};
 return p;
}
function options(id,values,preferred){const sel=$(id);sel.replaceChildren();for(const value of values){const o=document.createElement('option');o.value=value;o.textContent=value;sel.append(o)}if(values.includes(preferred))sel.value=preferred}
function show(){
 setText($('run-intro'),localMode?'CSVを読み込み、指定した行数で分割して保存します。':'接続、受信・保存、検証、完了の順に処理します。');
 $('local-split').hidden=!localMode||step===4;$('steps').hidden=localMode;document.querySelector('footer').hidden=localMode;$('split-again').hidden=!localMode||running;$('execute').hidden=localMode;if(displayedStep!==step){displayedStep=step;requestAnimationFrame(()=>window.scrollTo(0,0))}document.querySelectorAll('[data-step]').forEach(e=>e.hidden=Number(e.dataset.step)!==step||(localMode&&step!==4));document.querySelectorAll('#steps li').forEach((e,i)=>{e.classList.toggle('active',i===step);e.classList.toggle('done',i<step)});if(localMode)setText($('step-label'),'保存済みCSVを分割');else $('step-label').textContent=`STEP ${step+1} / 5`;$('back').disabled=step===0||busy||running;$('next').hidden=step===4;refreshButtons();if(step===3)summary()}
function refreshButtons(){
 $('run-hint').hidden=!running;
 $('server-card').hidden=!sshOK;$('db-card').hidden=!sshOK;document.querySelectorAll('input,select,button').forEach(e=>e.disabled=e.hasAttribute('data-error-help')?false:busy||running);$('db-mode').disabled=busy||running||$('db-type').value==='mysql';$('host-accept').disabled=false;$('host-reject').disabled=false;$('cancel').disabled=!running||cancelRequested;$('back').disabled=step===0||busy||running;const state={ssh:sshOK,db:dbOK,table:$('table').value,columns:selectedColumns().length,periodValid:validTimeRange(),output:$('output').value&&(!$('export-split').checked||splitValid($('export-limit').value,true,$('export-count').checked))};$('next').disabled=busy||running||!canAdvance(step,state);$('test-db').disabled=busy||running||!sshOK||!['postgres','mysql'].includes($('db-type').value);$('test-ssh').disabled=busy||running;$('discover-servers').disabled=busy||running||!sshOK;$('delete-db-account').disabled=busy||running||!$('db-account').value;$('execute').disabled=busy||running||!state.output;syncSplitControls()}
function clearActionError(id){const control=$(id),error=$(`${id}-error`);if(!error)return;error.remove();const refs=(control.getAttribute('aria-describedby')||'').split(' ').filter(ref=>ref&&ref!==`${id}-error`);if(refs.length)control.setAttribute('aria-describedby',refs.join(' '));else control.removeAttribute('aria-describedby');}
function renderError(message,id,error){
 const info=describeError(error,id,i18n.language,[$('ssh_secret').value,$('dbpass').value]);message.replaceChildren();message.dataset.errorText=info.detail;
 const title=document.createElement('strong');title.textContent=`${info.summary} (${info.code})`;const action=document.createElement('p');action.textContent=info.action;
 const more=document.createElement('details'),label=document.createElement('summary'),detail=document.createElement('pre');setText(label,'詳細を表示');setText(detail,info.detail);more.append(label,detail);
 const help=document.createElement('button');setText(help,'GitHubの対処方法');help.dataset.errorHelp='';help.onclick=async()=>{try{await invoke('open_error_help',{code:info.code})}catch{setText(help,'ブラウザーを開けません。同梱の対処方法を確認してください。')}};
 message.append(title,action,more,help);notify(`${info.summary} (${info.code})`,true,id);
}
function actionError(id,error){
 const control=$(id);let message=$(`${id}-error`);const info=describeError(error,id,i18n.language,[$('ssh_secret').value,$('dbpass').value]);const changed=!message||message.dataset.errorText!==info.detail;
 if(!message){message=document.createElement('div');message.id=`${id}-error`;message.className='action-error';message.setAttribute('role','alert');message.tabIndex=-1;(control.closest('.actions,.inline')||control.closest('label')||control).after(message);control.setAttribute('aria-describedby',[control.getAttribute('aria-describedby'),message.id].filter(Boolean).join(' '));}
 if(changed){renderError(message,id,error);message.focus({preventScroll:true});message.scrollIntoView?.({block:'nearest'});}
}
async function confirmAction(message){return (await invoke('confirm',{message}))===true}
async function taskFor(id,fn){if(busy||running)return;clearActionError(id);busy=true;refreshButtons();try{await fn()}catch(e){actionError(id,e)}finally{busy=false;show()}}
for(const event of ['input','change'])document.addEventListener(event,e=>{if(e.target.id==='language')return;const card=e.target.closest('.card');if(card)for(const message of card.querySelectorAll('.action-error'))clearActionError(message.id.slice(0,-6));});
async function inspect(action){validateConnection();let result=await invoke('inspect',{profile:profile(),action});if(result.host_confirmation){$('host-prompt').textContent=result.host_confirmation;$('host-dialog').showModal();const accepted=await new Promise(resolve=>{ $('host-accept').onclick=()=>{ $('host-dialog').close();resolve(true)};$('host-reject').onclick=()=>{ $('host-dialog').close();resolve(false)};$('host-dialog').oncancel=()=>resolve(false)});if(!accepted)throw 'ホスト鍵の確認を中止しました。';hostExpected=result.host_confirmation;result=await invoke('inspect',{profile:profile(),action});if(result.host_confirmation)throw 'ホスト鍵が一致しません。接続を中止しました。'}return result}
function invalidate(){accountGeneration++;$('discovery-status').textContent='';serverCandidates=[];options('server-list',['']);setText($('server-list').options[0],'手動で指定');options('db-account',['']);setText($('db-account').options[0],'新しいユーザー');exportScopeChanged();sshOK=false;dbOK=false;hostExpected='';catalog=[];for(const id of ['database_name','schema','table'])$(id).replaceChildren();$('columns').replaceChildren();$('preview-table').replaceChildren();setText($('ssh-status'),'未確認');setText($('environment-status'),'未確認');setText($('db-status'),'未確認');$('ssh-status').classList.remove('ok');$('db-status').classList.remove('ok');refreshButtons()}
function tableChanged(){const p=profile();const rows=catalog.filter(r=>r[0]===p.schema&&r[1]===p.table);$('columns').replaceChildren();for(const row of rows){const label=document.createElement('label');const box=document.createElement('input');box.type='checkbox';box.value=row[2];box.checked=!lastProfile.columns||lastProfile.columns.includes(row[2]);box.onchange=()=>{exportScopeChanged();refreshButtons()};const text=document.createElement('span');text.textContent=row[2];const small=document.createElement('small');small.textContent=row[3];label.append(box,text,small);$('columns').append(label)}options('time_column',rows.filter(r=>r[3].includes('timestamp')||r[3]==='date'||r[3]==='datetime').map(r=>r[2]),lastProfile.time_column);$('preview-table').replaceChildren();exportScopeChanged();show()}
function schemaChanged(){options('table',[...new Set(catalog.filter(r=>r[0]===$('schema').value).map(r=>r[1]))],lastProfile.table);tableChanged()}
async function listTables(){exportScopeChanged();catalog=[];for(const id of ['schema','table','time_column'])$(id).replaceChildren();$('columns').replaceChildren();$('preview-table').replaceChildren();catalog=await inspect('list');options('schema',[...new Set(catalog.map(r=>r[0]))],lastProfile.schema);schemaChanged()}
function exportScopeChanged(){clearExportResult();clearEstimate()}
function clearEstimate(){estimateGeneration++;exportEstimate=null;setText($('estimate-result'),'条件変更後は、必要に応じて再度見積もってください。');renderExportInfo()}
function summary(){const p=profile();$('summary').replaceChildren();for(const [label,value]of [['対象',`${p.database_name||i18n.t('接続先DB')} / ${p.schema} / ${p.table}`],['列',(p.columns||[]).join(', ')],['期間',$('period').value==='all'?'全期間':`${p.start||i18n.t('指定なし')} 以上 ～ ${p.end||i18n.t('指定なし')} 未満`],['形式',p.db_type==='mysql'?'UTF-8 BOM・ヘッダーあり・UTC':'UTF-8 BOM・ヘッダーあり・日本時間'],['保存先',$('output').value]]){const dt=document.createElement('dt'),dd=document.createElement('dd');setText(dt,label);if(label==='期間'||label==='形式')setText(dd,value);else dd.textContent=value;$('summary').append(dt,dd)}}
function fill(p){pendingRestore=false;$('db-type').value=p.db_type||'postgres';$('mysql-ca').value=p._database?.tls_ca||'';lastProfile=p;invalidate();for(const id of ['env_file','database_env'])if(p[id]!=null)$(id).value=p[id];applyConnection(p.ssh_host?connectionFields(p):{host:'',user:'',port:'',identity_file:'',auth_mode:'existing'});$('auth').value=p.auth_mode||(p.identity_file?'key':p._ssh_secret?'password':'existing');$('ssh_secret').value=p._ssh_secret||'';$('db-mode').value=p._database?'direct':'env';if(p._database){for(const [id,key]of [['dbhost','host'],['dbport','port'],['dbname','dbname'],['dbuser','user'],['dbpass','password']])$(id).value=p._database[key]||''}$('output').value=p.output_path||'';$('export-split').checked=Boolean(p.split_options);destinationMode=$('export-split').checked;destinations={file:'',folder:''};destinations[destinationMode?'folder':'file']=$('output').value;$('export-limit').value=p.split_options?.limit||100000;$('export-count').checked=p.split_options?.count_header!==false;$('period').value=p.start||p.end?'range':'all';$('input-timezone').value=p.input_timezone||((p.start||p.end)?(p.db_type==='mysql'?'UTC':'Asia/Tokyo'):systemZone());$('stored-timezone').value=p.stored_timezone||'';for(const key of ['start','end'])$(key).value=(p[`range_${key}_local`]||p[key]||'').slice(0,16).replace(' ','T');$('save-secrets').checked=Boolean(p.saved_secrets);visibility();step=0;show()}
function visibility(){const mysql=$('db-type').value==='mysql';$('db-mode').disabled=busy||running||mysql;if(mysql)$('db-mode').value='direct';$('mysql-ca-field').hidden=!mysql;connectionSummary();renderHistory();$('key-field').hidden=$('auth').value!=='key';$('secret-field').hidden=$('auth').value==='existing';setText($('secret-label'),$('auth').value==='key'?'秘密鍵のパスフレーズ（任意）':'SSHパスワード');$('account-options').hidden=$('db-mode').value!=='direct';$('env-fields').hidden=$('db-mode').value!=='env';$('direct-fields').hidden=$('db-mode').value!=='direct';$('period-fields').hidden=$('period').value!=='range';$('stored-timezone-field').hidden=$('period').value!=='range'||!canConvertNaive()}
let savedProfiles={};
async function saved(){const data=await invoke('profiles');savedProfiles=data&&typeof data==='object'?data:{};options('saved',['',...Object.keys(savedProfiles)]);setText($('saved').options[0],'選択してください');for(const option of $('saved').options){const p=savedProfiles[option.value];if(p&&option.value.startsWith('remembered-'))option.textContent=`${p.ssh_host} / ${p.database_name} / ${p.schema} / ${p.table}`}}
function rememberedName(p){
 const key=JSON.stringify([p.ssh_host,p.ssh_port,p.auth_mode,p.identity_file,p.db_type,p.env_file,p.database_env,p._database?.host,p._database?.port,p._database?.user,p.database_name,p.schema,p.table]);
 let hash=0xcbf29ce484222325n;for(const char of key){hash=BigInt.asUintN(64,(hash^BigInt(char.charCodeAt(0)))*0x100000001b3n)}
 return `remembered-${hash.toString(16).padStart(16,'0')}`;
}
async function rememberCurrent(){
 if(!$('save-secrets').checked||!dbOK||!$('database_name').value||!$('table').value)return;
 const p=profile();delete p.output_path;delete p.split_options;
 p.remembered_at=Date.now();
 await invoke('save_profile',{name:rememberedName(p),profile:p,saveSecrets:true});
 await saved();
}
$('save-secrets').onchange=()=>taskFor('save-secrets',async()=>{if($('save-secrets').checked){try{await rememberCurrent()}catch(e){$('save-secrets').checked=false;throw e}}});
$('test-ssh').onclick=()=>taskFor('test-ssh',async()=>{
 invalidate();const connected=await inspect('connect');setText($('ssh-status'),'SSH認証を確認済み');$('ssh-status').classList.add('ok');
 if(connected.history_warning)setText($('history-warning'),'履歴を保存できませんでした。接続確認は成功しています。');else await loadHistory();
 sshOK=true;try{await loadAccounts()}catch(e){actionError('db-account',e)}setText($('environment-status'),'Python不要・DB転送は次に確認');notify('SSH接続を確認しました。次にDB接続を確認してください。');
});
$('test-db').onclick=()=>taskFor('test-db',async()=>{invalidateDB();const names=await inspect('databases');options('database_name',names.names,lastProfile.database_name||names.current);await listTables();dbOK=true;if($('db-mode').value==='direct'&&$('remember-db-user').checked){try{await accounts('save');await loadAccounts($('dbuser').value)}catch(e){actionError('db-account',e)}}setText($('db-status'),'接続済み');$('db-status').classList.add('ok');notify('DB接続を確認しました。出力対象を選択してください。');if(pendingRestore){pendingRestore=false;if($('table').value===lastProfile.table&&$('schema').value===lastProfile.schema){step=2;show()}else notify('記憶したテーブルを確認できません。DB・権限・テーブルを確認してください。',true)}});
$('database_name').onchange=()=>taskFor('database_name',listTables);$('schema').onchange=schemaChanged;$('table').onchange=tableChanged;$('refresh').onclick=()=>taskFor('refresh',listTables);
$('preview').onclick=()=>taskFor('preview',async()=>{const result=await inspect('preview');const table=document.createElement('table');const head=document.createElement('tr');for(const col of result.columns){const th=document.createElement('th');th.textContent=col;head.append(th)}table.append(head);for(const row of result.rows){const tr=document.createElement('tr');for(const value of row){const td=document.createElement('td');td.textContent=value===null?'NULL':typeof value==='object'?JSON.stringify(value):String(value);tr.append(td)}table.append(tr)}$('preview-table').replaceChildren(table);notify(`${result.rows.length}行を表示しました。プレビューは各値1024文字まで。本出力には制限を適用しません。`)});
for(const id of ['all-columns','no-columns'])$(id).onclick=()=>{document.querySelectorAll('#columns input').forEach(e=>e.checked=id==='all-columns');exportScopeChanged();refreshButtons()};
for(const id of ['ssh_host','ssh_user','ssh_port','auth','identity_file','ssh_secret'])$(id).addEventListener('input',()=>{$('dbpass').value='';$('dbuser').value='';$('remember-db-password').checked=false;invalidate();visibility()});
for(const id of ['period','start','end','time_column','input-timezone','stored-timezone'])$(id).addEventListener('input',()=>{visibility();exportScopeChanged();refreshButtons()});$('output').oninput=()=>{clearExportResult();clearDestinationEstimate();refreshButtons();summary()};
$('back').onclick=()=>{step--;show()};$('next').onclick=async()=>{if(step===3&&$('save-secrets').checked){await taskFor('save-secrets',rememberCurrent);if($('save-secrets-error'))return;}step++;show()};
$('pick-key').onclick=()=>taskFor('pick-key',async()=>{const path=await invoke('choose',{kind:'key'});if(path){$('identity_file').value=path;invalidate()}});
$('pick-output').onclick=()=>taskFor('pick-output',async()=>{const path=await invoke('choose',{kind:$('export-split').checked?'folder':'output'});if(path&&path!==$('output').value){$('output').value=path;clearExportResult();clearDestinationEstimate()}});
$('import').onclick=()=>taskFor('import',async()=>{const path=await invoke('choose',{kind:'profile'});if(path){fill(await invoke('import_profile',{path}));notify('設定を読み込みました。接続を確認してください。')}});
$('load').onclick=()=>taskFor('load',async()=>{if(!$('saved').value)return;const name=$('saved').value;fill(await invoke('load_profile',{name}));$('profile-name').value=name;notify('登録済み設定を読み込みました。接続を確認してください。')});
$('remove').onclick=()=>taskFor('remove',async()=>{const name=$('saved').value;if(name&&await confirmAction(i18n.t(`設定「${name}」を削除しますか？`))){await invoke('delete_profile',{name});await saved();notify('設定を削除しました。')}});
$('save').onclick=()=>taskFor('save',async()=>{validateConnection();const p=profile();p.output_path=$('output').value;await invoke('save_profile',{name:$('profile-name').value,profile:p,saveSecrets:$('save-secrets').checked});await saved();notify('設定を登録しました。')});
$('estimate').onclick=()=>taskFor('estimate',async()=>{
 clearEstimate();const generation=estimateGeneration;
 const p=await inspect('estimate');if(generation!==estimateGeneration)return;
 exportEstimate={rows:p.rows,bytes:p.estimated_bytes,time:Date.now(),free:null};renderExportInfo();renderEstimateText();
 const output=$('output').value;if(output){const d=await invoke('destination',{output});if(generation!==estimateGeneration||output!==$('output').value)return;exportEstimate.free=d.free_bytes;renderEstimateText()}
});
function clearDestinationEstimate(){if(exportEstimate){exportEstimate.free=null;renderEstimateText()}}
function renderEstimateText(){
 if(!exportEstimate)return;const p=exportEstimate;let text=`${p.rows.toLocaleString()}行・CSV推定 ${format(p.bytes)}（最大1,000行から推定）`;
 if(p.free!==null){text+=` / 保存先の空き ${format(p.free)}`;if(p.free<p.bytes)text+=' / 空き容量不足の可能性があります。'}setText($('estimate-result'),text);
}
function renderExportInfo(){
 updateStepper('export');
 const ja=i18n.language==='ja',p=exportEstimate,split=$('export-split').checked,valid=splitValid($('export-limit').value,true,$('export-count').checked);
 const capacity=Number($('export-limit').value)-Number($('export-count').checked);
 const labels=ja?['対象データ件数（ヘッダー除く）','CSV全体の推定サイズ（分割前）','分割後のファイル数','1ファイルのデータ上限','見積取得時刻']:['Data records (excluding header)','Estimated CSV size (before splitting)','Files after splitting','Data records per file','Estimate obtained'];
 const values=[p?p.rows.toLocaleString():'—',p?format(p.bytes):'—',p&&split&&valid?Math.ceil(p.rows/capacity).toLocaleString():'—',split&&valid?capacity.toLocaleString()+(ja?' ＋ ヘッダー1行':' + 1 header record'):'—',p?new Date(p.time).toLocaleString(ja?'ja-JP':'en-US'):'—'];
 $('export-info-values').replaceChildren();labels.forEach((label,i)=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=values[i];$('export-info-values').append(dt,dd)});
}

function clearExportResult(){
 if(running||completedRunMode!=='export')return;
 completedRunMode=null;
 clearActionError('run-status');clearActionError('cancel');
 if(noticeAction==='run-status'||noticeAction==='cancel')notify('');
 $('open-output').hidden=true;setText($('result'),'');setText($('run-status'),'実行準備ができました。');
 $('received').textContent=format(0);setText($('elapsed'),'0 秒');
}
function beginRun(status, message){
 completedRunMode=null;
 clearActionError('run-status');clearActionError('cancel');
 running=true;cancelRequested=false;started=Date.now();
 $('open-output').hidden=true;setText($('result'),'');setText($('run-status'),status);
 if(message){$('cancel').disabled=false;notify(message)}
 timer=setInterval(poll,350);
}
$('execute').onclick=()=>taskFor('execute',async()=>{const output=$('output').value;if(!output)throw '保存先を指定してください。';const doSplit=$('export-split').checked;if(doSplit&&!splitValid($('export-limit').value,true,$('export-count').checked))throw '指定行数を確認してください。';const dest=doSplit?{exists:false}:await invoke('destination',{output});const overwrite=dest.exists===true&&await confirmAction(i18n.t('同名CSVがあります。正常終了後に置き換えますか？'));if(dest.exists&&!overwrite)return;await invoke('begin_export',{profile:profile(),output,overwrite,splitOptions:doSplit?{limit:Number($('export-limit').value),header:true,count_header:$('export-count').checked,delimiter:',',encoding:'utf8'}:null});
 beginRun('接続・件数確認中','出力を開始しました。');
});
async function poll(){try{const s=await invoke('status');clearActionError('run-status');$('received').textContent=format(s.received_bytes);setText($('elapsed'),`${((Date.now()-started)/1000).toFixed(1)} 秒`);if(s.running){if(s.received_bytes&&!cancelRequested)setText($('run-status'),'受信・保存・検証中');return}clearInterval(timer);running=false;completedRunMode=localMode?'local':'export';$('cancel').disabled=true;const c=s.completion;if(c?.status==='complete'){const r=c.result;setText($('run-status'),'完了');setText($('result'),`${r.rows.toLocaleString()}行 / ${format(r.bytes)} / ${r.total_seconds.toFixed(2)}秒\n保存先：${r.output}`);if(r.files!==undefined){setText($('result'),`${r.rows.toLocaleString()}件 / ${r.files}ファイル / ${r.total_seconds.toFixed(2)}秒\n保存先：${r.output||''}`)}$('open-output').hidden=r.empty===true;notify(r.empty?'データがないため分割ファイルを作成しませんでした。':'CSVの保存と検証が完了しました。',false,'run-status')}else{setText($('run-status'),'未完了');setText($('result'),'詳細を表示');notify('出力は完了していません。設定とエラーを確認して再試行してください。',true)}show();if(c?.status!=='complete')actionError('run-status',c?.error||'処理結果を取得できませんでした。')}catch(e){actionError('run-status',e)}}
$('cancel').onclick=async()=>{clearActionError('cancel');cancelRequested=true;refreshButtons();try{await invoke('cancel');setText($('run-status'),'中止処理中')}catch(e){cancelRequested=false;actionError('cancel',e)}finally{refreshButtons()}};$('open-output').onclick=()=>taskFor('open-output',()=>invoke('open_output'));
function rowIncrement(rows){
 return Number.isFinite(rows)&&rows>=100?10**Math.max(0,Math.floor(Math.log10(rows))-1):1;
}
function stepperRows(prefix){return prefix==='export'?exportEstimate?.rows:scanResult?Math.max(0,scanResult.records-Number($('split-header').checked)):null}
function updateStepper(prefix){
 const amount=rowIncrement(stepperRows(prefix)),ja=i18n.language==='ja';
 $(prefix+'-increment').textContent=ja?`矢印：${amount.toLocaleString()}行ずつ（手入力は1行単位）`:`Arrows: ${amount.toLocaleString()} rows per click (type any whole number)`;
 for(const [suffix,verb]of [['increase',ja?'増やす':'Increase'],['decrease',ja?'減らす':'Decrease']])$(prefix+'-'+suffix).setAttribute('aria-label',`${verb}: ${amount.toLocaleString()}`);
}
function adjustRows(prefix,direction){
 const input=$(prefix+'-limit');if(input.disabled)return;
 const minimum=Number(input.min),current=Number(input.value),amount=rowIncrement(stepperRows(prefix));
 input.value=String(Math.max(minimum,Math.min(Number.MAX_SAFE_INTEGER,(Number.isSafeInteger(current)?current:minimum)+direction*amount)));
 input.dispatchEvent(new Event('input',{bubbles:true}));
}
for(const prefix of ['export','split']){
 $(prefix+'-increase').onclick=()=>adjustRows(prefix,1);$(prefix+'-decrease').onclick=()=>adjustRows(prefix,-1);
 $(prefix+'-limit').addEventListener('keydown',event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();adjustRows(prefix,event.key==='ArrowUp'?1:-1)}});
}
function syncSplitControls(){
 updateStepper('export');updateStepper('split');
 renderExportInfo();
 renderCsvInfo();
 $('scan-refresh').disabled=busy||running||!$('split-input').value;
 $('scan-cancel').hidden=!scanActive;
 $('scan-cancel').disabled=false;
 $('split-count').disabled=busy||running||!$('split-header').checked;
 $('split-limit').min=$('split-header').checked&&$('split-count').checked?'2':'1';
 $('export-limit').min=$('export-count').checked?'2':'1';
 $('export-split-options').hidden=!$('export-split').checked;
 $('split-execute').disabled=busy||running||!$('split-input').value||!$('split-parent').value||!splitValid($('split-limit').value,$('split-header').checked,$('split-count').checked);
}
$('operation').onchange=()=>{localMode=$('operation').value==='local';step=0;notify(localMode?'元ファイルを保持し、新しいフォルダーに分割結果を保存します。':'接続設定を入力するか、登録済み設定を読み込んでください。');show()};
$('split-again').onclick=()=>{step=0;show()};
function parentDestination(path){
 const index=Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'));
 if(index<0)return '.';
 return index===0||/^[A-Za-z]:[/\\]/.test(path)&&index===2?path.slice(0,index+1):path.slice(0,index);
}
function fileDestination(folder){const separator=folder.includes('\\')?'\\':'/';return folder.replace(/[/\\]+$/,'')+separator+'sensors.csv'}
$('export-split').onchange=()=>{
 const split=$('export-split').checked;if(split===destinationMode)return;
 const previous=$('output').value;destinations[destinationMode?'folder':'file']=previous;
 const key=split?'folder':'file';
 $('output').value=destinations[key]||(previous?(split?parentDestination(previous):fileDestination(previous)):'');
 destinationMode=split;clearExportResult();clearDestinationEstimate();refreshButtons();summary();
};
for(const id of ['split-input','split-parent','split-header','split-count','split-limit'])$(id).addEventListener('input',refreshButtons);
for(const id of ['export-limit','export-count'])$(id).addEventListener('input',()=>{clearExportResult();refreshButtons()});
$('pick-csv').onclick=()=>taskFor('pick-csv',async()=>{const path=await invoke('choose',{kind:'csv'});if(path){$('split-input').value=path;scheduleScan(0)}});
$('pick-parent').onclick=()=>taskFor('pick-parent',async()=>{const path=await invoke('choose',{kind:'folder'});if(path)$('split-parent').value=path});
$('split-execute').onclick=()=>taskFor('split-execute',async()=>{
 stopScan();
 const options={limit:Number($('split-limit').value),header:$('split-header').checked,count_header:$('split-count').checked,encoding:$('split-encoding').value,delimiter:$('split-delimiter').value==='tab'?'\t':$('split-delimiter').value};
 await invoke('begin_split',{input:$('split-input').value,output:$('split-parent').value,options});
 step=4;beginRun('受信・保存・検証中');
});

function renderCsvInfo(){
 updateStepper('split');
 const ja=i18n.language==='ja', labels=ja?['ファイル名','ファイルサイズ','データ件数（ヘッダー除く）','ヘッダー','分割後のファイル数','1ファイルのデータ上限']:['File name','File size','Data records (excluding header)','Header','Files after splitting','Data records per file'];
 const head=$('split-header').checked,limit=Number($('split-limit').value),valid=splitValid(limit,head,$('split-count').checked);
 const capacity=valid?limit-Number(head&&$('split-count').checked):null;
 const rows=scanResult?Math.max(0,scanResult.records-Number(head)):null;
 const values=[scanMeta?.name||'—',scanMeta?`${format(scanMeta.bytes)} (${scanMeta.bytes.toLocaleString()} bytes)`:'—',rows===null?'—':rows.toLocaleString(),head?(ja?'あり（利用者指定）':'Present (selected)'):(ja?'なし（利用者指定）':'None (selected)'),rows===null||!valid?'—':Math.ceil(rows/capacity).toLocaleString(),capacity===null?'—':capacity.toLocaleString()+(head?(ja?' ＋ ヘッダー1行':' + 1 header record'):'')];
 $('csv-info-values').replaceChildren();labels.forEach((label,i)=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=values[i];$('csv-info-values').append(dt,dd)});
 const states=ja?{idle:'CSVを選択すると件数を集計します。',scanning:'件数を集計中です。設定の変更や中止ができます。',complete:'集計完了。ヘッダー設定と指定行数から分割数を計算しています。',cancelled:'集計を中止しました。再集計できます。',error:'集計できませんでした。形式と詳細を確認してください。'}:{idle:'Select a CSV to count its records.',scanning:'Counting records. You can change settings or stop counting.',complete:'Count complete. File count uses your header and row-limit settings.',cancelled:'Counting stopped. You can scan again.',error:'Could not count records. Check the format and details.'};
 $('csv-scan-status').textContent=states[scanState];
}
function stopScan(){
 clearTimeout(scanTimer);const id=scanId++;if(scanActive)scanState='cancelled';if(scanActive)invoke('cancel_csv_scan',{id}).catch(e=>{if(scanId===id+1)actionError('scan-refresh',e)});scanActive=false;
}
function scheduleScan(delay=250){
 stopScan();scanResult=null;scanMeta=null;clearActionError('scan-refresh');scanState=$('split-input').value?'scanning':'idle';refreshButtons();
 if($('split-input').value)scanTimer=setTimeout(()=>scanCsv(),delay);
}
async function scanCsv(){
 stopScan();const id=scanId,input=$('split-input').value;if(!input)return;
 scanActive=true;scanState='scanning';scanResult=null;clearActionError('scan-refresh');refreshButtons();
 const options={limit:1,header:false,count_header:false,encoding:$('split-encoding').value,delimiter:$('split-delimiter').value==='tab'?'\t':$('split-delimiter').value};
 try{
  const meta=await invoke('csv_metadata',{input});if(id!==scanId)return;scanMeta=meta;renderCsvInfo();
  const result=await invoke('scan_csv',{input,options,id});if(id!==scanId)return;scanResult=result;scanMeta.bytes=result.bytes;scanState='complete';
  if(noticeAction==='scan-refresh'){
   clearActionError('scan-refresh');
   notify('');
  }
 }catch(e){if(id!==scanId)return;scanState='error';actionError('scan-refresh',e)}finally{if(id===scanId){scanActive=false;refreshButtons()}}
}
for(const id of ['split-input','split-encoding','split-delimiter'])$(id).addEventListener('input',()=>scheduleScan());
$('scan-refresh').onclick=()=>scanCsv();
$('scan-cancel').onclick=()=>{stopScan();scanResult=null;scanState='cancelled';refreshButtons()};
function validateConnection(){
 connectionFields(profile());const port=$('ssh_port').value;
 if(port&&(!/^\d+$/.test(port)||Number(port)<1||Number(port)>65535))throw new Error('SSHポートは1から65535の整数にしてください。');
 if($('auth').value==='key'&&!$('identity_file').value.trim())throw new Error('秘密鍵ファイルを指定してください。');
}
function applyConnection(c){
 $('ssh_host').value=c.host;$('ssh_user').value=c.user;$('ssh_port').value=c.port;$('auth').value=c.auth_mode;$('identity_file').value=c.identity_file;
 $('ssh_secret').value='';$('dbpass').value='';$('dbuser').value='';$('remember-db-password').checked=false;$('save-secrets').checked=false;$('ssh-command').value='';invalidate();visibility();
}
function connectionSummary(){
 const fallback=i18n.t('SSH設定を使用');$('ssh-summary').textContent=`${$('ssh_user').value||fallback} @ ${$('ssh_host').value||'—'} · ${$('ssh_port').value||fallback} · ${i18n.t($('auth').selectedOptions[0]?.dataset.i18nOriginal||$('auth').selectedOptions[0]?.textContent||'')}`;
}
function renderHistory(){
 const selected=$('history-list').value;const query=$('history-search').value.toLowerCase();$('history-list').replaceChildren();
 historyRows.forEach((r,index)=>{if(!r.ssh_host.toLowerCase().includes(query))return;const option=document.createElement('option');option.value=String(index);option.textContent=`${r.ssh_host} · ${r.ssh_port||i18n.t('SSH設定を使用')} · ${r.auth_mode} · ${new Date(r.last_success*1000).toLocaleString(i18n.language==='ja'?'ja-JP':'en-US')}`;$('history-list').append(option)});
 if([...$('history-list').options].some(o=>o.value===selected))$('history-list').value=selected;
}
async function loadHistory(){try{const h=await invoke('connection_history',{action:'read',value:null});historyRows=h.entries||[];$('history-enabled').checked=h.enabled!==false;setText($('history-warning'),'');renderHistory();}catch{historyRows=[];renderHistory();setText($('history-warning'),'履歴を読み込めません。手入力するか、履歴をすべて削除してください。');}}
$('apply-ssh').onclick=()=>taskFor('apply-ssh',async()=>{const c=parseSSH($('ssh-command').value);applyConnection(c)});
$('ssh-command').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('apply-ssh').click();}};
$('history-search').oninput=renderHistory;
$('history-load').onclick=()=>taskFor('history-load',async()=>{const r=historyRows[Number($('history-list').value)];if($('history-list').value!==''&&r)applyConnection(connectionFields(r));});
$('history-delete').onclick=()=>taskFor('history-delete',async()=>{const r=historyRows[Number($('history-list').value)];if($('history-list').value!==''&&r){await invoke('connection_history',{action:'delete',value:r});await loadHistory();}});
$('history-clear').onclick=()=>taskFor('history-clear',async()=>{if(await confirmAction(i18n.t('接続履歴をすべて削除しますか？登録設定は削除しません。'))){await invoke('connection_history',{action:'clear',value:null});await loadHistory();}});
$('history-enabled').onchange=()=>taskFor('history-enabled',async()=>{try{await invoke('connection_history',{action:'enabled',value:$('history-enabled').checked});}finally{await loadHistory();}});
visibility();show();loadHistory();saved().catch(e=>actionError('load',e));

invoke('language_preference',{value:null}).then(value=>{if(languageChanged)return;if(['en','ja'].includes(value)){i18n.change(value);$('language').value=value;visibility();show();}else if(value===null){return invoke('language_preference',{value:i18n.language});}}).catch(()=>{});

$('db-type').onchange=()=>{$('remember-db-password').checked=false;lastProfile={};$('dbpass').value='';$('mysql-ca').value='';if(['','3306','5432'].includes($('dbport').value))$('dbport').value=$('db-type').value==='mysql'?'3306':'5432';$('dbname').value=$('db-type').value==='mysql'?'':'postgres';$('dbuser').value='';invalidateDB();loadAccounts().catch(e=>actionError('db-account',e));visibility();};

function invalidateDB(){dbOK=false;catalog=[];exportScopeChanged();for(const id of ['database_name','schema','table','time_column'])$(id).replaceChildren();$('columns').replaceChildren();$('preview-table').replaceChildren();setText($('db-status'),'未確認');$('db-status').classList.remove('ok');refreshButtons()}
function accounts(action){return invoke('database_accounts',{action,profile:profile(),savePassword:$('remember-db-password').checked})}
async function loadAccounts(preferred=''){
 const generation=++accountGeneration;options('db-account',['']);setText($('db-account').options[0],'新しいユーザー');
 if(!sshOK||$('db-mode').value!=='direct'||!['postgres','mysql'].includes($('db-type').value))return;
 const users=await accounts('list');if(generation!==accountGeneration)return;
 options('db-account',['',...(Array.isArray(users)?users:[])],preferred);setText($('db-account').options[0],'新しいユーザー');refreshButtons();
}
for(const id of ['env_file','database_env','db-mode','dbhost','dbport','dbname','dbuser','dbpass','mysql-ca'])$(id).addEventListener('input',()=>{
 invalidateDB();visibility();
 if(['dbhost','dbport','db-mode'].includes(id)){$('dbpass').value='';$('dbuser').value='';$('remember-db-password').checked=false;loadAccounts().catch(e=>actionError('db-account',e))}
 if(id==='dbuser'){accountGeneration++;$('db-account').value='';$('dbpass').value='';$('remember-db-password').checked=false}
});
$('db-account').onchange=()=>taskFor('db-account',async()=>{
 invalidateDB();$('dbpass').value='';$('dbuser').value=$('db-account').value;$('remember-db-password').checked=false;
 const generation=++accountGeneration;if(!$('db-account').value)return;
 const result=await accounts('load');if(generation!==accountGeneration)return;
 $('dbpass').value=result.password||'';$('remember-db-password').checked=result.saved_password===true;
});
$('delete-db-account').onclick=()=>taskFor('delete-db-account',async()=>{if(!$('db-account').value)return;await accounts('delete');$('dbpass').value='';$('dbuser').value='';$('remember-db-password').checked=false;invalidateDB();await loadAccounts()});
$('discover-servers').onclick=()=>taskFor('discover-servers',async()=>{
 const generation=accountGeneration;const result=await inspect('servers');if(generation!==accountGeneration||!sshOK)return;serverCandidates=result.candidates||[];
 const sel=$('server-list');sel.replaceChildren();const manual=document.createElement('option');manual.value='';setText(manual,'手動で指定');sel.append(manual);
 serverCandidates.forEach((r,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent=`${r.db_type==='unknown'?'Unknown':r.db_type} / ${r.host}:${r.port}`;sel.append(o)});
 $('discovery-status').textContent=result.available===false?(i18n.language==='ja'?'待受情報を取得できません。DBの不存在を意味しません。手動で指定してください。':'Listener inventory is unavailable. This does not mean there are no databases. Enter the server manually.'):i18n.language==='ja'?`${serverCandidates.length}個の待受候補。DB以外のポートを含みます。接続先アドレスは必要に応じて修正してください。`:`${serverCandidates.length} listeners; some may not be databases. Adjust the destination address if needed.`;
});
$('server-list').onchange=()=>taskFor('server-list',async()=>{
 const row=serverCandidates[Number($('server-list').value)];if($('server-list').value===''||!row)return;
 $('db-type').value=['mysql','postgres'].includes(row.db_type)?row.db_type:'';
 $('db-mode').value='direct';$('dbhost').value=row.host;$('dbport').value=row.port;$('dbname').value=$('db-type').value==='mysql'?'':'postgres';
 $('dbuser').value='';$('dbpass').value='';$('mysql-ca').value='';$('remember-db-password').checked=false;lastProfile={};invalidateDB();visibility();await loadAccounts();
});

// Workspace navigation retains the existing export state machine and IPC handlers.
{
 const main=document.querySelector('main'),aside=document.querySelector('aside');
 const words={home:['ホーム','Home'],export:['SSH接続','SSH connection'],local:['ローカル変換','Local conversion'],history:['接続履歴','Connection history'],profiles:['登録済み設定','Saved profiles'],settings:['設定','Settings'],help:['ヘルプ','Help']};
 const iconPaths={home:'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',export:'M4 5h16v13H4z M7 9l3 3-3 3 M12 15h5 M8 21h8',local:'M5 3h9l5 5v13H5z M14 3v5h5 M8 14h8m-3-3 3 3-3 3',history:'M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9z M12 7v5l3 2',profiles:'M6 3h12v18l-6-4-6 4z',settings:'M10 2h4l.5 2.2 1.7.7 1.9-1.2 2.8 2.8-1.2 1.9.7 1.7L22 10v4l-2.2.5-.7 1.7 1.2 1.9-2.8 2.8-1.9-1.2-1.7.7L14 22h-4l-.5-2.2-1.7-.7-1.9 1.2-2.8-2.8 1.2-1.9-.7-1.7L2 14v-4l2.2-.5.7-1.7-1.2-1.9 2.8-2.8 1.9 1.2 1.7-.7z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',help:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4 M12 17h.01'};
 function icon(path){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.classList.add('workspace-icon');const line=document.createElementNS('http://www.w3.org/2000/svg','path');line.setAttribute('d',path);svg.append(line);return svg}
 const label=key=>words[key][i18n.language==='ja'?0:1];
 const make=(tag,parent,id)=>{const e=document.createElement(tag);if(id)e.id=id;parent.append(e);return e};
 const nav=make('nav',aside,'workspace-nav');
 const panels={},buttons={};let route='home';
 const steps=$('steps');main.querySelector('header').after(steps);
 const operationLabel=$('operation').closest('label');operationLabel.hidden=true;
 for(const key of Object.keys(words)){
  const b=make('button',nav);b.type='button';buttons[key]=b;b.onclick=()=>navigate(key);
  if(!['export','local'].includes(key)){const p=make('section',main,'workspace-'+key);p.className='workspace-panel';panels[key]=p;make('h2',p).dataset.workspaceTitle=key;}
 }
 const collapse=make('button',nav);collapse.id='workspace-collapse';collapse.onclick=()=>{document.body.classList.toggle('workspace-collapsed');renderWorkspace()};
 const home=panels.home;const searchWrap=make('div',home);searchWrap.className='home-search';const search=make('input',searchWrap,'workspace-search');search.type='search';
 const add=make('button',searchWrap);add.className='primary';add.textContent='+';add.title='New SSH connection';add.onclick=async()=>{if(busy||running)return;if($('ssh_host').value&&!await confirmAction(i18n.language==='ja'?'入力中の接続設定をクリアして新規接続を作成しますか？':'Clear the current connection form and start a new connection?'))return;fill({ssh_host:'',auth_mode:'existing',env_file:'',database_env:'DATABASE_URL',_database:{host:'127.0.0.1',port:5432,dbname:'postgres',user:'',password:''}});$('profile-name').value='';navigate('export')};
 const grid=make('div',home);grid.className='recent-grid';const lists=[];
 const searchFilters=make('div',home);searchFilters.className='actions';grid.before(searchFilters);let searchKind='all';const filterButtons=[];
 for(const kind of ['all','ssh','db']){const b=make('button',searchFilters);filterButtons.push([kind,b]);b.onclick=()=>{searchKind=kind;renderWorkspace()};}
 for(let i=0;i<2;i++){const col=make('div',grid);const heading=make('div',col);heading.className='workspace-heading';make('h3',heading).id='recent-title-'+i;const all=make('button',heading);all.onclick=()=>{historyKind=i?'db':'ssh';navigate('history')};all.dataset.workspaceAll='';const list=make('div',col);list.className='recent-list';lists.push(list);}
 const historyDetails=$('history-list').closest('details');historyDetails.open=true;panels.history.append(historyDetails);
 const savedCard=$('saved').closest('.card');panels.profiles.append(savedCard);
 const languageBox=make('div',panels.settings);languageBox.className='card workspace-settings';languageBox.append($('language').closest('label'));
 const historyToggle=$('history-enabled').closest('label');historyToggle.hidden=true;languageBox.append(historyToggle);
 const help=make('p',panels.help);help.className='card';
 const notice=$('notice');
 const dbHistoryKey='odc.database-history.v1';let dbHistory=[];
 const cleanHistory=r=>{
  if(!r||typeof r!=='object'||!['postgres','mysql'].includes(r.db_type))return null;
  const out={};for(const k of ['ssh_host','auth_mode','identity_file','db_type','database_name','dbhost','env_file','database_env'])if(typeof r[k]==='string')out[k]=r[k].slice(0,1024);
  for(const k of ['ssh_port','dbport','last_success'])if(Number.isFinite(r[k]))out[k]=r[k];
  return out.ssh_host&&out.database_name?out:null;
 };
 try{const raw=JSON.parse(window.localStorage.getItem(dbHistoryKey)||'[]');if(Array.isArray(raw))dbHistory=raw.map(cleanHistory).filter(Boolean).slice(0,20)}catch{}
 function saveDBHistory(){try{window.localStorage.setItem(dbHistoryKey,JSON.stringify(dbHistory))}catch{notify(i18n.language==='ja'?'DB履歴を保存できませんでした。':'Could not save database history.',true)}}
 // Legacy DB history is displayed and can be deleted, but new recall entries use the explicit checkbox.
 const dbList=make('div',panels.history,'database-history-list');dbList.className='recent-list';const dbClear=make('button',panels.history);dbClear.textContent='Clear database history / DB履歴を削除';dbClear.onclick=async()=>{if(busy||running)return;if(!await confirmAction(i18n.language==='ja'?'DB接続履歴をすべて削除しますか？':'Delete all database connection history?'))return;dbHistory=[];saveDBHistory();renderWorkspace()};
 const historyTabs=make('div',panels.history);historyTabs.className='actions';historyDetails.before(historyTabs);let historyKind='ssh';
 for(const kind of ['ssh','db']){const b=make('button',historyTabs);b.textContent=kind==='ssh'?'SSH':'DB';b.onclick=()=>{historyKind=kind;renderWorkspace()};}

 const originalSaved=saved;saved=async function(){await originalSaved();renderWorkspace()};
 const originalHistory=renderHistory;renderHistory=function(){originalHistory();renderWorkspace()};
 const picker=make('div',home,'restore-picker');picker.className='card';picker.hidden=true;
 const pickerLabel=make('label',picker);const pickerTitle=document.createTextNode('');pickerLabel.append(pickerTitle);const pickerSelect=make('select',pickerLabel);const pickerUse=make('button',picker);pickerUse.className='primary';
 let pickerRows=[];
 const memoryRows=()=>Object.entries(savedProfiles).filter(([name,p])=>name.startsWith('remembered-')&&p?.ssh_host&&p?.database_name&&p?.table).map(([name,p])=>({...p,profile_name:name,last_success:p.remembered_at||0}));
 function chooseRemembered(rows,title){
  pickerRows=rows;pickerTitle.nodeValue=title;
  optionsForPicker();picker.hidden=false;pickerUse.textContent=i18n.language==='ja'?'選択して接続':'Select and connect';pickerSelect.focus();
 }
 function optionsForPicker(){pickerSelect.replaceChildren();pickerRows.forEach((r,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent=[r.ssh_host,r.ssh_port?`SSH:${r.ssh_port}`:'',r.database_name,r.schema,r.table,r._database?.user||'',r.auth_mode].filter(Boolean).join(' / ');pickerSelect.append(o)})}
 pickerUse.onclick=async()=>{await taskFor('load',async()=>{const r=pickerRows[Number(pickerSelect.value)];if(!r)return;if(r.profile_name){const p=await invoke('load_profile',{name:r.profile_name});fill(p);pendingRestore=true;notify(i18n.language==='ja'?'SSHとDBを確認すると出力範囲へ進みます。':'Verify SSH and database to continue to the export scope.')}else applyConnection(connectionFields(r));picker.hidden=true;});if(picker.hidden)navigate('export')};
 function renderWorkspace(){
  const ja=i18n.language==='ja';for(const [k,b]of Object.entries(buttons)){const caption=label(k);const text=document.createElement('span');text.className='workspace-nav-label';text.textContent=caption;b.replaceChildren(icon(iconPaths[k]),text);b.setAttribute('aria-label',caption);b.title=caption;b.setAttribute('aria-current',route===k?'page':'false');}
  const collapsed=document.body.classList.contains('workspace-collapsed');const collapseText=ja?(collapsed?'サイドバーを開く':'サイドバーを縮小'):(collapsed?'Expand sidebar':'Collapse sidebar');collapse.textContent=collapsed?'＞':'＜';collapse.setAttribute('aria-label',collapseText);collapse.title=collapseText;
  nav.setAttribute('aria-label',ja?'ワークスペース':'Workspace');
  const languageLabel=ja?'言語':'Language';$('language').closest('label').firstChild.nodeValue=languageLabel;$('language').setAttribute('aria-label',languageLabel);$('language').title=languageLabel;
  filterButtons.forEach(([kind,b])=>{b.textContent=kind==='all'?(ja?'すべて':'All'):kind.toUpperCase();b.setAttribute('aria-pressed',String(searchKind===kind))});
  lists.forEach((l,i)=>l.parentElement.hidden=searchKind!=='all'&&searchKind!==(i?'db':'ssh'));
  historyDetails.hidden=historyKind!=='ssh';dbList.hidden=historyKind!=='db';dbClear.hidden=historyKind!=='db';
  [...historyTabs.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(historyKind===(i?'db':'ssh'))));
  for(const e of document.querySelectorAll('[data-workspace-title]'))e.textContent=label(e.dataset.workspaceTitle);
  $('saved').closest('label').firstChild.nodeValue=label('profiles');$('saved').setAttribute('aria-label',label('profiles'));$('saved').title=label('profiles');
  search.placeholder=ja?'SSH接続先・DB名を検索…':'Search SSH hosts and databases…';search.setAttribute('aria-label',search.placeholder);search.title=search.placeholder;
  $('recent-title-0').textContent=ja?'最近接続したSSH':'Recent SSH connections';$('recent-title-1').textContent=ja?'最近使ったデータベース':'Recent databases';
  document.querySelectorAll('[data-workspace-all]').forEach(e=>e.textContent=ja?'すべて見る':'View all');
  help.textContent=ja?'SSH接続 → DBサーバー選択 → DB認証 → テーブル・範囲 → 保存・実行。ローカル変換では保存済みCSVを分割します。エラーの対処方法は、エラー表示のGitHubリンクから開けます。':'SSH → database server → authentication → table and range → save and run. Local conversion splits existing CSV files. Error messages include links to troubleshooting.';
  dbList.replaceChildren();for(const r of dbHistory){const row=make('div',dbList);make('span',row).textContent=`${r.ssh_host} / ${r.database_name}`;const del=make('button',row);del.textContent=ja?'削除':'Delete';del.onclick=async()=>{if(busy||running||!await confirmAction(ja?'このDB履歴を削除しますか？':'Delete this database history?'))return;dbHistory=dbHistory.filter(x=>x!==r);saveDBHistory();renderWorkspace()};}const query=search.value.toLocaleLowerCase();lists.forEach(l=>l.replaceChildren());
  const remembered=memoryRows();const sshRows=[...remembered,...historyRows].sort((a,b)=>(b.profile_name?b.last_success:b.last_success*1000)-(a.profile_name?a.last_success:a.last_success*1000));const seenSSH=new Set();
  for(const r of sshRows.filter(r=>r.ssh_host.toLocaleLowerCase().includes(query))){const key=JSON.stringify([r.ssh_host,r.ssh_port||'']);if(seenSSH.has(key))continue;seenSSH.add(key);if(lists[0].children.length>=(query?20:3))break;const b=make('button',lists[0]);b.textContent=r.ssh_host;make('small',b).textContent=r.profile_name?(ja?'記憶済み':'Remembered'):(ja?'旧履歴':'Legacy history');b.onclick=()=>{if(busy||running)return;const matches=remembered.filter(x=>x.ssh_host===r.ssh_host&&(x.ssh_port||'')===(r.ssh_port||''));if(matches.length)chooseRemembered(matches,ja?'接続先のDBとテーブルを選択':'Choose a database and table');else{const legacy=historyRows.filter(x=>x.ssh_host===r.ssh_host&&(x.ssh_port||'')===(r.ssh_port||''));if(legacy.length>1)chooseRemembered(legacy,ja?'認証方法を選択':'Choose authentication');else{applyConnection(connectionFields(r));navigate('export')}}};}
  const dbRows=[...remembered,...dbHistory].sort((a,b)=>b.last_success-a.last_success);const seenDB=new Set();
  for(const r of dbRows.filter(r=>[r.ssh_host,r.database_name].join(' ').toLocaleLowerCase().includes(query))){const key=JSON.stringify([r.ssh_host,r.database_name]);if(seenDB.has(key))continue;seenDB.add(key);if(lists[1].children.length>=(query?20:3))break;const b=make('button',lists[1]);b.textContent=r.database_name;b.title=`${r.ssh_host} / ${r.database_name}`;make('small',b).textContent=`${r.ssh_host} / ${r.db_type}`;b.onclick=()=>{if(busy||running)return;const matches=remembered.filter(x=>x.ssh_host===r.ssh_host&&x.database_name===r.database_name);if(matches.length)chooseRemembered(matches,ja?'記憶したテーブルを選択':'Choose a remembered table');else{fill({...r,_database:r.env_file?undefined:{host:r.dbhost||'127.0.0.1',port:r.dbport,dbname:r.database_name,user:'',password:''}});navigate('export')}};}
  for(const list of lists)if(!list.children.length)make('p',list).textContent=ja?'該当する履歴・設定がありません。':'No matching history or configurations.';
 }
 function navigate(key){
  if(busy||running)return;
  route=key;
  if(key==='export'||key==='local'){const wanted=key==='local'?'local':'export';if($('operation').value!==wanted){$('operation').value=wanted;$('operation').onchange();}}
  show();
 }
 let connectionPage=0;
 const connectionTabs=make('div',document.querySelector('[data-step="0"]'),'connection-tabs');connectionTabs.className='actions';
 const sshCard=$('test-ssh').closest('.card');sshCard.before(connectionTabs);
 const subbuttons=[];for(const [i,name]of ['SSH','DB server','DB authentication'].entries()){const b=make('button',connectionTabs);b.textContent=name;subbuttons.push(b);b.onclick=()=>{if(busy||running||(i>0&&!sshOK))return;connectionPage=i;show()};}
 const originalRefresh=refreshButtons;refreshButtons=function(){originalRefresh();if(!sshOK)connectionPage=0;sshCard.hidden=connectionPage!==0;$('server-card').hidden=!sshOK||connectionPage!==1;$('db-card').hidden=!sshOK||connectionPage!==2;subbuttons.forEach((b,i)=>{b.disabled=busy||running||(i>0&&!sshOK);b.setAttribute('aria-pressed',String(i===connectionPage))});};
 for(const [id,target]of [['test-ssh',1],['server-list',2]]){const ev=id==='test-ssh'?'onclick':'onchange',previous=$(id)[ev];$(id)[ev]=async()=>{await previous();if(sshOK&&!$(id+'-error')){connectionPage=target;show()}};}
 const manual=make('button',$('server-card'));manual.textContent='Enter manually / 手動指定';manual.onclick=()=>{if(busy||running)return;connectionPage=2;show()};
 const oldDelete=$('delete-db-account').onclick;$('delete-db-account').onclick=async()=>{if(!await confirmAction(i18n.language==='ja'?'登録ユーザーと保存済みDBパスワードを削除しますか？':'Delete the registered user and saved database password?'))return;await oldDelete()};
 const deleteHistory=$('history-delete').onclick;$('history-delete').onclick=async()=>{if($('history-list').value===''||!await confirmAction(i18n.language==='ja'?'選択したSSH接続履歴を削除しますか？':'Delete the selected SSH connection history?'))return;await deleteHistory()};
 // Local conversion has its own stages; moving between them never clears input.
 let localPage=0;
 const localTabs=make('div',$('local-split'),'local-tabs');localTabs.className='actions';$('local-split').querySelector('.card').before(localTabs);
 const localGroups=Array.from({length:3},()=>make('div',$('local-split').querySelector('.card')));
 localGroups[0].append($('split-input').closest('label'),$('split-encoding').closest('.grid'));
 localGroups[1].append($('csv-info-values').closest('.csv-info'),$('split-header').closest('label'),$('split-count').closest('label'),$('split-limit').closest('label'));
 localGroups[2].append($('split-parent').closest('label'),$('split-execute'));
 const localButtons=[];
 for(let i=0;i<3;i++){const b=make('button',localTabs);localButtons.push(b);b.onclick=()=>{if(busy||running)return;localPage=i;show()};}
 const confirmation=make('dl',document.querySelector('[data-step="4"] .card'),'execution-summary');$('run-status').before(confirmation);
 const rangeHint=make('p',document.querySelector('[data-step="2"]'),'range-validation');rangeHint.setAttribute('role','status');rangeHint.className='hint';
 const emptyHint=make('p',$('refresh').parentElement,'table-empty');emptyHint.setAttribute('role','status');emptyHint.className='hint';
 function renderStages(){
  const ja=i18n.language==='ja';
  rangeHint.textContent=!selectedColumns().length?(ja?'出力する列を1つ以上選択してください。':'Select at least one output column.'):($('period').value==='range'&&(!$('time_column').value||!($('start').value||$('end').value)||!periodValid($('start').value,$('end').value)))?(ja?'日時列と期間を確認してください。終了日時は開始日時より後に指定します。':'Check the time column and range. End must be later than start.') :'';
  emptyHint.textContent=dbOK&&!catalog.length?(ja?'参照できるテーブルがありません。DBと権限を確認してください。':'No accessible tables. Check the database and permissions.'):'';
  subbuttons.forEach((b,i)=>b.textContent=(ja?['SSH接続','DBサーバー','DB認証']:['SSH connection','DB server','DB authentication'])[i]);
  manual.textContent=ja?'手動で指定':'Enter manually';dbClear.textContent=ja?'DB履歴をすべて削除':'Clear database history';
  add.title=ja?'新しいSSH接続':'New SSH connection';add.setAttribute('aria-label',add.title);
  localGroups.forEach((g,i)=>g.hidden=i!==localPage);
  localButtons.forEach((b,i)=>{b.textContent=(ja?['1. CSVを選択','2. 件数・分割設定','3. 保存先・実行']:['1. Select CSV','2. Count and split','3. Destination and run'])[i];b.disabled=busy||running||(i>0&&!$('split-input').value);b.setAttribute('aria-pressed',String(i===localPage))});
  if(step===4){confirmation.replaceChildren();if(localMode){for(const [k,v]of [[ja?'入力CSV':'Input CSV',$('split-input').value],[ja?'保存先':'Destination',$('split-parent').value]]){make('dt',confirmation).textContent=k;make('dd',confirmation).textContent=v;}}else{summary();confirmation.append(...[...$('summary').children].map(e=>e.cloneNode(true)));}}
 }
 const refreshStages=refreshButtons;refreshButtons=function(){refreshStages();renderStages()};
 const originalShow=show;show=function(){
  originalShow();for(const [k,p]of Object.entries(panels))p.hidden=k!==route;
  const working=route==='export'||route==='local';if(!working){document.querySelectorAll('[data-step]').forEach(e=>e.hidden=true);$('local-split').hidden=true;document.querySelector('footer').hidden=true;steps.hidden=true;}
  notice.hidden=!working&&!notice.classList.contains('error');$('step-label').hidden=!working;renderWorkspace();renderStages();
 };
 // Existing handlers continue to own authentication, error placement, and validation.
 for(const id of ['load','import','history-load']){const handler=$(id).onclick;$(id).onclick=async()=>{await handler();if(!$(id+'-error'))navigate('export')};}
 const oldOperation=$('operation').onchange;$('operation').onchange=()=>{route=$('operation').value==='local'?'local':'export';oldOperation();show()};
 const oldLanguage=$('language').onchange;$('language').onchange=()=>{oldLanguage();renderWorkspace()};
 search.oninput=renderWorkspace;
 document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();navigate('home');search.focus()}if(e.key==='Escape'&&document.activeElement===search){search.value='';renderWorkspace()}});
 saved().catch(e=>actionError('load',e));show();
}
