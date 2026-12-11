// The MX to MT data-loss demo (bench/src/mxloss.ts): the bench's valid pacs.008 with what ISO 20022 lets a payment
// carry and an MT103 cannot: an ultimate debtor and creditor with an LEI, a purpose code, structured remittance
// (the invoice and an RF creditor reference), a structured address, accented letters and a long remittance text.
// Valid against the schema and the business rules (tests/bench-mxloss.test.ts). Everyone in it is made up.

import { PACS_008 } from './valid.ts';

function edit(xml: string, ...edits: [string, string][]): string {
  for (const [from, to] of edits) {
    if (!xml.includes(from)) throw new Error(`sample edit not found: ${from}`);
    xml = xml.replace(from, to);
  }
  return xml;
}

export const MX_RICH = edit(
  PACS_008,
  ['      <Dbtr>\n', `      <UltmtDbtr>
        <Nm>Northwind Payroll Services Ltd</Nm>
        <Id>
          <OrgId>
            <LEI>5493001KJTIIGC8Y1R12</LEI>
          </OrgId>
        </Id>
      </UltmtDbtr>
      <Dbtr>
`],
  ['        <Nm>Contoso Maschinenbau GmbH</Nm>\n        <PstlAdr>\n          <TwnNm>Frankfurt am Main</TwnNm>', `        <Nm>Contoso Maschinenbau und Präzisionsfertigung GmbH &amp; Co. KG</Nm>
        <PstlAdr>
          <StrtNm>Mainzer Landstraße</StrtNm>
          <BldgNb>200</BldgNb>
          <PstCd>60327</PstCd>
          <TwnNm>Frankfurt am Main</TwnNm>`],
  ['      </CdtrAcct>\n', `      </CdtrAcct>
      <UltmtCdtr>
        <Nm>Contoso Service und Ersatzteile GmbH</Nm>
      </UltmtCdtr>
      <Purp>
        <Cd>SUPP</Cd>
      </Purp>
`],
  ['        <Ustrd>Invoice 2026-1187, order 55410</Ustrd>', `        <Ustrd>Invoice 2026-1187 of 1 October 2026, order 55410, delivery note 88213, spare parts for line 4 (pumps and seals), final instalment</Ustrd>
        <Strd>
          <RfrdDocInf>
            <Tp>
              <CdOrPrtry>
                <Cd>CINV</Cd>
              </CdOrPrtry>
            </Tp>
            <Nb>INV-2026-1187</Nb>
            <RltdDt>2026-10-01</RltdDt>
          </RfrdDocInf>
          <RfrdDocAmt>
            <DuePyblAmt Ccy="EUR">25000.00</DuePyblAmt>
          </RfrdDocAmt>
          <CdtrRefInf>
            <Tp>
              <CdOrPrtry>
                <Cd>SCOR</Cd>
              </CdOrPrtry>
            </Tp>
            <Ref>RF18539007547034</Ref>
          </CdtrRefInf>
        </Strd>`],
);
