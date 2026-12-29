import { loadAgenda } from '@/lib/daily-tasks/server';
import type { Query } from '@/lib/daily-tasks/model';
import Agenda from './Agenda';

export const dynamic = 'force-dynamic';

export default async function DailyTasksPage({searchParams}: {searchParams: Promise<Query>}) {
  const result = await loadAgenda('advisor', await searchParams);
  if (!result.data) return (
    <div className="mx-auto max-w-xl p-4 text-sm">
      <h1 className="text-xl font-bold">Tareas</h1>
      <p role="alert" className="my-4 text-amber-200">{result.error}</p>
      <a href="/app/advisor/tasks" className="underline">Volver a consultar</a>
    </div>
  );
  return <Agenda data={result.data}/>;
}
