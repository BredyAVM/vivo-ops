import { loadAgenda } from '@/lib/daily-tasks/server';
import type { Query } from '@/lib/daily-tasks/model';
import Planner from './Planner';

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
  return <Planner data={result.data} actor={result.actor}/>;
}
