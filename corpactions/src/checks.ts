// The check gate on the feed (docs/handover/features.md section 33). Two answers, kept apart on purpose:
//
// - checks(e): something a reader should look at before relying on the event. It is published, with the warning.
// - impossible(e): dates that cannot all be true, whatever the filing meant. It is held back and listed as held
//   (data/held.json), so it is never sent as a fact and never silently missing.
//
// A record date before the filing is a warning, not an impossibility: companies often file after it (Abbott declared
// on 17 September 2026, record 15 October, and the 8-K came on 21 October). So is an ex-date after the payment: the
// exchanges set it so for a dividend of a quarter of the price or more. Pure: no file or network access.

import { amountSpans, dateSpans, ratioSpans, recordDatesIn } from './spans.ts';
import type { CorporateAction } from './types.ts';

export type CheckCode = 'record_before_filing' | 'ex_after_record' | 'far_date' | 'not_in_quote';
/** `tag` is the seev.031 element the check is about. */
export type Check = { code: CheckCode; tag: string; message: string };

const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const NAMES: [keyof CorporateAction['dates'], string, string][] = [['effective', 'FctvDt', 'Effective date'], ['record', 'RcrdDt', 'Record date'], ['ex', 'ExDvddDt', 'Ex-dividend date'], ['pay', 'PmtDt', 'Payment date']];
/** Announced this long before it happens, a date is worth a look; over three years it is a misread year. */
const FAR = 400;
const TOO_FAR = 1096;

/** What to look at before relying on an event. Empty for most. */
export function checks(e: CorporateAction): Check[] {
  const out: Check[] = [];
  const quote = e.source.quote;
  const { announced, record, ex } = e.dates;
  const add = (code: CheckCode, tag: string, message: string) => out.push({ code, tag, message });
  if (record && record < announced) {
    const stated = recordDatesIn(quote);
    add('record_before_filing', 'RcrdDt', `The record date (${record}) is before the filing (${announced}). That happens when a company files after declaring; it can also mean the date belongs to an earlier payment.${stated.length > 1 ? ` The sentence states ${stated.length} record dates (${stated.join('; ')}).` : ''}`);
  }
  if (e.type === 'dividend' && ex && record && !e.exDateRule && ex > record)
    add('ex_after_record', 'ExDvddDt', `The ex-date (${ex}) is after the record date (${record}). The exchanges do this for very large dividends, where the buyer gets the dividend until the ex-date; otherwise they are the same day.`);
  for (const [k, tag, label] of NAMES) {
    const v = e.dates[k];
    if (!v || (k === 'ex' && (e.type !== 'dividend' || e.exDateRule))) continue;
    if (days(announced, v) > FAR) add('far_date', tag, `${label} (${v}) is more than a year after the filing.`);
    if (!dateSpans(quote, v).length) add('not_in_quote', tag, `${label} (${v}) is not in the quoted words: it comes from another part of the filing.`);
  }
  if (e.cash && !amountSpans(quote, e.cash.amount).length) add('not_in_quote', e.type === 'dividend' ? 'GrssDvddRate/Amt' : 'PricVal', `${e.type === 'dividend' ? 'Dividend per share' : 'Cash per share'} (${e.cash.amount}) is not in the quoted words: it comes from another part of the filing.`);
  if (e.ratio && !ratioSpans(quote, e.ratio).length) add('not_in_quote', 'Qty1', `The ratio (${e.ratio.new} for ${e.ratio.old}) is not in the quoted words: it comes from another part of the filing.`);
  return out;
}

/** A day that exists: 2026-02-30 does not. */
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** Why an event's dates cannot all be true. Empty for an event that can be published. */
export function impossible(e: CorporateAction): string[] {
  const bad = Object.entries(e.dates).filter(([, d]) => d !== undefined && !isDay(d));
  if (bad.length) return bad.map(([k, d]) => `The ${k} date, ${d}, is not a day.`);
  const { announced, record, pay } = e.dates;
  const out: string[] = [];
  if (record && pay && pay < record) out.push(`Paid (${pay}) before the record date (${record}).`);
  for (const [k, , label] of NAMES) if (e.dates[k] && days(announced, e.dates[k]!) > TOO_FAR) out.push(`${label} (${e.dates[k]}) is more than three years after the filing (${announced}).`);
  return out;
}

/**
 * Adds a reading to what a filing has given so far. One per event; a reading whose dates are possible replaces one of
 * the same event whose are not.
 */
export function addReading(out: CorporateAction[], e: CorporateAction): void {
  const at = out.findIndex((x) => x.id === e.id);
  if (at < 0) out.push(e);
  else if (impossible(out[at]).length && !impossible(e).length) out[at] = e;
}

/** A filing's readings, without the impossible ones when it also gave a possible one of the same kind. */
export const bestReadings = (es: CorporateAction[]) => es.filter((e) => !impossible(e).length || !es.some((x) => x.type === e.type && !impossible(x).length));

/** An event read from a filing but not published, and why. */
export type Held = { since: string; reasons: string[]; event: CorporateAction };
/** How long a held event stays listed after its filing: its own dates cannot be trusted to say. */
export const HOLD_DAYS = 60;

/**
 * Sorts what a refresh knows into the feed and the held list. Everything is judged again each time, so a better rule
 * or a better reading releases an event. A held reading never replaces a version of the same event that passes.
 */
export function gate(published: CorporateAction[], heldBefore: Held[], found: CorporateAction[], today: string): { events: CorporateAction[]; held: Held[] } {
  const events = new Map<string, CorporateAction>();
  const held = new Map<string, Held>();
  const since = new Map(heldBefore.map((h) => [h.event.id, h.since]));
  for (const e of [...heldBefore.map((h) => h.event), ...published, ...found]) {
    const reasons = impossible(e);
    if (reasons.length) held.set(e.id, { since: since.get(e.id) ?? today, reasons, event: e });
    else {
      events.set(e.id, e);
      held.delete(e.id);
    }
  }
  const age = (h: Held) => (isDay(h.event.source.filed) ? days(h.event.source.filed, today) : days(h.since, today));
  return { events: [...events.values()], held: [...held.values()].filter((h) => age(h) <= HOLD_DAYS).sort((a, b) => a.event.id.localeCompare(b.event.id)) };
}

/** A held event as the API, the webhooks and the MCP tools give it: who, what and why, and the filing to read. Its dates are named as read, not as facts. */
export const heldForApi = (h: Held) => ({ id: h.event.id, status: 'held' as const, type: h.event.type, company: h.event.company, since: h.since, reasons: h.reasons, dates_as_read: h.event.dates, source: h.event.source });
