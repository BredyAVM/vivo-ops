'use server';
import { requireAuthContext } from '@/lib/auth';
import { validPreference,type PreferenceInput, type PreferenceVersion } from '@/lib/crm/contact-preference';

// No service key. An authoritative registry must check assignment, resolve the
// destination and proof itself, and append atomically before issuing the receipt.
export async function savePreference(input:PreferenceInput & Pick<PreferenceVersion,'assignmentUpdatedAt'|'lastChoice'>) {
  if(process.env.VIVO_CRM_PREFERENCES!=='1'||!validPreference(input)||
     input.channel==='other'||!Number.isSafeInteger(input.lastChoice)||input.lastChoice<0||
     typeof input.assignmentUpdatedAt!=='string'||!Number.isFinite(Date.parse(input.assignmentUpdatedAt)))return null;
  try{
    const ctx=await requireAuthContext();
    if(!ctx.roles.includes('advisor'))return null;
    const {client,assignmentUpdatedAt,lastChoice,command,request,brand,channel,purpose,reference}=input;
    const {data,error}=await ctx.supabase.rpc('crm_preference_record_v1',{
      p_input:{client,assignmentUpdatedAt,lastChoice,command,request,brand,channel,purpose,reference}
    });
    if(error||!data||data.saved!==true||data.request!==request||data.command!==command||
      data.brand!==brand||data.channel!==channel||data.purpose!==purpose||
      !Number.isSafeInteger(data.sequence)||data.sequence<=lastChoice)return null;
    return {command,sequence:Number(data.sequence)};
  }catch{return null;}
}

export async function verifyOutreach(client:number,member:number,version?:number,step?:'contact'|'launched'){
  // Legacy screens do not call this check. A tab opened while it was enabled
  // must not read a subsequent shutdown as approval.
  if(process.env.VIVO_CRM_PREFERENCES!=='1')return false;
  if(!Number.isSafeInteger(client)||client<=0||!Number.isSafeInteger(member)||member<=0)return false;
  try{
    const ctx=await requireAuthContext();
    if(!ctx.roles.includes('advisor'))return false;
    if(process.env.VIVO_B4_TASKS==='1' && process.env.VIVO_DAILY_TASKS==='1'){
      const {data,error}=await ctx.supabase.rpc('crm_b4_can_open_v1',{
        p_client:client,p_member:member,p_version:version??null,p_step:step??null
      });
      return !error && data===true;
    }
    if(version!==undefined)return false;
    const {data,error}=await ctx.supabase.rpc('crm_preference_check_v1',{
      p_client:client,p_member:member,p_channel:'whatsapp',p_purpose:'campaign',p_brand:'vivo'
    });
    return !error&&data===true;
  }catch{return false;}
}
