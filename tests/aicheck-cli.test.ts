// The agent-readiness command line's pure parts (aicheck/src/agentready-report.ts) and the CLI itself, run as Node runs it.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkOpenApi } from '../aicheck/src/agentready'
import { formatText, githubAnnotations, shouldFail } from '../aicheck/src/agentready-report'

const BAD = { openapi: '3.1.0', info: { title: 'Broker' }, paths: { '/orders': { post: { summary: 'Order', responses: { '200': { description: 'ok' } } } } } }
const GOOD_READONLY = { openapi: '3.1.0', info: { title: 'Quotes' }, paths: { '/quotes': { get: { operationId: 'get_quote', summary: 'Latest quote for a symbol, in USD.', responses: { '400': { description: 'bad' }, '429': { description: 'slow' } } } } }, components: { securitySchemes: { k: { type: 'apiKey', in: 'header', name: 'K' } } } }

describe('report formats', () => {
  it('text lists checks and issues with fixes', () => {
    const t = formatText(checkOpenApi(BAD))
    expect(t).toContain('Broker:')
    expect(t).toContain('[fail] NO_IDEMPOTENCY at POST /orders')
    expect(t).toContain('Fix:')
  })
  it('annotations map fail, warn and info, and escape newlines', () => {
    const a = githubAnnotations(checkOpenApi(BAD), 'api.json')
    expect(a).toMatch(/^::error file=api.json,title=/m)
    expect(a).toMatch(/^::warning /m)
    expect(a).not.toContain('\r')
  })
  it('exit rule: fails on a failed check, an under-minimum score, or a warning with strict', () => {
    expect(shouldFail(checkOpenApi(BAD))).toBe(true)
    const ok = checkOpenApi(GOOD_READONLY)
    expect(shouldFail(ok)).toBe(false)
    expect(shouldFail(ok, { min: 101 })).toBe(true)
    expect(shouldFail({ ...ok, issues: [{ level: 'warn', code: 'X', where: 'w', message: 'm', fix: 'f' }] }, { strict: true })).toBe(true)
    expect(shouldFail({ ...ok, issues: [{ level: 'warn', code: 'X', where: 'w', message: 'm', fix: 'f' }] })).toBe(false)
  })
})

describe('node aicheck/cli.ts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentready-'))
  const run = (...a: string[]) => spawnSync(process.execPath, ['aicheck/cli.ts', ...a], { encoding: 'utf8' })
  writeFileSync(join(dir, 'bad.json'), JSON.stringify(BAD))
  writeFileSync(join(dir, 'good.json'), JSON.stringify(GOOD_READONLY))
  it('exits 1 on a failing spec, 0 on a clean one, 2 on unreadable input', () => {
    expect(run(join(dir, 'bad.json')).status).toBe(1)
    const ok = run(join(dir, 'good.json'), '--json')
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout).kind).toBe('openapi')
    expect(run(join(dir, 'missing.json')).status).toBe(2)
    expect(run('--min-score', '300', join(dir, 'good.json')).status).toBe(2)
  })
})

describe('the command line needs no install', () => {
  it('imports only node: built-ins and a few files in aicheck/ (not assetmap or any package)', () => {
    const seen = new Set<string>()
    const walk = (f: string) => {
      if (seen.has(f)) return
      seen.add(f)
      for (const m of readFileSync(f, 'utf8').matchAll(/^(?:import|export)[^'\n]*from '([^']+)'/gm)) {
        const spec = m[1]
        if (spec.startsWith('node:')) continue
        expect(spec.startsWith('./'), `${f} imports ${spec}`).toBe(true)
        walk(join(f.slice(0, f.lastIndexOf('/')), spec))
      }
    }
    walk(join(process.cwd(), 'aicheck/cli.ts'))
    expect([...seen].every((f) => f.includes('/aicheck/'))).toBe(true)
  })
})

describe('the GitHub Action', () => {
  const y = readFileSync(join(process.cwd(), 'aicheck/action.yml'), 'utf8')
  it('passes inputs through env (never interpolated into the script) and runs cli.ts', () => {
    const script = y.slice(y.indexOf('run: |'))
    expect(script).not.toContain('${{')
    expect(y).toContain('$GITHUB_ACTION_PATH/cli.ts')
    for (const i of ['spec:', 'mcp:', 'min-score:', 'strict:']) expect(y).toContain(`  ${i}`)
  })
})

