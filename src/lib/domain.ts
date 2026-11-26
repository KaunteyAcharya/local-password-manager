import { getDomain } from '../../vendor/tldts/index.esm.min.js';

export function domainOf(url: string): string {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    if (!/^https?:$/.test(u.protocol)) return '';
    return getDomain(u.hostname, { allowPrivateDomains: true }) ?? u.hostname;
  } catch { return ''; }
}
