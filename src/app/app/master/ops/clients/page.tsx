import Link from '@/components/navigation/ContextLink';
import BackLink, { ReturnContextField } from '@/components/navigation/BackLink';
import { safeAppReturnHref } from '@/lib/navigation/return-navigation';
import { redirect } from 'next/navigation';
import { getAuthContext, isMasterOrAdminRole, resolveHomePath } from '@/lib/auth';
import { clientCommercialTypeLabel } from '@/lib/clients/commercial-classification';
import { loadMasterClientDirectory } from './data';
import ClientContactEditor from './ClientContactEditor';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? '' : value ?? '';
const href = (q: string, id: number, returnTo: string | null) => '/app/master/ops/clients?' + new URLSearchParams({ q, client: String(id), ...(returnTo ? { returnTo } : {}) });

export default async function MasterClientsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getAuthContext();
  if (!ctx) redirect('/login');
  if (!isMasterOrAdminRole(ctx.roles)) redirect(resolveHomePath(ctx.roles));
  const params = await searchParams;
  const q = first(params.q).trim().slice(0, 120);
  const clientId = first(params.client) ? Number(first(params.client)) : null;
  const returnTo = safeAppReturnHref(first(params.returnTo));
  let data: Awaited<ReturnType<typeof loadMasterClientDirectory>> | null = null;
  let error = '';
  try { data = await loadMasterClientDirectory(q, clientId); }
  catch { error = 'No se pudo consultar Clientes. Revisa la búsqueda o recarga la página.'; }

  return <main className="min-h-screen bg-[#0B0B0D] px-3 py-5 text-[#F5F5F7] sm:px-5">
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-semibold">Clientes</h1><p className="mt-1 text-sm text-[#B7B7C2]">Máster · consulta y corrección de datos de contacto</p></div>
        <BackLink fallbackHref="/app/master/ops" className="inline-flex min-h-11 items-center rounded-xl border border-[#303040] px-3 text-sm">← Volver a Operación</BackLink>
      </header>
      <form action="/app/master/ops/clients" className="flex flex-col gap-2 rounded-2xl border border-[#242433] bg-[#121218] p-4 sm:flex-row sm:items-end">
        <ReturnContextField />
        <label className="block min-w-0 flex-1 text-sm text-[#B7B7C2]">Buscar cliente por nombre o teléfono
          <input name="q" defaultValue={q} minLength={2} maxLength={120} placeholder="Nombre, +58… o 0414…" className="mt-2 min-h-11 w-full rounded-xl border border-[#303040] bg-[#0B0B0D] px-3 text-sm outline-none focus:border-[#FEEF00]" />
        </label>
        <button className="min-h-11 rounded-xl bg-[#FEEF00] px-5 text-sm font-semibold text-black" type="submit">Buscar</button>
      </form>
      {error ? <p role="alert" className="rounded-xl border border-red-500/30 p-4 text-sm text-red-300">{error}</p> : null}
      <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section aria-label="Resultados de clientes" className="min-w-0 rounded-2xl border border-[#242433] bg-[#121218] p-4">
          <h2 className="text-sm font-semibold">Resultados</h2>
          {q.length < 2 ? <p className="mt-3 text-sm text-[#8A8A96]">Escribe al menos dos caracteres. El directorio se consulta solo al buscar.</p> : !data?.clients.length && !error ? <p className="mt-3 text-sm text-[#8A8A96]">No se encontraron clientes.</p> : null}
          <ul className="mt-2 divide-y divide-[#303040]">{data?.clients.map(client => <li key={client.id}>
            <Link href={href(q, client.id, returnTo) + '#ficha-cliente'} aria-current={clientId === client.id ? 'true' : undefined} className={'block rounded-lg px-2 py-3 hover:bg-[#20202B] ' + (clientId === client.id ? 'bg-[#20202B]' : '')}>
              <span className="block break-words text-sm font-medium">{client.full_name}</span><span className="mt-1 block text-xs text-[#B7B7C2]">{client.phone || 'Sin teléfono'}</span><span className="mt-1 block text-xs text-[#FEEF00]">Ver y editar datos →</span>
            </Link>
          </li>)}</ul>
          {data?.clients.length === 20 ? <p className="mt-3 text-xs text-[#8A8A96]">Mostrando hasta 20 coincidencias. Precisa el nombre o teléfono para acotar.</p> : null}
        </section>
        <section id="ficha-cliente" aria-label="Ficha del cliente" className="min-w-0 scroll-mt-4 rounded-2xl border border-[#242433] bg-[#121218] p-4 sm:p-5">
          {data?.client ? <>
            <div className="mb-4 border-b border-[#303040] pb-3"><h2 className="break-words font-semibold">{data.client.full_name}</h2><p className="mt-1 text-xs text-[#8A8A96]">{clientCommercialTypeLabel(data.client.client_type)} · {data.client.is_active === false ? 'Inactivo' : 'Activo'}</p></div>
            <ClientContactEditor key={data.client.id} client={data.client} reloadHref={href(q, data.client.id, returnTo)} />
          </> : <p className="text-sm text-[#8A8A96]">{clientId !== null && !error ? 'No se encontró la ficha solicitada.' : 'Selecciona un cliente para ver y corregir sus datos.'}</p>}
        </section>
      </div>
    </div>
  </main>;
}
