'use server';

import { requireAdminContext } from '@/lib/auth';
import { decodeEffectiveness, type EffectivenessTarget } from '@/lib/crm/play-effectiveness';

export async function readEffectiveness(target:EffectivenessTarget) {
  const unavailable = {ok:false as const, message:'No se pudo verificar la comparación. Vuelve a consultar.'};
  if (process.env.VIVO_PLAY_GROUPS!=='1' || process.env.VIVO_B6_EFFECTIVENESS!=='1') return unavailable;
  const ctx=await requireAdminContext();
  if (!target || typeof target!=='object') return unavailable;
  const byPlay = 'play' in target;
  if (byPlay ? (!Number.isSafeInteger(target.play) || target.play<1 || 'draft' in target)
    : (typeof target.draft!=='string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(target.draft)
      || !Number.isSafeInteger(target.version) || target.version<1)) return unavailable;
  try {
    const {data,error}=await ctx.supabase.rpc('crm_b6_effectiveness_v1',
      byPlay ? {p_play_id:target.play} : {p_draft:target.draft,p_version:target.version});
    if (error) return unavailable;
    if (data===null && !byPlay) return {ok:false as const,message:'Esta versión todavía no tiene una tanda cerrada.'};
    const report=decodeEffectiveness(data);
    return report ? {ok:true as const, report} : unavailable;
  } catch {
    return unavailable;
  }
}
