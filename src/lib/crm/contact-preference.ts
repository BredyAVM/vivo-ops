// The authority supplies identity, destination, timestamps and evidence. Never store contact details here.
export const brands=['vivo','muerdeme'] as const;
export const channels=['whatsapp','call','instagram','in_person','other'] as const;
type Brand=typeof brands[number];
type Channel=typeof channels[number];
type Scope={brand:Brand|'all';channel:Channel|'all';purpose:'campaign'};
export type PreferenceInput=Scope & {command:'affirm'|'withdraw'|'exclude'|'resume';client:number;request:string;reference:string|null};
export type Evidence={reference:string;client:number;destination:string;brand:Brand;channel:Channel;
  purpose:'campaign';affirmative:true;source:'message'|'form'|'in_person';version:string;
  occurred:number;expires:number|null;verifiedBy:string};
export type Subject={client:number;actor:string;assigned:boolean;active:boolean;destination:string|null};
export type Entry=PreferenceInput & {actor:string;recorded:number;sequence:number;evidence:Evidence|null};
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const covers=(scope:Scope,brand:Brand,channel:Channel)=>scope.purpose==='campaign' &&
  (scope.brand==='all'||scope.brand===brand) && (scope.channel==='all'||scope.channel===channel);
export function validPreference(p:PreferenceInput){
  return !!p && Number.isSafeInteger(p.client) && p.client>0 && uuid(p.request) && p.purpose==='campaign' &&
    (p.brand==='all'||brands.includes(p.brand)) && (p.channel==='all'||channels.includes(p.channel)) &&
    (p.command==='exclude'||p.command==='resume'?p.brand==='all'&&p.channel==='all'&&p.reference===null:
      p.command==='withdraw' ? p.reference===null :
      p.command==='affirm' && p.brand!=='all' && p.channel!=='all' && uuid(p.reference));
}

// Call inside an exclusive append transaction for the verified identity, including all brands.
export function appendPreference(events:readonly Entry[],p:PreferenceInput,subject:Subject,
    proof:Evidence|null,now:number):{event:Entry;created:boolean}|null{
  if(!validPreference(p)||!subject.assigned||!uuid(subject.actor)||subject.client!==p.client||!Number.isSafeInteger(now))return null;
  const duplicate=events.find(e=>e.request===p.request);
  if(duplicate){
    if(duplicate.actor!==subject.actor||duplicate.client!==p.client||duplicate.command!==p.command||
       duplicate.brand!==p.brand||duplicate.channel!==p.channel||duplicate.reference!==p.reference)return null;
    return {event:duplicate,created:false};
  }
  if(p.command==='exclude'||p.command==='resume'){
    const excluded=events.findLast(e=>e.client===p.client&&(e.command==='exclude'||e.command==='resume'))?.command==='exclude';
    if((p.command==='resume')!==excluded||!subject.active)return null;
  }
  let evidence:Evidence|null=null;
  if(p.command==='affirm'){
    if(!proof||!subject.active||!uuid(subject.destination)||proof.destination!==subject.destination||
      proof.client!==p.client||proof.brand!==p.brand||proof.channel!==p.channel||
      proof.purpose!==p.purpose||proof.affirmative!==true||proof.reference!==p.reference||
      !uuid(proof.verifiedBy)||!['message','form','in_person'].includes(proof.source)||
      !/^[a-zA-Z0-9._-]{1,60}$/.test(proof.version)||!Number.isSafeInteger(proof.occurred)||proof.occurred<=0||
      proof.occurred>now||(proof.expires!==null&&(!Number.isSafeInteger(proof.expires)||proof.expires<=now)))return null;
    for(const e of events){
      if(e.reference===p.reference)return null;
      if(e.command!=='exclude'&&e.command!=='resume'&&e.client===p.client&&covers(e,proof.brand,proof.channel)&&
        (e.command==='withdraw'?e.recorded>=proof.occurred:!e.evidence||e.evidence.occurred>=proof.occurred))return null;
    }
    const {reference,client,destination,brand,channel,purpose,affirmative,source,version,occurred,expires,verifiedBy}=proof;
    evidence={reference,client,destination,brand,channel,purpose,affirmative,source,version,occurred,expires,verifiedBy};
  }
  const {command,client,request,reference,brand,channel,purpose}=p;
  return {created:true,event:{command,client,request,reference,brand,channel,purpose,actor:subject.actor,
    recorded:now,sequence:events.length+1,evidence}};
}

// A new affirmative event cannot revive an outstanding task tied to the old proof.
export function campaignPermission(events:readonly Entry[],subject:Subject,brand:Brand,channel:Channel,
  now:number,requiredRef?:string):string|null {
  if(!subject.active||!subject.assigned||!uuid(subject.actor)||!uuid(subject.destination)||
    !brands.includes(brand)||!channels.includes(channel)||!Number.isSafeInteger(now))return null;
  for(let i=events.length-1;i>=0;i--){
    const e=events[i];
    if(e.command==='exclude'||e.command==='resume'||e.client!==subject.client||!covers(e,brand,channel))continue;
    const v=e.evidence;
    if(e.command!=='affirm'||!v||v.affirmative!==true||!uuid(v.reference)||v.reference!==e.reference||
      v.client!==subject.client||v.destination!==subject.destination||v.brand!==brand||v.channel!==channel||
      v.purpose!=='campaign'||v.occurred>now||e.recorded>now||(v.expires!==null&&v.expires<=now)||
      (requiredRef!==undefined&&v.reference!==requiredRef))return null;
    return v.reference;
  }
  return null;
}

// A nullable proof is deliberately different from ineligibility. Never create one to represent the default.
export function playEligibility(events:readonly Entry[],subject:Subject,brand:Brand,channel:Channel,now:number){
  const scoped=events.filter(e=>e.client===subject.client);
  const rating=scoped.findLast(e=>e.command==='exclude'||e.command==='resume');
  const choice=scoped.findLast(e=>(e.command==='affirm'||e.command==='withdraw')&&covers(e,brand,channel));
  const permission=campaignPermission(events,subject,brand,channel,now);
  return {permission,assessment:rating?.sequence??0,canPlay:subject.active&&subject.assigned&&uuid(subject.actor)&&
    brands.includes(brand)&&channels.includes(channel)&&Number.isSafeInteger(now)&&
    rating?.command!=='exclude'&&(!choice||permission!==null)};
}

// B3: compare snapshots inside a locked transaction. Only 'current' is authoritative.
// Keep the PostgreSQL timestamp as returned, including fractional seconds.
export type PreferenceVersion = {
  client: number; owner: string; assignmentUpdatedAt: string; lastChoice: number;
};
export function appendReviewedPreference(
  events: readonly Entry[], input: PreferenceInput, actor: Subject,
  current: PreferenceVersion, viewed: PreferenceVersion,
  proof: Evidence | null, now: number,
) {
  if (!current || !viewed || !actor.active || !actor.assigned || actor.actor !== current.owner ||
    current.client !== actor.client || current.client !== viewed.client || current.owner !== viewed.owner ||
    !current.assignmentUpdatedAt || !Number.isFinite(Date.parse(current.assignmentUpdatedAt)) ||
    current.assignmentUpdatedAt !== viewed.assignmentUpdatedAt ||
    !Number.isSafeInteger(current.lastChoice) || current.lastChoice < 0 ||
    events.some(e => e.client !== current.client) ||
    (events.at(-1)?.sequence ?? 0) !== current.lastChoice) return null;
  const prior = events.find(e => e.request === input?.request);
  if (prior && prior.sequence !== current.lastChoice) return null;
  if (viewed.lastChoice !== current.lastChoice &&
      !(prior && viewed.lastChoice === (events.at(-2)?.sequence ?? 0))) return null;
  // A retry may only return the original receipt for the exact same request.
  return appendPreference(events, input, actor, proof, now);
}
