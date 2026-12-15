import { describe, expect, it } from 'vitest'
import { bestReadings, checks, gate, HOLD_DAYS, impossible } from '../corpactions/src/checks'
import { extract, splitRatio, type Filing } from '../corpactions/src/extract'
import { extract6k } from '../corpactions/src/extract6k'
import { eventForApi } from '../corpactions/src/describe'
import { EVENTS, HELD } from '../corpactions/src/index'
import { dateSpans, quoteWith } from '../corpactions/src/spans'
import type { CorporateAction } from '../corpactions/src/types'

const QUOTE = 'On December 1, 2026, the Board declared a quarterly dividend of $0.50 per share, payable on December 30, 2026 to holders of record on December 15, 2026.'
const event = (over: Partial<CorporateAction> = {}, dates: Partial<CorporateAction['dates']> = {}, quote = QUOTE): CorporateAction => ({
  id: 'dividend-0000000001-2026-12-30', type: 'dividend', company: { name: 'EXAMPLE CORP', cik: '0000000001', ticker: 'EXMP' },
  dates: { announced: '2026-12-01', record: '2026-12-15', ex: '2026-12-15', pay: '2026-12-30', ...dates }, exDateRule: true,
  cash: { amount: '0.50', currency: 'USD' }, frequency: 'quarterly',
  source: { url: 'https://www.sec.gov/Archives/edgar/data/1/x.htm', form: '8-K', accession: '0000000001-26-000001', filed: '2026-12-01', quote }, ...over,
})
const filing = (text: string, over: Partial<Filing> = {}): Filing => ({
  company: { name: 'Example Corp', cik: '0000000001' }, tickers: ['EXMP'], form: '8-K', accession: '0000000001-26-000001', filed: '2026-12-01',
  url: 'https://www.sec.gov/Archives/edgar/data/1/x.htm', items: ['8.01'], text, ...over,
})

describe('the check gate', () => {
  it('says nothing about an ordinary event', () => {
    expect(checks(event())).toEqual([])
    expect(impossible(event())).toEqual([])
    expect(eventForApi(event()).warnings).toEqual([])
  })

  it('publishes a record date before the filing with a warning: companies file late (Abbott, NRG, HSBC)', () => {
    const e = event({}, { announced: '2026-12-20' })
    expect(impossible(e)).toEqual([])
    expect(checks(e).map((c) => c.code)).toEqual(['record_before_filing'])
    expect(eventForApi(e).warnings[0]).toMatchObject({ code: 'record_before_filing', message: expect.stringContaining('2026-12-15') })
  })

  it('publishes an ex-date after the payment with a warning: the exchanges do that for a very large dividend (VGAS, ZDPY)', () => {
    const e = event({ exDateRule: undefined }, { ex: '2026-12-31' }, `${QUOTE} The ex-dividend date is December 31, 2026.`)
    expect(impossible(e)).toEqual([])
    expect(checks(e).map((c) => c.code)).toEqual(['ex_after_record'])
  })

  it('warns about a value that is not in the quoted words, and a date more than a year away', () => {
    expect(checks(event({ cash: { amount: '0.75', currency: 'USD' } })).map((c) => [c.code, c.tag])).toEqual([['not_in_quote', 'GrssDvddRate/Amt']])
    expect(checks(event({}, { pay: '2028-02-01' })).map((c) => c.code)).toEqual(['far_date', 'not_in_quote'])
  })

  it('a split that took effect before the filing is ordinary: no warning', () => {
    const e = event({ type: 'reverse-split', cash: undefined, ratio: { new: 1, old: 6.5 } }, { record: undefined, ex: undefined, pay: undefined, effective: '2026-11-28' }, 'The 1-for-6.5 reverse stock split became effective on November 28, 2026.')
    expect(checks(e)).toEqual([])
    expect(checks({ ...e, ratio: { new: 1, old: 6 } }).map((c) => c.tag)).toEqual(['Qty1'])
  })

  it('holds back only dates that cannot all be true', () => {
    expect(impossible(event({}, { pay: '2026-12-10' }))).toEqual(['Paid (2026-12-10) before the record date (2026-12-15).'])
    expect(impossible(event({}, { record: '2026-02-30' }))[0]).toContain('is not a day')
    expect(impossible(event({}, { pay: '2036-12-30' }))[0]).toContain('more than three years after')
  })

  it('lists what it holds back, and never lets it replace a version that passes', () => {
    const bad = event({}, { pay: '2026-12-10' })
    const first = gate([], [], [bad, event({ id: 'other' })], '2026-12-02')
    expect(first.events.map((e) => e.id)).toEqual(['other'])
    expect(first.held).toMatchObject([{ since: '2026-12-02', event: { id: bad.id } }])
    // The next day: still held since the first day. A later reading that passes releases it.
    expect(gate(first.events, first.held, [bad], '2026-12-03').held[0].since).toBe('2026-12-02')
    const fixed = gate(first.events, first.held, [event()], '2026-12-03')
    expect(fixed.held).toEqual([])
    expect(fixed.events.map((e) => e.id).sort()).toEqual(['dividend-0000000001-2026-12-30', 'other'])
    // A published event read again, badly: the good version stays in the feed, and the bad reading is listed.
    const again = gate([event()], [], [bad], '2026-12-03')
    expect(again.events[0].dates.pay).toBe('2026-12-30')
    expect(again.held).toHaveLength(1)
    // Held events leave the list after a while.
    expect(gate([], first.held, [], '2027-03-01').held).toEqual([])
    expect(HOLD_DAYS).toBe(60)
  })

  it('a filing that states the same kind of event rightly elsewhere has only that reading', () => {
    const bad = event({ id: 'x' }, { pay: '2026-12-10' })
    expect(bestReadings([bad, event()]).map((e) => e.id)).toEqual([event().id])
    expect(bestReadings([bad]).map((e) => e.id)).toEqual(['x'])
  })

  it('a reader gives an impossible dividend to the gate, not to nobody', () => {
    const [e] = extract(filing('On December 1, 2026, the Board declared a quarterly dividend of $0.50 per share, payable on December 10, 2026 to holders of record on December 15, 2026.'))
    expect(impossible(e)).toHaveLength(1)
  })

  it('nothing impossible is in the feed, and everything held says why', () => {
    expect(EVENTS.filter((e) => impossible(e).length).map((e) => e.id)).toEqual([])
    for (const h of HELD) {
      expect(h.reasons.length).toBeGreaterThan(0)
      expect(EVENTS.some((e) => e.id === h.event.id && impossible(e).length)).toBe(false)
    }
  })
})

// Each of these was in the feed with a wrong figure until 2026-12-15; the checks found them.
describe('misreadings the checks found', () => {
  it('a ratio with a fraction is not cut to a whole number (OPTT, OGEN, AUUD, DDC)', () => {
    expect(splitRatio('announced a 1-for-6.6 reverse stock split')).toEqual({ new: 1, old: 6.6 })
    expect(splitRatio('fixed the ratio at 1-for-7.99, and the Reverse Share Split became effective')).toEqual({ new: 1, old: 7.99 })
    expect(splitRatio('a One-for-Six and One-Half (1-for-6.5) Reverse Stock Split')).toEqual({ new: 1, old: 6.5 })
    expect(splitRatio('a one-for-six and one-half reverse stock split')).toBeUndefined()
    expect(splitRatio('a 1-for-10.')).toEqual({ new: 1, old: 10 })
  })

  it('a range or a choice of ratios is not the ratio: the one chosen is (PCSA, SGLY)', () => {
    const [e] = extract(filing(
      'On December 1, 2026, the stockholders of Processa Pharmaceuticals, Inc. approved the implementation of a reverse stock split of the common stock at a ratio ranging from one-for-three (1-for-3) to one-for-nine (1-for-9). ' +
      "The Company's board of directors approved the implementation of a reverse stock split of the common stock at a ratio of 1-for-9. The reverse stock split became effective on December 2, 2026.", { filed: '2026-12-03' }))
    expect(e).toMatchObject({ type: 'reverse-split', ratio: { new: 1, old: 9 }, dates: { effective: '2026-12-02' } })
    expect(splitRatio('by one of the following ratios: 1-for-5, 1-for-10, or 1-for-20')).toBeUndefined()
  })

  it('earnings per share are not the dividend (AVBC)', () => {
    const [e, ...rest] = extract(filing(
      'Avidia Bancorp, Inc. Reports Third Quarter 2026 Financial Results, Declares Quarterly Cash Dividend HUDSON, MA; October 22, 2026 - Avidia Bancorp, Inc. today reported third quarter 2026 net income of $8.6 million, or $0.47 per share, compared to second quarter 2026 net income of $7.2 million, or $0.39 per share. ' +
      'The Company also announced today the declaration of a quarterly cash dividend of $0.06 per share on its outstanding shares of common stock, payable on or about November 30, 2026, to stockholders of record as of the close of business on November 17, 2026.', { filed: '2026-10-23' }))
    expect(rest).toEqual([])
    expect(e).toMatchObject({ cash: { amount: '0.06' }, dates: { record: '2026-11-17', pay: '2026-11-30' } })
  })

  it('a rights plan pays no cash: its par value is not a dividend (Liberty Media)', () => {
    expect(extract(filing('On November 4, 2026, the Board of Directors declared a dividend of one preferred share purchase right for each outstanding share of common stock, par value $0.01 per share, of the Company. The dividend is payable on November 17, 2026 to holders of record on November 16, 2026.', { filed: '2026-11-05' }))).toEqual([])
  })

  it('a year\'s total and a month with its year are not the dividend and its day (SGHC, 6-K)', () => {
    const [e, ...rest] = extract6k(filing(
      'Increases total 2026 dividend payments to $0.55 per share, inclusive of the $0.25 special dividend paid in February 2026 New York, NY - December 3, 2026 - Super Group (SGHC) Limited (NYSE: SGHC) today announced that its Board of Directors declared a quarterly dividend of $0.15 per share. ' +
      'The current dividend will be payable on December 30, 2026 to shareholders of record as of the close of business on December 14, 2026.', { form: '6-K', filed: '2026-12-03', tickers: ['SGHC'], items: [] }))
    expect(rest).toEqual([])
    expect(e).toMatchObject({ cash: { amount: '0.15', currency: 'USD' }, frequency: 'quarterly', dates: { record: '2026-12-14', pay: '2026-12-30' } })
  })

  it('reads a "declaration of a cash dividend", which the reader used to miss (TSCO, DLB, MCRI)', () => {
    const [e] = extract(filing("On November 5, 2026, the Company issued the press release announcing the Company's declaration of a cash dividend of $0.24 per share of outstanding common stock payable December 8, 2026, to stockholders of record as of the close of business on November 23, 2026.", { filed: '2026-11-05' }))
    expect(e).toMatchObject({ cash: { amount: '0.24' }, dates: { record: '2026-11-23', pay: '2026-12-08' } })
  })

  it('how much a dividend went up is not the dividend (PAG), nor is the sum of daily ones (ASST)', () => {
    const text = 'During October 2026, the Board of Directors approved an increase in the quarterly dividend of 1.4%, or $0.02 per share, to $1.46 per share, bringing the annualized dividend to $5.84 per share. The dividend is payable December 1, 2026, to shareholders of record as of November 13, 2026.'
    expect(extract(filing(text, { filed: '2026-10-28' })).map((e) => e.cash?.amount)).toEqual(['1.46'])
    expect(extract(filing('Strive announced that its board of directors declared daily cash dividends per share of SATS for each business day (60 business days, or $3.7522 per share), paid on December 31, 2026 to holders of record on December 31, 2026.', { filed: '2026-12-15' }))).toEqual([])
  })

  it('a month with its year is not its 20th day, and an 8-K can write the day first (TGL)', () => {
    const [e] = extract(filing(
      'Treasure Global Inc. (NASDAQ: TGL) today announced that it will effect a 1-for-24 reverse stock split of its common stock. ' +
      "Treasure Global's Common Stock will continue to trade on the Nasdaq Capital Market and will begin trading on a split-adjusted basis when the market opens on 16 November 2026.", { filed: '2026-11-16' }))
    expect(e).toMatchObject({ ratio: { new: 1, old: 24 }, dates: { effective: '2026-11-16' } })
  })

  it('a merger paid in the filer\'s own shares is one it made, not one that bought it (Standard BioTools)', () => {
    expect(extract(filing(
      "On December 8, 2026, Treeline Biosciences, Inc. (the \"Company\") completed its merger with Treeline Biosciences US, Inc. Each share of common stock of Private Treeline was converted into the right to receive 0.3136 shares of the Company's common stock.", { filed: '2026-12-10', items: ['2.01', '5.01'] }))).toEqual([])
  })

  it('a cut quote keeps the dates read from it', () => {
    const long = `The Board declared a dividend of $0.20 per share. ${'The policy is reviewed each quarter. '.repeat(25)}It is payable to stockholders of record as of December 7, 2026 and will be paid on December 21, 2026.`
    const q = quoteWith(long, /declared/, ['2026-12-07', '2026-12-21'].map((d) => (t: string) => dateSpans(t, d)))
    expect(q.length).toBeLessThan(620)
    expect(q).toMatch(/^The Board declared a dividend of \$0\.20 per share\./)
    expect(q).toMatch(/\.\.\. .*record as of December 7, 2026 and will be paid on December 21, 2026\.$/)
  })
})
