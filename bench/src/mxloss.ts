// MX to MT data loss: what a pacs.008 loses when a bank on the old SWIFT MT103 receives it. Every element the message
// fills in under a transaction is accounted for as kept, changed (truncated, flattened, characters replaced) or lost (no
// MT103 field), with the MT field it lands in and why, and the MT103 it would become is drawn, with "+" where a field
// was cut (the CBPR+ translation marker). Rules from the MT103 field formats (4*35x name and address, 4*35x
// remittance, 3*35x regulatory reporting, 16x reference, the X character set); not Swift's translator, which may move
// a few things into :72: or :70: differently. Pure: the page, the API and the MCP server share it.

import { parseXml, type XmlElement } from './xml.ts';

export type Fate = 'kept' | 'changed' | 'lost';
export type Item = { path: string; label: string; value: string; field: string | null; fate: Fate; why: string; line: number };
/** mt103: the MT text as sent; raw: the same before characters outside the X set became "." (same length, line for line). */
export type TxLoss = { index: number; reference: string | null; items: Item[]; mt103: string; raw: string; counts: Record<Fate, number> };
export type LossReport = { ok: boolean; error?: string; message: string | null; transactions: TxLoss[]; counts: Record<Fate, number>; score: number };

/** The SWIFT X character set: anything else is replaced or refused on the MT side. */
const X = /^[A-Za-z0-9/\-?:().,'+ \r\n]*$/;
const notX = (v: string) => [...new Set([...v].filter((c) => !X.test(c)))];

const LABEL: Record<string, string> = {
  'PmtId/InstrId': "Instruction id (sender's reference)", 'PmtId/EndToEndId': 'End-to-end id', 'PmtId/TxId': 'Transaction id', 'PmtId/UETR': 'UETR (tracking id)', 'PmtId/ClrSysRef': 'Clearing system reference',
  IntrBkSttlmAmt: 'Settlement amount', IntrBkSttlmDt: 'Settlement date', InstdAmt: 'Instructed amount', XchgRate: 'Exchange rate', ChrgBr: 'Who pays charges',
  'RmtInf/Ustrd': 'Remittance text', 'Purp/Cd': 'Purpose code', 'Purp/Prtry': 'Purpose (proprietary)',
};
const ROLE: Record<string, string> = { Dbtr: 'Debtor', Cdtr: 'Creditor', UltmtDbtr: 'Ultimate debtor', UltmtCdtr: 'Ultimate creditor', InitgPty: 'Initiating party', DbtrAgt: "Debtor's bank", CdtrAgt: "Creditor's bank", IntrmyAgt1: 'Intermediary bank', IntrmyAgt2: 'Intermediary bank 2', InstgAgt: 'Instructing bank', InstdAgt: 'Instructed bank', DbtrAcct: "Debtor's account", CdtrAcct: "Creditor's account" };
const STRD: [RegExp, string][] = [
  [/RfrdDocInf\/Tp\//, 'Referred document: type'], [/RfrdDocInf\/Nb$/, 'Invoice number'], [/RfrdDocInf\/RltdDt$/, 'Invoice date'],
  [/RfrdDocAmt\//, 'Amount due on the invoice'], [/CdtrRefInf\/Tp\//, 'Creditor reference: type'], [/CdtrRefInf\/Ref$/, 'Creditor reference (RF)'],
  [/AddtlRmtInf$/, 'Additional remittance text'], [/Invcr\//, 'Invoicer'], [/Invcee\//, 'Invoicee'], [/TaxRmt\//, 'Tax remittance'],
];
const labelOf = (p: string) => {
  if (LABEL[p]) return LABEL[p];
  if (p.startsWith('RmtInf/Strd/')) return `Structured remittance: ${(STRD.find(([re]) => re.test(p))?.[1] ?? p.split('/').pop()!).replace(/^./, (c) => c.toLowerCase())}`;
  const [head, ...rest] = p.split('/');
  const leaf = rest[rest.length - 1] ?? head;
  const nice: Record<string, string> = { Nm: 'name', StrtNm: 'street', BldgNb: 'building number', PstCd: 'postcode', TwnNm: 'town', Ctry: 'country', CtrySubDvsn: 'state/region', AdrLine: 'address line', LEI: 'LEI', BICFI: 'BIC', AnyBIC: 'BIC', IBAN: 'IBAN', Id: 'identifier', CtryOfRes: 'country of residence', Cd: 'code', Ref: 'reference', MmbId: 'clearing member id', Inf: 'information', Amt: 'amount' };
  return `${ROLE[head] ?? head}${rest.length ? `: ${nice[leaf] ?? leaf}` : ''}${p.includes('/Strd/') ? ' (structured remittance)' : ''}`;
};

type Rule = { re: RegExp; field: string | null; fate: Fate; why: string };
const PARTY_BLOCK = '4 lines of 35 characters for name and address together';
const RULES: Rule[] = [
  { re: /^PmtId\/InstrId$/, field: ':20:', fate: 'kept', why: 'becomes the sender’s reference (16 characters at most)' },
  { re: /^PmtId\/EndToEndId$/, field: ':70:', fate: 'changed', why: 'no field of its own: written into the remittance text as /ROC/, where it shares the 140 characters' },
  { re: /^PmtId\/UETR$/, field: '{121:}', fate: 'kept', why: 'carried in the header (block 3, field 121)' },
  { re: /^PmtId\//, field: null, fate: 'lost', why: 'MT103 has no field for it' },
  { re: /^(IntrBkSttlmAmt|IntrBkSttlmDt)$/, field: ':32A:', fate: 'kept', why: 'value date, currency and amount' },
  { re: /^InstdAmt$/, field: ':33B:', fate: 'kept', why: 'the instructed currency and amount' },
  { re: /^XchgRate$/, field: ':36:', fate: 'kept', why: 'the exchange rate (12 digits at most)' },
  { re: /^ChrgBr$/, field: ':71A:', fate: 'kept', why: 'DEBT, CRED, SHAR become OUR, BEN, SHA' },
  { re: /^ChrgsInf\//, field: ':71F:/:71G:', fate: 'kept', why: 'charges taken or due' },
  { re: /^(Dbtr|Cdtr)\/Nm$/, field: ':50F:/:59F:', fate: 'kept', why: `name, in the party field: ${PARTY_BLOCK}` },
  { re: /^(Dbtr|Cdtr)\/PstlAdr\//, field: ':50F:/:59F:', fate: 'changed', why: `flattened into numbered lines (2/ street, 3/ country and town): the elements are no longer separate, and the party field has ${PARTY_BLOCK}` },
  { re: /^(Dbtr|Cdtr)\/Id\//, field: null, fate: 'lost', why: 'MT103’s party fields have no place for an LEI or an organisation id' },
  { re: /^(Dbtr|Cdtr)\/CtryOfRes$/, field: null, fate: 'lost', why: 'no field for country of residence' },
  { re: /^(DbtrAcct|CdtrAcct)\/Id\/(IBAN|Othr\/Id)$/, field: ':50F:/:59F:', fate: 'kept', why: 'the account line (34 characters)' },
  { re: /^(DbtrAcct|CdtrAcct)\//, field: null, fate: 'lost', why: 'only the account number travels: its type, currency, name and proxy have no field' },
  { re: /^(DbtrAgt|CdtrAgt|IntrmyAgt1)\/FinInstnId\/BICFI$/, field: ':52A:/:57A:/:56A:', fate: 'kept', why: 'the bank’s BIC' },
  { re: /^(DbtrAgt|CdtrAgt|IntrmyAgt1)\/FinInstnId\/ClrSysMmbId\//, field: ':52A:/:57A:/:56A:', fate: 'kept', why: 'the clearing code, as the //party identifier' },
  { re: /^(DbtrAgt|CdtrAgt|IntrmyAgt1)\/FinInstnId\/LEI$/, field: null, fate: 'lost', why: 'bank fields take a BIC or a clearing code, not an LEI' },
  { re: /^(DbtrAgt|CdtrAgt|IntrmyAgt1)\/FinInstnId\/(Nm|PstlAdr)/, field: ':52D:/:57D:/:56D:', fate: 'changed', why: 'name and address of a bank without a BIC: flattened into 4 lines of 35' },
  { re: /^(DbtrAgt|CdtrAgt|IntrmyAgt1)Acct\//, field: ':52A:/:57A:', fate: 'kept', why: 'the account, as the /party identifier' },
  { re: /^(InstgAgt|InstdAgt)\//, field: 'header', fate: 'kept', why: 'sender and receiver of the MT' },
  { re: /^(UltmtDbtr|UltmtCdtr|InitgPty)\//, field: null, fate: 'lost', why: 'MT103 has no ultimate debtor, ultimate creditor or initiating party: the name, address and identifiers of who really pays or is paid are gone (a translator may squeeze a name into :70: or :72:)' },
  { re: /^RmtInf\/Ustrd$/, field: ':70:', fate: 'kept', why: 'remittance text: 4 lines of 35 characters in all' },
  { re: /^RmtInf\/Strd\//, field: null, fate: 'lost', why: 'structured remittance (invoice numbers, amounts, the creditor reference) has no MT103 field: reconciliation by the payee gets harder' },
  { re: /^Purp\//, field: null, fate: 'lost', why: 'no purpose code in MT103: some payment systems and sanctions checks need it' },
  { re: /^RgltryRptg\//, field: ':77B:', fate: 'changed', why: 'flattened into 3 lines of 35 characters' },
  { re: /^Tax\//, field: null, fate: 'lost', why: 'tax details have no MT103 field' },
  { re: /^RltdRmtInf\//, field: null, fate: 'lost', why: 'where remittance was sent separately has no MT103 field' },
  { re: /^InstrForCdtrAgt\//, field: ':23E:', fate: 'kept', why: 'instruction code' },
  { re: /^InstrForNxtAgt\//, field: ':72:', fate: 'changed', why: 'free text in :72: (6 lines of 35)' },
  { re: /^PmtTpInf\/(SvcLvl|LclInstrm|CtgyPurp)\//, field: null, fate: 'lost', why: 'service level, local instrument and category purpose have no MT103 field' },
  { re: /^(SttlmTmIndctn|SttlmTmReq)\//, field: ':13C:', fate: 'kept', why: 'time indication' },
];

function leaves(el: XmlElement, base = ''): { path: string; value: string; line: number }[] {
  const out: { path: string; value: string; line: number }[] = [];
  for (const c of el.children) {
    const p = base ? `${base}/${c.name}` : c.name;
    if (c.children.length) out.push(...leaves(c, p));
    else if (c.text.trim()) out.push({ path: p, value: c.text.trim() + (c.attrs.Ccy ? ` ${c.attrs.Ccy}` : ''), line: c.line });
  }
  return out;
}
const child = (el: XmlElement | undefined, path: string): XmlElement | undefined => path.split('/').reduce<XmlElement | undefined>((e, n) => e?.children.find((c) => c.name === n), el);
const text = (el: XmlElement | undefined, path: string) => child(el, path)?.text.trim() ?? '';
const all = (el: XmlElement | undefined, name: string) => el?.children.filter((c) => c.name === name) ?? [];

/** Fit text into n lines of w characters; when it doesn't fit, the last kept character becomes "+" (CBPR+ truncation marker). */
export function fit(parts: string[], n: number, w: number): { lines: string[]; cut: boolean } {
  const lines: string[] = [];
  for (const p of parts.filter(Boolean)) for (let i = 0; i < p.length; i += w) lines.push(p.slice(i, i + w));
  if (lines.length <= n) return { lines, cut: false };
  const kept = lines.slice(0, n);
  kept[n - 1] = kept[n - 1].slice(0, w - 1) + '+';
  return { lines: kept, cut: true };
}

const yymmdd = (d: string) => d.replace(/^\d{2}(\d{2})-(\d{2})-(\d{2}).*/, '$1$2$3');
const amt = (el: XmlElement | undefined) => (el ? `${el.attrs.Ccy ?? ''}${el.text.trim().replace('.', ',')}${el.text.includes('.') ? '' : ','}` : '');

function party(tag: string, acct: XmlElement | undefined, p: XmlElement | undefined): { block: string[]; cut: boolean } {
  const iban = text(acct, 'Id/IBAN') || text(acct, 'Id/Othr/Id');
  const a = child(p, 'PstlAdr');
  const name = text(p, 'Nm');
  const street = [text(a, 'StrtNm'), text(a, 'BldgNb')].filter(Boolean).join(' ');
  const town = [text(a, 'PstCd'), text(a, 'TwnNm')].filter(Boolean).join(' ');
  const ctry = text(a, 'Ctry');
  const lines = [
    ...(name ? fit([name], 2, 33).lines.map((l) => `1/${l}`) : []),
    ...[street, ...all(a, 'AdrLine').map((l) => l.text.trim())].filter(Boolean).map((l) => `2/${l}`),
    ...(ctry || town ? [`3/${ctry}${town ? `/${town}` : ''}`] : []),
  ];
  const cutName = name.length > 66;
  const tooLong = lines.some((l) => l.length > 35);
  const shown = lines.slice(0, 4).map((l) => (l.length > 35 ? l.slice(0, 34) + '+' : l));
  if (lines.length > 4) shown[3] = shown[3].slice(0, 34) + '+';
  return { block: [`${tag}${iban ? `/${iban}` : ''}`, ...shown], cut: cutName || tooLong || lines.length > 4 };
}

export function mxToMtLoss(xml: string): LossReport {
  const counts = { kept: 0, changed: 0, lost: 0 };
  let root: XmlElement;
  try {
    root = parseXml(xml);
  } catch (e) {
    return { ok: false, error: `This is not well-formed XML: ${(e as Error).message}`, message: null, transactions: [], counts, score: 0 };
  }
  const find = (el: XmlElement, name: string): XmlElement | undefined => (el.name === name ? el : el.children.map((c) => find(c, name)).find(Boolean));
  const doc = find(root, 'Document') ?? root;
  const message = /[a-z]{4}\.\d{3}\.\d{3}\.\d{2}/.exec(doc.ns)?.[0] ?? null;
  const body = find(doc, 'FIToFICstmrCdtTrf');
  if (!body) return { ok: false, error: `This shows what an MT103 keeps of a pacs.008 (customer credit transfer)${message ? `; this is ${message}` : ''}.`, message, transactions: [], counts, score: 0 };
  const grp = child(body, 'GrpHdr');
  const txs = all(body, 'CdtTrfTxInf');
  const transactions: TxLoss[] = txs.map((tx, index) => {
    const c = { kept: 0, changed: 0, lost: 0 };
    // The MT103 this transaction becomes.
    const dbtr = party(':50F:', child(tx, 'DbtrAcct'), child(tx, 'Dbtr'));
    const cdtr = party(':59F:', child(tx, 'CdtrAcct'), child(tx, 'Cdtr'));
    const e2e = text(tx, 'PmtId/EndToEndId');
    const ustrd = all(child(tx, 'RmtInf'), 'Ustrd').map((u) => u.text.trim());
    const rmt = fit([...(e2e && e2e !== 'NOTPROVIDED' ? [`/ROC/${e2e}`] : []), ...ustrd], 4, 35);
    const reg = fit(all(tx, 'RgltryRptg').map((r) => leaves(r).map((l) => l.value).join(' ')), 3, 35);
    const ref = text(tx, 'PmtId/InstrId') || text(grp, 'MsgId');
    const bic = (agt: string) => text(tx, `${agt}/FinInstnId/BICFI`);
    const chrg = ({ DEBT: 'OUR', CRED: 'BEN', SHAR: 'SHA', SLEV: 'SHA' } as Record<string, string>)[text(tx, 'ChrgBr')] ?? '';
    const uetr = text(tx, 'PmtId/UETR');
    const raw = [
      ...(uetr ? [`{3:{121:${uetr}}}`] : []),
      `:20:${ref.length > 16 ? ref.slice(0, 15) + '+' : ref}`,
      ':23B:CRED',
      `:32A:${yymmdd(text(tx, 'IntrBkSttlmDt') || text(grp, 'IntrBkSttlmDt'))}${amt(child(tx, 'IntrBkSttlmAmt'))}`,
      ...(child(tx, 'InstdAmt') ? [`:33B:${amt(child(tx, 'InstdAmt'))}`] : []),
      ...(text(tx, 'XchgRate') ? [`:36:${text(tx, 'XchgRate').replace('.', ',').slice(0, 12)}`] : []),
      ...dbtr.block,
      ...(bic('DbtrAgt') ? [`:52A:${bic('DbtrAgt')}`] : []),
      ...(bic('IntrmyAgt1') ? [`:56A:${bic('IntrmyAgt1')}`] : []),
      ...(bic('CdtrAgt') ? [`:57A:${bic('CdtrAgt')}`] : []),
      ...cdtr.block,
      ...(rmt.lines.length ? [`:70:${rmt.lines[0]}`, ...rmt.lines.slice(1)] : []),
      ...(chrg ? [`:71A:${chrg}`] : []),
      ...(reg.lines.length ? [`:77B:${reg.lines[0]}`, ...reg.lines.slice(1)] : []),
    ].join('\n');
    // Characters outside the X set become "." (raw keeps them, one for one, so a page can mark exactly those).
    const mt103 = raw.split('\n').map((l) => (l.startsWith('{3:') ? l : [...l].map((ch) => (X.test(ch) ? ch : '.')).join(''))).join('\n');

    const items: Item[] = leaves(tx).map(({ path, value, line }) => {
      const rule = RULES.find((r) => r.re.test(path));
      let fate: Fate = rule?.fate ?? 'lost';
      let why = rule?.why ?? 'MT103 has no field for it';
      const role = path.split('/')[0];
      const SPECIFIC: Record<string, string> = { Dbtr: ':50F:', DbtrAcct: ':50F:', Cdtr: ':59F:', CdtrAcct: ':59F:', DbtrAgt: ':52A:', CdtrAgt: ':57A:', IntrmyAgt1: ':56A:' };
      let field = rule?.field ?? null;
      if (field && SPECIFIC[role] && field.includes('/')) field = field.includes('D:') && /\/(Nm|PstlAdr)/.test(path) ? SPECIFIC[role].replace('A:', 'D:') : SPECIFIC[role];
      // What the layout actually cut.
      if (fate !== 'lost') {
        if (/^PmtId\/InstrId$/.test(path) && value.length > 16) { fate = 'changed'; why = `cut to 16 characters (it has ${value.length})`; }
        if (/^Dbtr\//.test(path) && dbtr.cut && path !== 'Dbtr/Nm') { fate = 'changed'; why += '. This one does not fit: cut, marked "+"'; }
        if (/^Cdtr\//.test(path) && cdtr.cut && path !== 'Cdtr/Nm') { fate = 'changed'; why += '. This one does not fit: cut, marked "+"'; }
        if (/^(Dbtr|Cdtr)\/Nm$/.test(path) && value.length > 66) { fate = 'changed'; why = `name cut: the party field holds about 66 characters of name, this has ${value.length}`; }
        if (/^RmtInf\/Ustrd$/.test(path) && rmt.cut) { fate = 'changed'; why = `remittance text cut at 140 characters (with the /ROC/ end-to-end id it needs ${[e2e, ...ustrd].join('').length + 5}), marked "+"`; }
        if (/^RgltryRptg\//.test(path) && reg.cut) why += '; it does not fit and is cut';
        const bad = notX(value);
        if (bad.length) { fate = 'changed'; why += `. Characters outside the SWIFT X set (${bad.join(' ')}) are replaced, shown here as "."`; }
      }
      c[fate]++;
      return { path, label: labelOf(path), value, field, fate, why, line };
    });
    for (const k of ['kept', 'changed', 'lost'] as Fate[]) counts[k] += c[k];
    return { index: index + 1, reference: ref || null, items, mt103, raw, counts: c };
  });
  const total = counts.kept + counts.changed + counts.lost;
  return { ok: true, message, transactions, counts, score: total ? Math.round((counts.kept / total) * 100) : 100 };
}
