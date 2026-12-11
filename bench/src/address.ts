// CBPR+ Address Fixer: free-text postal addresses split into the structured ISO 20022 elements
// (StrtNm, BldgNb, PstCd, TwnNm, CtrySubDvsn, Ctry), or "hybrid" (TwnNm and Ctry plus at most two AdrLine)
// where the rest can't be placed with confidence. Rules, not a model: every value is kept exactly as
// sent (case, spelling), only moved into its element, and every decision says why. What can't be placed
// is left for a person, never guessed. Pure, no dependencies beyond the bench's own code lists: runs in
// the browser (/address-fix and the Ask bar), on Workers (/api/address-fix) and in the MCP server.
//
// Why it exists: Swift deferred the CBPR+ 14 November 2026 cut-off for unstructured addresses because most
// traffic is still unstructured (ADDRESS_DEADLINE_NOTE in rules.ts), and its own AI structuring model is not
// in any Swift product. The fix has to happen where the payment starts: this is that step, free and open.

import { COUNTRIES } from './codes.ts';
import { ADDRESS_DEADLINE_NOTE } from './rules.ts';
import { validate, type Report } from './index.ts';

export type Structured = { StrtNm?: string; BldgNb?: string; PstCd?: string; TwnNm?: string; CtrySubDvsn?: string; Ctry?: string; AdrLine: string[] };
export type Confidence = 'high' | 'medium' | 'low';
export type Parsed = { address: Structured; confidence: Confidence; mode: 'structured' | 'hybrid' | 'unresolved'; notes: string[] };

/** Element limits of PostalAddress24 (pacs.008.001.08 and its siblings). */
const MAX: Record<string, number> = { StrtNm: 70, BldgNb: 16, PstCd: 16, TwnNm: 35, CtrySubDvsn: 35, AdrLine: 70 };

const NAMES: Record<string, string> = {
  'UNITED KINGDOM': 'GB', 'GREAT BRITAIN': 'GB', UK: 'GB', ENGLAND: 'GB', SCOTLAND: 'GB', WALES: 'GB', 'NORTHERN IRELAND': 'GB',
  'UNITED STATES': 'US', 'UNITED STATES OF AMERICA': 'US', USA: 'US', 'U.S.A.': 'US', 'U.S.': 'US',
  GERMANY: 'DE', DEUTSCHLAND: 'DE', FRANCE: 'FR', NETHERLANDS: 'NL', 'THE NETHERLANDS': 'NL', HOLLAND: 'NL', NEDERLAND: 'NL',
  SWITZERLAND: 'CH', SCHWEIZ: 'CH', SUISSE: 'CH', SPAIN: 'ES', ESPANA: 'ES', ESPAÑA: 'ES', ITALY: 'IT', ITALIA: 'IT', IRELAND: 'IE',
  BELGIUM: 'BE', BELGIQUE: 'BE', BELGIE: 'BE', LUXEMBOURG: 'LU', AUSTRIA: 'AT', ÖSTERREICH: 'AT', OESTERREICH: 'AT', PORTUGAL: 'PT',
  SWEDEN: 'SE', NORWAY: 'NO', DENMARK: 'DK', FINLAND: 'FI', POLAND: 'PL', 'CZECH REPUBLIC': 'CZ', CZECHIA: 'CZ', GREECE: 'GR',
  JAPAN: 'JP', CHINA: 'CN', 'HONG KONG': 'HK', SINGAPORE: 'SG', INDIA: 'IN', AUSTRALIA: 'AU', 'NEW ZEALAND': 'NZ', CANADA: 'CA',
  'UNITED ARAB EMIRATES': 'AE', UAE: 'AE', 'SAUDI ARABIA': 'SA', 'SOUTH AFRICA': 'ZA', BRAZIL: 'BR', MEXICO: 'MX', TURKEY: 'TR', TÜRKIYE: 'TR',
  'SOUTH KOREA': 'KR', KOREA: 'KR', ISRAEL: 'IL', GEORGIA: 'GE',
};
const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR'.split(' '));

/** Postcode shapes by country. A match in the right country is what lifts confidence to "high". */
const POSTCODE: Record<string, RegExp> = {
  GB: /\b([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\b/i,
  US: /\b(\d{5}(?:-\d{4})?)\b/,
  CA: /\b([A-Z]\d[A-Z] ?\d[A-Z]\d)\b/i,
  NL: /\b(\d{4} ?[A-Z]{2})\b/i,
  IE: /\b([AC-FHKNPRTV-Y]\d{2}|D6W) ?([0-9AC-FHKNPRTV-Y]{4})\b/i,
  JP: /\b(\d{3}-\d{4})\b/,
  PL: /\b(\d{2}-\d{3})\b/,
  PT: /\b(\d{4}-\d{3})\b/,
  BR: /\b(\d{5}-?\d{3})\b/,
  SE: /\b(\d{3} ?\d{2})\b/,
  CZ: /\b(\d{3} ?\d{2})\b/,
  GR: /\b(\d{3} ?\d{2})\b/,
  SG: /\b(\d{6})\b/, IN: /\b(\d{6})\b/, CN: /\b(\d{6})\b/,
  DE: /\b(\d{5})\b/, FR: /\b(\d{5})\b/, ES: /\b(\d{5})\b/, IT: /\b(\d{5})\b/, FI: /\b(\d{5})\b/, MX: /\b(\d{5})\b/, TR: /\b(\d{5})\b/, SA: /\b(\d{5})\b/, KR: /\b(\d{5})\b/, IL: /\b(\d{7}|\d{5})\b/,
  CH: /\b(\d{4})\b/, AT: /\b(\d{4})\b/, BE: /\b(\d{4})\b/, LU: /\b(?:L-)?(\d{4})\b/i, DK: /\b(\d{4})\b/, NO: /\b(\d{4})\b/, AU: /\b(\d{4})\b/, NZ: /\b(\d{4})\b/, ZA: /\b(\d{4})\b/, GE: /\b(\d{4})\b/,
};
/** Countries without postcodes in everyday use: no postcode is not a doubt there. */
const NO_POSTCODE = new Set(['HK', 'AE', 'IE']);

const STREET_WORD = /\b(STREET|STR\.?|ST\.?|ROAD|RD\.?|AVENUE|AVE\.?|LANE|LN\.?|WAY|PLACE|PL\.?|SQUARE|SQ\.?|BOULEVARD|BLVD\.?|DRIVE|DR\.?|COURT|CT\.?|TERRACE|HILL|WALL|ROW|PARADE|GARDENS|CRESCENT|CLOSE|HIGHWAY|PARKWAY|PLAZA|QUAY|WHARF|[A-ZÄÖÜ]*STRASSE|[A-ZÄÖÜ]*STRAßE|[A-ZÄÖÜ]*STR\.|[A-ZÄÖÜ]*WEG|[A-ZÄÖÜ]*PLATZ|[A-ZÄÖÜ]*GASSE|[A-ZÄÖÜ]*ALLEE|[A-ZÄÖÜ]*DAMM|[A-Z]*STRAAT|[A-Z]*GRACHT|[A-Z]*LAAN|[A-Z]*PLEIN|RUE|AVENIDA|CALLE|VIA|VIALE|PIAZZA|CORSO|PLAZA|RUA|ULICA|UL\.)(?=[\s,]|$)/i;
const NOT_STREET = /\b(P\.?O\.? BOX|POSTFACH|BOITE POSTALE|SUITE|FLOOR|FL\.|LEVEL|UNIT|C\/O|ATTN|BUILDING|TOWER|HOUSE)\b/i;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const upper = (s: string) => s.toUpperCase();

function countryOf(seg: string): { code: string; rest: string } | null {
  const s = clean(seg).replace(/[.,;]+$/, '');
  const u = upper(s);
  if (/^[A-Z]{2}$/.test(u) && COUNTRIES.has(u)) return { code: u, rest: '' };
  if (NAMES[u]) return { code: NAMES[u], rest: '' };
  for (const [name, code] of Object.entries(NAMES)) {
    if (name.length > 3 && u.endsWith(' ' + name)) return { code, rest: clean(s.slice(0, s.length - name.length)).replace(/[,;]$/, '') };
  }
  // "LONDON EC3V 9AA GB": a country code after the town or postcode.
  const m = /^(.*\S)[ ,]+([A-Z]{2})$/.exec(s);
  if (m && COUNTRIES.has(m[2]) && /[A-Za-z]{3}|\d/.test(m[1])) return { code: m[2], rest: clean(m[1]).replace(/[,;]$/, '') };
  return null;
}

function street(seg: string): { StrtNm: string; BldgNb?: string } | null {
  const s = clean(seg).replace(/,$/, '');
  if (NOT_STREET.test(s)) return null;
  let m = /^(\d+[A-Z]?(?:[-/]\d+[A-Z]?)?)\s*,?\s+(\D.*)$/i.exec(s); // 12 LOMBARD STREET, 350 FIFTH AVENUE
  if (m) return { BldgNb: m[1], StrtNm: m[2] };
  m = /^(\D.*?)\s*,?\s+(\d+[A-Z]?(?:[-/]\d+[A-Z]?)?)$/i.exec(s); // HAUPTSTRASSE 5, KEIZERSGRACHT 123
  if (m && STREET_WORD.test(m[1])) return { StrtNm: m[1], BldgNb: m[2] };
  if (STREET_WORD.test(s) && !/\d{4,}/.test(s)) return { StrtNm: s };
  return null;
}

/**
 * Split one free-text address (the lines after the name) into structured elements.
 * `hint` is a country taken from elsewhere (the party's IBAN, an agent's BIC); it is used only when the text names none.
 */
export function parseAddress(lines: string[], hint?: { country: string; from: string }): Parsed {
  const notes: string[] = [];
  // A line with commas is several parts: "12 Lombard Street, London EC3V 9AA, GB".
  let segs = lines.flatMap((l) => l.split(/,(?!\d)/)).map(clean).filter(Boolean);
  const a: Structured = { AdrLine: [] };
  if (!segs.length) return { address: a, confidence: 'low', mode: 'unresolved', notes: ['No address lines.'] };

  // 1. Country: the last part, or the end of it.
  let fromText = false;
  for (let i = segs.length - 1; i >= Math.max(0, segs.length - 2) && !a.Ctry; i--) {
    const c = countryOf(segs[i]);
    if (c) {
      a.Ctry = c.code;
      fromText = true;
      notes.push(`Ctry ${c.code}: from "${segs[i]}".`);
      if (c.rest) segs[i] = c.rest;
      else segs.splice(i, 1);
    }
  }
  // City-states: "Singapore 048616" names the country and the town at once.
  if (!a.Ctry) {
    for (let i = segs.length - 1; i >= 0 && !a.Ctry; i--) {
      const m = /^(SINGAPORE|HONG KONG|MONACO|LUXEMBOURG)\b/i.exec(segs[i]);
      if (m) {
        a.Ctry = NAMES[upper(m[1])] ?? (upper(m[1]) === 'MONACO' ? 'MC' : 'LU');
        fromText = true;
        notes.push(`Ctry ${a.Ctry}: "${m[1]}" is a city-state, so it is the town too.`);
      }
    }
  }
  if (!a.Ctry && hint && COUNTRIES.has(hint.country)) {
    a.Ctry = hint.country;
    notes.push(`Ctry ${hint.country}: not in the address; taken from ${hint.from}. Check it.`);
  }

  // 2. Postcode, with the town beside it (and the state, for the US).
  let postcodeFound = false;
  const pc = a.Ctry ? POSTCODE[a.Ctry] : undefined;
  if (pc) {
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i];
      if (street(s) && i < segs.length - 1) continue; // "350 FIFTH AVENUE": the number is a building, not a postcode
      const m = pc.exec(s);
      if (!m) continue;
      a.PstCd = clean(m[0].replace(/^L-/i, a.Ctry === 'LU' ? 'L-' : ''));
      let rest = clean(s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/^[,\s]+|[,\s]+$/g, '');
      if (a.Ctry === 'US') {
        const st = /^(.*?)[ ,]+([A-Z]{2})$/.exec(rest);
        if (st && US_STATES.has(st[2])) {
          a.CtrySubDvsn = st[2];
          rest = clean(st[1]);
        } else if (US_STATES.has(rest)) {
          a.CtrySubDvsn = rest;
          rest = '';
        }
      }
      postcodeFound = true;
      notes.push(`PstCd ${a.PstCd}: matches the ${a.Ctry} postcode format.`);
      if (rest) {
        a.TwnNm = rest;
        notes.push(`TwnNm ${rest}: next to the postcode.`);
        segs.splice(i, 1);
      } else {
        segs.splice(i, 1);
      }
      break;
    }
  }

  // 3. Town, if the postcode line didn't give it: the last part that isn't a street.
  if (!a.TwnNm) {
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i];
      if (street(s) || NOT_STREET.test(s) || /\d/.test(s)) continue;
      a.TwnNm = s;
      notes.push(`TwnNm ${s}: the last line that is not a street.`);
      segs.splice(i, 1);
      break;
    }
  }

  // 4. Street and building number.
  for (let i = 0; i < segs.length; i++) {
    const st = street(segs[i]);
    if (st) {
      a.StrtNm = st.StrtNm;
      if (st.BldgNb) a.BldgNb = st.BldgNb;
      notes.push(`StrtNm${st.BldgNb ? ' and BldgNb' : ''}: "${segs[i]}".`);
      segs.splice(i, 1);
      break;
    }
  }

  // 5. Whatever is left stays free text.
  a.AdrLine = segs;
  for (const [k, max] of Object.entries(MAX)) {
    const v = k === 'AdrLine' ? null : (a as Record<string, unknown>)[k];
    if (typeof v === 'string' && v.length > max) notes.push(`${k} is ${v.length} characters; the limit is ${max}.`);
  }
  if (a.AdrLine.some((l) => l.length > MAX.AdrLine)) notes.push(`An AdrLine is over ${MAX.AdrLine} characters.`);

  if (!a.TwnNm || !a.Ctry) {
    notes.push(`No ${[!a.TwnNm && 'town', !a.Ctry && 'country'].filter(Boolean).join(' or ')} could be read with confidence: left for a person to complete.`);
    return { address: a, confidence: 'low', mode: 'unresolved', notes };
  }
  if (a.AdrLine.length > 2) {
    notes.push(`${a.AdrLine.length} lines could not be placed; CBPR+ allows at most 2 next to TwnNm and Ctry: left for a person.`);
    return { address: a, confidence: 'low', mode: 'unresolved', notes };
  }
  const tooLong = notes.some((n) => /characters; the limit|over \d+ characters/.test(n));
  const confidence: Confidence = !tooLong && fromText && (postcodeFound || NO_POSTCODE.has(a.Ctry)) ? 'high' : 'medium';
  if (confidence === 'medium') notes.push('Check before sending: ' + (tooLong ? 'a value is too long.' : !fromText ? 'the country is not in the address.' : 'no postcode in the expected format.'));
  return { address: a, confidence, mode: a.AdrLine.length ? 'hybrid' : 'structured', notes };
}

// ---- messages ---------------------------------------------------------------------------

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ROLES: Record<string, string> = {
  Dbtr: 'Debtor (payer)', Cdtr: 'Creditor (payee)', UltmtDbtr: 'Ultimate debtor', UltmtCdtr: 'Ultimate creditor', InitgPty: 'Initiating party',
  DbtrAgt: "Debtor's bank", CdtrAgt: "Creditor's bank", IntrmyAgt1: 'Intermediary bank', IntrmyAgt2: 'Intermediary bank 2', IntrmyAgt3: 'Intermediary bank 3',
  InstgAgt: 'Instructing bank', InstdAgt: 'Instructed bank', PrvsInstgAgt1: 'Previous instructing bank',
};

export type PartyFix = {
  role: string;
  element: string;
  name: string | null;
  line: number;
  before: Structured;
  /** "compliant": already had TwnNm and Ctry (and at most 2 AdrLine); left alone. */
  status: 'compliant' | 'fixed' | 'check' | 'needs-person';
  after: Structured | null;
  confidence: Confidence | null;
  notes: string[];
};

export type MessageFix = {
  ok: boolean;
  error?: string;
  message: string | null;
  xml: string;
  parties: PartyFix[];
  summary: { addresses: number; compliant: number; fixed: number; check: number; needsPerson: number; readyBefore: number; readyAfter: number };
  before: Report;
  after: Report;
};

function readBlock(inner: string): Structured {
  const s: Structured = { AdrLine: [] };
  for (const m of inner.matchAll(/<(?:[\w-]+:)?(\w+)>([^<]*)<\/(?:[\w-]+:)?\1>/g)) {
    const v = decode(m[2]).trim();
    if (m[1] === 'AdrLine') s.AdrLine.push(v);
    else (s as Record<string, unknown>)[m[1]] = v;
  }
  return s;
}

const ORDER = ['StrtNm', 'BldgNb', 'PstCd', 'TwnNm', 'CtrySubDvsn', 'Ctry'] as const;
function writeBlock(a: Structured, prefix: string, indent: string, closeIndent: string): string {
  const el = (n: string, v: string) => `${indent}<${prefix}${n}>${encode(v)}</${prefix}${n}>`;
  const rows = [...ORDER.filter((k) => a[k]).map((k) => el(k, a[k]!)), ...a.AdrLine.map((l) => el('AdrLine', l))];
  return `\n${rows.join('\n')}\n${closeIndent}`;
}

/** Postal addresses in a pacs.008/pacs.009/pacs.004/pain.001 (any ISO 20022 payment message): each one read, split where it can be, and the message re-checked. */
export function fixMessage(xml: string, now?: Date): MessageFix {
  const before = validate(xml, { now });
  const empty = { addresses: 0, compliant: 0, fixed: 0, check: 0, needsPerson: 0, readyBefore: 0, readyAfter: 0 };
  if (before.issues.some((i) => i.code === 'NOT_XML')) return { ok: false, error: 'This is not well-formed XML.', message: null, xml, parties: [], summary: empty, before, after: before };
  const parties: PartyFix[] = [];
  const re = /(<(?:([\w-]+):)?PstlAdr>)([\s\S]*?)(<\/(?:[\w-]+:)?PstlAdr>)/g;
  const out = xml.replace(re, (whole, open: string, prefixName: string | undefined, inner: string, close: string, offset: number) => {
    const prior = xml.slice(0, offset);
    const line = prior.split('\n').length;
    const roleM = [...prior.matchAll(/<(?:[\w-]+:)?(\w+)>/g)].reverse().find((m) => ROLES[m[1]] && !prior.slice(m.index).includes(`</${m[1]}>`) && !new RegExp(`</(?:[\\w-]+:)?${m[1]}>`).test(prior.slice(m.index)));
    const role = roleM?.[1] ?? 'Party';
    const scope = roleM ? prior.slice(roleM.index) : '';
    const name = /<(?:[\w-]+:)?Nm>([^<]*)<\/(?:[\w-]+:)?Nm>/.exec(scope)?.[1] ?? null;
    const b = readBlock(inner);
    const fix: PartyFix = { role: ROLES[role] ?? role, element: role, name: name ? decode(name) : null, line, before: b, status: 'compliant', after: null, confidence: null, notes: [] };
    parties.push(fix);
    if (b.TwnNm && b.Ctry && b.AdrLine.length <= 2) return whole;
    // Country hints: an agent's BIC (in its block), else the account IBAN that follows a party.
    const after = xml.slice(offset + whole.length, offset + whole.length + 1500);
    const bic = /<(?:[\w-]+:)?BICFI>([A-Z0-9]{8,11})</.exec(scope + after.split(new RegExp(`</(?:[\\w-]+:)?${role}>`))[0])?.[1];
    const iban = /<(?:[\w-]+:)?IBAN>([A-Z]{2})/.exec(after)?.[1];
    const hint = bic ? { country: bic.slice(4, 6), from: `the bank's BIC ${bic}` } : iban && !role.endsWith('Agt') ? { country: iban, from: 'the account IBAN that follows' } : undefined;
    // Keep what is already structured; read only the free lines.
    const known = Object.fromEntries(ORDER.filter((k) => b[k]).map((k) => [k, b[k]]));
    const p = parseAddress(b.AdrLine, b.Ctry ? { country: b.Ctry, from: 'its own Ctry element' } : hint);
    const merged: Structured = { ...p.address, ...known, AdrLine: p.address.AdrLine };
    fix.notes = p.notes;
    fix.confidence = p.confidence;
    if (p.mode === 'unresolved') {
      fix.status = 'needs-person';
      return whole;
    }
    fix.status = p.confidence === 'high' ? 'fixed' : 'check';
    fix.after = merged;
    const indent = /\n([ \t]*)</.exec(inner)?.[1] ?? '';
    const closeIndent = /\n([ \t]*)$/.exec(inner)?.[1] ?? '';
    return open + writeBlock(merged, prefixName ? `${prefixName}:` : '', indent, closeIndent) + close;
  });
  const afterReport = validate(out, { now });
  const n = (s: PartyFix['status']) => parties.filter((p) => p.status === s).length;
  const compliant = n('compliant');
  return {
    ok: true,
    message: before.message,
    xml: out,
    parties,
    summary: {
      addresses: parties.length, compliant, fixed: n('fixed'), check: n('check'), needsPerson: n('needs-person'),
      readyBefore: parties.length ? Math.round((compliant / parties.length) * 100) : 100,
      readyAfter: parties.length ? Math.round(((compliant + n('fixed') + n('check')) / parties.length) * 100) : 100,
    },
    before,
    after: afterReport,
  };
}

// ---- address lists ---------------------------------------------------------------------

export type ListRow = { block: number; name: string | null; input: string[]; parsed: Parsed };

/** A beneficiary file: addresses separated by blank lines (or one per line, parts split by commas). */
export function fixList(text: string, firstLineIsName = true): ListRow[] {
  const blocks = text.split(/\r?\n\s*\r?\n/).map((b) => b.split(/\r?\n/).map(clean).filter(Boolean)).filter((b) => b.length);
  // One address per line, comma-separated, when nothing is separated by blank lines.
  const rows = blocks.length === 1 && blocks[0].length > 1 && blocks[0].every((l) => l.includes(',')) ? blocks[0].map((l) => [l]) : blocks;
  return rows.slice(0, 500).map((lines, i) => {
    let name: string | null = null;
    let rest = lines;
    if (lines.length === 1) {
      const parts = lines[0].split(',').map(clean);
      if (firstLineIsName && parts.length > 2) { name = parts[0]; rest = [parts.slice(1).join(', ')]; }
    } else if (firstLineIsName) {
      name = lines[0];
      rest = lines.slice(1);
    }
    return { block: i + 1, name, input: rest, parsed: parseAddress(rest) };
  });
}

const csvCell = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
export function listCsv(rows: ListRow[]): string {
  const head = ['row', 'name', 'input', 'status', 'confidence', 'StrtNm', 'BldgNb', 'PstCd', 'TwnNm', 'CtrySubDvsn', 'Ctry', 'AdrLine1', 'AdrLine2', 'notes'];
  const body = rows.map((r) => {
    const a = r.parsed.address;
    return [String(r.block), r.name ?? '', r.input.join(' | '), r.parsed.mode, r.parsed.confidence, a.StrtNm ?? '', a.BldgNb ?? '', a.PstCd ?? '', a.TwnNm ?? '', a.CtrySubDvsn ?? '', a.Ctry ?? '', a.AdrLine[0] ?? '', a.AdrLine[1] ?? '', r.parsed.notes.join(' ')].map(csvCell).join(',');
  });
  return [head.join(','), ...body].join('\n') + '\n';
}

export const ADDRESS_NOTE = ADDRESS_DEADLINE_NOTE;
