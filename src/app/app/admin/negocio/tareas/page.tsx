import { loadAgenda } from '@/lib/daily-tasks/server';
import type { Query } from '@/lib/daily-tasks/model';
import Planner from './Planner';
import PlaySchedule from './PlaySchedule';
import { loadPlayOptions } from './play-actions';

export const dynamic = 'force-dynamic';

export default async function DailyTasksPage({searchParams}: {searchParams: Promise<Query>}) {
  const result = await loadAgenda('admin', await searchParams);
  if (!result.data) return (
    <div className="mx-auto max-w-xl p-4 text-sm">
      <h1 className="text-xl font-bold">Tareas</h1>
      <p role="alert" className="my-4 text-amber-200">{result.error}</p>
      <a href="/app/admin/negocio/tareas" className="underline">Volver a consultar</a>
    </div>
  );
  const enabled = process.env.VIVO_B4_TASKS === '1' && process.env.VIVO_CRM_PREFERENCES === '1';
  return (
    <Planner data={result.data} actor={result.actor}>
      {enabled && <PlaySchedule key={result.actor} today={result.data.today} plays={await loadPlayOptions()} />}
    </Planner>
  );
}
