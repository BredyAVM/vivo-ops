import { loadAgenda } from '@/lib/daily-tasks/server';
import type { Query } from '@/lib/daily-tasks/model';
import Agenda from './Agenda';
import { taskBrand } from '@/lib/daily-tasks/navigation';

export const dynamic = 'force-dynamic';

export default async function DailyTasksPage({searchParams}: {searchParams: Promise<Query>}) {
  const query = await searchParams;
  const result = await loadAgenda('advisor', query);
  if (!result.data) return (
    <div className="mx-auto max-w-xl p-4 text-sm">
      <h1 className="text-xl font-bold">Tareas</h1>
      <p role="alert" className="my-4 text-amber-200">{result.error}</p>
      <a href="/app/advisor/tasks" className="underline">Volver a consultar</a>
    </div>
  );
  const brand = taskBrand(query.brand);
  return <Agenda key={brand} initialBrand={brand} data={result.data}/>;
}
