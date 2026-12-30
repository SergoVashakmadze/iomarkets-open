// Whose document is it? A filing can attach another company's paper: Essential Utilities filed American Water's quarterly
// statements as an exhibit (8-K, 2026-11-05, the two are merging), and "the Company's Board of Directors declared" in them
// is American Water's dividend, not the filer's. Such a document is left out whole.
//
// It has to say so itself, in its opening: another company is named there as the one speaking (its statements' heading, or
// its ticker on an exchange) and the filer is not named there at all. A release that opens with both companies is read as before.

import type { Filing } from './extract.ts';

/** How much of a document counts as its opening: a press release's first paragraphs, a set of statements' first page. */
const OPENING = 3000;

const squash = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
/** First words many companies share: these need the word after them too ("First Horizon", "American Water"). */
const SHARED = /^(?:the|first|american|national|united|general|new|global|international|great|north|south|east|west|northern|southern|eastern|western|pacific|atlantic|us|u\.s\.|bank|community|federal|central|city|old|one|energy|capital)$/i;

/** The part of a company's name a reader would know it by: its first word, or as many as it takes to be its own. */
function shortName(name: string): string {
  const words = name.replace(/[,]/g, ' ').split(/\s+/).filter(Boolean);
  let n = 0;
  while (n < words.length - 1 && (SHARED.test(words[n]) || squash(words[n]).length < 3)) n++;
  return squash(words.slice(0, n + 1).join(''));
}

/** "American Water Works Company, Inc. and Subsidiary Companies Consolidated Balance Sheets": whose statements they are. */
const STATEMENTS = /([A-Z][A-Za-z0-9&.,' -]{2,80}?),?\s+(?:and\s+(?:its\s+)?(?:Consolidated\s+)?Subsidiar(?:y Companies|ies)|AND\s+(?:ITS\s+)?(?:CONSOLIDATED\s+)?SUBSIDIAR(?:Y COMPANIES|IES))\s+(?:\(Unaudited\)\s+)?(?:Condensed\s+|CONDENSED\s+)?(?:Consolidated|CONSOLIDATED)\s+(?:Balance|BALANCE|Statements?|STATEMENTS?|Financial|FINANCIAL)\b/;
const LISTED = /\((?:NYSE|NASDAQ|Nasdaq|NYSE American|NYSE Arca|Cboe|NASDAQ\s?GS|Nasdaq\s?GS)\s*:\s*([A-Z][A-Z.\-]{0,6})\b/g;

/** True when a document's opening names another company as its own and never names the filer. */
export function aboutAnother(f: Pick<Filing, 'company' | 'tickers' | 'text'>): boolean {
  const opening = f.text.slice(0, OPENING);
  const own = shortName(f.company.name);
  if (!own || squash(opening).includes(own)) return false;
  if (f.tickers.some((t) => new RegExp(String.raw`\b${t.replace(/[.\-]/g, '\\$&')}\b`).test(opening))) return false;
  return STATEMENTS.test(opening) || [...opening.matchAll(LISTED)].length > 0;
}
