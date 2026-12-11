import { describe, expect, it } from 'vitest'
import { checkNotice, readNotice, sampleMt564 } from '../corpactions/src/noticecheck'
import { toSeev031 } from '../corpactions/src/seev031'
import type { CorporateAction } from '../corpactions/src/types'
import { run } from '../functions/api/notice-check'

// Fixed events (the feed rolls daily), shaped as the extractor writes them.
const DIV: CorporateAction = {
  id: 'dividend-0000832988-2026-11-20', type: 'dividend', company: { name: 'Signet Jewelers Ltd', cik: '0000832988', ticker: 'SIG', figi: 'BBG000C4ZZ10' },
  source: { url: 'https://www.sec.gov/s.htm', form: '8-K', accession: 'a', filed: '2026-10-01', quote: "Signet's Board of Directors declared a quarterly cash dividend on common shares of $0.35 per share, payable November 20, 2026 to shareholders of record on October 23, 2026." },
  dates: { announced: '2026-10-01', record: '2026-10-23', ex: '2026-10-23', pay: '2026-11-20' }, exDateRule: true, cash: { amount: '0.35', currency: 'USD' }, frequency: 'quarterly',
}
const SPLIT: CorporateAction = {
  id: 'split-0002023554-2026-11-19', type: 'split', company: { name: 'Sandisk Corp', cik: '0002023554', ticker: 'SNDK', figi: 'BBG01R388JG1' }, ratio: { new: 8, old: 1 },
  source: { url: 'https://www.sec.gov/y.htm', form: '8-K', accession: 'b', filed: '2026-11-19', quote: 'The Board approved an 8-for-1 forward stock split, effective as of November 19, 2026.' },
  dates: { announced: '2026-11-19', effective: '2026-11-19' },
}
const OTHER: CorporateAction = { ...DIV, id: 'dividend-0000000001-2026-11-20', company: { name: 'Northwind Traders Inc.', cik: '0000000001', ticker: 'NWT' } }
const FEED = [DIV, SPLIT, OTHER]

describe('custodian notice check', () => {
  it('reads an MT564 and a seev.031', () => {
    const mt = readNotice(sampleMt564(DIV))
    expect(mt).toMatchObject({ format: 'MT564', event: 'DVCA', security: { ticker: 'SIG' }, dates: { record: '2026-10-23', ex: '2026-10-23', pay: '2026-11-20' }, rate: { amount: '0.35', currency: 'USD' } })
    expect(readNotice(toSeev031(SPLIT))).toMatchObject({ format: 'seev.031', event: 'SPLF', security: { ticker: 'SNDK', figi: 'BBG01R388JG1' }, ratio: { new: 8, old: 1 }, dates: { effective: '2026-11-19' } })
    expect(typeof readNotice('hello')).toBe('string')
  })

  it('finds what differs from the filing, and quotes the filing for it', () => {
    const r = checkNotice(sampleMt564(DIV, { pay: '2026-11-27', amount: '3.5' }), FEED)
    expect(r.match?.event.id).toBe(DIV.id)
    expect(r.summary).toMatchObject({ differs: 2 })
    const pay = r.fields.find((f) => f.key === 'pay')!
    expect(pay).toMatchObject({ status: 'differs', notice: '2026-11-27', filing: '2026-11-20' })
    expect(pay.said).toMatch(/payable November 20, 2026/)
    expect(r.fields.find((f) => f.key === 'rate')).toMatchObject({ status: 'differs', notice: '3.5', filing: '0.35' })
    expect(r.fields.find((f) => f.key === 'record')).toMatchObject({ status: 'agrees' })
  })

  it('a correct notice agrees field by field, matched by FIGI', () => {
    const r = checkNotice(toSeev031(SPLIT), FEED)
    expect(r.match?.by).toMatch(/FIGI/)
    expect(r.summary.differs).toBe(0)
    expect(r.fields.find((f) => f.key === 'ratio')).toMatchObject({ status: 'agrees', notice: '8 for 1' })
  })

  it('does not match on dates alone, and says why an ISIN is not enough', () => {
    const mt = sampleMt564(DIV).replace(':35B:SIGNET JEWELERS LTD\n/TS/SIG', ':35B:ISIN BMG812761002')
    const r = checkNotice(mt, FEED)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/ISIN/)
  })

  it('answers over HTTP', async () => {
    const res = run(JSON.stringify({ notice: sampleMt564(DIV, { pay: '2026-11-27' }) }), FEED)
    expect(res.status).toBe(200)
    expect((await res.json()).summary.differs).toBe(1)
    expect(run('{}', FEED).status).toBe(400)
  })
})
