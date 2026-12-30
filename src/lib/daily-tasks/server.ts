import 'server-only';
import { notFound } from 'next/navigation';
import { getAuthContext } from '@/lib/auth';
import { dailyRange, decodeAgenda, type Query, type Scope } from './model';

export const dailyTasksEnabled = () => process.env.VIVO_DAILY_TASKS === '1';

export async function loadAgenda(scope: Scope, query: Query) {
  if (!dailyTasksEnabled()) notFound();
  const ctx = await getAuthContext();
  if (!ctx?.roles.includes(scope)) notFound();
  const range = dailyRange(scope, query);
  if (!range) return { error: 'Elige un período válido de hasta 93 días.' } as const;
  try {
    const linked = process.env.VIVO_B4_TASKS === '1' && process.env.VIVO_DAILY_TASKS === '1' && process.env.VIVO_CRM_PREFERENCES === '1';
    const { data, error } = await ctx.supabase.rpc(linked ? 'crm_b4_agenda_v1' : 'advisor_daily_tasks_v1', {
      p_request: { op: 'list', scope, from: range.from, until: range.until },
    });
    const result = !error && decodeAgenda(data, scope, ctx.user.id, range);
    if (result) return { data: result, actor: ctx.user.id } as const;
  } catch {
    // An interrupted read must not be interpreted as an empty agenda.
  }
  return { error: 'No pudimos verificar tus tareas. Vuelve a consultar antes de continuar.' } as const;
}
