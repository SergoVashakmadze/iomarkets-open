// SYNTHETIC TEST DATA GENERATOR for ISO 20022 messages (camt.053.001.08, pacs.008.001.08, pain.001.001.09).
//
// Everything produced here is fictional: IBANs carry correct check digits but use obviously fictional bank codes
// (DE 99999999, GB/NL/IE "FXTB"), BICs use the "FXT?" institution prefix with a test location, and every name is invented.
// Each file begins with a SYNTHETIC comment. Pure and dependency-free (no browser or Node APIs): usable from the
// Fixture Generator page, from tests and from a node script.
//
// Two modes:
//   valid                 every output passes the Test Bench with zero errors (warnings can occur, e.g. ZERO_AMOUNT).
//   invalid-on-purpose    one or more chosen defects; the result lists the Test Bench issue codes they are designed to raise.
// The same seed and options always give byte-identical output (a small seeded PRNG, never Math.random or the clock).

import { COUNTRIES, CURRENCIES, minorUnits, mod97 } from './codes.ts';

export type FixtureType = 'camt.053.001.08' | 'pacs.008.001.08' | 'pain.001.001.09';
export const FIXTURE_TYPES: { id: FixtureType; title: string }[] = [
  { id: 'camt.053.001.08', title: 'Bank to customer statement' },
  { id: 'pacs.008.001.08', title: 'FI to FI customer credit transfer' },
  { id: 'pain.001.001.09', title: 'Customer credit transfer initiation' },
];

export type FixtureMode = 'valid' | 'invalid-on-purpose';

export type EdgeCase = 'multiCurrency' | 'zeroAmount' | 'longRemittance' | 'specialChars' | 'overdrawn' | 'reversals' | 'minMaxLength' | 'structuredAddress';
export const EDGE_CASES: { id: EdgeCase; label: string; types: FixtureType[]; what: string }[] = [
  { id: 'multiCurrency', label: 'Multi-currency', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], what: 'Several currencies in one file: one statement or payment block per currency, or mixed settlement currencies.' },
  { id: 'zeroAmount', label: 'Zero-amount entry', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], what: 'One entry or payment of 0.00 (the bench warns ZERO_AMOUNT on pacs.008).' },
  { id: 'longRemittance', label: 'Very long remittance text', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], what: 'Unstructured remittance at its 140-character limit (500 for the statement entry note).' },
  { id: 'specialChars', label: 'Special and Unicode characters', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], what: 'Names and text with & < > " \' accents and CJK, correctly XML-escaped.' },
  { id: 'overdrawn', label: 'Negative (overdrawn) closing balance', types: ['camt.053.001.08'], what: 'The closing balance is a debit; opening and entries still add up.' },
  { id: 'reversals', label: 'Reversal entries (RvslInd)', types: ['camt.053.001.08'], what: 'Some entries carry RvslInd true, in the opposite direction.' },
  { id: 'minMaxLength', label: 'Min and max length fields', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], what: 'Identifiers and names alternate between 1 character and their maximum length.' },
  { id: 'structuredAddress', label: 'Fully structured address (else hybrid)', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], what: 'StrtNm / BldgNb / PstCd / TwnNm / Ctry. Without it, addresses are hybrid: TwnNm and Ctry plus up to 2 AdrLine, the minimum CBPR+ accepts.' },
];

export type InvalidKind = 'bad-iban-checksum' | 'bad-bic-country' | 'count-mismatch' | 'sum-mismatch' | 'balance-mismatch' | 'duplicate-id' | 'duplicate-uetr' | 'amount-decimals';
export const INVALID_KINDS: { id: InvalidKind; label: string; types: FixtureType[]; codes: Partial<Record<FixtureType, string[]>>; what: string }[] = [
  { id: 'bad-iban-checksum', label: 'Bad IBAN check digits', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], codes: { 'camt.053.001.08': ['IBAN_CHECKSUM'], 'pacs.008.001.08': ['IBAN_CHECKSUM'], 'pain.001.001.09': ['IBAN_CHECKSUM'] }, what: 'The first account IBAN has wrong mod-97 check digits.' },
  { id: 'bad-bic-country', label: 'BIC with a non-country code', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], codes: { 'camt.053.001.08': ['BIC_COUNTRY'], 'pacs.008.001.08': ['BIC_COUNTRY'], 'pain.001.001.09': ['BIC_COUNTRY'] }, what: 'Characters 5-6 of a BIC are "ZZ".' },
  { id: 'count-mismatch', label: 'Counts that do not add up', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], codes: { 'camt.053.001.08': ['ENTRY_COUNT'], 'pacs.008.001.08': ['NB_OF_TXS'], 'pain.001.001.09': ['NB_OF_TXS'] }, what: 'NbOfTxs / NbOfNtries is one more than the real count.' },
  { id: 'sum-mismatch', label: 'Totals that do not add up', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], codes: { 'camt.053.001.08': ['ENTRY_SUM'], 'pacs.008.001.08': ['CTRL_SUM'], 'pain.001.001.09': ['CTRL_SUM'] }, what: 'CtrlSum / TtlNtries Sum is off by one unit.' },
  { id: 'balance-mismatch', label: 'Balances that do not add up', types: ['camt.053.001.08'], codes: { 'camt.053.001.08': ['BALANCE_MISMATCH'] }, what: 'Opening balance plus the entries is not the closing balance.' },
  { id: 'duplicate-id', label: 'Duplicate identifier (EndToEndId / NtryRef)', types: ['camt.053.001.08', 'pacs.008.001.08', 'pain.001.001.09'], codes: { 'camt.053.001.08': ['DUPLICATE_ID'], 'pacs.008.001.08': ['DUPLICATE_ID'], 'pain.001.001.09': ['DUPLICATE_ID'] }, what: 'Two items share an EndToEndId (pain.001, and TxId on pacs.008) or NtryRef (camt.053); the bench reports these as DUPLICATE_ID warnings.' },
  { id: 'duplicate-uetr', label: 'Duplicate UETR', types: ['pacs.008.001.08'], codes: { 'pacs.008.001.08': ['DUPLICATE_UETR'] }, what: 'Two payments carry the same UETR (an error).' },
  { id: 'amount-decimals', label: 'Decimals on a currency without them', types: ['pacs.008.001.08', 'pain.001.001.09'], codes: { 'pacs.008.001.08': ['AMOUNT_DECIMALS'], 'pain.001.001.09': ['AMOUNT_DECIMALS'] }, what: 'A JPY amount written 100.50 (JPY has no minor unit).' },
];

export type FixtureOptions = {
  type: FixtureType;
  /** Same seed + options gives byte-identical output. */
  seed: string | number;
  /** Entries (camt.053) or transactions (pacs.008, pain.001). 1 to MAX_COUNT. */
  count?: number;
  /** ISO 4217 codes; unknown ones are dropped. Default ['EUR']. */
  currencies?: string[];
  mode?: FixtureMode;
  /** Edge cases; only used in 'valid' mode and for 'invalid-on-purpose' as a base. */
  edgeCases?: EdgeCase[];
  /** Defects, only used in 'invalid-on-purpose'. Empty = the first one that applies. */
  invalid?: InvalidKind[];
};

export type FixtureResult = {
  type: FixtureType;
  mode: FixtureMode;
  seed: string;
  filename: string;
  xml: string;
  count: number;
  currencies: string[];
  /** Edge cases actually applied (those that fit the message type). */
  edgeCases: EdgeCase[];
  /** invalid-on-purpose: the defects applied. */
  invalid: InvalidKind[];
  /** invalid-on-purpose: the Test Bench issue codes this file is designed to raise (empty in valid mode). */
  expectedCodes: string[];
  /** Why an option was adjusted or ignored. */
  notes: string[];
};

export const MAX_COUNT = 500;
export const MAX_ZIP_FILES = 100;

// ---- seeded PRNG ---------------------------------------------------------------------

/** cyrb128-style string hash to a 32-bit seed. */
function hashSeed(s: string): number {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h1 ^ h2) >>> 0;
}

class Rng {
  private s: number;
  constructor(seed: string) { this.s = hashSeed(seed); }
  /** mulberry32 */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  pick<T>(a: readonly T[]): T { return a[this.int(0, a.length - 1)]; }
  chance(p: number): boolean { return this.next() < p; }
  hex(n: number): string { let o = ''; while (o.length < n) o += this.int(0, 15).toString(16); return o; }
  digits(n: number): string { let o = ''; while (o.length < n) o += String(this.int(0, 9)); return o; }
}

// ---- tiny XML tree -------------------------------------------------------------------

type N = { n: string; a?: Record<string, string>; t?: string; c?: N[] };
type Kids = (N | null | undefined | false)[];
const T = (n: string, t: string | number, a?: Record<string, string>): N => ({ n, t: String(t), a });
const G = (n: string, ...c: Kids): N => ({ n, c: c.filter((x): x is N => !!x) });

// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const esc = (s: string) => s.replace(ILLEGAL, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function render(n: N, depth = 0): string {
  const pad = '  '.repeat(depth);
  const attrs = n.a ? Object.entries(n.a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('') : '';
  if (n.c) return `${pad}<${n.n}${attrs}>\n${n.c.map((x) => render(x, depth + 1)).join('\n')}\n${pad}</${n.n}>`;
  return `${pad}<${n.n}${attrs}>${esc(n.t ?? '')}</${n.n}>`;
}

// ---- amounts -------------------------------------------------------------------------

const scaleOf = (ccy: string) => minorUnits(ccy) ?? 2;
function fmtUnits(units: bigint, ccy: string): string {
  const scale = scaleOf(ccy);
  const neg = units < 0n;
  const s = (neg ? -units : units).toString().padStart(scale + 1, '0');
  return (neg ? '-' : '') + (scale ? `${s.slice(0, -scale)}.${s.slice(-scale)}` : s);
}
/** Exact sum of decimal strings, as text. */
function sumStr(xs: string[]): string {
  const SC = 5;
  let total = 0n;
  for (const x of xs) {
    const [i, f = ''] = x.split('.');
    total += BigInt(i + f.padEnd(SC, '0').slice(0, SC));
  }
  const s = total.toString().padStart(SC + 1, '0');
  const out = `${s.slice(0, -SC)}.${s.slice(-SC)}`.replace(/0+$/, '');
  return out.endsWith('.') ? out + '00' : out.split('.')[1].length < 2 ? out + '0' : out;
}
/** A random amount in minor units, roughly 1 to 25,000 of the currency's major unit. */
function randUnits(rng: Rng, ccy: string): bigint {
  const major = BigInt(rng.int(1, 25_000));
  const sc = scaleOf(ccy);
  const minor = sc ? BigInt(rng.int(0, 10 ** sc - 1)) : 0n;
  return major * 10n ** BigInt(sc) + minor;
}

// ---- fictional identifiers -----------------------------------------------------------

const toDigits = (s: string) => s.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
function makeIban(rng: Rng, cc: string): string {
  const bban =
    cc === 'DE' ? '99999999' + rng.digits(10)
    : cc === 'GB' ? 'FXTB' + '000000' + rng.digits(8)
    : cc === 'NL' ? 'FXTB' + rng.digits(10)
    : 'FXTB' + '000000' + rng.digits(8); // IE
  const cd = 98 - mod97(toDigits(bban + cc + '00'));
  return `${cc}${String(cd).padStart(2, '0')}${bban}`;
}
function breakIban(iban: string): string {
  const cd = (Number(iban.slice(2, 4)) % 97) + 1;
  return iban.slice(0, 2) + String(cd).padStart(2, '0') + iban.slice(4);
}
const BIC_INST = ['FXTA', 'FXTB', 'FXTC', 'FXTD'];
const bicFor = (rng: Rng, cc: string) => `${rng.pick(BIC_INST)}${cc}00XXX`;
const ACCT_COUNTRIES = ['DE', 'NL', 'GB', 'IE'] as const;

const CITIES: Record<string, string[]> = { DE: ['Musterstadt', 'Beispielhausen', 'Teststadt am Main'], NL: ['Voorbeeldstad', 'Proefdorp'], GB: ['Exampleton', 'Testford', 'Samplebury'], IE: ['Fixturetown', 'Mockbridge'] };
const STREETS = ['Synthetic Street', 'Testweg', 'Fixture Lane', 'Placeholder Road', 'Beispielstrasse'];
const ORG_A = ['Synthetic', 'Fixture', 'Sample', 'Placeholder', 'Mockup', 'Example'];
const ORG_B = ['Trading', 'Supplies', 'Logistik', 'Foods', 'Systems', 'Textiles', 'Maschinenbau'];
const SUFFIX: Record<string, string> = { DE: 'GmbH', NL: 'BV', GB: 'Ltd', IE: 'DAC' };
const REMIT = ['Invoice', 'Order', 'Subscription', 'Refund', 'Deposit'];
const UNICODE_NAMES = ['Müller & Søn <Test> "Zürich" \'Åland\'', 'Café Résumé & Co. – Fixture', '株式会社サンプル & Partners', 'O\'Brien "Quotes" <Ltd> & Sons', 'Niño Łódź Øre’s Tests'];

/** Repeat text to exactly `len` characters, never ending in a space. */
function fill(base: string, len: number): string {
  let s = '';
  while (s.length < len) s += base + ' ';
  s = s.slice(0, len);
  return s.endsWith(' ') ? s.slice(0, -1) + 'x' : s;
}

type Flags = { multi: boolean; zero: boolean; longRem: boolean; chars: boolean; overdrawn: boolean; reversals: boolean; minMax: boolean; structured: boolean };
type Inv = Set<InvalidKind>;

type Party = { name: string; cc: string; iban: string; bic: string; addr: N[] };

function makeParty(rng: Rng, f: Flags, idx: number, tag: string): Party {
  const cc = rng.pick(ACCT_COUNTRIES);
  const max = f.minMax && idx % 2 === 1;
  const min = f.minMax && idx % 2 === 0;
  let name = f.chars ? rng.pick(UNICODE_NAMES) : `${rng.pick(ORG_A)} ${rng.pick(ORG_B)} ${SUFFIX[cc]}`;
  if (max) name = fill(name, 140);
  else if (min) name = 'X';
  const city = rng.pick(CITIES[cc]);
  const street = rng.pick(STREETS);
  let addr: N[];
  if (f.structured) {
    addr = max
      ? [T('StrtNm', fill(street, 70)), T('BldgNb', fill('12A', 16)), T('PstCd', fill('99999', 16)), T('TwnNm', fill(city, 35)), T('Ctry', cc)]
      : min
        ? [T('StrtNm', 'S'), T('BldgNb', '1'), T('PstCd', '0'), T('TwnNm', 'T'), T('Ctry', cc)]
        : [T('StrtNm', street), T('BldgNb', String(rng.int(1, 200))), T('PstCd', rng.digits(5)), T('TwnNm', city), T('Ctry', cc)];
  } else {
    addr = max
      ? [T('TwnNm', fill(city, 35)), T('Ctry', cc), T('AdrLine', fill(`${street} ${rng.int(1, 200)}`, 70)), T('AdrLine', fill(rng.digits(5), 70))]
      : min
        ? [T('TwnNm', 'T'), T('Ctry', cc), T('AdrLine', 'A')]
        : [T('TwnNm', city), T('Ctry', cc), T('AdrLine', `${street} ${rng.int(1, 200)}`), T('AdrLine', rng.digits(5))];
  }
  void tag;
  return { name, cc, iban: makeIban(rng, cc), bic: bicFor(rng, cc), addr };
}

const partyN = (name: string, p: Party): N => G(name, T('Nm', p.name), G('PstlAdr', ...p.addr));
const acctN = (name: string, iban: string, ccy?: string): N => G(name, G('Id', T('IBAN', iban)), ccy ? T('Ccy', ccy) : null);
const agentN = (name: string, bic: string): N => G(name, G('FinInstnId', T('BICFI', bic)));

function idOf(_rng: Rng, f: Flags, prefix: string, i: number, salt: string): string {
  if (f.minMax && i % 2 === 0) return i.toString(36);
  const base = `${prefix}-${salt}-${i + 1}`;
  return f.minMax ? fill(base.replace(/ /g, '-'), 35).replace(/ /g, 'x') : base;
}
function remittance(rng: Rng, f: Flags, i: number, long = 140): string {
  if (f.longRem) return fill(`SYNTHETIC remittance ${rng.pick(REMIT)} ${rng.int(1000, 9999)} ${f.chars ? 'é & <ref> "q"' : 'ref'}`, long);
  if (f.minMax && i % 2 === 0) return 'x';
  const text = `SYNTHETIC ${rng.pick(REMIT)} ${rng.int(1000, 9999)}`;
  return f.chars ? `${text} é & <ref> "q" '` : text;
}
function uetr(rng: Rng): string {
  return `${rng.hex(8)}-${rng.hex(4)}-4${rng.hex(3)}-${rng.pick(['8', '9', 'a', 'b'])}${rng.hex(3)}-${rng.hex(12)}`;
}

function isoDate(base: Date, plusDays = 0): string {
  const d = new Date(base.getTime() + plusDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

// ---- builders ------------------------------------------------------------------------

type Ctx = { rng: Rng; f: Flags; inv: Inv; ccys: string[]; count: number; salt: string; date: Date; day: string; created: string };

function groupCcy(c: Ctx, i: number): string { return c.f.multi ? c.ccys[i % c.ccys.length] : c.ccys[0]; }

// ----- pacs.008
function buildPacs008(c: Ctx): N {
  const { rng, f, inv } = c;
  const txs: N[] = [];
  const amts: string[] = [];
  const uetrs: string[] = [];
  const ibans: string[] = [];
  let firstTx = true;
  for (let i = 0; i < c.count; i++) {
    const ccy = groupCcy(c, i);
    let ccyUsed = ccy;
    let amt = i === 0 && f.zero ? fmtUnits(0n, ccy) : fmtUnits(randUnits(rng, ccy), ccy);
    if (i === 0 && inv.has('amount-decimals')) { ccyUsed = 'JPY'; amt = '100.50'; }
    amts.push(amt);
    const dbtr = makeParty(rng, f, i * 2, 'dbtr');
    const cdtr = makeParty(rng, f, i * 2 + 1, 'cdtr');
    let u = uetr(rng);
    if (inv.has('duplicate-uetr') && i === 1) u = uetrs[0];
    uetrs.push(u);
    const e2e = idOf(rng, f, 'E2E', i, c.salt);
    let txId = idOf(rng, f, 'TX', i, c.salt);
    if (inv.has('duplicate-id') && i === 1) txId = txs.length ? 'DUP' : txId;
    let dbtrIban = dbtr.iban;
    if (inv.has('bad-iban-checksum') && firstTx) dbtrIban = breakIban(dbtrIban);
    let dbtrBic = dbtr.bic;
    if (inv.has('bad-bic-country') && firstTx) dbtrBic = dbtrBic.slice(0, 4) + 'ZZ' + dbtrBic.slice(6);
    ibans.push(dbtrIban);
    txs.push(
      G('CdtTrfTxInf',
        G('PmtId', T('InstrId', idOf(rng, f, 'INS', i, c.salt)), T('EndToEndId', e2e), T('TxId', txId), T('UETR', u)),
        T('IntrBkSttlmAmt', amt, { Ccy: ccyUsed }),
        T('IntrBkSttlmDt', c.day),
        T('ChrgBr', 'SHAR'),
        agentN('InstgAgt', dbtrBic),
        agentN('InstdAgt', cdtr.bic),
        partyN('Dbtr', dbtr),
        acctN('DbtrAcct', dbtrIban),
        agentN('DbtrAgt', dbtrBic),
        agentN('CdtrAgt', cdtr.bic),
        partyN('Cdtr', cdtr),
        acctN('CdtrAcct', cdtr.iban),
        G('RmtInf', T('Ustrd', remittance(rng, f, i))),
      ),
    );
    firstTx = false;
  }
  // Duplicate TxIds: the second transaction repeats the first one's.
  if (inv.has('duplicate-id') && txs.length > 1) {
    const first = txs[0].c![0].c!.find((x) => x.n === 'TxId')!.t!;
    txs[1].c![0].c!.find((x) => x.n === 'TxId')!.t = first;
  }
  const singleCcy = new Set(txs.map((t) => t.c!.find((x) => x.n === 'IntrBkSttlmAmt')!.a!.Ccy)).size === 1;
  let nb = c.count;
  if (inv.has('count-mismatch')) nb += 1;
  let ctrl = sumStr(amts);
  if (inv.has('sum-mismatch')) ctrl = sumStr([ctrl, '1']);
  const withTotals = singleCcy || inv.has('sum-mismatch');
  const grp = G('GrpHdr',
    T('MsgId', `SYN-P008-${c.salt}`),
    T('CreDtTm', c.created),
    T('NbOfTxs', nb),
    withTotals ? T('CtrlSum', ctrl) : null,
    singleCcy && !inv.has('sum-mismatch') ? T('TtlIntrBkSttlmAmt', ctrl, { Ccy: txs[0].c!.find((x) => x.n === 'IntrBkSttlmAmt')!.a!.Ccy }) : null,
    G('SttlmInf', T('SttlmMtd', 'INDA')),
  );
  void ibans;
  return G('FIToFICstmrCdtTrf', grp, ...txs);
}

// ----- pain.001
function buildPain001(c: Ctx): N {
  const { rng, f, inv } = c;
  const ccys = f.multi ? c.ccys : [c.ccys[0]];
  type Tx = { n: N; amt: string };
  const blocks = new Map<string, Tx[]>();
  const dbtr = makeParty(rng, f, 0, 'dbtr');
  const all: string[] = [];
  let first = true;
  const e2es: string[] = [];
  for (let i = 0; i < c.count; i++) {
    let ccy = ccys[i % ccys.length];
    let amt = i === 0 && f.zero ? fmtUnits(0n, ccy) : fmtUnits(randUnits(rng, ccy), ccy);
    if (i === 0 && inv.has('amount-decimals')) { ccy = 'JPY'; amt = '100.50'; }
    const cdtr = makeParty(rng, f, i + 1, 'cdtr');
    let iban = cdtr.iban;
    if (inv.has('bad-iban-checksum') && first) iban = breakIban(iban);
    let bic = cdtr.bic;
    if (inv.has('bad-bic-country') && first) bic = bic.slice(0, 4) + 'ZZ' + bic.slice(6);
    let e2e = idOf(rng, f, 'E2E', i, c.salt);
    if (inv.has('duplicate-id') && i === 1) e2e = e2es[0];
    e2es.push(e2e);
    const n = G('CdtTrfTxInf',
      G('PmtId', T('InstrId', idOf(rng, f, 'INS', i, c.salt)), T('EndToEndId', e2e)),
      G('Amt', T('InstdAmt', amt, { Ccy: ccy })),
      agentN('CdtrAgt', bic),
      partyN('Cdtr', cdtr),
      acctN('CdtrAcct', iban),
      G('RmtInf', T('Ustrd', remittance(rng, f, i))),
    );
    const list = blocks.get(ccy) ?? [];
    list.push({ n, amt });
    blocks.set(ccy, list);
    all.push(amt);
    first = false;
  }
  const dbtrIban = dbtr.iban;
  let k = 0;
  const pmts: N[] = [];
  for (const [ccy, txs] of blocks) {
    k++;
    pmts.push(G('PmtInf',
      T('PmtInfId', `SYN-PMT-${c.salt}-${k}`),
      T('PmtMtd', 'TRF'),
      T('NbOfTxs', txs.length),
      T('CtrlSum', sumStr(txs.map((t) => t.amt))),
      G('ReqdExctnDt', T('Dt', isoDate(c.date, 1))),
      partyN('Dbtr', dbtr),
      acctN('DbtrAcct', dbtrIban, ccy === 'JPY' && inv.has('amount-decimals') ? undefined : ccy),
      agentN('DbtrAgt', dbtr.bic),
      T('ChrgBr', 'SLEV'),
      ...txs.map((t) => t.n),
    ));
  }
  let nb = c.count;
  if (inv.has('count-mismatch')) nb += 1;
  let ctrl = sumStr(all);
  if (inv.has('sum-mismatch')) ctrl = sumStr([ctrl, '1']);
  return G('CstmrCdtTrfInitn',
    G('GrpHdr', T('MsgId', `SYN-P001-${c.salt}`), T('CreDtTm', c.created), T('NbOfTxs', nb), T('CtrlSum', ctrl), G('InitgPty', T('Nm', dbtr.name))),
    ...pmts,
  );
}

// ----- camt.053
type Entry = { ccy: string; units: bigint; dir: 'CRDT' | 'DBIT'; rvsl: boolean; ref: string; e2e: string; uetr: string; party: Party; remit: string; note?: string };

function buildCamt053(c: Ctx): N {
  const { rng, f, inv } = c;
  const ccys = f.multi ? c.ccys.slice(0, Math.max(1, Math.min(c.ccys.length, c.count))) : [c.ccys[0]];
  const entries: Entry[] = [];
  const revIdx = new Set<number>();
  if (f.reversals) { for (let i = 2; i < c.count; i += 3) revIdx.add(i); if (!revIdx.size) revIdx.add(c.count - 1); }
  for (let i = 0; i < c.count; i++) {
    const ccy = ccys[i % ccys.length];
    const units = i === 0 && f.zero ? 0n : randUnits(rng, ccy);
    const rvsl = revIdx.has(i);
    entries.push({
      ccy, units, dir: units === 0n ? 'CRDT' : rng.chance(0.5) ? 'CRDT' : 'DBIT', rvsl,
      ref: `E-${String(i + 1).padStart(4, '0')}${f.minMax && i % 2 === 0 ? '' : '-' + c.salt}`.slice(0, 35),
      e2e: idOf(rng, f, 'E2E', i, c.salt), uetr: uetr(rng),
      party: makeParty(rng, f, i, 'cp'),
      remit: remittance(rng, f, i),
      note: f.longRem ? fill(`SYNTHETIC entry note ${i + 1}`, 500) : rvsl ? 'SYNTHETIC reversal of an earlier entry' : undefined,
    });
  }
  if (inv.has('duplicate-id') && entries.length > 1) entries[1].ref = entries[0].ref;
  const stmts: N[] = [];
  let sn = 0;
  for (const ccy of ccys) {
    sn++;
    const mine = entries.filter((e) => e.ccy === ccy);
    const signed = (e: Entry) => (e.dir === 'CRDT' ? e.units : -e.units);
    const move = mine.reduce((a, e) => a + signed(e), 0n);
    const cc = rng.pick(ACCT_COUNTRIES);
    let iban = makeIban(rng, cc);
    if (inv.has('bad-iban-checksum') && sn === 1) iban = breakIban(iban);
    let bic = bicFor(rng, cc);
    if (inv.has('bad-bic-country') && sn === 1) bic = bic.slice(0, 4) + 'ZZ' + bic.slice(6);
    const unit = 10n ** BigInt(scaleOf(ccy));
    let opening: bigint, closing: bigint;
    if (f.overdrawn) {
      closing = -(BigInt(rng.int(1, 5000)) * unit + BigInt(rng.int(0, 99)) % unit);
      opening = closing - move;
    } else {
      opening = BigInt(rng.int(10_000, 500_000)) * unit + (move < 0n ? -move : 0n);
      closing = opening + move;
    }
    let shownClosing = closing;
    if (inv.has('balance-mismatch') && sn === 1) shownClosing = closing + unit;
    const ind = (v: bigint): 'CRDT' | 'DBIT' => (v < 0n ? 'DBIT' : 'CRDT');
    const abs = (v: bigint) => (v < 0n ? -v : v);
    const bal = (cd: string, v: bigint) => G('Bal', G('Tp', G('CdOrPrtry', T('Cd', cd))), T('Amt', fmtUnits(abs(v), ccy), { Ccy: ccy }), T('CdtDbtInd', ind(v)), G('Dt', T('Dt', c.day)));
    const cr = mine.filter((e) => e.dir === 'CRDT');
    const db = mine.filter((e) => e.dir === 'DBIT');
    const sumU = (xs: Entry[]) => xs.reduce((a, e) => a + e.units, 0n);
    const total = sumU(mine);
    let nbAll = mine.length;
    if (inv.has('count-mismatch') && sn === 1) nbAll += 1;
    let sumAll = total;
    if (inv.has('sum-mismatch') && sn === 1) sumAll += unit;
    const net = move;
    const ntries = mine.map((e) => {
      const credit = e.dir === 'CRDT';
      const cp = e.party;
      return G('Ntry',
        T('NtryRef', e.ref),
        T('Amt', fmtUnits(e.units, ccy), { Ccy: ccy }),
        T('CdtDbtInd', e.dir),
        e.rvsl ? T('RvslInd', 'true') : null,
        G('Sts', T('Cd', 'BOOK')),
        G('BookgDt', T('Dt', c.day)),
        G('ValDt', T('Dt', c.day)),
        G('BkTxCd', G('Domn', T('Cd', 'PMNT'), G('Fmly', T('Cd', credit ? 'RCDT' : 'ICDT'), T('SubFmlyCd', 'ESCT')))),
        G('NtryDtls', G('TxDtls',
          G('Refs', T('EndToEndId', e.e2e), T('UETR', e.uetr)),
          G('RltdPties', credit ? partyWrap('Dbtr', cp) : partyWrap('Cdtr', cp), credit ? acctN('DbtrAcct', cp.iban) : acctN('CdtrAcct', cp.iban)),
          G('RmtInf', T('Ustrd', e.remit)),
        )),
        e.note ? T('AddtlNtryInf', e.note) : null,
      );
    });
    stmts.push(G('Stmt',
      T('Id', `SYN-STMT-${c.salt}-${sn}`),
      T('ElctrncSeqNb', rng.int(1, 999)),
      T('CreDtTm', c.created),
      G('Acct', G('Id', T('IBAN', iban)), T('Ccy', ccy), G('Ownr', T('Nm', 'SYNTHETIC ACCOUNT HOLDER')), agentN('Svcr', bic)),
      bal('OPBD', opening),
      bal('CLBD', shownClosing),
      G('TxsSummry',
        G('TtlNtries', T('NbOfNtries', nbAll), T('Sum', fmtUnits(sumAll, ccy)), G('TtlNetNtry', T('Amt', fmtUnits(abs(net), ccy)), T('CdtDbtInd', ind(net)))),
        G('TtlCdtNtries', T('NbOfNtries', cr.length), T('Sum', fmtUnits(sumU(cr), ccy))),
        G('TtlDbtNtries', T('NbOfNtries', db.length), T('Sum', fmtUnits(sumU(db), ccy))),
      ),
      ...ntries,
    ));
  }
  return G('BkToCstmrStmt', G('GrpHdr', T('MsgId', `SYN-C053-${c.salt}`), T('CreDtTm', c.created)), ...stmts);
}
const partyWrap = (name: string, p: Party): N => G(name, G('Pty', T('Nm', p.name), G('PstlAdr', ...p.addr)));

// ---- public API ----------------------------------------------------------------------

const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'seed';

/** The text of a comment that is always safe inside <!-- -->. */
const commentSafe = (s: string) => s.replace(ILLEGAL, '').replace(/-+/g, '-').replace(/[<>&]/g, '_').slice(0, 80);

function sanitizeCurrencies(input: string[] | undefined, multi: boolean, notes: string[]): string[] {
  const out: string[] = [];
  for (const raw of input ?? []) {
    const c = String(raw).trim().toUpperCase();
    if (!CURRENCIES.has(c)) { if (c) notes.push(`Ignored "${c}": not a current ISO 4217 code.`); continue; }
    if (!out.includes(c)) out.push(c);
  }
  if (!out.length) out.push('EUR');
  if (multi && out.length < 2) {
    for (const extra of ['USD', 'GBP', 'CHF']) if (!out.includes(extra) && out.length < 2) out.push(extra);
    notes.push(`Multi-currency needs two or more currencies; added ${out[1]}.`);
  }
  return out;
}

export function generateFixture(opts: FixtureOptions): FixtureResult {
  const notes: string[] = [];
  const type = opts.type;
  if (!FIXTURE_TYPES.some((t) => t.id === type)) throw new Error(`Unsupported message type: ${String(type)}`);
  const mode: FixtureMode = opts.mode === 'invalid-on-purpose' ? 'invalid-on-purpose' : 'valid';
  const seed = String(opts.seed ?? '');
  let count = Math.floor(Number(opts.count ?? 5));
  if (!Number.isFinite(count) || count < 1) count = 1;
  if (count > MAX_COUNT) { count = MAX_COUNT; notes.push(`Count limited to ${MAX_COUNT}.`); }

  const asked = new Set(opts.edgeCases ?? []);
  const applied: EdgeCase[] = [];
  for (const e of EDGE_CASES) {
    if (!asked.has(e.id)) continue;
    if (!e.types.includes(type)) notes.push(`${e.label} does not apply to ${type}; ignored.`);
    else applied.push(e.id);
  }
  const f: Flags = {
    multi: applied.includes('multiCurrency'), zero: applied.includes('zeroAmount'), longRem: applied.includes('longRemittance'), chars: applied.includes('specialChars'),
    overdrawn: applied.includes('overdrawn'), reversals: applied.includes('reversals'), minMax: applied.includes('minMaxLength'), structured: applied.includes('structuredAddress'),
  };

  let invalid: InvalidKind[] = [];
  if (mode === 'invalid-on-purpose') {
    const wanted = new Set(opts.invalid ?? []);
    invalid = INVALID_KINDS.filter((k) => wanted.has(k.id) && k.types.includes(type)).map((k) => k.id);
    for (const k of wanted) if (!INVALID_KINDS.find((x) => x.id === k)?.types.includes(type)) notes.push(`Defect "${k}" does not apply to ${type}; ignored.`);
    if (!invalid.length) { invalid = [INVALID_KINDS.find((k) => k.types.includes(type))!.id]; notes.push(`No applicable defect chosen; using ${invalid[0]}.`); }
    if ((invalid.includes('duplicate-id') || invalid.includes('duplicate-uetr')) && count < 2) { count = 2; notes.push('Duplicate defects need two items; count raised to 2.'); }
  } else if ((opts.invalid ?? []).length) notes.push('Defects are only applied in invalid-on-purpose mode.');

  const currencies = sanitizeCurrencies(opts.currencies, f.multi, notes);
  if (!f.multi && currencies.length > 1) notes.push(`Only ${currencies[0]} is used unless multi-currency is on.`);

  const rng = new Rng(`${type}|${seed}`);
  const date = new Date(Date.UTC(2026, 0, 5) + rng.int(0, 240) * 86_400_000);
  const day = isoDate(date);
  const created = `${day}T${String(rng.int(6, 22)).padStart(2, '0')}:${String(rng.int(0, 59)).padStart(2, '0')}:${String(rng.int(0, 59)).padStart(2, '0')}Z`;
  const c: Ctx = { rng, f, inv: new Set(invalid), ccys: currencies, count, salt: rng.hex(8), date, day, created };

  const body = type === 'pacs.008.001.08' ? buildPacs008(c) : type === 'pain.001.001.09' ? buildPain001(c) : buildCamt053(c);
  const expected = mode === 'valid' ? [] : [...new Set(invalid.flatMap((k) => INVALID_KINDS.find((x) => x.id === k)!.codes[type] ?? []))];

  const head = [
    `SYNTHETIC TEST DATA - generated by the IoMarkets.tech Fixture Generator (https://iomarkets.tech/fixtures). Every name, account number, BIC and amount is fictional; this is not a real message.`,
    `type=${type} mode=${mode} seed=${commentSafe(seed)} count=${count} currencies=${currencies.join(',')}${applied.length ? ` edge=${applied.join(',')}` : ''}`,
    ...(mode === 'invalid-on-purpose' ? [`INTENTIONALLY INVALID: defects=${invalid.join(',')}; designed to raise Test Bench codes: ${expected.join(', ')}`] : []),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${head.map((h) => `<!-- ${h} -->`).join('\n')}\n${render({ n: 'Document', a: { xmlns: `urn:iso:std:iso:20022:tech:xsd:${type}` }, c: [body] })}\n`;

  return {
    type, mode, seed, filename: `synthetic-${type}-${slug(seed)}-${mode === 'valid' ? 'valid' : 'invalid'}.xml`, xml, count, currencies,
    edgeCases: applied, invalid, expectedCodes: expected, notes,
  };
}

/** N files for a test suite: seeds are `${seed}-1`, `${seed}-2`, … so the set is as reproducible as one file. */
export function generateFixtures(opts: FixtureOptions, files: number): FixtureResult[] {
  const n = Math.max(1, Math.min(MAX_ZIP_FILES, Math.floor(files) || 1));
  return Array.from({ length: n }, (_, i) => generateFixture({ ...opts, seed: `${opts.seed}-${i + 1}` }));
}

// ---- fixtureZip: a stored (uncompressed) zip writer, no dependencies ---------------------

let CRC_TABLE: Uint32Array | null = null;
export function crc32(data: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a zip (method 0, stored) from text files; UTF-8 names. The timestamp is fixed so the zip is reproducible. */
export function fixtureZip(files: { name: string; content: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.content);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
    local.setUint16(10, DOS_TIME, true); local.setUint16(12, DOS_DATE, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true);
    cen.setUint16(12, DOS_TIME, true); cen.setUint16(14, DOS_DATE, true); cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true); cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

/** Convenience: N generated files as one zip, plus a README naming what they are. */
export function fixturesZip(results: FixtureResult[]): Uint8Array {
  const readme = [
    'SYNTHETIC TEST DATA from the IoMarkets.tech Fixture Generator (https://iomarkets.tech/fixtures).',
    'Everything in these files is fictional. Not real payments, accounts or banks.',
    '',
    ...results.map((r) => `${r.filename}: ${r.type}, ${r.mode}, seed ${r.seed}${r.expectedCodes.length ? `, designed to raise ${r.expectedCodes.join(', ')}` : ''}`),
    '',
  ].join('\n');
  return fixtureZip([{ name: 'README.txt', content: readme }, ...results.map((r) => ({ name: r.filename, content: r.xml }))]);
}

export { COUNTRIES };
