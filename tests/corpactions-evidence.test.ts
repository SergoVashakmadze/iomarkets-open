import { describe, expect, it } from 'vitest'
import { amountSpans, dateSpans, evidence, ratioSpans } from '../corpactions/src/evidence'
import { EVENTS, type CorporateAction } from '../corpactions/src/index'

// Fixed events (not today's feed, which rolls daily), written as the extractor writes them.
const base = { company: { name: 'Example Hotels & Resorts Inc.', cik: '0001617406', ticker: 'EXH', figi: 'BBG00FGXCJX5' }, frequency: 'other' as const }
const TWO_RECORD_DATES: CorporateAction = {
  ...base, id: 'dividend-0001617406-2027-01-15', type: 'dividend',
  source: { url: 'https://www.sec.gov/x.htm', form: '8-K', accession: '0001617406-26-000047', filed: '2026-11-04', quote: 'In October 2026, paid its third quarter cash dividend of $0.25 per share to stockholders of record as of September 30, 2026 and declared its fourth quarter cash dividend of $0.25 per share to stockholders of record as of December 31, 2026, to be paid on January 15, 2027; and.' },
  dates: { announced: '2026-11-04', record: '2026-09-30', ex: '2026-09-30', pay: '2027-01-15' }, exDateRule: true, cash: { amount: '0.25', currency: 'USD' },
}
const CLEAN: CorporateAction = { ...TWO_RECORD_DATES, dates: { ...TWO_RECORD_DATES.dates, record: '2026-12-31', ex: '2026-12-31' } }
const SPLIT: CorporateAction = {
  ...base, id: 'split-0001617406-2026-11-19', type: 'split', ratio: { new: 8, old: 1 },
  source: { url: 'https://www.sec.gov/y.htm', form: '8-K', accession: 'a', filed: '2026-11-19', quote: 'The Board approved an eight-for-one forward stock split, effective as of November 19, 2026.' },
  dates: { announced: '2026-11-19', effective: '2026-11-19' },
}

const at = (e: CorporateAction, tag: string) => evidence(e).proofs.find((p) => p.tag === tag)!
const said = (e: CorporateAction, tag: string) => { const p = at(e, tag); return p.spans.map((s) => e.source.quote.slice(s.start, s.end)) }

describe('filing to seev.031: where every field came from', () => {
  it('finds dates, amounts and ratios as filings write them', () => {
    const q = 'payable Dec. 31st, 2026 or 31 December 2026 or 12/31/2026; 45.5 cents; $1.30; one (1) share for every ten (10); 1-for-40'
    expect(dateSpans(q, '2026-12-31').map((s) => q.slice(s.start, s.end))).toEqual(['Dec. 31st, 2026', '31 December 2026', '12/31/2026'])
    expect(amountSpans(q, '0.455').map((s) => q.slice(s.start, s.end))).toEqual(['45.5 cents'])
    expect(amountSpans(q, '1.30').map((s) => q.slice(s.start, s.end))).toEqual(['$1.30'])
    expect(ratioSpans(q, { new: 1, old: 40 }).map((s) => q.slice(s.start, s.end))).toEqual(['1-for-40'])
    expect(ratioSpans('every five (5) issued shares were combined into one (1) share', { new: 1, old: 5 })).toHaveLength(1)
  })

  it('points each quoted field at its words, and says where the rest came from', () => {
    expect(said(CLEAN, 'RcrdDt')).toEqual(['December 31, 2026'])
    expect(said(CLEAN, 'PmtDt')).toEqual(['January 15, 2027'])
    expect(at(CLEAN, 'GrssDvddRate/Amt')).toMatchObject({ origin: 'quote', value: '0.25' })
    expect(at(CLEAN, 'ExDvddDt')).toMatchObject({ origin: 'rule', spans: [] })
    expect(at(CLEAN, 'AnncmntDt')).toMatchObject({ origin: 'filing' })
    expect(at(CLEAN, 'OthrId (FIGI)')).toMatchObject({ origin: 'reference' })
    expect(at(CLEAN, 'CorpActnEvtId')).toMatchObject({ origin: 'fixed' })
    expect(evidence(CLEAN).warnings).toEqual([])
    expect(said(SPLIT, 'Qty1')).toEqual(['eight-for-one'])
    expect(at(SPLIT, 'PmtDt/DtCd')).toMatchObject({ value: 'UKWN', origin: 'fixed' })
  })

  it('flags a record date before the announcement, and names the other record dates in the sentence', () => {
    const w = evidence(TWO_RECORD_DATES).warnings
    expect(w).toHaveLength(1)
    expect(w[0]).toMatch(/before the filing/)
    expect(w[0]).toMatch(/September 30, 2026; December 31, 2026/)
  })

  it('flags a value the quoted words do not contain', () => {
    const wrong = { ...CLEAN, cash: { amount: '22.71', currency: 'USD' } }
    expect(at(wrong, 'GrssDvddRate/Amt')).toMatchObject({ origin: 'filing', spans: [] })
    expect(evidence(wrong).warnings.join(' ')).toMatch(/22\.71\) is not in the quoted words/)
  })

  it('every line it names in the XML holds that field, for every event in the feed', () => {
    for (const e of EVENTS) {
      const r = evidence(e)
      const lines = r.xml.split('\n')
      for (const p of r.proofs) {
        expect(p.line, `${e.id} ${p.tag}`).toBeGreaterThan(0)
        if (/Dt$|Amt|Qty|PricVal/.test(p.tag)) expect(lines[p.line - 1], `${e.id} ${p.tag}`).toContain(p.value)
      }
    }
  })
})
