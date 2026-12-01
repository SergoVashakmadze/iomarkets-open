// Semantic diff of two ISO 20022 messages. Compares the parsed trees, not the text: whitespace, comments, the XML
// declaration, attribute order and namespace prefixes never show up. Repeating groups are matched by a business key
// when the group has one (Ntry by NtryRef, CdtTrfTxInf by EndToEndId, Bal by its type code, ...) and by position
// otherwise. Changes that touch money (amounts, currencies, dates, parties, accounts, credit/debit) are flagged
// apart from cosmetic ones. Pure, no dependencies beyond the bench parser and glossary.
import { parseXml, XmlError, type XmlElement } from './xml.ts';
import { GLOSSARY } from './explain.ts';
import { NS_PREFIX } from './index.ts';

/** Each message may be at most this many characters. */
export const MAX_DIFF = 1_000_000;
/** Stop listing after this many changes (the summary says so). */
export const MAX_CHANGES = 5000;

export type ChangeKind = 'added' | 'removed' | 'changed' | 'moved';
export type MoneyReason = 'amount' | 'currency' | 'exchange rate' | 'date' | 'party' | 'account' | 'credit/debit indicator' | 'charges';

export type Change = {
  kind: ChangeKind;
  /** Technical path with business keys, e.g. /Document/BkToCstmrStmt/Stmt[STMT-1]/Ntry[E-0001]/Amt. */
  path: string;
  /** The same path in plain words, e.g. Bank statement › Statement[STMT-1] › Entry[E-0001] › Amount. */
  label: string;
  /** Value in A / B (leaves), or a short summary of the group (added/removed blocks). */
  before: string | null;
  after: string | null;
  /** True when the change touches money; `reason` says how. */
  money: boolean;
  reason: MoneyReason | null;
  /** For 'moved': 1-based positions in A and B. */
  fromPos?: number;
  toPos?: number;
  /** How a repeating group was matched: by its business key (named) or by position. */
  matchedBy?: string;
};

export type DiffSummary = { added: number; removed: number; changed: number; moved: number; money: number; other: number; total: number };

export type DiffResult =
  | { ok: false; error: string; side: 'A' | 'B' | null; line: number | null }
  | {
      ok: true;
      messageA: string | null;
      messageB: string | null;
      /** True when A and B are different message types (different versions of one type are only noted). */
      typeMismatch: boolean;
      notes: string[];
      changes: Change[];
      summary: DiffSummary;
      truncated: boolean;
    };

// ---------- business keys ----------

const REFS = [['PmtId', 'EndToEndId'], ['PmtId', 'TxId'], ['PmtId', 'UETR'], ['PmtId', 'InstrId']];
/** name → candidate key paths, tried in order; the first that gives every sibling on both sides a unique value is used. */
const KEYS: Record<string, string[][]> = {
  Ntry: [['NtryRef'], ['AcctSvcrRef'], ['NtryDtls', 'TxDtls', 'Refs', 'EndToEndId']],
  TxDtls: [['Refs', 'EndToEndId'], ['Refs', 'TxId'], ['Refs', 'UETR'], ['Refs', 'AcctSvcrRef']],
  CdtTrfTxInf: REFS,
  DrctDbtTxInf: REFS,
  TxInf: [['OrgnlEndToEndId'], ['OrgnlTxId'], ['OrgnlInstrId'], ['RtrId'], ...REFS],
  OrgnlPmtInfAndSts: [['OrgnlPmtInfId']],
  TxInfAndSts: [['OrgnlEndToEndId'], ['OrgnlTxId'], ['OrgnlInstrId'], ['StsId']],
  PmtInf: [['PmtInfId']],
  Bal: [['Tp', 'CdOrPrtry', 'Cd'], ['Tp', 'CdOrPrtry', 'Prtry']],
  Stmt: [['Id']],
  Rpt: [['Id']],
  Ntfctn: [['Id']],
  Chrgs: [['Tp', 'Cd']],
};
/** Names whose siblings are keyed by a plain Id child when no table entry exists. */
const GENERIC_KEYS = [['Id']];

function dig(el: XmlElement, path: string[]): string | null {
  let cur: XmlElement | undefined = el;
  for (const p of path) {
    cur = cur.children.find((c) => c.name === p);
    if (!cur) return null;
  }
  if (cur.children.length) return null;
  const t = norm(cur.text);
  return t || null;
}

/** Pick a key function for a list of siblings, or null to use position. */
function pickKey(name: string, a: XmlElement[], b: XmlElement[]): { by: string; get: (e: XmlElement) => string } | null {
  const table = KEYS[name];
  const candidates = table ?? (a.length > 1 || b.length > 1 ? GENERIC_KEYS : []);
  for (const path of candidates) {
    const va = a.map((e) => dig(e, path));
    const vb = b.map((e) => dig(e, path));
    if (va.some((v) => v === null) || vb.some((v) => v === null)) continue;
    if (new Set(va).size !== va.length || new Set(vb).size !== vb.length) continue;
    return { by: path.join('/'), get: (e) => dig(e, path)! };
  }
  return null;
}

// ---------- helpers ----------

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const isLeaf = (e: XmlElement) => e.children.length === 0;
const labelOf = (name: string) => GLOSSARY[name]?.[0] ?? name;
const localAttrs = (e: XmlElement): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const k of Object.keys(e.attrs).sort()) out[k.includes(':') ? k.slice(k.indexOf(':') + 1) : k] = e.attrs[k];
  return out;
};
const sameAttrs = (x: Record<string, string>, y: Record<string, string>) => {
  const kx = Object.keys(x);
  return kx.length === Object.keys(y).length && kx.every((k) => x[k] === y[k]);
};
function show(e: XmlElement): string {
  const at = localAttrs(e);
  const parts = [norm(e.text)];
  if (at.Ccy) parts.push(at.Ccy);
  for (const k of Object.keys(at)) if (k !== 'Ccy') parts.push(`${k}="${at[k]}"`);
  return parts.filter(Boolean).join(' ');
}
/** First few leaf values of a block, for added/removed rows. */
function summarize(e: XmlElement, max = 6): string {
  const out: string[] = [];
  const walk = (x: XmlElement) => {
    if (out.length >= max) return;
    if (isLeaf(x)) { const v = show(x); if (v) out.push(`${x.name}=${v}`); } else x.children.forEach(walk);
  };
  walk(e);
  return out.join(', ') + (out.length >= max ? ', …' : '');
}

// ---------- money relevance ----------

const PARTY = new Set(['Dbtr', 'Cdtr', 'UltmtDbtr', 'UltmtCdtr', 'InitgPty', 'DbtrAgt', 'CdtrAgt', 'InstgAgt', 'InstdAgt', 'IntrmyAgt1', 'IntrmyAgt2', 'BICFI', 'AnyBIC', 'LEI']);
const ACCOUNT = new Set(['Acct', 'DbtrAcct', 'CdtrAcct', 'IBAN']);
const AMOUNT = new Set(['Amt', 'InstdAmt', 'IntrBkSttlmAmt', 'TtlIntrBkSttlmAmt', 'CtrlSum', 'Sum', 'EqvtAmt', 'TtlNetNtry']);

function moneyReason(name: string, chain: string[], el: XmlElement | null, onlyCcyAttr = false): MoneyReason | null {
  if (name === 'Ccy' || onlyCcyAttr) return 'currency';
  if (name === 'CdtDbtInd') return 'credit/debit indicator';
  if (name === 'XchgRate') return 'exchange rate';
  if (AMOUNT.has(name) || /Amt$/.test(name) || (el && 'Ccy' in localAttrs(el))) return 'amount';
  const all = [...chain, name];
  if (!all.includes('CreDtTm') && (/Dt$/.test(name) || name === 'Dt' || name === 'DtTm' || all.some((n) => /^(BookgDt|ValDt|IntrBkSttlmDt|ReqdExctnDt|XpctdValDt|RcrdDt)$/.test(n)))) return 'date';
  if (all.some((n) => ACCOUNT.has(n))) return 'account';
  if (all.some((n) => PARTY.has(n))) return 'party';
  if (all.some((n) => n === 'ChrgBr' || n === 'ChrgsInf')) return 'charges';
  return null;
}

/** Does anything inside this subtree touch money? */
function subtreeReason(e: XmlElement, chain: string[]): MoneyReason | null {
  const own = isLeaf(e) ? moneyReason(e.name, chain, e) : null;
  if (own) return own;
  for (const c of e.children) { const r = subtreeReason(c, [...chain, e.name]); if (r) return r; }
  return null;
}

// ---------- the diff ----------

type Ctx = { changes: Change[]; truncated: boolean };

function push(ctx: Ctx, c: Omit<Change, 'money'> & { money?: boolean }) {
  if (ctx.changes.length >= MAX_CHANGES) { ctx.truncated = true; return; }
  ctx.changes.push({ ...c, money: !!c.reason });
}

/** Longest increasing subsequence of `seq` (indices into seq that stay in order). O(n log n). */
function lisKeep(seq: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (seq[tails[mid]] < seq[i]) lo = mid + 1; else hi = mid; }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) keep.add(k);
  return keep;
}

function diffElement(a: XmlElement, b: XmlElement, path: string, lab: string, chain: string[], ctx: Ctx, matchedBy?: string) {
  const aa = localAttrs(a), ab = localAttrs(b);
  if (isLeaf(a) && isLeaf(b)) {
    const ta = norm(a.text), tb = norm(b.text);
    if (ta === tb && sameAttrs(aa, ab)) return;
    const onlyCcy = ta === tb && 'Ccy' in { ...aa, ...ab } && sameAttrs({ ...aa, Ccy: '' }, { ...ab, Ccy: '' });
    push(ctx, { kind: 'changed', path, label: lab, before: show(a), after: show(b), reason: moneyReason(b.name, chain, b, onlyCcy), matchedBy });
    return;
  }
  if (isLeaf(a) !== isLeaf(b)) {
    push(ctx, { kind: 'changed', path, label: lab, before: isLeaf(a) ? show(a) : summarize(a), after: isLeaf(b) ? show(b) : summarize(b), reason: subtreeReason(a, chain) ?? subtreeReason(b, chain), matchedBy });
    return;
  }
  if (!sameAttrs(aa, ab)) {
    const onlyCcy = sameAttrs({ ...aa, Ccy: '' }, { ...ab, Ccy: '' });
    const fmt = (x: Record<string, string>) => Object.entries(x).map(([k, v]) => `${k}="${v}"`).join(' ');
    push(ctx, { kind: 'changed', path, label: lab, before: fmt(aa), after: fmt(ab), reason: moneyReason(b.name, chain, b, onlyCcy), matchedBy });
  }
  diffChildren(a, b, path, lab, [...chain, b.name], ctx);
}

function diffChildren(a: XmlElement, b: XmlElement, path: string, lab: string, chain: string[], ctx: Ctx) {
  const names: string[] = [];
  for (const c of [...a.children, ...b.children]) if (!names.includes(c.name)) names.push(c.name);
  for (const name of names) {
    const la = a.children.filter((c) => c.name === name);
    const lb = b.children.filter((c) => c.name === name);
    const repeated = la.length > 1 || lb.length > 1;
    const key = la.length && lb.length ? pickKey(name, la, lb) : null;
    const seg = (i: number, k: string | null) => {
      const tail = k !== null ? `[${k}]` : repeated ? `[${i + 1}]` : '';
      return { p: `${path}/${name}${tail}`, l: `${lab ? lab + ' › ' : ''}${labelOf(name)}${k !== null ? ` ${k}` : repeated ? ` #${i + 1}` : ''}` };
    };
    const added = (e: XmlElement, i: number, k: string | null) => {
      const s = seg(i, k);
      push(ctx, { kind: 'added', path: s.p, label: s.l, before: null, after: isLeaf(e) ? show(e) : summarize(e), reason: subtreeReason(e, chain), toPos: i + 1 });
    };
    const removed = (e: XmlElement, i: number, k: string | null) => {
      const s = seg(i, k);
      push(ctx, { kind: 'removed', path: s.p, label: s.l, before: isLeaf(e) ? show(e) : summarize(e), after: null, reason: subtreeReason(e, chain), fromPos: i + 1 });
    };

    if (key) {
      const mapB = new Map(lb.map((e, i) => [key.get(e), i] as const));
      const usedB = new Set<number>();
      const pairs: { ia: number; ib: number }[] = [];
      la.forEach((e, ia) => {
        const ib = mapB.get(key.get(e));
        if (ib === undefined) removed(e, ia, key.get(e));
        else { usedB.add(ib); pairs.push({ ia, ib }); }
      });
      lb.forEach((e, ib) => { if (!usedB.has(ib)) added(e, ib, key.get(e)); });
      const keep = lisKeep(pairs.map((p) => p.ib));
      pairs.forEach((p, n) => {
        const k = key.get(la[p.ia]);
        const s = seg(p.ib, k);
        if (!keep.has(n)) push(ctx, { kind: 'moved', path: s.p, label: s.l, before: `position ${p.ia + 1}`, after: `position ${p.ib + 1}`, reason: null, fromPos: p.ia + 1, toPos: p.ib + 1, matchedBy: key.by });
        diffElement(la[p.ia], lb[p.ib], s.p, s.l, chain, ctx, key.by);
      });
    } else {
      const n = Math.max(la.length, lb.length);
      for (let i = 0; i < n; i++) {
        if (i >= la.length) added(lb[i], i, null);
        else if (i >= lb.length) removed(la[i], i, null);
        else { const s = seg(i, null); diffElement(la[i], lb[i], s.p, s.l, chain, ctx); }
      }
    }
  }
}

function messageId(doc: XmlElement): string | null {
  return doc.ns.startsWith(NS_PREFIX) ? doc.ns.slice(NS_PREFIX.length) : null;
}

/** Compare two ISO 20022 messages (A = before, B = after). Never throws. */
export function diffMessages(a: string, b: string): DiffResult {
  const fail = (error: string, side: 'A' | 'B' | null = null, line: number | null = null): DiffResult => ({ ok: false, error, side, line });
  if (!a.trim() && !b.trim()) return fail('Paste both messages first.');
  if (!a.trim()) return fail('Message A (before) is empty.', 'A');
  if (!b.trim()) return fail('Message B (after) is empty.', 'B');
  for (const [side, s] of [['A', a], ['B', b]] as const) {
    if (s.length > MAX_DIFF) return fail(`Message ${side} is over ${MAX_DIFF.toLocaleString('en')} characters (${s.length.toLocaleString('en')}). Compare a smaller extract.`, side);
  }
  let da: XmlElement, db: XmlElement;
  try { da = parseXml(a); } catch (e) {
    return e instanceof XmlError ? fail(`Message A is not well-formed XML, line ${e.line}: ${e.message}`, 'A', e.line) : fail('Message A is not well-formed XML.', 'A');
  }
  try { db = parseXml(b); } catch (e) {
    return e instanceof XmlError ? fail(`Message B is not well-formed XML, line ${e.line}: ${e.message}`, 'B', e.line) : fail('Message B is not well-formed XML.', 'B');
  }
  const ma = messageId(da), mb = messageId(db);
  const base = (m: string | null) => (m ? m.split('.').slice(0, 2).join('.') : null);
  const notes: string[] = [];
  let typeMismatch = false;
  if (da.name !== db.name) { typeMismatch = true; notes.push(`The root elements differ (<${da.name}> and <${db.name}>), so these are not the same kind of message.`); }
  if (ma && mb && base(ma) !== base(mb)) { typeMismatch = true; notes.push(`Different message types: A is ${ma}, B is ${mb}. The comparison below is shown anyway, but most differences will just reflect the two layouts.`); }
  else if (ma && mb && ma !== mb) notes.push(`Different versions of ${base(ma)}: A is ${ma}, B is ${mb}. Elements added or removed between versions are listed as changes.`);
  else if ((ma === null) !== (mb === null)) notes.push(`Only ${ma ? 'A' : 'B'} carries an ISO 20022 namespace; the other message's type could not be read.`);

  const ctx: Ctx = { changes: [], truncated: false };
  const root = `/${db.name}`;
  diffElement(da, db, root, '', [], ctx);
  // The root was compared as an element; its label prefix is empty, so children start without a leading separator.
  const changes = ctx.changes;
  if (ctx.truncated) notes.push(`Only the first ${MAX_CHANGES.toLocaleString('en')} changes are listed.`);
  const summary: DiffSummary = { added: 0, removed: 0, changed: 0, moved: 0, money: 0, other: 0, total: changes.length };
  for (const c of changes) { summary[c.kind]++; if (c.money) summary.money++; else summary.other++; }
  return { ok: true, messageA: ma, messageB: mb, typeMismatch, notes, changes, summary, truncated: ctx.truncated };
}

/** The result as Markdown, for a ticket or a review comment. */
export function diffToMarkdown(r: DiffResult): string {
  if (!r.ok) return `**Could not compare:** ${r.error}\n`;
  const s = r.summary;
  const lines = [`# ISO 20022 diff${r.messageA || r.messageB ? `: ${r.messageA ?? '?'} vs ${r.messageB ?? '?'}` : ''}`, '',
    `${s.total} changes: ${s.added} added, ${s.removed} removed, ${s.changed} changed, ${s.moved} moved. ${s.money} touch money, ${s.other} other.`, ''];
  for (const n of r.notes) lines.push(`> ${n}`);
  if (r.notes.length) lines.push('');
  const row = (c: Change) => `- **${c.kind}** ${c.label || c.path}${c.reason ? ` (${c.reason})` : ''}: ${c.kind === 'added' ? `\`${c.after}\`` : c.kind === 'removed' ? `\`${c.before}\`` : `\`${c.before}\` → \`${c.after}\``}`;
  const money = r.changes.filter((c) => c.money), other = r.changes.filter((c) => !c.money);
  lines.push('## Money-relevant', '', ...(money.length ? money.map(row) : ['None.']), '', '## Other', '', ...(other.length ? other.map(row) : ['None.']), '');
  return lines.join('\n');
}
