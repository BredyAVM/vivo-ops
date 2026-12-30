export const unavailable = 'No se pudo confirmar la disponibilidad para esta Jugada. Actualiza la ficha antes de contactar.';

export async function allowedOutreach(ids: number[], read: (batch: number[]) => Promise<unknown>) {
  const allowed = new Set<number>();
  const unique = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0))];
  // Bound each RPC and never interpret a partial response as permission.
  for (let start = 0; start < unique.length; start += 250) {
    const batch = unique.slice(start, start + 250);
    try {
      const data = await read(batch);
      if (!Array.isArray(data) || data.some(id => !batch.includes(id))) return null;
      for (const id of data) allowed.add(id);
    } catch { return null; }
  }
  return allowed;
}

// Reserve a blank tab during the user gesture. A denied or interrupted check
// must never leave a prefilled URL, a copied message or a recorded step.
export async function checkedOutreach(
  check: () => Promise<boolean>, url?: string,
): Promise<string | null> {
  let tab: Window | null = null;
  const blocked = 'No se pudo abrir WhatsApp. Revisa las ventanas emergentes y vuelve a intentarlo.';
  try {
    if (url) {
      tab = window.open('about:blank', '_blank');
      if (!tab || tab.closed) return blocked;
      tab.opener = null;
    }
    if (await check() !== true) { tab?.close(); return unavailable; }
    if (tab && url) {
      if (tab.closed) return blocked;
      tab.location.replace(url);
    }
    return null;
  } catch {
    tab?.close();
    return unavailable;
  }
}
