import { describe, expect, it } from 'vitest'
import { fit, mxToMtLoss } from '../bench/src/mxloss'
import { validate } from '../bench/src/index'
import { MX_RICH } from '../bench/samples/mxloss'
import { PACS_008 } from '../bench/samples/valid'
import { run } from '../functions/api/mx-to-mt'

const fate = (xml: string, path: string) => mxToMtLoss(xml).transactions[0].items.find((i) => i.path === path)

describe('MX to MT data loss', () => {
  it('the demo sample is a valid pacs.008: what it loses is not the message’s fault', () => {
    expect(validate(MX_RICH)).toMatchObject({ valid: true, errors: 0, warnings: 0 })
  })

  it('accounts for every element under the transaction, once', () => {
    const r = mxToMtLoss(MX_RICH)
    const t = r.transactions[0]
    expect(t.items.length).toBe(r.counts.kept + r.counts.changed + r.counts.lost)
    expect(new Set(t.items.map((i) => `${i.path}@${i.line}`)).size).toBe(t.items.length)
    expect(r.score).toBe(Math.round((r.counts.kept / t.items.length) * 100))
  })

  it('loses what MT103 has no field for: ultimate parties, LEIs, purpose, structured remittance, the transaction id', () => {
    for (const p of ['UltmtDbtr/Nm', 'UltmtDbtr/Id/OrgId/LEI', 'UltmtCdtr/Nm', 'Dbtr/Id/OrgId/LEI', 'Purp/Cd', 'RmtInf/Strd/CdtrRefInf/Ref', 'RmtInf/Strd/RfrdDocInf/Nb', 'PmtId/TxId']) {
      expect(fate(MX_RICH, p), p).toMatchObject({ fate: 'lost', field: null })
    }
    expect(fate(MX_RICH, 'RmtInf/Strd/RfrdDocInf/Nb')!.label).toBe('Structured remittance: invoice number')
  })

  it('keeps the amount, date, UETR, BICs and accounts, each in its own MT field', () => {
    expect(fate(MX_RICH, 'IntrBkSttlmAmt')).toMatchObject({ fate: 'kept', field: ':32A:' })
    expect(fate(MX_RICH, 'PmtId/UETR')).toMatchObject({ fate: 'kept', field: '{121:}' })
    expect(fate(MX_RICH, 'DbtrAgt/FinInstnId/BICFI')).toMatchObject({ fate: 'kept', field: ':52A:' })
    expect(fate(MX_RICH, 'CdtrAgt/FinInstnId/BICFI')).toMatchObject({ fate: 'kept', field: ':57A:' })
    expect(fate(MX_RICH, 'CdtrAcct/Id/IBAN')).toMatchObject({ fate: 'kept', field: ':59F:' })
  })

  it('marks what was cut and what had characters MT cannot carry, and the MT103 shows both', () => {
    expect(fate(MX_RICH, 'RmtInf/Ustrd')).toMatchObject({ fate: 'changed', field: ':70:' })
    expect(fate(MX_RICH, 'RmtInf/Ustrd')!.why).toMatch(/cut at 140/)
    expect(fate(MX_RICH, 'Cdtr/Nm')!.why).toMatch(/ä &/)
    expect(fate(MX_RICH, 'Cdtr/PstlAdr/StrtNm')).toMatchObject({ fate: 'changed', field: ':59F:' })
    const t = mxToMtLoss(MX_RICH).transactions[0]
    expect(t.mt103).toContain('1/Contoso Maschinenbau und Pr.zisio')
    expect(t.mt103).toContain('2/Mainzer Landstra.e 200')
    expect(t.mt103).toMatch(/:70:\/ROC\/INV-2026-1187\n/)
    expect(t.mt103.split('\n').find((l, i, a) => i > 0 && a[i - 1].startsWith(':70:') === false && l.endsWith('+'))).toBeDefined()
    // raw is the same text before replacement, character for character.
    expect(t.raw.length).toBe(t.mt103.length)
    expect(t.raw).toContain('Präzisio')
    for (const line of t.mt103.split('\n').filter((l) => !l.startsWith('{3:'))) expect(line.replace(/^:\w+:/, '').length, line).toBeLessThanOrEqual(35)
  })

  it('a plain pacs.008 loses little: only the transaction id and the LEI', () => {
    const r = mxToMtLoss(PACS_008)
    expect(r.transactions[0].items.filter((i) => i.fate === 'lost').map((i) => i.path).sort()).toEqual(['Dbtr/Id/OrgId/LEI', 'PmtId/TxId'])
    expect(r.score).toBeGreaterThan(mxToMtLoss(MX_RICH).score)
  })

  it('fits text into n lines of w with a "+" where it was cut', () => {
    expect(fit(['abc'], 2, 2)).toEqual({ lines: ['ab', 'c'], cut: false })
    expect(fit(['abcdef'], 2, 2)).toEqual({ lines: ['ab', 'c+'], cut: true })
  })

  it('says what it takes when it is not a pacs.008, and refuses broken XML', () => {
    expect(mxToMtLoss('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt/></Document>')).toMatchObject({ ok: false, message: 'camt.053.001.08' })
    expect(mxToMtLoss('<a>').ok).toBe(false)
  })

  it('answers over HTTP with the same result, without the internal raw text', async () => {
    const res = run(JSON.stringify({ xml: MX_RICH }))
    expect(res.status).toBe(200)
    const b = await res.json()
    expect(b.score).toBe(mxToMtLoss(MX_RICH).score)
    expect(b.transactions[0].raw).toBeUndefined()
    expect(run('{}').status).toBe(400)
  })
})
