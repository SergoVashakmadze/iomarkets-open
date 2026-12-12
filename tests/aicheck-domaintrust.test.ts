import { describe, expect, it } from 'vitest'
import { ASSET_MAP_ISSUER_DOMAINS, apexOf, domainChecks, gatherDomain, hostOf, issuerDomains, type DomainFacts } from '../aicheck/src/domaintrust'
import { ENTRIES } from '../assetmap/src/index'

const ok = (answers: { type: number; data: string }[] = [], ad = true) => ({ status: 0, ad, answers })
const good: DomainFacts = {
  host: 'investor.example.co.uk',
  apex: 'example.co.uk',
  ds: ok([{ type: 43, data: '2371 13 2 ABCD' }]),
  addr: ok([{ type: 1, data: '192.0.2.1' }]),
  caa: { at: 'example.co.uk', records: ['0 issue "letsencrypt.org"'] },
  mx: ok([{ type: 15, data: '10 mx.example.co.uk.' }]),
  txt: ok([{ type: 16, data: '"v=spf1 include:_spf.example.net -all"' }]),
  dmarc: ok([{ type: 16, data: '"v=DMARC1; p=reject; rua=mailto:d@example.co.uk"' }]),
  https: { ok: true, status: 200, hsts: 'max-age=31536000; includeSubDomains' },
  securityTxt: { status: 200, text: 'Contact: mailto:security@example.co.uk\nExpires: 2099-01-01T00:00:00Z\n' },
}
const level = (r: ReturnType<typeof domainChecks>, id: string) => r.checks.find((c) => c.id === id)?.level

describe('domain trust', () => {
  it('finds the registrable domain and refuses local names', () => {
    expect(apexOf('investor.example.co.uk')).toBe('example.co.uk')
    expect(apexOf('docs.ondo.finance')).toBe('ondo.finance')
    expect(hostOf('https://Investor.Example.com/dividends?x=1')).toBe('investor.example.com')
    expect(hostOf('192.168.1.1')).toHaveProperty('error')
    expect(hostOf('printer.local')).toHaveProperty('error')
  })

  it('passes a domain with everything in place', () => {
    const r = domainChecks(good)
    expect(r.checks.map((c) => c.id)).toEqual(['dnssec', 'caa', 'dmarc', 'spf', 'hsts', 'security-txt'])
    expect(r.grade).toEqual({ pass: 6, warn: 0, fail: 0, score: 100 })
  })

  it('flags no DNSSEC, no CAA, no DMARC, a weak SPF, no HSTS and no security.txt, each with a fix', () => {
    const r = domainChecks({ ...good, ds: ok([]), addr: ok([{ type: 1, data: '192.0.2.1' }], false), caa: { at: 'example.co.uk', records: [] }, txt: ok([{ type: 16, data: '"v=spf1 include:x ?all"' }]), dmarc: ok([]), https: { ok: true, status: 200, hsts: null }, securityTxt: { status: 404, text: null } })
    expect(level(r, 'dnssec')).toBe('warn')
    expect(level(r, 'dmarc')).toBe('fail')
    expect(r.checks.find((c) => c.id === 'caa')!.detail).toContain('from investor.example.co.uk up to example.co.uk')
    expect(domainChecks({ ...good, host: 'example.co.uk', caa: { at: 'example.co.uk', records: [] } }).checks.find((c) => c.id === 'caa')!.detail).toContain('No CAA record for example.co.uk')
    expect(r.checks.find((c) => c.id === 'dmarc')!.detail).toContain('@example.co.uk')
    expect(['caa', 'spf', 'hsts', 'security-txt'].map((id) => level(r, id))).toEqual(['warn', 'warn', 'warn', 'warn'])
    expect(r.checks.filter((c) => c.level !== 'pass').every((c) => c.fix)).toBe(true)
  })

  it('fails a DS record whose answers do not validate, and treats p=none as report-only', () => {
    const r = domainChecks({ ...good, addr: { status: 2, ad: false, answers: [] }, dmarc: ok([{ type: 16, data: '"v=DMARC1; p=none"' }]) })
    expect(level(r, 'dnssec')).toBe('fail')
    expect(level(r, 'dmarc')).toBe('warn')
  })

  it('says "not checked" when the resolver is down, and leaves web checks out in the browser', () => {
    const r = domainChecks({ ...good, ds: null, addr: null, dmarc: null, caa: null, https: null, securityTxt: null })
    expect(level(r, 'dnssec')).toBe('info')
    expect(r.checks.some((c) => c.id === 'hsts' || c.id === 'security-txt')).toBe(false)
  })

  it('lists the Asset Map issuers’ own domains (not OpenFIGI), and the page’s list matches the map', () => {
    const d = issuerDomains(ENTRIES)
    expect(d.map((x) => x.apex)).toContain('franklintempleton.com')
    expect(d.map((x) => x.apex)).not.toContain('openfigi.com')
    expect(ASSET_MAP_ISSUER_DOMAINS).toEqual(d.map((x) => ({ apex: x.apex, issuers: x.issuers })))
  })

  it('gathers over DNS-over-HTTPS, climbing to the apex for CAA', async () => {
    const asked: string[] = []
    const f = (async (url: string) => {
      const u = new URL(url)
      if (u.hostname !== 'cloudflare-dns.com') return new Response(u.pathname === '/.well-known/security.txt' ? 'Contact: mailto:s@example.com\n' : 'hi', { headers: { 'strict-transport-security': 'max-age=63072000' } })
      const name = u.searchParams.get('name')!, type = u.searchParams.get('type')!
      asked.push(`${type} ${name}`)
      const Answer = type === 'CAA' && name === 'example.com' ? [{ type: 257, data: '0 issue "pki.goog"' }] : type === 'DS' ? [{ type: 43, data: '1 13 2 AA' }] : []
      return Response.json({ Status: 0, AD: true, Answer })
    }) as typeof fetch
    const d = await gatherDomain('ir.example.com', { f, web: true })
    expect(asked).toEqual(expect.arrayContaining(['DS example.com', 'CAA ir.example.com', 'CAA example.com', 'TXT _dmarc.example.com']))
    expect(d.caa).toEqual({ at: 'example.com', records: ['0 issue "pki.goog"'] })
    const r = domainChecks(d)
    expect(level(r, 'dnssec')).toBe('pass')
    expect(level(r, 'hsts')).toBe('pass')
    expect(level(r, 'security-txt')).toBe('pass')
  })

})
