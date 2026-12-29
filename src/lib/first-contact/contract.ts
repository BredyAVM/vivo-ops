export const labels={
  brand:{vivo:'VIVO Fritos',muerdeme:'Muérdeme'},
  who:{client:'El cliente',advisor:'El asesor'},
  channel:{unknown:'No identificado',whatsapp:'WhatsApp',instagram:'Instagram',phone:'Teléfono',store:'Mostrador'},
  origin:{unknown:'Desconocido',direct:'Directo',instagram:'Instagram',whatsapp:'WhatsApp',referral:'Recomendación',other:'Otro'},
  kind:{unknown:'Sin identificar',spontaneous:'Espontáneo',natural:'Gestión habitual',scheduled:'Programado',deviation:'Fuera de lo previsto'}
} as const;
export type Subject={team:'advisor';clientId:number};
export type Scope=Subject & {brand:keyof typeof labels.brand};
export type Answer={who:keyof typeof labels.who;channel:keyof typeof labels.channel;origin:keyof typeof labels.origin;
 kind:keyof typeof labels.kind;occurred:string|null};
export type Snapshot={revision:number;version:string;answer:Answer|null;linked:boolean;canCorrect:boolean;canLink:boolean;pending:string|null};
export type Change={action:'create'|'correct';reference:string;revision:number;version:string;answer:Answer|null;reason:string};
export const id=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string)=>Object.keys(v).sort().join(',')===keys;
const listed=(o:object,k:unknown)=>typeof k==='string'&&Object.hasOwn(o,k);
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const rev=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export function isScope(s:unknown):s is Scope{
 return obj(s)&&listed(labels.brand,s.brand)&&s.team==='advisor'&&exact(s,'brand,clientId,team')&&id(s.clientId);
}
export function isAnswer(a:unknown,now=Date.now()):a is Answer{
 if(!obj(a)||!exact(a,'channel,kind,occurred,origin,who')||!listed(labels.who,a.who)||
    !listed(labels.channel,a.channel)||!listed(labels.origin,a.origin)||!listed(labels.kind,a.kind))return false;
 if(typeof a.occurred!=='string'||!/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(a.occurred))return false;
 const t=Date.parse(a.occurred+':00-04:00');
 return Number.isFinite(t)&&t<=now&&localTime(t)===a.occurred;
}
export function localTime(t:number){return new Date(t-4*3600000).toISOString().slice(0,16)}
export function isSnapshot(s:unknown):s is Snapshot{
 return obj(s)&&exact(s,'answer,canCorrect,canLink,linked,pending,revision,version')&&(s.canLink?uuid(s.pending):s.pending===null)&&rev(s.revision)&&uuid(s.version)&&
  (s.answer===null||isAnswer(s.answer))&&typeof s.linked==='boolean'&&typeof s.canCorrect==='boolean'&&
  typeof s.canLink==='boolean'&&!(s.linked&&s.canLink)&&(!s.canCorrect||s.answer!==null);
}
export function isChange(c:unknown,now=Date.now()):c is Change{
 return obj(c)&&exact(c,'action,answer,reason,reference,revision,version')&&uuid(c.reference)&&uuid(c.version)&&rev(c.revision)&&
  typeof c.reason==='string'&&c.reason.length<=160&&
  ((c.action==='correct'&&!!c.reason.trim()&&isAnswer(c.answer,now))||
   (c.action==='create'&&c.reason===''&&isAnswer(c.answer,now)));
}
