// MT103 to pacs.008 and MT202 / MT202 COV to pacs.009: turn SWIFT FIN payment messages into
// ISO 20022 pacs.008.001.08 (customer credit transfers) and pacs.009.001.08 (financial institution
// credit transfers, including cover payments), and run every result through the Test Bench. The same
// function runs on the iomarkets.tech/convert-payment page and behind POST /api/convert-payment.
// Pure and deterministic: no AI, no network, nothing stored. Both pacs.008 and pacs.009 have a schema
// and business rules in the bench (bench/models, bench/src/rules.ts), so both results are really
// validated, not assumed to be.
//
// What it reads:
//   - SWIFT blocks ({1:…}{2:…}{3:{121:…}}{4:\n:20:…\n-}) or the bare field text; several messages in
//     one file (each {1: starts one; bare, each :20: does);
//   - MT103 (:20: :23B: :23E: :32A: :33B: :36: :50A/F/K: :52A/D: :56A/D: :57A/D: :59/59A/59F: :70:
//     :71A: :71F: :71G: :72:), MT202 and MT202 COV (:20: :21: :32A: :52a: :53a: :54a: :56a: :57a:
//     :58a: :72:, and the COV's underlying customer credit transfer: :50a: :52a: :56a: :57a: :59a:
//     :70: :72: :33B:). Other message types are refused, by name.
// Where it goes (MT103 → pacs.008.001.08, one CdtTrfTxInf per message):
//   block 1 sender → InstgAgt, block 2 receiver → InstdAgt (input and output messages both handled)
//   {121:} UETR → PmtId/UETR (not invented: missing = warning, and the Test Bench says so too)
//   :20: → PmtId/InstrId and PmtId/TxId (our convention: the MT has one reference, pacs.008 wants both)
//   :70: /ROC/ → PmtId/EndToEndId; no /ROC/ → NOTPROVIDED (the MT103 has no end-to-end reference)
//   :23B: CRED → nothing (the normal case); SPRI/SSTD/SPAY → PmtTpInf/SvcLvl/Prtry; CRTS → warning (test)
//   :23E: SDVA → SvcLvl/Cd; CORT, INTC → Purp/Cd; CHQB, HOLD, PHOB, TELB → InstrForCdtrAgt; others dropped
//   :32A: → IntrBkSttlmDt and IntrBkSttlmAmt; :33B: → InstdAmt; :36: → XchgRate (only when the
//         currencies differ, as the ISO rule demands)
//   :71A: SHA → SHAR, OUR → DEBT, BEN → CRED (→ ChrgBr; SLEV has no MT103 equivalent)
//   :71F: / :71G: → ChrgsInf (Amt; Agt = the sender for 71F, the receiver for 71G)
//   :50A/F/K → Dbtr (+ DbtrAcct); :52a → DbtrAgt (absent = the sender, as the MT103 rules say)
//   :56a → IntrmyAgt1; :57a → CdtrAgt (absent = the receiver); :59/59A/59F → Cdtr (+ CdtrAcct)
//   :70: → RmtInf/Ustrd; :72: → InstrForNxtAgt/InstrInf
// MT202 → pacs.009.001.08:
//   :20: → InstrId and TxId, :21: → EndToEndId, :32A: → IntrBkSttlmDt/Amt, :52a → Dbtr (absent = the
//   sender), :58a → Cdtr (+ CdtrAcct), :57a → CdtrAgt, :56a → IntrmyAgt1, :72: → InstrForNxtAgt.
//   MT202 COV (block 3 {119:COV}, or :50a: in the second sequence): SttlmMtd COVE, :53a → InstgRmbrsmntAgt,
//   :54a → InstdRmbrsmntAgt, and the second sequence becomes UndrlygCstmrCdtTrf (:50a Dbtr, :52a DbtrAgt,
//   :56a IntrmyAgt1, :57a CdtrAgt, :59a Cdtr, :70 RmtInf, :72 InstrForNxtAgt, :33B InstdAmt).
// Messages that settle the same way go into one document (one pacs.008 for all the MT103s, and so on),
// so a file of 40 MT103s is one pacs.008 with 40 transactions.
//
// What is lossy or assumed (each one also raises a note, with the line):
//   - SttlmMtd: the MT does not say how it settles. MT103 and plain MT202 become INDA, said in a note.
//   - :53a:/:54a:/:55a: on an MT103 or plain MT202 are NOT mapped. ISO 20022's settlement rules (and the
//     Test Bench) allow reimbursement agents only with COVE, so there is no valid place for them under
//     INDA/INGA. The correspondent chain is dropped, with a warning. On a COV they are mapped.
//   - Addresses: 50K, 59, 52D/57D… are free text, kept as given: first line = Nm, the rest AdrLine.
//     Nothing is split into street/town/postcode. 50F/59F's numbered lines are read as defined: 1/ name,
//     2/ AdrLine, 3/ country and town (Ctry, TwnNm); 4/ to 8/ (birth, ids) and the party-identifier
//     line (CUST/DE/…) are dropped, with a warning, because the MT does not say if the party is a person
//     or an organisation.
//   - :70: codes other than /ROC/ (/INV/, /RFB/, /IPI/…) stay in Ustrd as text, not as Strd.
//   - :72: codes (/INS/, /ACC/, /INT/…) are not interpreted; the text goes in InstrInf as sent.
//   - :13C:, :26T:, :77B:, :77T:, :51A: have no mapping here and are said to be dropped. Block 5 and
//     the other block 3 fields are not carried.
//   - The SWIFT clearing code (//FW021000021) is mapped to ClrSysMmbId for the codes listed in CLEARING;
//     other codes go in as a proprietary clearing system id.
//   - Account numbers become IBAN when they are valid IBANs, else Othr/Id.

import { validate, type Report } from './index.ts';
import { CURRENCIES, ibanChecksumOk, minorUnits } from './codes.ts';
import { swiftAmount, swiftDate, type ConversionNote } from './mt940.ts';

export type { ConversionNote } from './mt940.ts';

export const MAX_MT_PAYMENT = 2_000_000;
export const MAX_MESSAGES = 5_000;
/** Per-field "mapped" notes are written for this many messages; after that only warnings and errors. */
export const MAPPED_NOTES_MESSAGES = 50;
export const PACS_008 = 'pacs.008.001.08';
export const PACS_009 = 'pacs.009.001.08';

export type PaymentMessageSummary = {
  /** MT103, MT202, MT202 COV, or the type the block 2 header named when it is not supported. */
  type: string;
  reference: string | null;
  related: string | null;
  uetr: string | null;
  sender: string | null;
  receiver: string | null;
  currency: string | null;
  amount: string | null;
  valueDate: string | null;
  /** The ISO 20022 message it went into, or null when it was not converted. */
  target: string | null;
  converted: boolean;
  line: number;
};

export type PaymentDocument = {
  message: typeof PACS_008 | typeof PACS_009;
  /** How it settles, as written to SttlmInf/SttlmMtd. */
  settlementMethod: string;
  transactions: number;
  xml: string;
  check: Report;
};

export type PaymentConversion = {
  ok: boolean;
  error?: string;
  /** The first document's XML (most files give one document). All of them are in `documents`. */
  xml: string | null;
  documents: PaymentDocument[];
  messages: PaymentMessageSummary[];
  /** Messages converted. */
  transactions: number;
  notes: ConversionNote[];
  /** The Test Bench report of the first document that fails, else of the first document. */
  check: Report | null;
};

export type PaymentOptions = {
  /** Creation time written to GrpHdr/CreDtTm, and "now" for the Test Bench (tests fix it). */
  now?: Date;
  /** GrpHdr/MsgId of the first document of each kind; defaults to MT103- or MT202- and the first :20:. */
  messageId?: string;
};

// ---- small helpers ----------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

const IBAN = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const BIC = /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
const UETR = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const isIban = (s: string) => IBAN.test(s) && ibanChecksumOk(s);

const SCALE = 5;
const units = (s: string) => {
  const [i, f = ''] = s.split('.');
  return BigInt(i || '0') * 10n ** BigInt(SCALE) + BigInt(f.padEnd(SCALE, '0').slice(0, SCALE) || '0');
};
const decimal = (v: bigint, minor: number) => {
  const whole = v / 10n ** BigInt(SCALE);
  let frac = (v % 10n ** BigInt(SCALE)).toString().padStart(SCALE, '0').replace(/0+$/, '');
  if (frac.length < minor) frac = frac.padEnd(minor, '0');
  return `${whole}${frac ? `.${frac}` : ''}`;
};

// ---- a tiny XML tree: empty containers vanish, so optional parts need no ifs ------------------

type N = { n: string; t?: string; a?: Record<string, string>; c?: N[]; keep?: boolean };
type Kid = N | null | undefined | false;

const E = (n: string, c: string | null | undefined | Kid[], a?: Record<string, string>, keep = false): N | null => {
  if (typeof c === 'string') return c === '' ? null : { n, t: clean(c), a };
  if (c == null) return null;
  const kids = c.filter((k): k is N => !!k);
  return kids.length || keep ? { n, c: kids, a, keep } : null;
};

function render(x: N, depth: number): string {
  const pad = '  '.repeat(depth);
  const attrs = x.a ? Object.entries(x.a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('') : '';
  if (x.t !== undefined) return `${pad}<${x.n}${attrs}>${esc(x.t)}</${x.n}>\n`;
  if (!x.c?.length) return `${pad}<${x.n}${attrs}/>\n`;
  return `${pad}<${x.n}${attrs}>\n${x.c.map((k) => render(k, depth + 1)).join('')}${pad}</${x.n}>\n`;
}

// ---- reading the MT: blocks and fields --------------------------------------------------------

export type MtField = { tag: string; lines: string[]; line: number };

export type MtMessage = {
  /** 103, 202 … from the block 2 header, else null (bare text: worked out from the fields). */
  blockType: string | null;
  sender: string | null;
  receiver: string | null;
  /** Block 3 {119:}, e.g. COV or STP. */
  service: string | null;
  uetr: string | null;
  fields: MtField[];
  line: number;
  hasBlocks: boolean;
};

/** A 12-character logical terminal address to its 11-character BIC (8 + branch; the 9th character is the terminal). */
const ltToBic = (lt: string): string | null => (lt.length === 12 ? `${lt.slice(0, 8)}${lt.slice(9, 12)}` : null);

/** The text of each message's field block and the header facts, from {1:}{2:}{3:}{4:…-}{5:}. */
function readBlocks(text: string, notes: ConversionNote[]): { block4: string; line: number; b1?: string; b2?: string; b3?: string }[] {
  const out: { block4: string; line: number; b1?: string; b2?: string; b3?: string }[] = [];
  const starts: number[] = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i);
  const lineAt = (idx: number) => {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] < idx) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
  let cur: { block4?: string; line: number; b1?: string; b2?: string; b3?: string } | null = null;
  const flush = () => {
    if (!cur) return;
    if (cur.block4 === undefined) notes.push({ severity: 'error', code: 'NO_TEXT_BLOCK', line: cur.line, message: 'A message has a header but no {4: … -} text block, so there are no fields to convert.' });
    else out.push({ block4: cur.block4, line: cur.line, b1: cur.b1, b2: cur.b2, b3: cur.b3 });
    cur = null;
  };
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    const gap = text.slice(i, open === -1 ? text.length : open).trim();
    if (gap) notes.push({ severity: 'warning', code: 'STRAY_TEXT', line: lineAt(i), message: `Text outside the SWIFT blocks was skipped: "${clip(gap, 40)}".` });
    if (open === -1) break;
    const m = /^\{([1-5]):/.exec(text.slice(open, open + 3));
    if (!m) {
      i = open + 1;
      continue;
    }
    const n = m[1];
    const start = open + 3;
    if (n === '4') {
      let end = text.indexOf('\n-}', start);
      let len = 3;
      if (end === -1) {
        end = text.indexOf('-}', start);
        len = 2;
      }
      if (end === -1) {
        const next = text.indexOf('{1:', start);
        end = next === -1 ? text.length : next;
        len = 0;
        notes.push({ severity: 'warning', code: 'UNTERMINATED_BLOCK', line: lineAt(open), message: 'The {4: block never ends with "-}". Read to the end of the message.' });
      }
      if (!cur) cur = { line: lineAt(open) };
      if (cur.block4 !== undefined) {
        flush();
        cur = { line: lineAt(open) };
      }
      cur.block4 = text.slice(start, end);
      cur.line = lineAt(open);
      flush();
      i = end + len;
      continue;
    }
    let depth = 1;
    let j = start;
    while (j < text.length && depth > 0) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
      j++;
    }
    const content = text.slice(start, depth === 0 ? j - 1 : j);
    if (n === '1') {
      flush();
      cur = { line: lineAt(open), b1: content };
    } else {
      if (!cur) cur = { line: lineAt(open) };
      if (n === '2') cur.b2 = content;
      if (n === '3') cur.b3 = content;
    }
    i = j;
  }
  flush();
  return out;
}

/** Fields in order: ":TAG:value" starts one, other lines continue it (kept as separate lines). */
function readFields(text: string, firstLine: number, notes: ConversionNote[]): MtField[] {
  const out: MtField[] = [];
  text.split('\n').forEach((raw, k) => {
    const line = firstLine + k;
    const s = raw.replace(/\s+$/, '');
    const m = /^:(\d{2}[A-Z]?):(.*)$/.exec(s);
    if (m) out.push({ tag: m[1], lines: [m[2]], line });
    else if (s === '' || s === '-' || s === '-}') return;
    else if (out.length) out[out.length - 1].lines.push(s);
    else notes.push({ severity: 'warning', code: 'TEXT_BEFORE_FIELDS', line, message: `Line ${line} comes before the first field and was skipped.` });
  });
  return out;
}

/** Every MT message in the input, SWIFT blocks or bare. Exported for tests and for other tools. */
export function readMtMessages(src: string, notes: ConversionNote[] = []): MtMessage[] {
  const text = src.replace(/\r\n?/g, '\n');
  const msgs: MtMessage[] = [];
  if (/\{4:/.test(text)) {
    for (const b of readBlocks(text, notes)) {
      const m: MtMessage = { blockType: null, sender: null, receiver: null, service: null, uetr: null, fields: [], line: b.line, hasBlocks: true };
      const b1 = b.b1 ? /^[A-Z]\d{2}([A-Z0-9]{12})/.exec(b.b1) : null;
      const lt1 = b1 ? ltToBic(b1[1]) : null;
      const b2 = b.b2 ?? '';
      const input = /^I(\d{3})([A-Z0-9]{12})/.exec(b2);
      const output = /^O(\d{3})\d{4}[0-9]{6}([A-Z0-9]{12})/.exec(b2);
      if (input) {
        m.blockType = input[1];
        m.sender = lt1;
        m.receiver = ltToBic(input[2]);
      } else if (output) {
        m.blockType = output[1];
        m.sender = ltToBic(output[2]);
        m.receiver = lt1;
      } else {
        m.sender = lt1;
        if (b.b2) notes.push({ severity: 'warning', code: 'BAD_HEADER', line: b.line, message: `Block 2 "${clip(b.b2, 40)}" is not a SWIFT application header, so the message type and the receiver are unknown.` });
      }
      for (const t of (b.b3 ?? '').matchAll(/\{(\d{3}):([^}]*)\}/g)) {
        if (t[1] === '119') m.service = t[2].trim().toUpperCase();
        if (t[1] === '121') m.uetr = t[2].trim();
      }
      m.fields = readFields(b.block4, b.line, notes);
      msgs.push(m);
    }
  } else {
    let cur: MtMessage | null = null;
    for (const f of readFields(text, 1, notes)) {
      if (!cur || (f.tag === '20' && cur.fields.some((x) => x.tag === '20'))) {
        cur = { blockType: null, sender: null, receiver: null, service: null, uetr: null, fields: [], line: f.line, hasBlocks: false };
        msgs.push(cur);
      }
      cur.fields.push(f);
    }
  }
  return msgs;
}

// ---- parties and agents -----------------------------------------------------------------------

type Agent = { bic: string | null; name: string | null; adr: string[]; clr: { code: string; id: string } | null; acct: string | null };
type Party = { name: string | null; adr: string[]; ctry: string | null; town: string | null; acct: string | null; bic: string | null };

/** SWIFT clearing codes → ISO ExternalClearingSystemIdentification1Code. */
const CLEARING: Record<string, string> = { FW: 'USABA', SC: 'GBDSC', AT: 'ATBLZ', BL: 'DEBLZ', SW: 'CHBCC', IT: 'ITNCC', CC: 'CACPA' };

type Ctx = {
  notes: ConversionNote[];
  say: (severity: ConversionNote['severity'], code: string, line: number, message: string) => void;
  mapped: (f: MtField, to: string) => void;
};

/** "/D/123", "/123" → "123". "//FW021000021" is a clearing code, not an account. */
function partyId(first: string): { acct: string | null; clr: { code: string; id: string } | null } {
  const cl = /^\/\/([A-Z]{2})(.+)$/.exec(first);
  if (cl) return { acct: null, clr: { code: cl[1], id: cl[2].trim() } };
  const a = /^\/(?:[CD]\/)?(.+)$/.exec(first);
  return { acct: a ? a[1].trim() : null, clr: null };
}

/** :52a:, :53a:, :54a:, :56a:, :57a:, :58a: in option A (BIC) or D (name and address). */
function readAgent(f: MtField, c: Ctx): Agent | null {
  const opt = f.tag.slice(2);
  const lines = f.lines.map((l) => l.trim()).filter(Boolean);
  const a: Agent = { bic: null, name: null, adr: [], clr: null, acct: null };
  if (opt !== 'A' && opt !== 'D') {
    c.say('warning', 'UNSUPPORTED_OPTION', f.line, `:${f.tag}: is in option ${opt || '(none)'}, which this converter does not read (it reads A, a BIC, and D, a name and address). The field was not mapped.`);
    return null;
  }
  if (lines[0]?.startsWith('/')) Object.assign(a, partyId(lines.shift()!));
  if (opt === 'A') {
    const bic = lines[0]?.toUpperCase() ?? '';
    if (!bic) {
      c.say('warning', 'BAD_FIELD', f.line, `:${f.tag}: has no BIC.`);
      return null;
    }
    if (!BIC.test(bic)) c.say('warning', 'BAD_BIC', f.line, `:${f.tag}: BIC "${bic}" is not 8 or 11 characters in BIC format; the Test Bench will flag it.`);
    a.bic = bic;
  } else {
    a.name = lines[0] ?? null;
    a.adr = lines.slice(1).map((l) => clip(l, 70));
    if (!a.name && !a.clr && !a.acct) return null;
    c.say('info', 'ADDRESS_UNSTRUCTURED', f.line, `:${f.tag}: is a name and address in free text: first line to Nm, the rest to PstlAdr/AdrLine, as sent. Nothing was split into street, town or postcode. CBPR+ requires TwnNm and Ctry in their own elements (Swift deferred the 14 November 2026 cut-off; a new date is due by December 2026): add them before sending.`);
  }
  if (a.clr && !CLEARING[a.clr.code]) c.say('info', 'CLEARING_PROPRIETARY', f.line, `Clearing code ${a.clr.code} has no ISO code in this converter; it went in as a proprietary clearing system id.`);
  return a;
}

/** :50A/F/K and :59/59A/59F. */
function readParty(f: MtField, c: Ctx): Party | null {
  const opt = f.tag.slice(2);
  const lines = f.lines.map((l) => l.trim()).filter(Boolean);
  const p: Party = { name: null, adr: [], ctry: null, town: null, acct: null, bic: null };
  if (opt === 'A') {
    if (lines[0]?.startsWith('/')) p.acct = partyId(lines.shift()!).acct;
    const bic = lines[0]?.toUpperCase() ?? '';
    if (!BIC.test(bic)) c.say('warning', 'BAD_BIC', f.line, `:${f.tag}: BIC "${bic}" is not 8 or 11 characters in BIC format; the Test Bench will flag it.`);
    p.bic = bic || null;
    return p;
  }
  if (opt === 'K' || opt === '') {
    if (lines[0]?.startsWith('/')) p.acct = lines.shift()!.slice(1).replace(/^[CD]\//, '').trim() || null;
    p.name = lines[0] ?? null;
    p.adr = lines.slice(1, 8).map((l) => clip(l, 70));
    c.say('info', 'ADDRESS_UNSTRUCTURED', f.line, `:${f.tag}: is free text: first line to Nm, the other lines to PstlAdr/AdrLine, as sent. The MT does not say which line is street, town or postcode, so none was split out. CBPR+ requires TwnNm and Ctry in their own elements (Swift deferred the 14 November 2026 cut-off; a new date is due by December 2026): add them before sending.`);
    return p;
  }
  if (opt === 'F') {
    if (lines[0]?.startsWith('/')) p.acct = lines.shift()!.slice(1).trim() || null;
    else if (/^[A-Z]{4}\/[A-Z]{2}\//.test(lines[0] ?? '')) {
      c.say('warning', 'LOSSY', f.line, `:${f.tag}: party identifier "${lines[0]}" was not mapped: the MT does not say whether the party is a person or an organisation, and ISO 20022 keeps those apart.`);
      lines.shift();
    }
    const dropped: string[] = [];
    let last = '';
    const names: string[] = [];
    for (const l of lines) {
      const m = /^([1-8])\/(.*)$/.exec(l);
      if (!m) {
        if (l.startsWith('//') && last === '1') names.push(l.slice(2));
        else if (l.startsWith('//') && last === '2') p.adr.push(l.slice(2));
        continue;
      }
      last = m[1];
      if (m[1] === '1') names.push(m[2]);
      else if (m[1] === '2') p.adr.push(clip(m[2], 70));
      else if (m[1] === '3') {
        const cm = /^([A-Z]{2})\/(.*)$/.exec(m[2]);
        if (cm) {
          p.ctry = cm[1];
          p.town = clip(cm[2], 35) || null;
        } else dropped.push('3/');
      } else dropped.push(`${m[1]}/`);
    }
    p.name = names.join(' ') || null;
    if (dropped.length) c.say('warning', 'LOSSY', f.line, `:${f.tag}: lines ${[...new Set(dropped)].join(' ')} (birth details, identification numbers, additional information) were not mapped.`);
    c.say('info', 'ADDRESS_STRUCTURE', f.line, `:${f.tag}: numbered lines read as defined: 1/ name, 2/ AdrLine, 3/ country and town (Ctry, TwnNm). No further structure was inferred.`);
    return p;
  }
  c.say('error', 'UNSUPPORTED_OPTION', f.line, `:${f.tag}: option ${opt} is not read (50A, 50F, 50K, 59, 59A and 59F are).`);
  return null;
}

const fiNode = (tag: string, a: Agent | null): N | null =>
  a
    ? E(tag, [
        E('FinInstnId', [
          E('BICFI', a.bic),
          a.clr && E('ClrSysMmbId', [E('ClrSysId', [CLEARING[a.clr.code] ? E('Cd', CLEARING[a.clr.code]) : E('Prtry', a.clr.code)]), E('MmbId', clip(a.clr.id, 35))]),
          E('Nm', a.name && clip(a.name, 140)),
          a.adr.length ? E('PstlAdr', a.adr.map((l) => E('AdrLine', l))) : null,
        ]),
      ])
    : null;

const bicNode = (tag: string, bic: string | null): N | null => (bic ? E(tag, [E('FinInstnId', [E('BICFI', bic)])]) : null);

function acctNode(tag: string, acct: string | null | undefined, c?: Ctx, line = 0): N | null {
  if (!acct) return null;
  if (isIban(acct)) return E(tag, [E('Id', [E('IBAN', acct)])]);
  if (IBAN.test(acct) && c) c.say('warning', 'IBAN_CHECKSUM', line, `The account ${acct} looks like an IBAN but fails its check digits, so it went in as a plain account number (Othr/Id).`);
  if (acct.length > 34 && c) c.say('warning', 'TOO_LONG', line, `The account ${acct} is over 34 characters; it was cut to fit Othr/Id.`);
  return E(tag, [E('Id', [E('Othr', [E('Id', clip(acct, 34))])])]);
}

function partyNode(tag: string, p: Party, c: Ctx, line: number): N | null {
  if (!p.name && !p.bic) c.say('warning', 'NO_NAME', line, `The ${tag === 'Dbtr' ? 'debtor' : 'creditor'} has no name in the MT (only an account), so ${tag} has no Nm.`);
  return E(
    tag,
    [
      E('Nm', p.name && clip(p.name, 140)),
      E('PstlAdr', [E('TwnNm', p.town), E('Ctry', p.ctry), ...p.adr.map((l) => E('AdrLine', l))]),
      p.bic ? E('Id', [E('OrgId', [E('AnyBIC', p.bic)])]) : null,
    ],
    undefined,
    true,
  );
}

// ---- the messages -----------------------------------------------------------------------------

type Tx = {
  kind: 'pacs.008' | 'pacs.009';
  node: N;
  sttlm: N;
  method: string;
  currency: string;
  amount: string;
  reference: string;
  line: number;
};

function convertMessage(m: MtMessage, type: '103' | '202', cov: boolean, c: Ctx, summary: PaymentMessageSummary): Tx | null {
  const used = new Set<MtField>();
  const idx = type === '202' && cov ? m.fields.findIndex((f) => f.tag.startsWith('50')) : -1;
  const A = idx === -1 ? m.fields : m.fields.slice(0, idx);
  const B = idx === -1 ? [] : m.fields.slice(idx);

  const take = (list: MtField[], pick: (f: MtField) => boolean, mandatory?: string): MtField | null => {
    const all = list.filter(pick);
    if (!all.length) {
      if (mandatory) c.say('error', 'MISSING_FIELD', m.line, `${mandatory} is missing; it is mandatory in ${cov ? 'MT202 COV' : `MT${type}`}.`);
      return null;
    }
    all.forEach((f) => used.add(f));
    for (const extra of all.slice(1)) c.say('warning', 'DUPLICATE_FIELD', extra.line, `:${extra.tag}: appears more than once; only the first (line ${all[0].line}) was used.`);
    return all[0];
  };
  const text = (f: MtField) => f.lines.join('').trim();
  const exact = (tag: string) => (f: MtField) => f.tag === tag;
  const fam = (base: string) => (f: MtField) => f.tag.startsWith(base);

  let blocking = false;
  const need = (f: MtField | null) => {
    if (!f) blocking = true;
    return f;
  };

  // :20: and, for MT202, :21:
  const f20 = need(take(A, exact('20'), ':20: Sender’s reference'));
  const f21 = type === '202' ? need(take(A, exact('21'), ':21: Related reference')) : null;
  const ref = f20 ? clip(text(f20), 16) : '';
  summary.reference = ref || null;
  if (f20 && text(f20).length > 16) c.say('warning', 'BAD_FIELD', f20.line, `:20: is over 16 characters ("${text(f20)}").`);
  if (f20) c.mapped(f20, 'PmtId/InstrId and PmtId/TxId');
  if (f21) {
    summary.related = text(f21);
    c.mapped(f21, 'PmtId/EndToEndId');
  }

  // :32A:
  const f32 = need(take(A, exact('32A'), ':32A: Value date, currency, amount'));
  let ccy = '';
  let amount = '';
  let date = '';
  if (f32) {
    const g = /^(\d{6})([A-Z]{3})(\d[\d,]*)$/.exec(text(f32));
    const d = g ? swiftDate(g[1]) : null;
    const a = g ? swiftAmount(g[3], g[2]) : null;
    if (!g || !d || !a) {
      c.say('error', 'BAD_FIELD', f32.line, `:32A: "${text(f32)}" is not a date (YYMMDD), a currency and an amount with a decimal comma.`);
      blocking = true;
    } else {
      ccy = g[2];
      amount = a;
      date = d;
      if (!CURRENCIES.has(ccy)) c.say('warning', 'BAD_CURRENCY', f32.line, `${ccy} is not an ISO 4217 currency in use.`);
      const minor = minorUnits(ccy) ?? 2;
      if ((a.split('.')[1]?.length ?? 0) > minor) c.say('warning', 'DECIMALS', f32.line, `${a} has more decimals than ${ccy} allows (${minor}).`);
      summary.currency = ccy;
      summary.amount = a;
      summary.valueDate = d;
      c.mapped(f32, 'IntrBkSttlmDt and IntrBkSttlmAmt');
    }
  }

  // UETR from block 3
  let uetr: string | null = null;
  if (m.uetr) {
    const u = m.uetr.toLowerCase();
    if (UETR.test(u)) uetr = u;
    else c.say('warning', 'BAD_UETR', m.line, `Block 3 {121:${m.uetr}} is not a UUID version 4, so it was not carried into PmtId/UETR.`);
  } else if (m.hasBlocks) c.say('warning', 'UETR_MISSING', m.line, 'Block 3 has no {121:} UETR. None was invented: CBPR+ and most RTGS systems need one, so add it before sending the pacs message.');
  else c.say('warning', 'UETR_MISSING', m.line, 'There are no SWIFT blocks, so there is no UETR ({121:} in block 3). None was invented.');
  summary.uetr = uetr;
  if (uetr) c.say('info', 'MAPPED', m.line, `{121:} UETR → PmtId/UETR.`);

  const sender = m.sender && BIC.test(m.sender) ? m.sender : null;
  const receiver = m.receiver && BIC.test(m.receiver) ? m.receiver : null;
  summary.sender = sender;
  summary.receiver = receiver;
  if (sender) c.say('info', 'MAPPED', m.line, `Block 1 sender ${sender} → InstgAgt.`);
  if (receiver) c.say('info', 'MAPPED', m.line, `Block 2 receiver ${receiver} → InstdAgt.`);
  if (!m.hasBlocks) c.say('info', 'NO_BLOCKS', m.line, 'There are no SWIFT blocks, so InstgAgt and InstdAgt are left out, and an absent :52a:/:57a: has no sender or receiver to fall back on.');

  // agents shared by both messages
  const agentOf = (list: MtField[], base: string, mandatory?: string): { f: MtField; a: Agent } | null => {
    const f = take(list, fam(base), mandatory);
    if (!f) return null;
    const a = readAgent(f, c);
    return a ? { f, a } : null;
  };
  const intr = agentOf(A, '56');
  const intrB = agentOf(B, '56');
  const reimb = { s: agentOf(A, '53'), r: agentOf(A, '54'), t: agentOf(A, '55') };
  const swiftInfo = (list: MtField[]) => {
    const f = take(list, exact('72'));
    if (!f) return [] as N[];
    c.mapped(f, 'InstrForNxtAgt/InstrInf (the codes were not interpreted)');
    const chunks: string[] = [];
    let cur = '';
    for (const l of f.lines.map((x) => x.trim()).filter(Boolean)) {
      const next = cur ? `${cur} ${l}` : l;
      if (next.length > 140) {
        chunks.push(cur);
        cur = l;
      } else cur = next;
    }
    if (cur) chunks.push(cur);
    c.say('info', 'LOSSY', f.line, ':72: sender-to-receiver codes (/INS/, /ACC/, /INT/…) are not interpreted; the text went into InstrForNxtAgt/InstrInf as sent.');
    return chunks.map((t) => E('InstrForNxtAgt', [E('InstrInf', clip(t, 140))])!);
  };

  let sttlmMethod = 'INDA';
  let sttlm: N;
  const dropReimb = () => {
    for (const r of [reimb.s, reimb.r, reimb.t])
      if (r)
        c.say('warning', 'LOSSY', r.f.line, `:${r.f.tag}: (a correspondent) was not mapped. ISO 20022's settlement rules allow reimbursement agents only with SttlmMtd COVE, so there is no valid place for it in a ${type === '103' ? 'pacs.008' : 'plain pacs.009'} settled INDA. The correspondent chain is lost; check the routing.`);
  };

  const makePmtId = (e2e: string) =>
    E('PmtId', [E('InstrId', ref), E('EndToEndId', clip(e2e, 35)), E('TxId', ref), E('UETR', uetr)]);

  if (type === '103') {
    // ---- MT103 → pacs.008 ----
    const f23 = take(A, exact('23B'));
    if (!f23) c.say('warning', 'MISSING_FIELD', m.line, ':23B: Bank operation code is missing; it is mandatory in MT103. Converted as CRED (no PmtTpInf).');
    const svc: Kid[] = [];
    let purpose: N | null = null;
    const instrCdtr: Kid[] = [];
    if (f23) {
      const v = text(f23);
      if (v === 'CRED') c.mapped(f23, 'nothing: CRED is the normal customer credit');
      else if (['SPRI', 'SSTD', 'SPAY'].includes(v)) {
        svc.push(E('SvcLvl', [E('Prtry', v)]));
        c.mapped(f23, `PmtTpInf/SvcLvl/Prtry ${v}`);
      } else if (v === 'CRTS') c.say('warning', 'TEST_MESSAGE', f23.line, ':23B: is CRTS: this is a test message. Converted as sent.');
      else c.say('warning', 'BAD_FIELD', f23.line, `:23B: "${v}" is not a bank operation code (CRED, CRTS, SPAY, SPRI, SSTD).`);
    }
    for (const f of A.filter(exact('23E'))) {
      used.add(f);
      const v = text(f);
      const code = v.slice(0, 4);
      const rest = v.slice(5).replace(/^\//, '').trim();
      if (code === 'SDVA') {
        svc.push(E('SvcLvl', [E('Cd', 'SDVA')]));
        c.mapped(f, 'PmtTpInf/SvcLvl/Cd SDVA');
      } else if (code === 'CORT' || code === 'INTC') {
        if (purpose) c.say('warning', 'LOSSY', f.line, `:23E: ${code} was dropped: Purp holds one code and an earlier :23E: already set it.`);
        else {
          purpose = E('Purp', [E('Cd', code)]);
          c.mapped(f, `Purp/Cd ${code}`);
        }
      } else if (['CHQB', 'HOLD', 'PHOB', 'TELB'].includes(code)) {
        instrCdtr.push(E('InstrForCdtrAgt', [E('Cd', code), E('InstrInf', clip(rest, 140))]));
        c.mapped(f, `InstrForCdtrAgt/Cd ${code}`);
      } else c.say('warning', 'LOSSY', f.line, `:23E: ${v} has no pacs.008 mapping here and was dropped.`);
    }

    // :33B: and :36:
    const f33 = take(A, exact('33B'));
    const f36 = take(A, exact('36'));
    let instd: N | null = null;
    let rate: N | null = null;
    let instdCcy = '';
    if (f33) {
      const g = /^([A-Z]{3})(\d[\d,]*)$/.exec(text(f33));
      const a = g ? swiftAmount(g[2], g[1]) : null;
      if (!g || !a) c.say('error', 'BAD_FIELD', f33.line, `:33B: "${text(f33)}" is not a currency and an amount with a decimal comma.`);
      else {
        instdCcy = g[1];
        instd = E('InstdAmt', a, { Ccy: g[1] });
        c.mapped(f33, 'InstdAmt');
      }
    }
    if (f36) {
      const g = /^(\d{1,12}),(\d*)$/.exec(text(f36));
      if (!g) c.say('error', 'BAD_FIELD', f36.line, `:36: "${text(f36)}" is not an exchange rate with a decimal comma.`);
      else if (!instd) c.say('warning', 'LOSSY', f36.line, ':36: has no :33B: to apply to, so it was dropped.');
      else if (instdCcy === ccy) c.say('warning', 'LOSSY', f36.line, `:36: was dropped: :33B: and :32A: are both ${ccy}, and ISO 20022 does not allow an XchgRate then.`);
      else {
        const frac = g[2].replace(/0+$/, '');
        rate = E('XchgRate', frac ? `${g[1]}.${frac}` : g[1]);
        c.mapped(f36, 'XchgRate');
      }
    }
    if (instd && instdCcy !== ccy && !f36 && ccy) c.say('error', 'MISSING_FIELD', f33!.line, `:33B: is in ${instdCcy} but :32A: in ${ccy}, so :36: (the exchange rate) is required.`);

    // :50a: debtor
    const f50 = need(take(A, fam('50'), ':50a: Ordering customer'));
    const dbtr = f50 ? readParty(f50, c) : null;
    if (f50 && !dbtr) blocking = true;
    if (f50 && dbtr) {
      summary.sender = summary.sender ?? null;
      c.mapped(f50, 'Dbtr' + (dbtr.acct ? ' and DbtrAcct' : ''));
    }
    // :59a: creditor
    const f59 = need(take(A, fam('59'), ':59a: Beneficiary customer'));
    const cdtr = f59 ? readParty(f59, c) : null;
    if (f59 && !cdtr) blocking = true;
    if (f59 && cdtr) c.mapped(f59, 'Cdtr' + (cdtr.acct ? ' and CdtrAcct' : ''));

    // :52a: / :57a:
    const f52 = agentOf(A, '52');
    const f57 = agentOf(A, '57');
    const present52 = A.some(fam('52'));
    const present57 = A.some(fam('57'));
    let dbtrAgt: N | null;
    if (f52) {
      dbtrAgt = fiNode('DbtrAgt', f52.a);
      c.mapped(f52.f, 'DbtrAgt' + (f52.a.acct ? ' and DbtrAgtAcct' : ''));
    } else if (!present52 && sender) {
      dbtrAgt = bicNode('DbtrAgt', sender);
      c.say('info', 'FALLBACK', m.line, ':52a: is absent, so the sender (block 1) is the debtor’s bank: DbtrAgt.');
    } else {
      dbtrAgt = null;
      c.say('error', 'MISSING_AGENT', m.line, 'There is no debtor’s bank: no readable :52a: and no sender BIC in block 1. DbtrAgt is required in pacs.008.');
    }
    let cdtrAgt: N | null;
    if (f57) {
      cdtrAgt = fiNode('CdtrAgt', f57.a);
      c.mapped(f57.f, 'CdtrAgt' + (f57.a.acct ? ' and CdtrAgtAcct' : ''));
    } else if (!present57 && receiver) {
      cdtrAgt = bicNode('CdtrAgt', receiver);
      c.say('info', 'FALLBACK', m.line, ':57a: is absent, so the receiver (block 2) is the creditor’s bank: CdtrAgt.');
    } else {
      cdtrAgt = null;
      c.say('error', 'MISSING_AGENT', m.line, 'There is no creditor’s bank: no readable :57a: and no receiver BIC in block 2. CdtrAgt is required in pacs.008.');
    }
    if (intr) c.mapped(intr.f, 'IntrmyAgt1' + (intr.a.acct ? ' and IntrmyAgt1Acct' : ''));
    dropReimb();

    // :70:
    let e2e = '';
    let ustrd = '';
    const f70 = take(A, exact('70'));
    if (f70) {
      const parts: string[] = [];
      for (const raw of f70.lines.map((l) => l.trim())) {
        const roc = /^\/ROC\/(.*)$/.exec(raw);
        if (roc && !e2e) {
          // The reference runs to the end of the line, unless another /CODE/ follows it.
          const split = /^(.*?)(\/[A-Z]{3}\/.*)$/.exec(roc[1]);
          e2e = (split ? split[1] : roc[1]).trim();
          if (split) parts.push(split[2].trim());
        } else if (raw.startsWith('//') && parts.length) parts[parts.length - 1] += raw.slice(2);
        else if (raw) parts.push(raw);
      }
      ustrd = parts.join(' ');
      if (ustrd.length > 140) {
        c.say('warning', 'TOO_LONG', f70.line, ':70: is over 140 characters once joined; Ustrd was cut to 140.');
        ustrd = ustrd.slice(0, 140);
      }
      c.mapped(f70, `${e2e ? 'PmtId/EndToEndId (/ROC/) and ' : ''}RmtInf/Ustrd`);
      if (parts.some((p) => /^\/(INV|RFB|IPI|TSU|URI)\//.test(p)))
        c.say('info', 'LOSSY', f70.line, ':70: carries structured codes (/INV/, /RFB/, /IPI/…); they stay in Ustrd as text, they were not turned into structured remittance (Strd).');
    }
    if (!e2e) {
      e2e = 'NOTPROVIDED';
      c.say('info', 'E2E_NOTPROVIDED', m.line, 'The MT103 has no /ROC/ end-to-end reference in :70:, so EndToEndId is NOTPROVIDED.');
    }

    // :71A: :71F: :71G:
    const f71 = need(take(A, exact('71A'), ':71A: Details of charges'));
    const bearers: Record<string, string> = { SHA: 'SHAR', OUR: 'DEBT', BEN: 'CRED' };
    let chrgBr: string | null = null;
    if (f71) {
      const v = text(f71);
      chrgBr = bearers[v] ?? null;
      if (!chrgBr) {
        c.say('error', 'BAD_FIELD', f71.line, `:71A: "${v}" is not OUR, SHA or BEN.`);
        blocking = true;
      } else c.mapped(f71, `ChrgBr ${chrgBr}`);
    }
    const chrgs: Kid[] = [];
    const charge = (tag: '71F' | '71G') => {
      const fs = A.filter(exact(tag));
      for (const f of fs) {
        used.add(f);
        const g = /^([A-Z]{3})(\d[\d,]*)$/.exec(text(f));
        const a = g ? swiftAmount(g[2], g[1]) : null;
        if (!g || !a) {
          c.say('error', 'BAD_FIELD', f.line, `:${tag}: "${text(f)}" is not a currency and an amount with a decimal comma.`);
          continue;
        }
        const agent = tag === '71F' ? bicNode('Agt', sender) ?? (dbtrAgt && { ...dbtrAgt, n: 'Agt' }) : bicNode('Agt', receiver) ?? (cdtrAgt && { ...cdtrAgt, n: 'Agt' });
        if (!agent) {
          c.say('warning', 'LOSSY', f.line, `:${tag}: was dropped: ChrgsInf needs the agent that took the charge, and there is no sender or receiver BIC to name.`);
          continue;
        }
        chrgs.push(E('ChrgsInf', [E('Amt', a, { Ccy: g[1] }), agent]));
        c.mapped(f, `ChrgsInf (${g[1]} ${a}, taken by the ${tag === '71F' ? 'sender' : 'receiver'})`);
      }
      return fs.length;
    };
    const n71F = charge('71F');
    const n71G = charge('71G');
    if (chrgBr === 'DEBT' && n71F) c.say('warning', 'RULE_71', A.find(exact('71F'))!.line, 'MT103 network rule: with :71A: OUR, :71F: is not allowed.');
    if (chrgBr === 'SHAR' && n71G) c.say('warning', 'RULE_71', A.find(exact('71G'))!.line, 'MT103 network rule: with :71A: SHA, :71G: is not allowed.');
    if (chrgBr === 'CRED' && (!n71F || n71G)) c.say('warning', 'RULE_71', f71!.line, 'MT103 network rule: with :71A: BEN, one or more :71F: must be present and :71G: is not allowed.');
    if ((n71F || n71G) && !instd) c.say('warning', 'CHARGES_NEED_33B', m.line, 'ChrgsInf is present but there is no :33B:, and pacs.008 needs InstdAmt (the amount before charges) with charges. The Test Bench will fail it; nothing was invented.');

    const instrNxt = swiftInfo(A);
    sttlm = E('SttlmInf', [E('SttlmMtd', sttlmMethod)])!;
    c.say('info', 'SETTLEMENT_ASSUMED', m.line, 'SttlmMtd INDA was assumed: an MT103 does not say how it settles. Change it if the settlement is INGA or through a clearing system.');

    if (blocking) return null;
    const node = E(
      'CdtTrfTxInf',
      [
        makePmtId(e2e),
        svc.length ? E('PmtTpInf', svc) : null,
        E('IntrBkSttlmAmt', amount, { Ccy: ccy }),
        E('IntrBkSttlmDt', date),
        instd,
        rate,
        E('ChrgBr', chrgBr),
        ...chrgs,
        bicNode('InstgAgt', sender),
        bicNode('InstdAgt', receiver),
        intr && fiNode('IntrmyAgt1', intr.a),
        intr && acctNode('IntrmyAgt1Acct', intr.a.acct, c, intr.f.line),
        partyNode('Dbtr', dbtr!, c, f50!.line),
        acctNode('DbtrAcct', dbtr!.acct, c, f50!.line),
        dbtrAgt,
        f52 && acctNode('DbtrAgtAcct', f52.a.acct, c, f52.f.line),
        cdtrAgt,
        f57 && acctNode('CdtrAgtAcct', f57.a.acct, c, f57.f.line),
        partyNode('Cdtr', cdtr!, c, f59!.line),
        acctNode('CdtrAcct', cdtr!.acct, c, f59!.line),
        ...instrCdtr,
        ...instrNxt,
        purpose,
        ustrd ? E('RmtInf', [E('Ustrd', ustrd)]) : null,
      ],
    )!;
    skipped(m, used, c, type);
    return { kind: 'pacs.008', node, sttlm, method: sttlmMethod, currency: ccy, amount, reference: ref, line: m.line };
  }

  // ---- MT202 / MT202 COV → pacs.009 ----
  const f58 = need(take(A, fam('58'), ':58a: Beneficiary institution'));
  const cdtrFi = f58 ? readAgent(f58, c) : null;
  if (f58 && !cdtrFi) blocking = true;
  if (f58 && cdtrFi) c.mapped(f58, 'Cdtr' + (cdtrFi.acct ? ' and CdtrAcct' : ''));
  const f52 = agentOf(A, '52');
  const present52 = A.some(fam('52'));
  let dbtrNode: N | null;
  if (f52) {
    dbtrNode = fiNode('Dbtr', f52.a);
    c.mapped(f52.f, 'Dbtr' + (f52.a.acct ? ' and DbtrAcct' : ''));
  } else if (!present52 && sender) {
    dbtrNode = bicNode('Dbtr', sender);
    c.say('info', 'FALLBACK', m.line, ':52a: is absent, so the sender (block 1) is the debtor: Dbtr.');
  } else {
    dbtrNode = null;
    c.say('error', 'MISSING_AGENT', m.line, 'There is no debtor: no readable :52a: and no sender BIC in block 1. Dbtr is required in pacs.009.');
  }
  const f57 = agentOf(A, '57');
  if (f57) c.mapped(f57.f, 'CdtrAgt' + (f57.a.acct ? ' and CdtrAgtAcct' : ''));
  if (intr) c.mapped(intr.f, 'IntrmyAgt1' + (intr.a.acct ? ' and IntrmyAgt1Acct' : ''));
  const instrNxt = swiftInfo(A);

  let underlying: N | null = null;
  if (cov) {
    sttlmMethod = 'COVE';
    const si: Kid[] = [E('SttlmMtd', 'COVE')];
    if (reimb.s) {
      si.push(fiNode('InstgRmbrsmntAgt', reimb.s.a), acctNode('InstgRmbrsmntAgtAcct', reimb.s.a.acct, c, reimb.s.f.line));
      c.mapped(reimb.s.f, 'SttlmInf/InstgRmbrsmntAgt');
    }
    if (reimb.r) {
      si.push(fiNode('InstdRmbrsmntAgt', reimb.r.a), acctNode('InstdRmbrsmntAgtAcct', reimb.r.a.acct, c, reimb.r.f.line));
      c.mapped(reimb.r.f, 'SttlmInf/InstdRmbrsmntAgt');
    }
    if (reimb.t) {
      si.push(fiNode('ThrdRmbrsmntAgt', reimb.t.a), acctNode('ThrdRmbrsmntAgtAcct', reimb.t.a.acct, c, reimb.t.f.line));
      c.mapped(reimb.t.f, 'SttlmInf/ThrdRmbrsmntAgt');
    }
    if (!reimb.s && !reimb.r)
      c.say('warning', 'COVER_WITHOUT_REIMBURSEMENT', m.line, 'This COV has no :53a: or :54a:, and a pacs.009 with SttlmMtd COVE needs InstgRmbrsmntAgt or InstdRmbrsmntAgt. The Test Bench will fail it; nothing was invented.');
    sttlm = E('SttlmInf', si)!;

    // second sequence: the underlying customer credit transfer
    const f50 = need(take(B, fam('50'), ':50a: Ordering customer (COV sequence B)'));
    const uDbtr = f50 ? readParty(f50, c) : null;
    if (f50 && !uDbtr) blocking = true;
    if (f50 && uDbtr) c.mapped(f50, 'UndrlygCstmrCdtTrf/Dbtr' + (uDbtr.acct ? ' and DbtrAcct' : ''));
    const f59 = need(take(B, fam('59'), ':59a: Beneficiary customer (COV sequence B)'));
    const uCdtr = f59 ? readParty(f59, c) : null;
    if (f59 && !uCdtr) blocking = true;
    if (f59 && uCdtr) c.mapped(f59, 'UndrlygCstmrCdtTrf/Cdtr' + (uCdtr.acct ? ' and CdtrAcct' : ''));
    const u52 = agentOf(B, '52');
    const u57 = agentOf(B, '57');
    let uDbtrAgt: N | null;
    if (u52) {
      uDbtrAgt = fiNode('DbtrAgt', u52.a);
      c.mapped(u52.f, 'UndrlygCstmrCdtTrf/DbtrAgt');
    } else if (!B.some(fam('52')) && sender) {
      uDbtrAgt = bicNode('DbtrAgt', sender);
      c.say('info', 'FALLBACK', m.line, 'Sequence B has no :52a:, so the sender is the underlying debtor’s bank: DbtrAgt.');
    } else {
      uDbtrAgt = null;
      c.say('error', 'MISSING_AGENT', m.line, 'The underlying credit transfer has no debtor’s bank (no :52a: in sequence B, no sender BIC). DbtrAgt is required.');
    }
    let uCdtrAgt: N | null;
    if (u57) {
      uCdtrAgt = fiNode('CdtrAgt', u57.a);
      c.mapped(u57.f, 'UndrlygCstmrCdtTrf/CdtrAgt');
    } else if (!B.some(fam('57')) && cdtrFi) {
      uCdtrAgt = fiNode('CdtrAgt', { ...cdtrFi, acct: null });
      c.say('info', 'FALLBACK', m.line, 'Sequence B has no :57a:, so the beneficiary institution (:58a:) is taken as the underlying creditor’s bank: CdtrAgt.');
    } else {
      uCdtrAgt = null;
      c.say('error', 'MISSING_AGENT', m.line, 'The underlying credit transfer has no creditor’s bank. CdtrAgt is required.');
    }
    const u56 = intrB;
    if (u56) c.mapped(u56.f, 'UndrlygCstmrCdtTrf/IntrmyAgt1');
    const f70 = take(B, exact('70'));
    let ustrd = '';
    if (f70) {
      ustrd = clip(f70.lines.map((l) => l.trim()).filter(Boolean).join(' '), 140);
      c.mapped(f70, 'UndrlygCstmrCdtTrf/RmtInf/Ustrd');
    }
    const f33 = take(B, exact('33B'));
    let uInstd: N | null = null;
    if (f33) {
      const g = /^([A-Z]{3})(\d[\d,]*)$/.exec(text(f33));
      const a = g ? swiftAmount(g[2], g[1]) : null;
      if (!g || !a) c.say('error', 'BAD_FIELD', f33.line, `:33B: "${text(f33)}" is not a currency and an amount with a decimal comma.`);
      else {
        uInstd = E('InstdAmt', a, { Ccy: g[1] });
        c.mapped(f33, 'UndrlygCstmrCdtTrf/InstdAmt');
      }
    }
    const uNxt = swiftInfo(B);
    if (!blocking)
      underlying = E('UndrlygCstmrCdtTrf', [
        partyNode('Dbtr', uDbtr!, c, f50!.line),
        acctNode('DbtrAcct', uDbtr!.acct, c, f50!.line),
        uDbtrAgt,
        u52 && acctNode('DbtrAgtAcct', u52.a.acct, c, u52.f.line),
        u56 && fiNode('IntrmyAgt1', u56.a),
        u56 && acctNode('IntrmyAgt1Acct', u56.a.acct, c, u56.f.line),
        uCdtrAgt,
        u57 && acctNode('CdtrAgtAcct', u57.a.acct, c, u57.f.line),
        partyNode('Cdtr', uCdtr!, c, f59!.line),
        acctNode('CdtrAcct', uCdtr!.acct, c, f59!.line),
        ...uNxt,
        ustrd ? E('RmtInf', [E('Ustrd', ustrd)]) : null,
        uInstd,
      ]);
    c.say('info', 'LOSSY', m.line, 'The COV’s underlying customer transfer has no UETR, charges or end-to-end reference of its own in the MT, so UndrlygCstmrCdtTrf carries only parties, agents, remittance and the instructed amount.');
  } else {
    dropReimb();
    sttlm = E('SttlmInf', [E('SttlmMtd', 'INDA')])!;
    c.say('info', 'SETTLEMENT_ASSUMED', m.line, 'SttlmMtd INDA was assumed: an MT202 does not say how it settles. Change it if the settlement is INGA or through a clearing system.');
  }

  if (blocking) return null;
  const node = E('CdtTrfTxInf', [
    E('PmtId', [E('InstrId', ref), E('EndToEndId', clip(text(f21!), 35)), E('TxId', ref), E('UETR', uetr)]),
    E('IntrBkSttlmAmt', amount, { Ccy: ccy }),
    E('IntrBkSttlmDt', date),
    bicNode('InstgAgt', sender),
    bicNode('InstdAgt', receiver),
    intr && fiNode('IntrmyAgt1', intr.a),
    intr && acctNode('IntrmyAgt1Acct', intr.a.acct, c, intr.f.line),
    dbtrNode,
    f52 && acctNode('DbtrAcct', f52.a.acct, c, f52.f.line),
    f57 && fiNode('CdtrAgt', f57.a),
    f57 && acctNode('CdtrAgtAcct', f57.a.acct, c, f57.f.line),
    fiNode('Cdtr', cdtrFi),
    cdtrFi && acctNode('CdtrAcct', cdtrFi.acct, c, f58!.line),
    ...instrNxt,
    underlying,
  ])!;
  skipped(m, used, c, type);
  return { kind: 'pacs.009', node, sttlm, method: sttlmMethod, currency: ccy, amount, reference: ref, line: m.line };
}

const SKIPPED: Record<string, string> = {
  '13C': 'time indication (CLSTIME, RNCTIME, SNDTIME): pacs.008/009 SttlmTmIndctn does not take these as written',
  '26T': 'transaction type code',
  '51A': 'sending institution',
  '77B': 'regulatory reporting (free text; pacs.008 RgltryRptg is structured, so it was not guessed)',
  '77T': 'envelope contents',
};

/** Fields no mapping used: said, not hidden. */
function skipped(m: MtMessage, used: Set<MtField>, c: Ctx, type: string) {
  for (const f of m.fields) {
    if (used.has(f)) continue;
    if (SKIPPED[f.tag]) c.say('warning', 'NOT_MAPPED', f.line, `:${f.tag}: ${SKIPPED[f.tag]}: not mapped, dropped from the pacs message.`);
    else c.say('warning', 'UNKNOWN_FIELD', f.line, `:${f.tag}: is not a field this converter reads in an MT${type}. It was not mapped.`);
  }
}

// ---- converting -------------------------------------------------------------------------------

export function convertMtPayment(src: string, opts: PaymentOptions = {}): PaymentConversion {
  const fail = (error: string, notes: ConversionNote[] = [], messages: PaymentMessageSummary[] = []): PaymentConversion => ({ ok: false, error, xml: null, documents: [], messages, transactions: 0, notes, check: null });
  if (!src.trim()) return fail('Paste or upload an MT103 or MT202.');
  if (src.length > MAX_MT_PAYMENT) return fail(`The input is over ${MAX_MT_PAYMENT.toLocaleString('en')} characters.`);
  if (/^\s*</.test(src)) return fail('This looks like XML. The converter takes SWIFT MT103 or MT202 text (starting with {1: or :20:); to check an ISO 20022 message, use the Test Bench.');

  const notes: ConversionNote[] = [];
  const read = readMtMessages(src, notes);
  if (!read.length) return fail('No MT message found: a message has {1:…}{4:…-} blocks or starts with a :20: field.', notes);
  if (read.length > MAX_MESSAGES) return fail(`More than ${MAX_MESSAGES.toLocaleString('en')} messages in one input.`, notes);

  let mappedBudget = 0;
  const ctx = (): Ctx => ({
    notes,
    say: (severity, code, line, message) => notes.push({ severity, code, line, message }),
    mapped: (f, to) => {
      if (mappedBudget < MAPPED_NOTES_MESSAGES) notes.push({ severity: 'info', code: 'MAPPED', line: f.line, message: `:${f.tag}: → ${to}.` });
    },
  });

  const summaries: PaymentMessageSummary[] = [];
  const txs: Tx[] = [];
  for (const m of read) {
    const c = ctx();
    mappedBudget++;
    if (mappedBudget === MAPPED_NOTES_MESSAGES + 1) notes.push({ severity: 'info', code: 'MAPPED_LIMIT', line: m.line, message: `Field-by-field mapping notes are written for the first ${MAPPED_NOTES_MESSAGES} messages; later ones only report warnings and errors.` });
    const has = (t: string) => m.fields.some((f) => f.tag === t);
    const hasOpt = (b: string) => m.fields.some((f) => f.tag.startsWith(b));
    let type: string | null = m.blockType;
    if (!type) type = has('23B') ? '103' : hasOpt('58') ? '202' : hasOpt('59') || hasOpt('50') ? '103' : null;
    const sum: PaymentMessageSummary = { type: type ? `MT${type}` : 'unknown', reference: null, related: null, uetr: null, sender: null, receiver: null, currency: null, amount: null, valueDate: null, target: null, converted: false, line: m.line };
    summaries.push(sum);
    if (type !== '103' && type !== '202') {
      notes.push({ severity: 'error', code: 'UNSUPPORTED_TYPE', line: m.line, message: type ? `MT${type} is not supported: this converter reads MT103 (to pacs.008) and MT202 or MT202 COV (to pacs.009).` : 'Could not tell what message this is: no block 2 type and no :23B: or :58a: field.' });
      continue;
    }
    const cov = type === '202' && (m.service === 'COV' || m.fields.some((f) => f.tag.startsWith('50')));
    if (type === '202' && cov) {
      sum.type = 'MT202 COV';
      if (m.service !== 'COV') notes.push({ severity: 'info', code: 'COV_INFERRED', line: m.line, message: 'The message has :50a: fields in its second sequence but block 3 has no {119:COV}; read as an MT202 COV.' });
    }
    if (type === '202' && m.service === 'COV' && !m.fields.some((f) => f.tag.startsWith('50')))
      notes.push({ severity: 'error', code: 'MISSING_FIELD', line: m.line, message: 'Block 3 says COV but there is no second sequence (:50a: …): a cover needs the underlying customer credit transfer.' });
    if (m.service && m.service !== 'COV') notes.push({ severity: 'info', code: 'LOSSY', line: m.line, message: `Block 3 {119:${m.service}} (validation flag) is not carried into the pacs message.` });
    const tx = convertMessage(m, type, cov, c, sum);
    if (!tx) {
      notes.push({ severity: 'error', code: 'NOT_CONVERTED', line: m.line, message: `The ${sum.type}${sum.reference ? ` ${sum.reference}` : ''} was not converted: see the errors above.` });
      continue;
    }
    sum.target = tx.kind === 'pacs.008' ? PACS_008 : PACS_009;
    sum.converted = true;
    txs.push(tx);
  }

  if (!txs.length) return { ...fail('No message could be converted. See the notes.', notes, summaries) };

  const now = opts.now ?? new Date();
  const created = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const groups = new Map<string, Tx[]>();
  for (const t of txs) {
    const key = `${t.kind}|${render(t.sttlm, 0)}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const documents: PaymentDocument[] = [];
  const used = new Map<string, number>();
  for (const g of groups.values()) {
    const kind = g[0].kind;
    const id = kind === 'pacs.008' ? PACS_008 : PACS_009;
    const prefix = kind === 'pacs.008' ? 'MT103' : 'MT202';
    const seen = used.get(kind) ?? 0;
    used.set(kind, seen + 1);
    const base = clip(opts.messageId && seen === 0 ? opts.messageId : `${prefix}-${g[0].reference}`, 35);
    const msgId = seen === 0 ? base : clip(`${base}`, 32) + `-${seen + 1}`;
    const ccys = new Set(g.map((t) => t.currency));
    const total = ccys.size === 1 ? decimal(g.reduce((a, t) => a + units(t.amount), 0n), minorUnits(g[0].currency) ?? 2) : null;
    if (!total) notes.push({ severity: 'info', code: 'TOTAL_OMITTED', line: g[0].line, message: `${msgId} mixes currencies, so TtlIntrBkSttlmAmt was left out (it needs one currency).` });
    const hdr = E('GrpHdr', [
      E('MsgId', msgId),
      E('CreDtTm', created),
      E('NbOfTxs', String(g.length)),
      total ? E('TtlIntrBkSttlmAmt', total, { Ccy: g[0].currency }) : null,
      g[0].sttlm,
    ])!;
    const root = E(kind === 'pacs.008' ? 'FIToFICstmrCdtTrf' : 'FICdtTrf', [hdr, ...g.map((t) => t.node)])!;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:${id}">\n${render(root, 1)}</Document>\n`;
    documents.push({ message: id as PaymentDocument['message'], settlementMethod: g[0].method, transactions: g.length, xml, check: validate(xml, { now }) });
  }

  const check = documents.find((d) => !d.check.valid)?.check ?? documents[0].check;
  return { ok: true, xml: documents[0].xml, documents, messages: summaries, transactions: txs.length, notes, check };
}

/** A conversion as plain text: an MCP tool or a CLI prints this, followed by the XML. */
export function formatPaymentConversion(c: PaymentConversion): string {
  if (!c.ok) return [`Could not convert: ${c.error}`, ...c.notes.map((n) => `  ${n.severity} line ${n.line} ${n.code}: ${n.message}`)].join('\n');
  const head = `Converted ${c.transactions} of ${c.messages.length} MT message${c.messages.length === 1 ? '' : 's'} into ${c.documents.length} ISO 20022 document${c.documents.length === 1 ? '' : 's'}.`;
  const docs = c.documents.map((d, k) => `  ${k + 1}. ${d.message} (SttlmMtd ${d.settlementMethod}, ${d.transactions} transaction${d.transactions === 1 ? '' : 's'}): Test Bench ${d.check.valid ? `valid${d.check.warnings ? ` with ${d.check.warnings} warning${d.check.warnings === 1 ? '' : 's'}` : ''}` : `${d.check.errors} error${d.check.errors === 1 ? '' : 's'} (${d.check.issues.filter((i) => i.severity === 'error').map((i) => i.code).join(', ')})`}`);
  const notes = c.notes.filter((n) => n.severity !== 'info').map((n) => `  ${n.severity} line ${n.line} ${n.code}: ${n.message}`);
  return [head, ...docs, ...(notes.length ? ['Notes:', ...notes] : [])].join('\n');
}
