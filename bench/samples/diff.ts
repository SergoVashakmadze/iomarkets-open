// A fictional before/after pair for the semantic diff (/diff): the camt.053 statement from the sample library, then
// the same statement after a correction. B was typed out differently on purpose (comments, attribute order, a
// namespace prefix, spacing) to show that none of that counts as a change.
import { CAMT_053 } from './valid.ts';

function mutate(xml: string, ...edits: [string, string][]): string {
  for (const [from, to] of edits) {
    if (!xml.includes(from)) throw new Error(`sample edit not found: ${from}`);
    xml = xml.replace(from, to);
  }
  return xml;
}

export const DIFF_A = CAMT_053;

const i1 = CAMT_053.indexOf('<Ntry>');
const i2 = CAMT_053.indexOf('<Ntry>', i1 + 1);
const end = CAMT_053.indexOf('</Stmt>');
const head = CAMT_053.slice(0, i1);
const e1 = mutate(CAMT_053.slice(i1, i2), ['<ValDt>\n          <Dt>2026-10-27</Dt>', '<ValDt>\n          <Dt>2026-10-28</Dt>']);
const e2 = mutate(CAMT_053.slice(i2, end), ['<Amt Ccy="EUR">1250.00</Amt>', '<Amt Ccy="EUR">1520.00</Amt>']);
const e3 = `<Ntry>
        <NtryRef>E-0003</NtryRef>
        <Amt Ccy="EUR">480.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts>
          <Cd>BOOK</Cd>
        </Sts>
        <BookgDt>
          <Dt>2026-10-27</Dt>
        </BookgDt>
      </Ntry>
      `;
const tail = CAMT_053.slice(end);

// Entries swapped (E-0002 now first), E-0003 added, E-0001's value date moved, E-0002's amount corrected, closing balance and counts updated.
export const DIFF_B = mutate(
  (head + e2 + e1 + e3 + tail)
    .replace('<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0"?>\n<!-- statement, corrected -->')
    .replace('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">', '<d:Document xmlns:d="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">')
    .replace('</Document>', '</d:Document>')
    .replace(/<(\/?)(?!d:|\?|!)([A-Za-z])/g, '<$1d:$2'),
  ['<d:Amt Ccy="EUR">33750.00</d:Amt>', '<d:Amt Ccy="EUR">33480.00</d:Amt>'],
  ['<d:NbOfNtries>2</d:NbOfNtries>\n          <d:Sum>26250.00', '<d:NbOfNtries>3</d:NbOfNtries>\n          <d:Sum>26730.00'],
);
