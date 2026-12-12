// Domain trust (HANDOVER features §29): can a reader, a wallet or an AI agent trust that a page or an email really
// comes from the issuer? A spoofed issuer domain is how a fake token contract or a fake dividend notice gets in.
// Reads public DNS over DNS-over-HTTPS (the same answers in a browser and on the server) and, server-side only, the
// site's HTTPS headers and /.well-known/security.txt. The checks are pure (`domainChecks`); `gatherDomain` fetches.
// Used by /domain-trust, POST /api/domain-trust, the MCP tool check_domain_trust and the AI-readiness audit.

import type { Check, Level } from './audit.ts';

// Two-label public suffixes, so "investor.example.co.uk" has the registrable domain "example.co.uk". Not the whole
// Public Suffix List: the common ones for listed companies and fund issuers. Anything else counts the last two labels.
const TWO_LABEL = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'plc.uk', 'ltd.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.kr', 'com.sg', 'com.hk', 'com.cn',
  'com.br', 'com.mx', 'co.za', 'co.in', 'co.il', 'com.tr', 'com.tw', 'com.my', 'co.id', 'com.ar', 'com.co', 'com.pe', 'com.ph', 'com.vn', 'com.ua',
]);

/** "investor.example.co.uk" → "example.co.uk". */
export function apexOf(host: string): string {
  const l = host.toLowerCase().replace(/\.$/, '').split('.');
  if (l.length <= 2) return l.join('.');
  return l.slice(TWO_LABEL.has(l.slice(-2).join('.')) ? -3 : -2).join('.');
}

/** A domain or URL as typed → its host name, or an error. Public names only (no IPs, no local names). */
export function hostOf(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 500) return { error: 'Give a domain, such as investor.example.com, or a page’s address.' };
  let h: string;
  try {
    h = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`).hostname.toLowerCase();
  } catch {
    return { error: 'That is not a domain or a web address.' };
  }
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[') || /(^|\.)(localhost|local|internal|lan|home|arpa|test|invalid|example)$/.test(h))
    return { error: 'Give a public domain, not an IP address or a local name.' };
  return h;
}

// ---- what is gathered ----------------------------------------------------------------------

export type Dns = { status: number; ad: boolean; answers: { type: number; data: string }[] } | null;
export type DomainFacts = {
  host: string;
  apex: string;
  /** DS records for the apex at its parent: the zone's DNSSEC is anchored there. */
  ds: Dns;
  /** The host's A/AAAA lookup through a validating resolver: `ad` says the answer was validated. */
  addr: Dns;
  /** CAA from the host up to the apex: the first name with any (that is the set that applies). */
  caa: { at: string; records: string[] } | null;
  mx: Dns;
  /** The apex's TXT records (SPF lives there). */
  txt: Dns;
  /** _dmarc.<apex> TXT. */
  dmarc: Dns;
  /** Server side only: the HTTPS answer's Strict-Transport-Security, or null when not fetched. */
  https: { ok: boolean; status: number; hsts: string | null } | null;
  /** Server side only: /.well-known/security.txt, or null when not fetched. */
  securityTxt: { status: number; text: string | null } | null;
};

const TYPE = { A: 1, MX: 15, TXT: 16, AAAA: 28, DS: 43, CAA: 257 } as const;
export const DOH = 'https://cloudflare-dns.com/dns-query';

/** One DNS question over DNS-over-HTTPS (JSON), asking for DNSSEC validation. null when the resolver can't be reached. */
export async function doh(name: string, type: keyof typeof TYPE, f: typeof fetch = fetch): Promise<Dns> {
  const r = await f(`${DOH}?name=${encodeURIComponent(name)}&type=${type}&do=true`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r || !r.ok) return null;
  const j = (await r.json().catch(() => null)) as { Status?: number; AD?: boolean; Answer?: { type: number; data: string }[] } | null;
  if (!j || typeof j.Status !== 'number') return null;
  return { status: j.Status, ad: !!j.AD, answers: (j.Answer ?? []).map((a) => ({ type: a.type, data: String(a.data) })) };
}

const ofType = (d: Dns, t: number) => (d?.answers ?? []).filter((a) => a.type === t).map((a) => a.data);
const unquote = (s: string) => s.replace(/^"|"$/g, '').replace(/"\s*"/g, '');

/** Everything the checks need. `web` false (the browser) skips the HTTPS and security.txt reads, which need CORS. */
export async function gatherDomain(host: string, opts: { f?: typeof fetch; web?: boolean } = {}): Promise<DomainFacts> {
  const f = opts.f ?? fetch;
  const apex = apexOf(host);
  const labels = host.split('.');
  const climb = labels.slice(0, Math.max(1, labels.length - apex.split('.').length + 1)).map((_, i) => labels.slice(i).join('.'));
  const [ds, addr, mx, txt, dmarc, ...caas] = await Promise.all([
    doh(apex, 'DS', f),
    doh(host, 'A', f),
    doh(apex, 'MX', f),
    doh(apex, 'TXT', f),
    doh(`_dmarc.${apex}`, 'TXT', f),
    ...climb.map((n) => doh(n, 'CAA', f)),
  ]);
  const hit = climb.findIndex((_, i) => ofType(caas[i], TYPE.CAA).length);
  const caa = hit >= 0 ? { at: climb[hit], records: ofType(caas[hit], TYPE.CAA) } : caas.every((c) => c) ? { at: apex, records: [] } : null;
  let https: DomainFacts['https'] = null;
  let securityTxt: DomainFacts['securityTxt'] = null;
  if (opts.web) {
    const ua = { 'user-agent': 'IoMarkets-Domain-Trust/1.0 (+https://iomarkets.tech/domain-trust)' };
    const [p, s] = await Promise.all([
      f(`https://${host}/`, { redirect: 'manual', headers: ua, signal: AbortSignal.timeout(10_000) }).catch(() => null),
      f(`https://${host}/.well-known/security.txt`, { redirect: 'follow', headers: ua, signal: AbortSignal.timeout(10_000) }).catch(() => null),
    ]);
    // Run on iomarkets.tech for iomarkets.tech itself, this sees the Pages header, not the zone's HSTS setting
    // that browsers get (features §29): only a self-check is affected.
    https = p ? { ok: true, status: p.status, hsts: p.headers.get('strict-transport-security') } : { ok: false, status: 0, hsts: null };
    const body = s && s.ok ? (await s.text().catch(() => '')).slice(0, 20_000) : null;
    securityTxt = { status: s?.status ?? 0, text: body && !/^\s*<(!doctype|html)/i.test(body) ? body : null };
  }
  return { host, apex, ds, addr, caa, mx, txt, dmarc, https, securityTxt };
}

// ---- the checks -----------------------------------------------------------------------------

export type DomainTrust = { host: string; apex: string; checks: Check[]; grade: { pass: number; warn: number; fail: number; score: number } };

export function domainChecks(d: DomainFacts): DomainTrust {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  // DNSSEC: signed at the parent (DS), and the answer validates. SERVFAIL with a DS present means a broken chain.
  if (!d.ds || !d.addr) add({ id: 'dnssec', title: 'DNSSEC', level: 'info', detail: 'The DNS resolver could not be reached, so DNSSEC was not checked.' });
  else if (d.addr.status === 2 && ofType(d.ds, TYPE.DS).length)
    add({ id: 'dnssec', title: 'DNSSEC', level: 'fail', detail: `${d.apex} publishes a DS record but its answers don’t validate (SERVFAIL): validating resolvers can’t reach the site at all.`, fix: 'Re-sign the zone or remove the stale DS record at the registrar.' });
  else if (ofType(d.ds, TYPE.DS).length && d.addr.ad)
    add({ id: 'dnssec', title: 'DNSSEC', level: 'pass', detail: `${d.apex} is signed (DS at the registry) and ${d.host}’s answers validate, so a forged DNS answer can’t send readers or agents to an impostor.` });
  else if (ofType(d.ds, TYPE.DS).length)
    add({ id: 'dnssec', title: 'DNSSEC', level: 'warn', detail: `${d.apex} has a DS record, but ${d.host}’s answer was not validated.`, fix: 'Check that the zone is signed with the key the DS record names.' });
  else
    add({ id: 'dnssec', title: 'DNSSEC', level: 'warn', detail: `${d.apex} is not signed (no DS record at the registry): DNS answers for it can be forged, so a reader or an agent can be sent to a look-alike site.`, fix: 'Turn on DNSSEC at the DNS host and add its DS record at the registrar (with Cloudflare as both, one switch).' });

  // CAA: which certificate authorities may issue for the name.
  if (!d.caa) add({ id: 'caa', title: 'Certificate authorities (CAA)', level: 'info', detail: 'CAA could not be read.' });
  else if (d.caa.records.length) {
    const issuers = [...new Set(d.caa.records.map((r) => /issue(?:wild)?\s+"?([^";\s]*)/i.exec(r)?.[1]).filter((x): x is string => !!x))];
    add({ id: 'caa', title: 'Certificate authorities (CAA)', level: 'pass', detail: `${d.caa.at} names who may issue its certificates${issuers.length ? `: ${issuers.join(', ')}` : ''}, so no other authority should issue one for an impostor.` });
  } else add({ id: 'caa', title: 'Certificate authorities (CAA)', level: 'warn', detail: `No CAA record ${d.host === d.apex ? `for ${d.apex}` : `from ${d.host} up to ${d.apex}`}: any certificate authority may issue a certificate for it.`, fix: `Add CAA records for the authorities you use, e.g. ${d.apex}. CAA 0 issue "letsencrypt.org".` });

  // Email: DMARC (who may send as the domain, and what to do with forgeries) and SPF.
  const dm = ofType(d.dmarc, TYPE.TXT).map(unquote).find((t) => /^v=DMARC1/i.test(t));
  const sendsMail = ofType(d.mx, TYPE.MX).some((m) => !/^0 \.$/.test(m));
  if (!d.dmarc) add({ id: 'dmarc', title: 'Forged email (DMARC)', level: 'info', detail: 'DMARC could not be read.' });
  else if (!dm)
    add({ id: 'dmarc', title: 'Forged email (DMARC)', level: 'fail', detail: `No DMARC record at _dmarc.${d.apex}: anyone can send email as @${d.apex}, such as a fake dividend notice or a "new wallet address", and receivers have no rule to reject it.`, fix: `Publish _dmarc.${d.apex} TXT "v=DMARC1; p=reject; rua=mailto:dmarc@${d.apex}" (start with p=quarantine if unsure).` });
  else {
    const p = /;\s*p=(\w+)/i.exec(dm)?.[1]?.toLowerCase();
    const lvl: Level = p === 'reject' || p === 'quarantine' ? 'pass' : 'warn';
    add({ id: 'dmarc', title: 'Forged email (DMARC)', level: lvl, detail: lvl === 'pass' ? `DMARC asks receivers to ${p} email that fails the domain’s checks.` : `DMARC is published but with p=${p ?? 'none'}: forged email as @${d.apex} is reported, not stopped.`, ...(lvl === 'pass' ? {} : { fix: 'Move to p=quarantine, then p=reject, once the reports show only your own senders.' }) });
  }
  const spf = ofType(d.txt, TYPE.TXT).map(unquote).find((t) => /^v=spf1\b/i.test(t));
  if (d.txt)
    add(spf
      ? { id: 'spf', title: 'Who may send its email (SPF)', level: /[-~]all\b/.test(spf) ? 'pass' : 'warn', detail: /[-~]all\b/.test(spf) ? `SPF lists the servers allowed to send as @${d.apex} and ends with ${/-all/.test(spf) ? '-all (others fail)' : '~all (others soft-fail)'}.` : `SPF is published but ends with ${/\?all|\+all/.exec(spf)?.[0] ?? 'no "all" rule'}, so it doesn’t tell receivers to distrust other senders.`, ...(/[-~]all\b/.test(spf) ? {} : { fix: 'End the SPF record with -all (or ~all).' }) }
      : { id: 'spf', title: 'Who may send its email (SPF)', level: sendsMail ? 'warn' : 'warn', detail: sendsMail ? `No SPF record for ${d.apex}, though it receives email: receivers can’t tell its servers from a forger’s.` : `No SPF record, and ${d.apex} has no mail servers: say so, so no one can send as it.`, fix: sendsMail ? 'Publish an SPF record listing your mail servers, ending with -all.' : `Publish ${d.apex} TXT "v=spf1 -all" and a null MX ("0 .").` });

  // The web: HSTS, and a way to report a problem.
  if (d.https) {
    if (!d.https.ok) add({ id: 'hsts', title: 'HTTPS only (HSTS)', level: 'warn', detail: `https://${d.host}/ did not answer, so HSTS was not checked.` });
    else {
      const age = Number(/max-age=(\d+)/i.exec(d.https.hsts ?? '')?.[1] ?? 0);
      add(age >= 15_552_000
        ? { id: 'hsts', title: 'HTTPS only (HSTS)', level: 'pass', detail: `Browsers are told to use only HTTPS for ${Math.round(age / 86400)} days${/includesubdomains/i.test(d.https.hsts!) ? ', subdomains included' : ''}, so a network attacker can’t downgrade a visit.` }
        : { id: 'hsts', title: 'HTTPS only (HSTS)', level: 'warn', detail: d.https.hsts ? `HSTS is set for only ${Math.round(age / 86400)} days.` : `https://${d.host}/ sends no Strict-Transport-Security header: a first visit can be downgraded to plain HTTP.`, fix: 'Send Strict-Transport-Security: max-age=31536000; includeSubDomains.' });
    }
  }
  if (d.securityTxt) {
    const t = d.securityTxt.text;
    const contact = t ? /^contact:\s*(\S+)/im.exec(t)?.[1] : undefined;
    const exp = t ? /^expires:\s*(\S+)/im.exec(t)?.[1] : undefined;
    const expired = exp ? Date.parse(exp) < Date.now() : false;
    add(contact && !expired
      ? { id: 'security-txt', title: 'Where to report a fake (security.txt)', level: 'pass', detail: `/.well-known/security.txt says where to report a problem: ${contact}.` }
      : { id: 'security-txt', title: 'Where to report a fake (security.txt)', level: 'warn', detail: contact ? `/.well-known/security.txt expired on ${exp}.` : 'No /.well-known/security.txt: someone who finds an impostor site or a fake token has no stated place to report it.', fix: 'Publish /.well-known/security.txt with Contact: and Expires: lines (RFC 9116).' });
  }

  const pass = checks.filter((c) => c.level === 'pass').length;
  const warn = checks.filter((c) => c.level === 'warn').length;
  const fail = checks.filter((c) => c.level === 'fail').length;
  const scored = pass + warn + fail;
  return { host: d.host, apex: d.apex, checks, grade: { pass, warn, fail, score: scored ? Math.round((100 * (pass + warn / 2)) / scored) : 0 } };
}

/** The issuers' own domains behind the Tokenized Asset Map's sources (OpenFIGI and other references left out). */
export function issuerDomains(entries: { security: { issuer: string }; sources?: { url: string; kind?: string }[] }[]): { apex: string; host: string; issuers: string[] }[] {
  const by = new Map<string, { host: string; issuers: Set<string> }>();
  for (const e of entries)
    for (const s of e.sources ?? []) {
      if (s.kind === 'openfigi') continue;
      let host: string;
      try {
        host = new URL(s.url).hostname;
      } catch {
        continue;
      }
      const apex = apexOf(host);
      const cur = by.get(apex) ?? { host: apex, issuers: new Set<string>() };
      cur.issuers.add(e.security.issuer);
      by.set(apex, cur);
    }
  return [...by].map(([apex, v]) => ({ apex, host: v.host, issuers: [...v.issuers] })).sort((a, b) => a.apex.localeCompare(b.apex));
}

/** issuerDomains(ENTRIES), written out so the /domain-trust page doesn't load the whole map (a test keeps them equal). */
export const ASSET_MAP_ISSUER_DOMAINS: { apex: string; issuers: string[] }[] = [
  { apex: 'circle.com', issuers: ['Circle'] },
  { apex: 'franklintempleton.com', issuers: ['Franklin Templeton'] },
  { apex: 'ondo.finance', issuers: ['Ondo Finance', 'Ondo Global Markets'] },
  { apex: 'spiko.io', issuers: ['Spiko'] },
  { apex: 'superstate.com', issuers: ['Superstate'] },
  { apex: 'xstocks.fi', issuers: ['Backed (xStocks)'] },
];
