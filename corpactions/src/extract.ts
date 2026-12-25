// Reading corporate actions out of a filing's text. Precision over recall: an event goes in
// only when the filing states every fact it needs (a dividend's amount, record and payment
// dates; a split's ratio and date; a merger's terms and closing date). Anything vaguer is
// left out rather than guessed. Each event keeps the sentences it came from.
// tests/corpactions-extract.test.ts runs this on sentences from real filings.

import { addReading } from './checks.ts';
import { amountSpans, dateSpans, quoteWith, ratioSpans, type Span } from './spans.ts';
import { addDays, clip, DATE, DATE_ANY, dateAfter as dateAfterUs, dollars, numberWord, parseDate, sentences } from './text.ts';
import type { Company, CorporateAction, EventType, Ratio } from './types.ts';

export type Filing = {
  company: Company;
  /** Every ticker EDGAR lists for the filer, common stock usually first. For a 6-K, only those on a US exchange (edgar.ts). */
  tickers: string[];
  form: string;
  accession: string;
  filed: string;
  url: string;
  /** The 8-K items the filing reports, e.g. ["2.01", "3.01", "9.01"]. None for a 6-K. */
  items: string[];
  text: string;
  /** The document as filed (HTML), for its tables (extractTable.ts). `text` is htmlToText of it. */
  html?: string;
};

/** Dates day first too: some foreign-run companies write "16 November 2026" in an 8-K (TGL 2026-11-16). */
const dateAfter = (s: string, phrase: RegExp, filed: string, gap?: number, avoid?: RegExp) => dateAfterUs(s, phrase, filed, gap, avoid, DATE_ANY);

const mentions = (s: string, w: RegExp) => w.test(s);
export const PREFERRED = /\bpreferred\b|\bseries [a-z]\b|\bdepositary shares\b/i;
export const COMMON = /\bcommon\b|\bclass [ab] (?:shares|stock)\b|\bordinary shares\b/i;

function eventId(type: EventType, cik: string, date: string) {
  return `${type}-${cik}-${date}`;
}

/**
 * The ticker the release itself gives ("(NYSE: PVH)"), if EDGAR lists it; else the one the 8-K cover lists for the common
 * stock ("Common Stock, par value $0.001 per share HTGC New York Stock Exchange"); else EDGAR's first, which can be a note's.
 */
export function tickerOf(f: Filing): string | undefined {
  const m = /\((?:NYSE|NASDAQ|Nasdaq|NYSE American|NYSE Arca|Cboe|NASDAQ\s?GS|Nasdaq\s?GS)\s*:\s*([A-Z][A-Z.\-]{0,6})/.exec(f.text);
  if (m && f.tickers.includes(m[1])) return m[1];
  const cover = /\bCommon (?:Stock|Shares)\b[^A-Z]{0,60}?\b([A-Z]{1,5})\s+(?:The\s+)?(?:New York Stock Exchange|Nasdaq|NYSE|NASDAQ)/.exec(f.text);
  if (cover && f.tickers.includes(cover[1])) return cover[1];
  return f.tickers[0];
}

/** What a quote must keep when it is cut: the dates, the amount and the ratio read from it. */
export const factsIn = (x: { dates: (string | undefined)[]; amount?: string; ratio?: Ratio }): ((t: string) => Span[])[] => [
  ...(x.amount ? [(t: string) => amountSpans(t, x.amount!)] : []),
  ...(x.ratio ? [(t: string) => ratioSpans(t, x.ratio!)] : []),
  ...x.dates.filter((d): d is string => !!d).map((d) => (t: string) => dateSpans(t, d)),
];

function base(f: Filing, type: EventType, key: string, quote: string, anchor?: RegExp, facts: ((t: string) => Span[])[] = []): Pick<CorporateAction, 'id' | 'type' | 'company' | 'source'> {
  const ticker = tickerOf(f);
  return {
    id: eventId(type, f.company.cik, key),
    type,
    company: { ...f.company, ...(ticker ? { ticker } : {}) },
    source: { url: f.url, form: f.form, accession: f.accession, filed: f.filed, quote: anchor ? quoteWith(quote, anchor, facts) : quote },
  };
}

// "compared to a cash dividend of $0.37 per share declared in the prior quarter": not this one.
export const COMPARED = /(?:compared (?:to|with)|\bfrom\b|\bprior\b|\bprevious(?:ly)?\b|\blast\b|\bversus\b|\bvs\.?|\bup\b|\bhigher than\b|\bover\b)[^$]{0,45}$/i;

// ---- dividends -------------------------------------------------------------------------

/**
 * What stands right before a per-share figure that is not the dividend: the year's earnings ("net income of $8.6 million,
 * or $0.47 per share", AVBC 2026-10-23), a stock's par value ("par value $0.01 per share", on a rights plan, FWONA
 * 2026-11-05), a total over several payments ("total 2026 dividend payments to $0.55 per share", SGHC 2026-12-03), how much it went up
 * ("an increase in the quarterly dividend of 1.4%, or $0.02 per share, to $1.46", PAG 2026-10-28).
 */
export const NOT_THE_DIVIDEND = /\bpar value(?: of)?\s*(?:US\s?)?$|\b(?:income|earnings|loss|profits?|EPS|FFO|AFFO|NII|book value|NAV|net asset value|(?:offering|purchase|exercise|closing|share|stock) price)\b(?:(?!\bdividends?\b|\bdistributions?\b)[^;]){0,70}$|\btotal(?:ing|s)?\b[^$.;]{0,50}$|\b(?:increase|raise|decrease)\b(?:(?!\bto\b|\bdeclar|\bapprov)[^$;]){0,60}$/i;
/** A rights plan's "dividend of one preferred share purchase right": no cash is paid. */
const RIGHTS = /\bpurchase rights?\b/i;
/** A dividend for every business day, its sum given per share (Strive's SATS preferred, 2026-12-15): not one payment. */
const DAILY = /\bdaily (?:cash )?dividends?\b/i;

export const FREQ: [RegExp, CorporateAction['frequency']][] = [
  [/\bspecial\b|\bextra\b|\bone-time\b/i, 'special'],
  [/\bmonthly\b/i, 'monthly'],
  [/\bquarterly\b/i, 'quarterly'],
  [/\bsemi-?annual\b|\binterim\b|\bfinal\b/i, 'semi-annual'],
  [/\bannual\b/i, 'annual'],
];

/** The per-share amount for the common stock in a sentence that may also price preferred stock. */
export function commonAmount(s: string): string | undefined {
  const amounts = [...s.matchAll(/(\$\s?\d{1,6}(?:\.\d+)?|\d+(?:\.\d+)?\s+cents?)\s+(?:per|a|for each)\s+(?:common\s+|ordinary\s+|outstanding\s+)?share/gi)].filter(
    (m) =>
      !/^(?:(?!\bbringing\b)[^.]){0,40}(annualized|annual basis|annual rate|on an annual)/i.test(s.slice(m.index! + m[0].length)) &&
      // "a targeted annualized dividend of $1.60 per share": a yearly rate, not the dividend declared.
      !/\bannuali[sz]ed\b[^.$]{0,30}$/i.test(s.slice(Math.max(0, m.index! - 40), m.index!)) &&
      !COMPARED.test(s.slice(Math.max(0, m.index! - 60), m.index!)) &&
      !NOT_THE_DIVIDEND.test(s.slice(Math.max(0, m.index! - 110), m.index!)),
  );
  if (!amounts.length) return undefined;
  if (!mentions(s, PREFERRED)) return dollars(amounts[0][1]);
  const near = (re: RegExp, at: number) => Math.min(...[...s.matchAll(new RegExp(re.source, 'gi'))].map((x) => Math.abs(x.index! - at)), Infinity);
  const best = amounts
    .map((m) => ({ m, c: near(COMMON, m.index!), p: near(PREFERRED, m.index!) }))
    .filter((x) => x.c < x.p)
    .sort((a, b) => a.c - b.c)[0];
  return best ? dollars(best.m[1]) : undefined;
}

export const DECLARED = /\b(?:declare[ds]?|declaration|approved|authorized)\b/i;

/**
 * The sentence from the declaration on: "paid its third quarter dividend of $0.25 to holders of record as of September
 * 30 and declared its fourth quarter dividend of $0.25 to holders of record as of December 31" (PK, 2026-11-04), or a
 * run-on sentence with another per-share figure first (SBAC, AMTB): what comes before "declared" is about something
 * else. The whole sentence when the declaration has no amount after it ("A dividend of $0.50 was declared, payable").
 */
export function declaredClause(s: string): string {
  for (const m of s.matchAll(new RegExp(DECLARED.source, 'gi'))) {
    const rest = s.slice(m.index!);
    if (/^[^.]{0,160}?\bdividends?\b/i.test(rest) && commonAmount(rest)) return rest;
  }
  return s;
}

function dividends(f: Filing, ss: string[]): CorporateAction[] {
  const out: CorporateAction[] = [];
  for (let i = 0; i < ss.length; i++) {
    const whole = ss[i];
    if (!DECLARED.test(whole) || !/\bdividends?\b/i.test(whole)) continue;
    const s = declaredClause(whole);
    if (/\bstock dividend\b|\bdividend (?:payable )?in (?:the form of )?(?:shares|stock)\b|\bin-kind\b/i.test(whole)) continue;
    if (RIGHTS.test(whole) || DAILY.test(whole)) continue;
    if (mentions(whole, PREFERRED) && !mentions(whole, COMMON)) continue;
    const amount = commonAmount(s);
    if (!amount || Number(amount) <= 0) continue;
    // The payment and record dates are in this sentence or the next two, up to a sentence about preferred stock only.
    const win = [s];
    for (const n of ss.slice(i + 1, i + 4)) {
      if (mentions(n, PREFERRED) && !mentions(n, COMMON)) break;
      if (DECLARED.test(n) && /\bdividends?\b/i.test(n) && commonAmount(n)) break;
      win.push(n);
    }
    const w = win.join(' ');
    const pay = dateAfter(w, /\b(?:payable|to be paid|will be paid|paid|payment date)\b(?:\s+(?:on|or about|on or about|beginning))?/, f.filed, 50, /record/);
    const record = dateAfter(w, /\b(?:of record|record date|record holders)\b/, f.filed, 70, /payable|paid\b/);
    // Paid before its record date, or years away: kept, and held back with the reason by the check gate (checks.ts), so it is not silently missing.
    if (!pay || !record || pay < addDays(f.filed, -5)) continue;
    const stated = dateAfter(w, /\bex-dividend date\b/, f.filed, 30);
    const frequency = FREQ.find(([re]) => re.test(s))?.[1] ?? 'other';
    // Quote up to the sentence that completes the dates, not the paragraph after.
    const upto = win.findIndex((_, k) => dateAfter(win.slice(0, k + 1).join(' '), /\b(?:of record|record date|record holders)\b/, f.filed, 70, /payable|paid\b/) && dateAfter(win.slice(0, k + 1).join(' '), /\b(?:payable|to be paid|will be paid|paid|payment date)\b/, f.filed, 50, /record/));
    const e: CorporateAction = {
      // The whole sentence as quoted, so a reader sees what came before the declaration too.
      ...base(f, 'dividend', pay, [whole, ...win.slice(1, upto + 1)].join(' '), DECLARED, factsIn({ amount, dates: [record, pay, stated] })),
      dates: { announced: f.filed, record, ex: stated ?? record, pay },
      ...(stated ? {} : { exDateRule: true }),
      cash: { amount, currency: 'USD' },
      frequency,
    };
    if (frequency === 'special') e.id = `${e.id}-special`;
    addReading(out, e);
  }
  return out;
}

// ---- splits ----------------------------------------------------------------------------

const RATIO_WORD = String.raw`(\d{1,4}|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|one hundred)`;

/**
 * Shares after : shares before, from "1-for-10", "one-for-ten", "1:35", "three (3) for one (1)", "1-for-6.5". None when the
 * sentence names more than one ("ranging from 1-for-3 to 1-for-9", "1-for-5, 1-for-10, or 1-for-20"): those are what the
 * holders allowed, and the ratio chosen is in another sentence (PCSA 2026-12-10, SGLY 2026-11-24).
 */
export function splitRatio(s: string): Ratio | undefined {
  const N = String.raw`(\d{1,4}(?:\.\d{1,6})?)`;
  // Not a ratio cut short: "1-for-6.5" is never 1-for-6, and "one-for-six and one-half" is left to its figures.
  const digits = [new RegExp(String.raw`(?<![\d.,])${N}\s*-?\s*for\s*-?\s*${N}(?!\.?\d)\b`, 'gi'), new RegExp(String.raw`\(\s*${N}\s*:\s*${N}\s*\)`, 'g')].flatMap((re) => [...s.matchAll(re)]);
  const words = [...s.matchAll(new RegExp(`\\b${RATIO_WORD}\\s*(?:\\(\\d+\\)\\s*)?-?\\s*for\\s*-?\\s*${RATIO_WORD}\\b(?!\\.\\d|\\s+and\\s+[a-z]+[- ](?:half|halves|thirds?|fourths?|quarters?|fifths?|tenths?)\\b)`, 'gi'))];
  const found = digits.length ? digits : words;
  if (new Set(found.map((m) => `${numberWord(m[1])}:${numberWord(m[2])}`)).size !== 1) return undefined;
  const m = found[0];
  const a = numberWord(m[1]), b = numberWord(m[2]);
  if (!a || !b || a === b) return undefined;
  // "1-for-10" means 1 new share for 10 old ones.
  return { new: a, old: b };
}

export const NOT_YET = /\bpropos|\bseek(?:s|ing)?\b|\bintends? to\b|\bmay effect\b|\bat the discretion\b|\brange of\b|\bwithin a range\b|\bproxy\b|\bsubject to (?:stockholder|shareholder) approval\b|\bin the event\b|\badjust(?:ed|ment)? for\b|\bif approved\b|\bto approve\b|\bwould\b|\bnot yet (?:been )?effect(?:ive|ed)\b/i;

function splits(f: Filing, ss: string[]): CorporateAction[] {
  for (let i = 0; i < ss.length; i++) {
    const s = ss[i];
    if (!/\b(?:stock|share) split\b|\bsplit of (?:its|the company's)\b/i.test(s)) continue;
    if (NOT_YET.test(s)) continue;
    if (mentions(s, PREFERRED) && !mentions(s, COMMON)) continue;
    const ratio = splitRatio(s);
    if (!ratio) continue;
    const reverse = /\breverse\b/i.test(s);
    if (reverse !== ratio.new < ratio.old) continue;
    const w = [s, ...ss.slice(i + 1, i + 3).filter((n) => !NOT_YET.test(n))].join(' ');
    const adjusted = dateAfter(w, /\bsplit-adjusted basis\b/, f.filed, 60);
    const effective = dateAfter(w, /\b(?:effective|become effective|became effective|will be effective|effective time|take effect|went into effect)\b/, f.filed, 80);
    const pay = reverse ? undefined : dateAfter(w, /\b(?:distributed|payable|paid|distribution date)\b(?:\s+(?:on|or about|on or about))?/, f.filed, 50, /record/);
    const record = dateAfter(w, /\b(?:of record|record date)\b/, f.filed, 70, /payable|paid\b|distributed/);
    const when = effective ?? adjusted ?? pay;
    if (!when || when < addDays(f.filed, -10) || when > addDays(f.filed, 180)) continue;
    const type: EventType = reverse ? 'reverse-split' : 'split';
    return [
      {
        ...base(f, type, when, w, /split/i, factsIn({ ratio, dates: [when, adjusted, record, pay] })),
        dates: { announced: f.filed, effective: when, ...(adjusted ? { ex: adjusted } : {}), ...(record ? { record } : {}), ...(pay ? { pay } : {}) },
        ratio,
      },
    ];
  }
  return [];
}

// ---- mergers ---------------------------------------------------------------------------

/** The closing date: a date in a sentence about completing or closing, but not "dated" (the agreement's date). */
function closingDate(f: Filing, ss: string[]): { date: string; idx: number } | undefined {
  for (let i = 0; i < ss.length; i++) {
    const s = ss[i];
    if (!/\b(?:completed|consummated|closing date|became effective|effective time)\b/i.test(s) || /\bwill\b|\bexpected\b/i.test(s)) continue;
    for (const m of s.matchAll(new RegExp(DATE, 'g'))) {
      if (/\bdated(?: as of)?\s*$/i.test(s.slice(Math.max(0, m.index! - 15), m.index!))) continue;
      const d = parseDate(m[0], f.filed);
      if (d && d >= addDays(f.filed, -10) && d <= addDays(f.filed, 3)) return { date: d, idx: i };
    }
  }
  return undefined;
}

export const CASH_TERMS = /\bright to receive\b[^;]{0,80}?(?:\$\s?(\d{1,6}(?:,\d{3})*(?:\.\d+)?)(?:\s+per share)?\s+in cash|an amount in cash(?: equal to)?\s+\$\s?(\d{1,6}(?:\.\d+)?))/i;
// Not part of a bigger number ("an aggregate of 1,379,980 shares", VESI 2026-11-25): (?<![\d,.]).
export const STOCK_TERMS = /\bright to receive\b[^;$]{0,80}?(?<![\d,.])\b(\d+(?:\.\d+)?)\s+(?:fully paid[^,]*,\s*)?(?:validly issued\s+)?(?:shares?|of a share)\s+of\b/i;

/** A company name without punctuation, case or a legal suffix, to compare two spellings of one company. */
const companyKey = (s: string) =>
  s.toLowerCase().replace(/[“”"'.,]/g, ' ').replace(/\b(?:inc|incorporated|corp|corporation|co|company|ltd|limited|llc|plc|l ?p|n ?v|s ?a|ag|se)\b/g, ' ').replace(/\s+/g, ' ').trim();
const sameCompany = (a: string, b: string) => !!companyKey(a) && companyKey(a) === companyKey(b);

/** The filer's names: the one EDGAR gives, any the filing says it was formerly known as, and both sides of a name change
 * ("Rallybio changed its name from "Rallybio Corporation" to "Avenzo Therapeutics, Inc."", AVZO 2026-11-20). */
function ownNames(f: Filing): string[] {
  const NAME = String.raw`[“"]?\s*([A-Z][A-Za-z0-9&.,' -]{1,80}?)\s*[”"]?`;
  const former = [...f.text.matchAll(new RegExp(String.raw`\bformerly (?:known as|named|called)\s*${NAME}\s*(?:\(|,|;|\))`, 'g'))].map((m) => m[1]);
  const renamed = [...f.text.matchAll(new RegExp(String.raw`\b([A-Z][A-Za-z0-9&.' -]{1,60}?) changed its name from\s*${NAME}\s+to\s*${NAME}\s*(?:\(|,|;|\.|$)`, 'g'))].flatMap((m) => [m[1], m[2], m[3]]);
  return [f.company.name, ...former, ...renamed];
}

function mergers(f: Filing, ss: string[]): CorporateAction[] {
  // The company being acquired reports the closing (2.01) with its delisting (3.01) or change in control (5.01).
  if (!f.items.includes('2.01') || !(f.items.includes('3.01') || f.items.includes('5.01'))) return [];
  const closing = closingDate(f, ss);
  if (!closing) return [];
  // The terms for the company's own common stock: the first sentence that states them.
  const termsIdx = ss.findIndex((s) => COMMON.test(s) && !/\boption|\bwarrant|\brestricted stock unit|\bRSU\b/i.test(s.slice(0, s.search(/right to receive/i) + 1)) && (CASH_TERMS.test(s) || STOCK_TERMS.test(s)));
  if (termsIdx < 0) return [];
  const terms = ss[termsIdx];
  if (/\belect(?:ion|ed|s)?\b|\bat the option of\b/i.test(terms)) return []; // cash-or-stock elections have options this feed doesn't fill in
  // Paid in the filer's own shares ("0.3136 shares of the Company's common stock"): the filer is the one buying, and its
  // holders keep their shares (a reverse merger, LAB 2026-12-10).
  if (/\bright to receive\b[^;$]{0,80}?\bshares?\s+of\s+(?:the Company's|our)\b/i.test(terms)) return [];
  const c = CASH_TERMS.exec(terms);
  const cash = c ? (c[1] ?? c[2]).replace(/,/g, '') : undefined;
  const st = STOCK_TERMS.exec(terms);
  // "the right to receive an aggregate of 1,379,980 shares": a total for all holders, not shares per share.
  const per = st && !/\baggregate\b/i.test(st[0]) ? Number(st[1]) : undefined;
  const around = ss.slice(Math.max(0, closing.idx - 2), closing.idx + 3).join(' ');
  const before = ss.slice(0, closing.idx + 3).join(' ');
  const acq = [
    // "On October 19, 2026 (the "Closing Date"), Prysmian S.p.A., a company organized under ... ("Buyer"), completed the previously announced acquisition of"
    /\b(?:Closing Date\s*"?\s*\)\s*,|On\s+[A-Z][a-z]+\.?\s+\d{1,2}\s*,\s*\d{4}\s*,)\s*([A-Z][A-Za-z0-9&.,' -]{2,80}?)(?:\s*\(f\/k\/a[^)]*\))?,\s*(?:an?|the)\s+[^"]{0,120}?\(\s*(?:the\s*)?"[^"]{1,30}"\s*\)\s*,?\s*completed\s+(?:the|its)\s+(?:previously announced\s+)?(?:acquisition|merger)\b/.exec(before)?.[1],
    /\bwholly[- ]owned subsidiary of ([A-Z][A-Za-z0-9&.,' -]{2,80}?)(?:\s*\(|,|\.|;| and\b)/.exec(around)?.[1],
    /\b(?:by and among|among)\b[\s\S]{0,200}?\),\s*([A-Z][A-Za-z0-9&.' -]{2,80}?(?:,\s*(?:Inc|LLC|L\.P|Ltd|Corp|Co)\.?)?),\s*an?\s+[A-Z][a-z]+\s+(?:corporation|limited liability company|limited partnership|company)\s*\(\s*(?:the\s*)?"\s*Parent/.exec(before)?.[1],
  ]
    .map((x) => x?.trim())
    // Not a defined term ("Parent", "Buyer", "SKYD"): those name the role, not the company.
    .find((x) => x && !/^(?:the|its|Parent|Merger Sub|Buyer|Purchaser|Acquir[eo]r)\b/i.test(x) && !/^[A-Z]{2,6}$/.test(x));
  // A reverse merger: the filer is the acquirer, under its own or its former name ("the corporation formerly known as
  // "Passage Bio, Inc." ("Passage Bio") completed its mergers with Remix"; the terms are for Remix's private shares).
  // Its own holders kept their shares, so there is no merger event for them (2026-12-01, PASG).
  if (acq && ownNames(f).some((n) => sameCompany(n, acq))) return [];
  const quote = closing.idx === termsIdx ? clip(terms, /right to receive/i, 700) : `${clip(ss[closing.idx], new RegExp(DATE), 300)} ${clip(terms, /right to receive/i, 420)}`;
  return [
    {
      ...base(f, 'merger', closing.date, quote),
      dates: { announced: f.filed, effective: closing.date },
      ...(cash ? { cash: { amount: cash, currency: 'USD' as const } } : {}),
      ...(per ? { ratio: { new: per, old: 1 } } : {}),
      ...(acq ? { acquirer: acq } : {}),
    },
  ];
}

/** Every corporate action a filing states in full. */
export function extract(f: Filing): CorporateAction[] {
  // The feed covers listed companies: a filer with no ticker (a non-traded fund, a co-registrant subsidiary) is left out.
  if (!f.tickers.length) return [];
  const ss = sentences(f.text);
  return [...dividends(f, ss), ...splits(f, ss), ...mergers(f, ss)];
}
