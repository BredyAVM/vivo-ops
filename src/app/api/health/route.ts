const healthResponseHeaders = { 'Cache-Control': 'no-store' };

export async function GET() {
  const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const apiKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!baseUrl || !apiKey) {
    return Response.json({ status: 'unavailable' }, { status: 503, headers: healthResponseHeaders });
  }

  const options = {
    headers: { apikey: apiKey },
    cache: 'no-store',
    signal: AbortSignal.timeout(3_000),
  } as const;

  // The REST probe exercises the database connection without returning any rows.
  const results = await Promise.allSettled([
    fetch(new URL('/auth/v1/health', baseUrl), options),
    fetch(new URL('/rest/v1/profiles?select=id&limit=0', baseUrl), { ...options, method: 'HEAD' }),
  ]);
  const healthy = results.every((result) => result.status === 'fulfilled' && result.value.ok);
  return Response.json({ status: healthy ? 'ok' : 'unavailable' }, {
    status: healthy ? 200 : 503,
    headers: healthResponseHeaders,
  });
}
