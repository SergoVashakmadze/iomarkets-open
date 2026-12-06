// The URL rule for everything this folder fetches. Its own file so the command line needs nothing else.

/** A public http(s) URL a visitor may ask the site to read: no IP literals, no localhost, no credentials, no odd ports. */
export function checkUrl(raw: unknown): URL | { error: string } {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2000) return { error: 'Give the page’s address, such as https://investor.example.com/dividends.' };
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return { error: 'That is not a web address.' };
  }
  if (!/^https?:$/.test(u.protocol)) return { error: 'Only http and https pages.' };
  if (u.username || u.password) return { error: 'No user names or passwords in the address.' };
  if (u.port && !['80', '443'].includes(u.port)) return { error: 'Only the standard ports.' };
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[') || /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h)) return { error: 'Give a public site’s name, not an IP address or a local name.' };
  return u;
}
