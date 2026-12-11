// Check a custodian's corporate action notice against the company's own filing. Reads an ISO 20022 seev.031 or a
// SWIFT MT564, finds the event in the feed (by FIGI or ticker, else by name, event type and dates), and compares every
// date, rate and ratio with what the feed read from the SEC filing, quoting the filing's words for each. Pure; the page
// /notice-check, POST /api/notice-check and the MCP tool check_corporate_action_notice share it.

import { parseXml, type XmlElement } from '../../bench/src/xml.ts';
import { evidence } from './evidence.ts';
import { EVENT_CODES, type CorporateAction, type EventType } from './types.ts';

export type Notice = {
  format: 'seev.031' | 'MT564';
  event: string | null;
  security: { isin?: string; ticker?: string; figi?: string; name?: string };
  dates: { record?: string; ex?: string; pay?: string; effective?: string; announced?: string };
  rate?: { amount: string; currency?: string };
  ratio?: { new: number; old: number };
  /** 1-based line of each field in the notice, by key (record, ex, pay, effective, rate, ratio, event). */
  lines: Record<string, number>;
};
export type FieldCheck = {
  key: string;
  label: string;
  notice: string | null;
  filing: string | null;
  status: 'agrees' | 'differs' | 'notice-only' | 'filing-only';
  /** The filing's words for the filing's value, when it states them. */
  said?: string;
  line?: number;
};
export type NoticeCheck = {
  ok: boolean;
  error?: string;
  notice?: Notice;
  match?: { event: CorporateAction; score: number; by: string };
  others?: CorporateAction[];
  fields: FieldCheck[];
  summary: { agrees: number; differs: number; missing: number };
};

const CODE_TYPE = Object.fromEntries(Object.entries(EVENT_CODES).map(([t, c]) => [c, t])) as Record<string, EventType>;
const ymd = (s: string) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);
const num = (s: string) => s.replace(',', '.').replace(/\.$/, '');

// ---- reading ---------------------------------------------------------------------------

function find(el: XmlElement, name: string): XmlElement | undefined {
  if (el.name === name) return el;
  for (const c of el.children) {
    const f = find(c, name);
    if (f) return f;
  }
  return undefined;
}
const all = (el: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] => {
  if (el.name === name) out.push(el);
  for (const c of el.children) all(c, name, out);
  return out;
};
/** The first date at or under an element (seev.031 nests them: RcrdDt/Dt, AnncmntDt/Dt/Dt). */
function dateIn(el: XmlElement | undefined): { v: string; line: number } | undefined {
  if (!el) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(el.text.trim())) return { v: el.text.trim().slice(0, 10), line: el.line };
  for (const c of el.children) {
    const d = dateIn(c);
    if (d) return d;
  }
  return undefined;
}

function readSeev031(xml: string): Notice | string {
  let root: XmlElement;
  try {
    root = parseXml(xml);
  } catch (e) {
    return `This is not well-formed XML: ${(e as Error).message}`;
  }
  const body = find(root, 'CorpActnNtfctn');
  if (!body) return 'This is XML but not a seev.031 corporate action notification (no CorpActnNtfctn).';
  const lines: Record<string, number> = {};
  const n: Notice = { format: 'seev.031', event: null, security: {}, dates: {}, lines };
  const evt = find(body, 'EvtTp');
  const code = evt ? find(evt, 'Cd') : undefined;
  if (code) { n.event = code.text.trim(); lines.event = code.line; }
  const sec = find(body, 'UndrlygScty');
  if (sec) {
    const isin = find(sec, 'ISIN');
    if (isin) n.security.isin = isin.text.trim();
    for (const o of all(sec, 'OthrId')) {
      const id = find(o, 'Id')?.text.trim();
      const tp = (find(o, 'Prtry') ?? find(o, 'Cd'))?.text.trim().toUpperCase();
      if (id && tp === 'TICKER') n.security.ticker = id;
      if (id && tp === 'FIGI') n.security.figi = id;
    }
    const desc = find(sec, 'Desc');
    if (desc) n.security.name = desc.text.trim();
  }
  for (const [key, tag] of [['record', 'RcrdDt'], ['ex', 'ExDvddDt'], ['effective', 'FctvDt'], ['announced', 'AnncmntDt'], ['pay', 'PmtDt']] as const) {
    const d = dateIn(find(body, tag));
    if (d) { n.dates[key] = d.v; lines[key] = d.line; }
  }
  const rate = find(body, 'GrssDvddRate') ?? find(body, 'PricVal');
  const amt = rate ? (rate.name === 'PricVal' ? rate : find(rate, 'Amt')) : undefined;
  if (amt) { n.rate = { amount: amt.text.trim(), currency: amt.attrs.Ccy }; lines.rate = amt.line; }
  const q1 = find(body, 'Qty1');
  const q2 = find(body, 'Qty2');
  if (q1 && q2) { n.ratio = { new: Number(q1.text), old: Number(q2.text) }; lines.ratio = q1.line; }
  return n;
}

function readMt564(text: string): Notice | string {
  const src = text.replace(/\r\n?/g, '\n');
  const lines: Record<string, number> = {};
  const n: Notice = { format: 'MT564', event: null, security: {}, dates: {}, lines };
  const rows = src.split('\n');
  const at = (i: number) => i + 1;
  const DATE: Record<string, keyof Notice['dates']> = { RDTE: 'record', XDTE: 'ex', PAYD: 'pay', EFFD: 'effective', ANOU: 'announced' };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].trim();
    let m: RegExpExecArray | null;
    if ((m = /^:22F::CAEV\/\/([A-Z]{4})/.exec(r))) { n.event = m[1]; lines.event = at(i); }
    else if ((m = /^:98A::([A-Z]{4})\/\/(\d{8})/.exec(r)) && DATE[m[1]]) { n.dates[DATE[m[1]]] = ymd(m[2]); lines[DATE[m[1]]] = at(i); }
    else if ((m = /^:92F::GRSS\/\/([A-Z]{3})([\d,]+)/.exec(r))) { n.rate = { amount: num(m[2]), currency: m[1] }; lines.rate = at(i); }
    else if ((m = /^:92A::GRSS\/\/([\d,]+)/.exec(r)) && !n.rate) { n.rate = { amount: num(m[1]) }; lines.rate = at(i); }
    else if ((m = /^:90B::OFFR\/\/ACTU\/([A-Z]{3})([\d,]+)/.exec(r))) { n.rate = { amount: num(m[2]), currency: m[1] }; lines.rate = at(i); }
    else if ((m = /^:92D::(?:NEWO|ADEX)\/\/([\d,]+)\/([\d,]+)/.exec(r))) { n.ratio = { new: Number(num(m[1])), old: Number(num(m[2])) }; lines.ratio = at(i); }
    else if ((m = /^:35B:(.*)$/.exec(r))) {
      const block = [m[1], ...rows.slice(i + 1, i + 5).map((x) => x.trim()).filter((x, k, a) => !x.startsWith(':') && a.slice(0, k).every((y) => !y.startsWith(':')))];
      const isin = /ISIN\s+([A-Z]{2}[A-Z0-9]{9}\d)/.exec(block[0]);
      if (isin) n.security.isin = isin[1];
      const ticker = block.map((b) => /^\/TS\/([A-Z0-9.-]{1,10})$/.exec(b)?.[1]).find(Boolean);
      if (ticker) n.security.ticker = ticker;
      const name = block.filter((b) => !/^ISIN\b/.test(b) && !/^\/[A-Z]{2}\//.test(b)).join(' ').trim();
      if (name) n.security.name = name;
    }
  }
  if (!n.event && !Object.keys(n.dates).length) return 'This looks like SWIFT text, but not an MT564 (no :22F::CAEV// event and no :98A: dates).';
  return n;
}

export function readNotice(text: string): Notice | string {
  const t = text.trim();
  if (!t) return 'Paste a seev.031 (ISO 20022 XML) or an MT564 (SWIFT).';
  if (t.startsWith('<')) return readSeev031(t);
  if (/:22F::CAEV\/\/|:98A::|\{2:[IO]564/.test(t)) return readMt564(t);
  return 'Paste a seev.031 (ISO 20022 XML) or an MT564 (SWIFT, with fields such as :22F::CAEV//DVCA and :98A::RDTE//).';
}

// ---- matching --------------------------------------------------------------------------

const STOP = new Set(['inc', 'corp', 'corporation', 'co', 'company', 'ltd', 'limited', 'plc', 'common', 'stock', 'shares', 'share', 'class', 'a', 'b', 'the', 'ordinary', 'american', 'depositary', 'holdings', 'group', 'nv', 'sa', 'ag', 'and', 'of']);
const words = (s: string) => s.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));

export function matchNotice(n: Notice, events: CorporateAction[]): { event: CorporateAction; score: number; by: string }[] {
  const type = n.event ? CODE_TYPE[n.event] : undefined;
  const nameW = new Set(words(n.security.name ?? ''));
  const dates = Object.values(n.dates).filter(Boolean) as string[];
  return events
    .map((e) => {
      let score = 0;
      const by: string[] = [];
      if (n.security.figi && e.company.figi === n.security.figi) { score += 100; by.push('FIGI'); }
      if (n.security.ticker && e.company.ticker?.toUpperCase() === n.security.ticker.toUpperCase()) { score += 100; by.push('ticker'); }
      const ew = words(e.company.name);
      const common = ew.filter((w) => nameW.has(w)).length;
      if (common && ew.length) { score += Math.round((60 * common) / ew.length); by.push('name'); }
      if (type && e.type === type) score += 15;
      const ed = Object.values(e.dates).filter(Boolean) as string[];
      const same = dates.filter((d) => ed.includes(d)).length;
      if (same) { score += 10 * same; by.push(`${same} date${same > 1 ? 's' : ''}`); }
      return { event: e, score, by: by.join(', ') };
    })
    .filter((x) => x.score >= 45 && x.by.split(', ').some((b) => b === 'FIGI' || b === 'ticker' || b === 'name'))
    .sort((a, b) => b.score - a.score);
}

// ---- comparing -------------------------------------------------------------------------

export function checkNotice(text: string, events: CorporateAction[], chosenId?: string): NoticeCheck {
  const empty = { agrees: 0, differs: 0, missing: 0 };
  const n = readNotice(text);
  if (typeof n === 'string') return { ok: false, error: n, fields: [], summary: empty };
  const ranked = matchNotice(n, events);
  const pick = chosenId ? ranked.find((r) => r.event.id === chosenId) ?? (events.find((e) => e.id === chosenId) ? { event: events.find((e) => e.id === chosenId)!, score: 0, by: 'chosen' } : undefined) : ranked[0];
  if (!pick)
    return { ok: false, notice: n, error: `No event in the feed matches this notice${n.security.name ? ` for ${n.security.name}` : ''}. The feed covers US-listed companies’ dividends, splits and mergers from recent SEC filings; a notice identified only by ISIN can’t be matched (US ISINs are licensed), so give a ticker or FIGI in OthrId, or the name.`, fields: [], summary: empty };
  const e = pick.event;
  const ev = evidence(e);
  const quoteOf = (tag: string) => {
    const p = ev.proofs.find((x) => x.tag === tag);
    if (!p?.spans.length) return undefined;
    const s = p.spans[0];
    const from = Math.max(0, ev.quote.lastIndexOf(' ', Math.max(0, s.start - 70)));
    const to = ev.quote.indexOf(' ', Math.min(ev.quote.length, s.end + 50));
    return `${from > 0 ? '…' : ''}${ev.quote.slice(from, to < 0 ? undefined : to).trim()}${to > 0 ? '…' : ''}`;
  };
  const fields: FieldCheck[] = [];
  const cmp = (key: string, label: string, notice: string | undefined, filing: string | undefined, tag: string, same = (a: string, b: string) => a === b) => {
    if (!notice && !filing) return;
    const status = notice && filing ? (same(notice, filing) ? 'agrees' : 'differs') : notice ? 'notice-only' : 'filing-only';
    fields.push({ key, label, notice: notice ?? null, filing: filing ?? null, status, said: filing ? quoteOf(tag) : undefined, line: n.lines[key] });
  };
  cmp('event', 'Event type', n.event ?? undefined, EVENT_CODES[e.type], 'EvtTp/Cd');
  cmp('record', 'Record date', n.dates.record, e.dates.record, 'RcrdDt');
  if (e.type === 'dividend' || n.dates.ex) cmp('ex', 'Ex-date', n.dates.ex, e.dates.ex, 'ExDvddDt');
  cmp('pay', 'Payment date', n.dates.pay, e.dates.pay, 'PmtDt');
  cmp('effective', 'Effective date', n.dates.effective, e.dates.effective, 'FctvDt');
  const rateTag = e.type === 'dividend' ? 'GrssDvddRate/Amt' : 'PricVal';
  cmp('rate', e.type === 'dividend' ? 'Rate per share' : 'Cash per share', n.rate?.amount, e.cash?.amount, rateTag, (a, b) => Number(a) === Number(b));
  if (n.rate?.currency || e.cash) cmp('currency', 'Currency', n.rate?.currency, e.cash?.currency, 'Ccy');
  cmp('ratio', 'Ratio (new for old)', n.ratio ? `${n.ratio.new} for ${n.ratio.old}` : undefined, e.ratio ? `${e.ratio.new} for ${e.ratio.old}` : undefined, 'Qty1');
  const summary = { agrees: fields.filter((f) => f.status === 'agrees').length, differs: fields.filter((f) => f.status === 'differs').length, missing: fields.filter((f) => f.status === 'filing-only').length };
  return { ok: true, notice: n, match: pick, others: ranked.filter((r) => r.event.id !== e.id).slice(0, 4).map((r) => r.event), fields, summary };
}

// ---- a sample ----------------------------------------------------------------------------

/** An MT564 for an event, as a custodian might send it, with chosen fields changed, to show what the check finds. */
export function sampleMt564(e: CorporateAction, change: Partial<CorporateAction['dates']> & { amount?: string } = {}): string {
  const d = { ...e.dates, ...change };
  const ymd8 = (s?: string) => s?.replace(/-/g, '');
  const amount = (change.amount ?? e.cash?.amount)?.replace('.', ',');
  return [
    '{1:F01CUSTUS33AXXX0000000000}{2:I564CLNTGB2LXXXXN}{4:',
    ':16R:GENL',
    `:20C::CORP//${e.id.slice(0, 16).toUpperCase()}`,
    ':20C::SEME//NOTICE0001',
    ':23G:NEWM',
    `:22F::CAEV//${EVENT_CODES[e.type]}`,
    ':22F::CAMV//MAND',
    ':16S:GENL',
    ':16R:USECU',
    `:35B:${e.company.name.toUpperCase().slice(0, 35)}`,
    ...(e.company.ticker ? [`/TS/${e.company.ticker}`] : []),
    ':16S:USECU',
    ':16R:CADETL',
    ...(d.ex && e.type === 'dividend' ? [`:98A::XDTE//${ymd8(d.ex)}`] : []),
    ...(d.record ? [`:98A::RDTE//${ymd8(d.record)}`] : []),
    ...(d.effective ? [`:98A::EFFD//${ymd8(d.effective)}`] : []),
    ':16S:CADETL',
    ':16R:CAOPTN',
    ':13A::CAON//001',
    `:22F::CAOP//${e.ratio ? 'SECU' : 'CASH'}`,
    ...(d.pay ? [`:98A::PAYD//${ymd8(d.pay)}`] : []),
    ...(e.type === 'dividend' && amount ? [`:92F::GRSS//${e.cash!.currency}${amount}`] : []),
    ...(e.ratio ? [`:92D::NEWO//${e.ratio.new},/${e.ratio.old},`] : []),
    ':16S:CAOPTN',
    '-}',
  ].join('\n');
}
