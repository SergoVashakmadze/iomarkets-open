// Where a filing's sentence writes a date, an amount or a ratio: every way people write them. Used by evidence.ts and checks.ts.

import { clip } from './text.ts';

export type Span = { start: number; end: number };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

export function spansOf(quote: string, res: RegExp[]): Span[] {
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
/** A number in digits or words, and not the start of a longer one: 6 is not in "1-for-6.5". */
const num = (n: number) => `(?:${esc(String(n))}(?!\\.?\\d)${WORDS[n] ? `|${WORDS[n]}` : ''}${n >= 1000 ? `|${n.toLocaleString('en-US')}` : ''})`;

/** "8-for-1", "eight-for-one", "1-for-10", "8:1", "one (1) new share for every ten (10)". */
export function ratioSpans(quote: string, r: { new: number; old: number }): Span[] {
  const a = num(r.new);
  const b = num(r.old);
  return spansOf(quote, [
    new RegExp(`\\b${a}(?:\\s*\\(\\d+\\))?[-\\s]+for[-\\s]+${b}(?:\\s*\\(\\d+\\))?\\b`, 'gi'),
    new RegExp(`\\b${esc(String(r.new))}\\s*:\\s*${esc(String(r.old))}\\b(?!\\.\\d)`, 'g'),
    new RegExp(`\\b${a}(?:\\s*\\(\\d+\\))?\\s+(?:new\\s+)?shares?[^.]{0,60}?\\b(?:every|each)\\s+${b}\\b`, 'gi'),
    // A merger's terms: "the right to receive 0.3136 shares of".
    ...(r.old === 1 && !Number.isInteger(r.new) ? [new RegExp(`(?<![\\d,.])${esc(String(r.new))}\\d*\\s+(?:[a-z-]+\\s+){0,4}?(?:shares?|of a share)\\b`, 'gi')] : []),
    // "every five (5) issued shares ... combined into one (1) share"
    new RegExp(`\\b(?:every|each)\\s+${b}(?:\\s*\\(\\d+\\))?\\s[^.]{0,120}?\\b(?:into|for|become|becomes)\\s+${a}\\b(?:\\s*\\(\\d+\\))?`, 'gi'),
  ]);
}

/**
 * A quote of at most about `max` characters that keeps the facts read from it: clip() around the anchor, and when a fact
 * falls outside that, a shorter start and then the words around it. `facts` finds each fact in a text.
 */
export function quoteWith(s: string, anchor: RegExp, facts: ((t: string) => Span[])[], max = 600): string {
  const plain = clip(s, anchor, max);
  if (plain === s || facts.every((f) => f(plain).length || !f(s).length)) return plain;
  const head = clip(s, anchor, Math.round(max * 0.55));
  const from = s.indexOf(head.replace(/^\.\.\.|\.\.\.$/g, '')) + head.replace(/^\.\.\.|\.\.\.$/g, '').length;
  const parts: Span[] = [];
  for (const f of facts) {
    if (f(head).length) continue;
    const at = f(s).find((x) => x.start >= from) ?? f(s)[0];
    if (!at) continue;
    const start = Math.max(from, s.lastIndexOf(' ', Math.max(0, at.start - 90)) + 1);
    if (at.start < from) return plain;
    const end = at.end + (/^[.,;)]/.exec(s.slice(at.end))?.[0].length ?? 0);
    parts.push({ start, end });
  }
  parts.sort((a, b) => a.start - b.start);
  const joined = parts.reduce<Span[]>((out, p) => {
    const last = out[out.length - 1];
    if (last && p.start <= last.end + 40) last.end = Math.max(last.end, p.end);
    else out.push({ ...p });
    return out;
  }, []);
  return joined.reduce((q, p) => (p.start <= from + 1 ? q.replace(/\.\.\.$/, '') + s.slice(from, p.end) : `${q.replace(/\.\.\.$/, '')}... ${s.slice(p.start, p.end)}`), head) + (joined.length && joined[joined.length - 1].end < s.length && !/[.]$/.test(s.slice(0, joined[joined.length - 1].end)) ? '...' : '');
}

/** The record dates a sentence states: "holders of record as of/on/at the close of business on <date>". */
export function recordDatesIn(quote: string): string[] {
  const out: string[] = [];
  const re = /\bof\s+record\b(?:\s+(?:as\s+of|on|at)\b)?(?:\s+the\s+close\s+of\s+business(?:\s+on)?)?\s*(?:,\s*)?([A-Z][a-z]{2,8}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)/g;
  for (const m of quote.matchAll(re)) out.push(m[1]);
  return out;
}
