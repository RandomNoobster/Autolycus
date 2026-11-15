/**
 * Builds in-app navigation URLs so query strings match what each route reads.
 * Raid Targets and Nuke Targets keep the attacker nation (their filters come from storage);
 * other pages keep only their own params.
 */

/** Params from old bot links and the OAuth round trip; no page reads them. */
const TRANSIENT_PARAMS = ['token', 'code', 'auto', 'redirect'];

function withSearch(pathname: string, params: URLSearchParams): string {
  const q = params.toString();
  return `${pathname}${q ? `?${q}` : ''}`;
}

export function internalNavPath(pathname: string, search: string): string {
  const sp = new URLSearchParams(search);
  TRANSIENT_PARAMS.forEach((key) => sp.delete(key));

  if (pathname === '/raids' || pathname === '/nuke-targets') {
    // Only the nation travels: both pages use the same filter key names (beige, maxWars,
    // scoreMode...), so carrying them would replace the other page's saved filters. Each page
    // restores its own filters from storage, which they are saved to on every change.
    const next = new URLSearchParams();
    const nation = sp.get('attackerNationId');
    if (nation) next.set('attackerNationId', nation);
    // The Nuke page's per-nation damage override (only that page writes it).
    const satellite = sp.get('guidingSatellite');
    if (pathname === '/nuke-targets' && satellite) next.set('guidingSatellite', satellite);
    return withSearch(pathname, next);
  }

  if (pathname === '/builds') {
    const next = new URLSearchParams();
    const nation = sp.get('nationId') || sp.get('nation_id') || sp.get('attackerNationId');
    if (nation) next.set('nationId', nation);
    return withSearch(pathname, next);
  }

  if (pathname === '/damage') {
    const next = new URLSearchParams();
    const n1 = sp.get('nation1');
    const n2 = sp.get('nation2');
    if (n1) next.set('nation1', n1);
    if (n2) next.set('nation2', n2);
    return withSearch(pathname, next);
  }

  return pathname;
}
