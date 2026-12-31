import type {AuthContext} from '@/lib/auth';
import type {PreferenceVersion} from '@/lib/crm/contact-preference';
import ContactPreference from './ContactPreference';

const brands={vivo:'VIVO Fritos',muerdeme:'Muérdeme'};
const channels={whatsapp:'WhatsApp',call:'Llamada',instagram:'Instagram',in_person:'En persona'};
const labels={
  default:'Puede recibir propuestas',
  withdrawn:'No desea recibir promociones',
  allowed:'Puede recibir propuestas',
  review:'Promociones en pausa · Revisar alcance o vigencia',
};
type Decision=keyof typeof labels;
type EventRow={at:string;advisor:string|null;brand:keyof typeof brands|'all'|'unspecified';
  channel:keyof typeof channels|'all'|'unspecified';command:'withdraw'|'affirm'|'review'|'exclude'|'resume'};

function parseProfile(value:unknown,client:number,owner:string) {
  const raw=value as (PreferenceVersion & {states:unknown[];history:EventRow[];excluded:boolean})|null;
  if(typeof raw?.excluded!=='boolean'||raw.client!==client||raw.owner!==owner||
     typeof raw.assignmentUpdatedAt!=='string'||!Number.isFinite(Date.parse(raw.assignmentUpdatedAt))||
     !Number.isSafeInteger(raw.lastChoice)||raw.lastChoice<0||
     !Array.isArray(raw.states)||raw.states.length!==8||!Array.isArray(raw.history)||raw.history.length>10)return null;
  const rows=new Map<string,Decision>();
  for(const item of raw.states){
    const row=item as {brand:string;channel:string;state:Decision};
    if(!row||typeof row.brand!=='string'||typeof row.channel!=='string'||typeof row.state!=='string'||
       !Object.hasOwn(brands,row.brand)||!Object.hasOwn(channels,row.channel)||!Object.hasOwn(labels,row.state))return null;
    rows.set(row.brand+'/'+row.channel,row.state);
  }
  if(rows.size!==8||raw.history.some(e=>!e||!Number.isFinite(Date.parse(e.at))||
    (e.advisor!==null&&typeof e.advisor!=='string')||!['withdraw','affirm','review','exclude','resume'].includes(e.command)||
    ![...Object.keys(brands),'all','unspecified'].includes(e.brand)||
    ![...Object.keys(channels),'all','unspecified'].includes(e.channel)))return null;
  return {rows,assignmentUpdatedAt:raw.assignmentUpdatedAt,lastChoice:raw.lastChoice,history:raw.history,excluded:raw.excluded};
}

export async function loadPreferenceProfile(client:number,ctx:AuthContext){
  if(process.env.VIVO_CRM_PREFERENCES!=='1'||!ctx.roles.includes('advisor'))return null;
  let profile=null;
  try{
    const {data,error}=await ctx.supabase.rpc('crm_preference_profile_v1',{p_client:client});
    if(!error)profile=parseProfile(data,client,ctx.user.id);
  }catch{ /* Service remains available even when marketing cannot be verified. */ }
  return profile;
}

type Profile=Awaited<ReturnType<typeof loadPreferenceProfile>>;

export function permitsPlayMessage(profile:Profile,brand:keyof typeof brands='vivo'){
  const state=profile?.rows.get(brand+'/whatsapp');
  return !!profile&&!profile.excluded&&(state==='default'||state==='allowed');
}

export default function PreferencePanel({client,profile}:{client:number;profile:Profile}){
  if(!profile)return <p id="preferencias-jugadas" role="status" className="text-sm text-amber-200">
    Preferencias de contacto no disponibles. Pausa las promociones y avisa a Administración. Puedes seguir atendiendo.
  </p>;
  const format=new Intl.DateTimeFormat('es-VE',{dateStyle:'short',timeStyle:'short',timeZone:'America/Caracas'});
  const {rows,history,excluded}=profile;
  const restricted=[...rows.values()].filter(s=>s==='withdrawn'||s==='review').length;
  return <section id="preferencias-jugadas" className="scroll-mt-20 space-y-3 rounded-xl border border-zinc-700 p-4">
    <h2 className="font-semibold">Preferencias de contacto</h2>
    {excluded&&<p className="font-semibold text-amber-200">No responde a estímulos · Fuera de todas las Jugadas. Solo atención habitual.</p>}
    {restricted>0?<p className="text-amber-200">{restricted===8&&[...rows.values()].every(v=>v==='withdrawn')
      ?'No desea recibir promociones':'Hay restricciones por marca o canal'}</p>
      :!excluded&&<p className="text-emerald-300">Puede recibir propuestas</p>}
    {restricted>0&&<details>
      <summary className="min-h-11 cursor-pointer text-sm">Ver alcance por marca y canal</summary>
    <div className="grid gap-3 lg:grid-cols-2">
      {Object.entries(brands).map(([brand,title])=><section key={brand}>
        <h3 className="mb-1 font-medium">{title}</h3>
        <dl>{Object.entries(channels).map(([channel,name])=>{
          const state=rows.get(brand+'/'+channel)!;
          return <div key={channel} className="flex flex-wrap justify-between gap-2 border-t border-zinc-800 py-2 text-sm">
            <dt>{name}</dt><dd className={state==='allowed'?'text-emerald-300':state==='default'?'text-zinc-300':'text-amber-200'}>{excluded&&['allowed','default'].includes(state)?'Fuera de Jugadas':labels[state]}</dd>
          </div>;
        })}</dl>
      </section>)}
    </div>
    </details>}
    <ContactPreference key={[client,profile.assignmentUpdatedAt,profile.lastChoice].join('/')}
      assignmentUpdatedAt={profile.assignmentUpdatedAt} lastChoice={profile.lastChoice} client={client} excluded={excluded}/>
    {history.length>0&&<details><summary className="min-h-11 cursor-pointer">Mis últimos cambios de preferencias</summary>
      <ol className="text-sm">{history.map((e,i)=>
        <li className="border-t border-zinc-800 py-2" key={i}>
          {format.format(new Date(e.at))} · {e.advisor||'Asesor sin identificar'} · {' '}
          {e.command==='exclude'?'Valoración del asesor · No responde a estímulos':e.command==='resume'?'El asesor quitó la exclusión de Jugadas':e.command==='review'?'Solicitud anterior sin alcance definido':e.command==='affirm'?'Aceptó promociones':'No desea promociones'} · {' '}
          {e.brand==='all'?'Ambas marcas':e.brand==='unspecified'?'Marca sin precisar':brands[e.brand]} · {' '}
          {e.channel==='all'?'Todos los canales':e.channel==='unspecified'?'Canal sin precisar':channels[e.channel]}
        </li>)}</ol>
    </details>}
  </section>;
}
