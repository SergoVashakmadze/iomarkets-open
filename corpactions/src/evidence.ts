// Where every field of an event's seev.031 came from: the words in the filing that state it (start and end offsets
// in source.quote), the filing's own record (when it was filed), a rule (the ex-date under T+1), reference data (the
// FIGI, the ticker) or the feed's fixed choices (the same in every notice). Plus checks a reader would make: a record
// date before the announcement, a payment before the record date, a value that is not in the quote. Pure; the page
// /filing-evidence and the MCP tool get_corporate_action use it.

import { toSeev031, eventRef } from './seev031.ts';
import { EVENT_CODES, type CorporateAction } from './types.ts';

export type Origin = 'quote' | 'filing' | 'rule' | 'reference' | 'fixed';
export type Span = { start: number; end: number };
export type Proof = {
  /** The element in the seev.031, as people read it. */
  label: string;
  tag: string;
  value: string;
  origin: Origin;
  /** Where the quote says it (empty when it doesn't). */
  spans: Span[];
  why: string;
  /** 1-based line of the value in the XML. */
  line: number;
  /** Set when a reader should look again. */
  warn?: string;
};
export type Evidence = { xml: string; quote: string; proofs: Proof[]; warnings: string[]; counts: Record<Origin, number> };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every way a filing writes a date: "December 31, 2026", "Dec. 31", "31 December 2026", "12/31/2026", "2026-12-31". */
export function dateSpans(quote: string, iso: string): Span[] {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return [];
  const full = MONTHS[m - 1];
  const mon = `(?:${full}|${full.slice(0, 3)}\\.?${full === 'September' ? '|Sept\\.?' : ''})`;
  const day = `0?${d}(?:st|nd|rd|th)?`;
  const year = `(?:,?\\s+${y})?`;
  const res = [
    new RegExp(`\\b${mon}\\s+${day}${year}(?![\\d])`, 'gi'),
    new RegExp(`\\b${day}\\s+${mon}${year}(?![\\d])`, 'gi'),
    new RegExp(`\\b0?${m}/0?${d}/(?:${y}|${String(y).slice(2)})\\b`, 'g'),
    new RegExp(`\\b${iso}\\b`, 'g'),
  ];
  return spansOf(quote, res);
}

function spansOf(quote: string, res: RegExp[]): Span[] {
  const out: Span[] = [];
  for (const re of res) for (const m of quote.matchAll(re)) out.push({ start: m.index!, end: m.index! + m[0].length });
  // Longest first, then drop any span inside another.
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  return out.filter((s, i) => !out.some((o, j) => j !== i && o.start <= s.start && o.end >= s.end && (o.end - o.start > s.end - s.start || j < i)));
}

/** "$0.25", "0.25", "25 cents", "$.25". */
export function amountSpans(quote: string, amount: string): Span[] {
  const n = Number(amount);
  if (!Number.isFinite(n)) return [];
  const plain = amount.replace(/0+$/, '').replace(/\.$/, '');
  const variants = new Set([amount, plain, n.toFixed(2), n.toString()]);
  const res = [...variants].map((v) => new RegExp(`(?:[$€£]\\s?|\\b(?:US\\$|USD|EUR|GBP|CAD)\\s?)?${esc(v).replace(/^0\\\./, '0?\\.')}(?!\\d)`, 'g'));
  if (n < 1) res.push(new RegExp(`\\b${esc(String(Math.round(n * 10000) / 100))}\\s*cents?\\b`, 'gi'));
  return spansOf(quote, res);
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const num = (n: number) => `(?:${n}${WORDS[n] ? `|${WORDS[n]}` : ''}${n >= 1000 ? `|${n.toLocaleString('en-US')}` : ''})`;

/** "8-for-1", "eight-for-one", "1-for-10", "8:1", "one (1) new share for every ten (10)". */
export function ratioSpans(quote: string, r: { new: number; old: number }): Span[] {
  const a = num(r.new);
  const b = num(r.old);
  return spansOf(quote, [
    new RegExp(`\\b${a}(?:\\s*\\(\\d+\\))?[-\\s]+for[-\\s]+${b}(?:\\s*\\(\\d+\\))?\\b`, 'gi'),
    new RegExp(`\\b${r.new}\\s*:\\s*${r.old}\\b`, 'g'),
    new RegExp(`\\b${a}(?:\\s*\\(\\d+\\))?\\s+(?:new\\s+)?shares?[^.]{0,60}?\\b(?:every|each)\\s+${b}\\b`, 'gi'),
    // "every five (5) issued shares ... combined into one (1) share"
    new RegExp(`\\b(?:every|each)\\s+${b}(?:\\s*\\(\\d+\\))?\\s[^.]{0,120}?\\b(?:into|for|become|becomes)\\s+${a}\\b(?:\\s*\\(\\d+\\))?`, 'gi'),
  ]);
}

const KEYWORDS: Record<CorporateAction['type'], RegExp> = {
  dividend: /\b(?:cash\s+)?dividends?\b|\bdistributions?\b/gi,
  split: /\b(?:forward\s+)?(?:stock|share)\s+split\b|\bsplit\b/gi,
  'reverse-split': /\breverse\s+(?:stock\s+|share\s+)?split\b/gi,
  merger: /\bmerger\b|\bacquir(?:e|ed|es|ing|ition)\b|\bmerge\b/gi,
};

/** The record dates a sentence states: "holders of record as of/on/at the close of business on <date>". */
function recordDatesIn(quote: string): string[] {
  const out: string[] = [];
  const re = /\bof\s+record\b(?:\s+(?:as\s+of|on|at)\b)?(?:\s+the\s+close\s+of\s+business(?:\s+on)?)?\s*(?:,\s*)?([A-Z][a-z]{2,8}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)/g;
  for (const m of quote.matchAll(re)) out.push(m[1]);
  return out;
}

export function evidence(e: CorporateAction): Evidence {
  const xml = toSeev031(e);
  const quote = e.source.quote;
  const xmlLines = xml.split('\n');
  /** The line holding value inside the element tag (the first such element after `after`, when given). */
  const lineOf = (tag: string, value: string, after?: string) => {
    let from = 0;
    if (after) from = Math.max(0, xmlLines.findIndex((l) => l.includes(`<${after}>`)));
    const at = xmlLines.findIndex((l, i) => i >= from && l.includes(`<${tag}`));
    if (at < 0) return 0;
    const v = xmlLines.findIndex((l, i) => i >= at && l.includes(value));
    return (v >= 0 ? v : at) + 1;
  };
  const proofs: Proof[] = [];
  const warnings: string[] = [];
  const add = (p: Proof) => proofs.push(p);
  const quoted = (label: string, tag: string, value: string, spans: Span[], said: string, line: number) =>
    add({ label, tag, value, origin: spans.length ? 'quote' : 'filing', spans, line, why: spans.length ? said : 'Read from the filing, but these words are not in the quoted sentence (it may come from a table or another part of the document).', ...(spans.length ? {} : { warn: `${label} (${value}) is not in the quoted words.` }) });

  // The event itself.
  const kw = spansOf(quote, [KEYWORDS[e.type]]);
  add({ label: 'Event type', tag: 'EvtTp/Cd', value: EVENT_CODES[e.type], origin: kw.length ? 'quote' : 'filing', spans: kw, line: lineOf('EvtTp', EVENT_CODES[e.type]), why: `${EVENT_CODES[e.type]} is the ISO code for what the filing describes.` });
  add({ label: 'Announcement date', tag: 'AnncmntDt', value: e.dates.announced, origin: 'filing', spans: dateSpans(quote, e.dates.announced), line: lineOf('AnncmntDt', e.dates.announced), why: `The day the ${e.source.form} was filed with the SEC (EDGAR’s record, accession ${e.source.accession}).` });

  const dateFields: [keyof CorporateAction['dates'], string, string][] = [['effective', 'FctvDt', 'Effective date'], ['record', 'RcrdDt', 'Record date'], ['ex', 'ExDvddDt', 'Ex-dividend date']];
  for (const [k, tag, label] of dateFields) {
    const v = e.dates[k];
    if (!v || (k === 'ex' && e.type !== 'dividend')) continue;
    if (k === 'ex' && e.exDateRule) {
      add({ label, tag, value: v, origin: 'rule', spans: [], line: lineOf(tag, v), why: 'The filing gives no ex-date. Under the US T+1 settlement cycle (since 28 May 2024) the ex-date is the record date.' });
      continue;
    }
    quoted(label, tag, v, dateSpans(quote, v), `The filing’s words for the ${label.toLowerCase()}.`, lineOf(tag, v));
  }
  if (e.dates.pay) quoted('Payment date', 'PmtDt', e.dates.pay, dateSpans(quote, e.dates.pay), 'The filing’s words for when it is paid.', lineOf('PmtDt', e.dates.pay));
  else add({ label: 'Payment date', tag: 'PmtDt/DtCd', value: 'UKWN', origin: 'fixed', spans: [], line: lineOf('PmtDt', 'UKWN'), why: 'The filing gives no payment date, so the notice says unknown (UKWN) rather than guess.' });

  if (e.cash) {
    const tag = e.type === 'dividend' ? 'GrssDvddRate/Amt' : 'PricVal';
    quoted(e.type === 'dividend' ? 'Dividend per share' : 'Cash per share', tag, e.cash.amount, amountSpans(quote, e.cash.amount), 'The amount, as the filing states it.', lineOf(tag.split('/').pop()!, e.cash.amount));
    const sym = e.cash.currency === 'USD' ? spansOf(quote, [/\$|\bUS\s?dollars?\b|\bUSD\b/g]) : spansOf(quote, [new RegExp(`\\b${e.cash.currency}\\b|€|£`, 'g')]);
    add({ label: 'Currency', tag: 'Ccy', value: e.cash.currency, origin: sym.length ? 'quote' : 'rule', spans: sym.slice(0, 1), line: lineOf(tag.split('/').pop()!, e.cash.currency), why: sym.length ? 'The currency the amount is written in.' : /^8-K/.test(e.source.form) ? '8-K amounts are in US dollars.' : 'The currency the filing names.' });
  }
  if (e.ratio) {
    const sp = ratioSpans(quote, e.ratio);
    for (const [label, tag, v] of [['New shares', 'Qty1', e.ratio.new], ['For old shares', 'Qty2', e.ratio.old]] as const)
      quoted(label, tag, String(v), sp, `The ratio, ${e.ratio.new} for ${e.ratio.old}, as the filing writes it.`, lineOf(tag, `>${v}<`));
  }

  // Reference data and identifiers.
  if (e.company.figi) add({ label: 'FIGI', tag: 'OthrId (FIGI)', value: e.company.figi, origin: 'reference', spans: [], line: lineOf('Id', e.company.figi), why: 'OpenFIGI’s open identifier for the stock (no ISIN: US ISINs are built on licensed CUSIPs).' });
  if (e.company.ticker) add({ label: 'Ticker', tag: 'OthrId (TICKER)', value: e.company.ticker, origin: 'reference', spans: spansOf(quote, [new RegExp(`\\b${esc(e.company.ticker)}\\b`, 'g')]), line: lineOf('Id', `>${e.company.ticker}<`), why: 'The SEC’s list of tickers for this company’s CIK.' });
  const nameWords = e.company.name.replace(/[,.]?\s+(Inc|Corp|Corporation|Ltd|plc|N\.V|S\.A|Co|Company|Holdings?)\.?$/i, '');
  add({ label: 'Security', tag: 'Desc', value: e.company.name, origin: 'filing', spans: spansOf(quote, [new RegExp(esc(nameWords), 'gi')]), line: lineOf('Desc', esc(e.company.name).slice(0, 10).replace(/\\/g, '')), why: `The company’s name in EDGAR for CIK ${e.company.cik}.` });
  add({ label: 'Event id', tag: 'CorpActnEvtId', value: eventRef(e), origin: 'fixed', spans: [], line: lineOf('CorpActnEvtId', eventRef(e)), why: 'Built by the feed from the event code, the CIK and the key date, so the same event always has the same id.' });
  add({ label: 'Notice settings', tag: 'NtfctnTp, PrcgSts, MndtryVlntryEvtTp, ForAllAccts', value: 'NEWM, COMP/CONF, MAND, GENR', origin: 'fixed', spans: [], line: lineOf('NtfctnTp', 'NEWM'), why: 'The same in every notice from this feed: a new, complete, confirmed, mandatory event for all accounts.' });

  // What a reader would check.
  const { announced, record, pay, ex } = e.dates;
  const rec = proofs.find((p) => p.tag === 'RcrdDt');
  if (record && record < announced && rec) {
    const stated = recordDatesIn(quote);
    rec.warn = `The record date (${record}) is before the filing (${announced}), which a newly declared dividend can’t have.${stated.length > 1 ? ` The sentence states ${stated.length} record dates (${stated.join('; ')}): this one may belong to an earlier payment.` : ''}`;
  }
  if (record && pay && pay < record) {
    const p = proofs.find((x) => x.tag === 'PmtDt');
    if (p) p.warn = `Paid (${pay}) before the record date (${record}).`;
  }
  if (ex && record && !e.exDateRule && ex > record) {
    const p = proofs.find((x) => x.tag === 'ExDvddDt');
    if (p) p.warn = `The ex-date (${ex}) is after the record date (${record}); under T+1 they are the same day.`;
  }
  for (const p of proofs) if (p.warn) warnings.push(`${p.label}: ${p.warn}`);
  const counts = { quote: 0, filing: 0, rule: 0, reference: 0, fixed: 0 } as Record<Origin, number>;
  for (const p of proofs) counts[p.origin]++;
  return { xml, quote, proofs, warnings, counts };
}
