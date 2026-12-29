'use server';

import { getAuthContext } from '@/lib/auth';
import { isTaskChange, type TaskChange } from '@/lib/daily-tasks/model';
import { dailyTasksEnabled } from '@/lib/daily-tasks/server';

export async function saveDailyTask(input: TaskChange): Promise<{ok: boolean; message: string}> {
  const rejected = { ok: false, message: 'Acción no disponible. Revisa tu sesión y actualiza la agenda.' };
  if (!dailyTasksEnabled()) return rejected;
  if (!isTaskChange(input)) return { ok: false, message: 'Revisa la fecha y el texto. Evita teléfonos, correos y enlaces.' };
  try {
    const ctx = await getAuthContext();
    if (!ctx?.roles.includes(input.op === 'complete' ? 'advisor' : 'admin')) return rejected;
    const { data, error } = await ctx.supabase.rpc('advisor_daily_tasks_v1', { p_request: input });
    if (!error && data?.ok === true) {
      const labels = { create: 'Tarea asignada.', complete: 'Tarea completada.', move: 'Tarea reprogramada.', withdraw: 'Tarea retirada.' };
      return { ok: true, message: labels[input.op] };
    }
  } catch {
    // Retry the original request ID. The first transaction may already have committed.
  }
  return { ok: false, message: 'No se pudo confirmar el cambio. Revisa la agenda o reintenta la misma acción.' };
}
