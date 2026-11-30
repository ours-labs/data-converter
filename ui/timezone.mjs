export function systemZone(){
 try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'}catch{return 'UTC'}
}
export function zones(){
 const names=typeof Intl.supportedValuesOf==='function'?Intl.supportedValuesOf('timeZone'):[];
 return [...new Set(['UTC',systemZone(),'Asia/Tokyo','America/New_York','Europe/London','Australia/Sydney',...names])];
}
const parts=(instant,zone)=>{
 const fields=Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(instant);
 return Object.fromEntries(fields.filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
};
export function wallTime(instant,zone){const p=parts(instant,zone);return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;}
export function resolveWallTime(value,zone){
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value))throw Error('Invalid date/time');
 const desired=value.length===16?`${value}:00`:value;
 const nominal=Date.parse(`${desired}Z`);
 if(!Number.isFinite(nominal)||new Date(nominal).toISOString().slice(0,19)!==desired)throw Error('Invalid date/time');
 const matches=[];
 for(let quarter=-56;quarter<=56;quarter++){
  const instant=nominal+quarter*15*60_000;
  if(wallTime(instant,zone)===desired)matches.push(instant);
 }
 if(matches.length!==1)throw Error(matches.length?'Ambiguous date/time in selected time zone':'Nonexistent date/time in selected time zone');
 return new Date(matches[0]);
}
export function boundary(value,type,dbType,inputZone,storedZone=''){
 if(!value)return '';
 const aware=type==='timestamp with time zone'||(dbType==='mysql'&&type.toLowerCase().startsWith('timestamp'));
 if(!aware&&!storedZone)return value;
 const instant=resolveWallTime(value,inputZone);
 if(aware)return dbType==='mysql'?wallTime(instant,'UTC').replace('T',' '):instant.toISOString();
 return wallTime(instant,storedZone).slice(0,value.length);
}
