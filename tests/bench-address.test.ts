import { describe, expect, it } from 'vitest'
import { fixList, fixMessage, listCsv, parseAddress } from '../bench/src/address'
import { convertMtPayment } from '../bench/src/mt103'
import { MT103_SAMPLE } from '../bench/samples/mt103'
import { PACS_008 } from '../bench/samples/valid'

describe('address fixer: one address', () => {
  it('splits UK, German, US, Dutch, French and Singapore addresses, keeping every value as written', () => {
    expect(parseAddress(['12 LOMBARD STREET', 'LONDON EC3V 9AA GB'])).toMatchObject({ mode: 'structured', confidence: 'high', address: { BldgNb: '12', StrtNm: 'LOMBARD STREET', PstCd: 'EC3V 9AA', TwnNm: 'LONDON', Ctry: 'GB' } })
    expect(parseAddress(['Hauptstrasse 5', '60311 Frankfurt am Main', 'Germany']).address).toMatchObject({ StrtNm: 'Hauptstrasse', BldgNb: '5', PstCd: '60311', TwnNm: 'Frankfurt am Main', Ctry: 'DE' })
    expect(parseAddress(['350 Fifth Avenue, Suite 400', 'New York NY 10118', 'USA'])).toMatchObject({ mode: 'hybrid', address: { TwnNm: 'New York', CtrySubDvsn: 'NY', PstCd: '10118', Ctry: 'US', AdrLine: ['Suite 400'] } })
    expect(parseAddress(['Keizersgracht 123, 1015 CJ Amsterdam, NL']).address).toMatchObject({ StrtNm: 'Keizersgracht', BldgNb: '123', PstCd: '1015 CJ', TwnNm: 'Amsterdam', Ctry: 'NL' })
    expect(parseAddress(['10 RUE DE LA PAIX', '75002 PARIS', 'FR']).address).toMatchObject({ StrtNm: 'RUE DE LA PAIX', PstCd: '75002', TwnNm: 'PARIS', Ctry: 'FR' })
    expect(parseAddress(['1 Raffles Place', 'Singapore 048616']).address).toMatchObject({ TwnNm: 'Singapore', Ctry: 'SG', PstCd: '048616' })
    expect(parseAddress(['Torstr. 9, 10119 Berlin, DE']).address).toMatchObject({ StrtNm: 'Torstr.', BldgNb: '9', TwnNm: 'Berlin' })
  })

  it('takes a country from a hint only when the text has none, and says so', () => {
    const p = parseAddress(['FRANKFURT AM MAIN'], { country: 'DE', from: 'the account IBAN that follows' })
    expect(p).toMatchObject({ confidence: 'medium', address: { TwnNm: 'FRANKFURT AM MAIN', Ctry: 'DE' } })
    expect(p.notes.join(' ')).toMatch(/IBAN/)
    expect(parseAddress(['10 RUE DE LA PAIX', '75002 PARIS', 'FR'], { country: 'DE', from: 'x' }).address.Ctry).toBe('FR')
  })

  it('never guesses: no town or country, or too many leftover lines, is left for a person', () => {
    expect(parseAddress(['C/O ACME', 'PO BOX 99']).mode).toBe('unresolved')
    expect(parseAddress(['Torstr. 9', '10119 Berlin']).mode).toBe('unresolved')
    expect(parseAddress([]).mode).toBe('unresolved')
  })
})

describe('address fixer: messages and lists', () => {
  it('fixes the converted MT103: address warnings gone, message still valid, compliant addresses untouched', () => {
    const xml = convertMtPayment(MT103_SAMPLE).documents[0].xml
    const f = fixMessage(xml)
    expect(f.before.issues.filter((i) => i.code === 'ADDRESS_UNSTRUCTURED').length).toBeGreaterThan(0)
    expect(f.after.issues.filter((i) => i.code.startsWith('ADDRESS_'))).toEqual([])
    expect(f.after.valid).toBe(true)
    expect(f.summary.readyAfter).toBe(100)
    expect(f.summary.readyBefore).toBeLessThan(100)
    const dbtr = f.parties.find((p) => p.element === 'Dbtr' && p.status !== 'compliant')!
    expect(dbtr).toMatchObject({ name: 'NORTHWIND TRADERS LTD', status: 'fixed', after: { TwnNm: 'LONDON', Ctry: 'GB', PstCd: 'EC3V 9AA' } })
    expect(f.xml).toContain('<StrtNm>LOMBARD STREET</StrtNm>')
  })

  it('leaves an already structured message byte for byte as it was', () => {
    const f = fixMessage(PACS_008)
    expect(f.xml).toBe(PACS_008)
    expect(f.parties.every((p) => p.status === 'compliant')).toBe(true)
  })

  it('refuses what is not XML', () => {
    expect(fixMessage('not xml').ok).toBe(false)
  })

  it('reads a payee list in blocks or one per line, and writes a CSV', () => {
    const rows = fixList('Acme Ltd\n1 High St\nLeeds LS1 4AP\nUK\n\nBeta GmbH\nPostfach 12')
    expect(rows.map((r) => [r.name, r.parsed.mode])).toEqual([['Acme Ltd', 'structured'], ['Beta GmbH', 'unresolved']])
    const one = fixList('Acme Ltd, 1 High St, Leeds LS1 4AP, GB\nBeta GmbH, Torstr. 9, 10119 Berlin, DE')
    expect(one.map((r) => r.parsed.address.TwnNm)).toEqual(['Leeds', 'Berlin'])
    expect(listCsv(one).split('\n')[0]).toMatch(/^row,name,input,status,confidence,StrtNm/)
  })
})
