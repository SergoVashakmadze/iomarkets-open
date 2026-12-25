// Refresh the corporate actions feed from SEC EDGAR: search the last few days of 8-Ks and
// 6-Ks, extract the events, add FIGIs from OpenFIGI (and, for 6-K issuers, check that what was
// read is for the security trading under the ticker), merge them into corpactions/data/events.json
// and drop events that are long over. An event whose dates cannot all be true is held back (src/checks.ts) and listed
// with the reason in data/held.json instead. Run daily by .github/workflows/corporate-actions.yml.
//
//   node corpactions/scripts/ingest.ts [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out file] [--cache dir]
//
// Default window: the last 4 days, or back to the last good refresh if that is older, so missed runs are caught up. --cache keeps
// every EDGAR answer in a folder, so working on extract.ts can re-run without asking EDGAR again.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gate, type Held } from '../src/checks.ts';
import { ingest, politeGet, stale, type Get } from '../src/edgar.ts';
import { fitsListing } from '../src/extract6k.ts';
import { lookupFigis, type FigiCache, type KindCache } from '../src/figi.ts';
import { dedupe, keyDate, prune } from '../src/query.ts';
import { addDays } from '../src/text.ts';
import { emptyHistory, record, type History } from '../src/history.ts';
import type { CorporateAction } from '../src/types.ts';

const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const today = new Date().toISOString().slice(0, 10);
const to = arg('to') ?? today;
const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const window = addDays(to, -4);
// After an outage longer than the window, start where the last good refresh ended, so no filing is skipped.
const lastTo = (JSON.parse(readFileSync(join(dataDir, 'meta.json'), 'utf8')) as { to?: string }).to ?? window;
const from = arg('from') ?? (lastTo < window ? lastTo : window);
const out = arg('out') ?? join(dataDir, 'events.json');
const figiFile = join(dataDir, 'figi.json');
const kindsFile = join(dataDir, 'figi-kinds.json');

const read = <T>(f: string, empty: T): T => (existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : empty);

const cacheDir = arg('cache');
const live = politeGet();
const get: Get = !cacheDir
  ? live
  : async (url) => {
      mkdirSync(cacheDir, { recursive: true });
      const f = join(cacheDir, createHash('sha256').update(url).digest('hex').slice(0, 32));
      if (existsSync(f)) return { status: 200, text: readFileSync(f, 'utf8') };
      const r = await live(url);
      if (r.status === 200) writeFileSync(f, r.text);
      return r;
    };

const found = await ingest(get, from, to, (s) => console.log(s));
const { stats } = found;
console.log(`${stats.documents} documents read, ${stats.events} events found, ${stats.failed.length} could not be fetched.`);

const sorted = (o: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()), null, 2) + '\n';
const kinds = read<KindCache>(kindsFile, {});
const sixK = new Set(found.events.filter((e) => /^6-K/.test(e.source.form)).map((e) => e.company.ticker).filter((t): t is string => !!t));
const figis = await lookupFigis(found.events.map((e) => e.company.ticker).filter((t): t is string => !!t), read<FigiCache>(figiFile, {}), undefined, undefined, { cache: kinds, for: sixK });
writeFileSync(figiFile, sorted(figis));
if (sixK.size || existsSync(kindsFile)) writeFileSync(kindsFile, sorted(kinds));
// A 6-K amount per share for a ticker that is an ADS (or the other way round) is not what its holders get: left out.
const events = found.events.filter((e) => {
  const ok = fitsListing(e, e.company.ticker ? kinds[e.company.ticker] : undefined);
  if (!ok) console.log(`Left out ${e.id}: read per ${e.instrument ?? 'share'}, but OpenFIGI lists ${e.company.ticker} as ${kinds[e.company.ticker!]}.`);
  return ok;
});
for (const e of events) {
  const f = e.company.ticker ? figis[e.company.ticker] : undefined;
  if (f) e.company.figi = f;
}

const heldFile = arg('out') ? `${out}.held.json` : join(dataDir, 'held.json');
let heldBefore = read<Held[]>(heldFile, []);
const previous = read<CorporateAction[]>(out, []);
const merged = new Map(previous.map((e) => [e.id, e]));
// An earlier event whose filing was read again and no longer yields it was misread then (VESI 2026-12-11: 980 shares
// "per share" from "an aggregate of 1,379,980 shares"): drop it, so a reader fix also fixes the data.
for (const e of stale(previous, events, stats.read)) {
  merged.delete(e.id);
  console.log(`Dropped ${e.id}: its filing was read again and no longer states it.`);
}
heldBefore = heldBefore.filter((h) => !stale([h.event], events, stats.read).length);
const gated = gate([...merged.values()], heldBefore, events, today);
for (const h of gated.held) console.log(`::warning::Held back ${h.event.id}: ${h.reasons.join(' ')} ${h.event.source.url}`);
writeFileSync(heldFile, JSON.stringify(gated.held, null, 2) + '\n');
const kept = dedupe(prune(gated.events, today)).sort((a, b) => keyDate(a).localeCompare(keyDate(b)) || a.id.localeCompare(b.id));
writeFileSync(out, JSON.stringify(kept, null, 2) + '\n');
// As-of records (src/history.ts): what changed in this refresh, kept beside the feed. `code` is the commit
// this run's code is at (GITHUB_SHA in the workflow).
if (!arg('out')) {
  const historyFile = join(dataDir, 'history.json');
  const h = read<History>(historyFile, emptyHistory());
  const r = record(h, previous, kept, { recorded: new Date().toISOString(), code: (process.env.GITHUB_SHA ?? 'local').slice(0, 12) });
  writeFileSync(historyFile, JSON.stringify(h) + '\n');
  console.log(`History: ${r.added} new, ${r.changed} changed, ${r.removed} dropped.`);
}
if (!arg('out')) writeFileSync(join(dataDir, 'meta.json'), JSON.stringify({ updated: new Date().toISOString(), from, to }, null, 2) + '\n');
console.log(`${kept.length} events in ${out} (window ${from} to ${to}); ${gated.held.length} held back.`);
