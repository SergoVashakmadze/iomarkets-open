// Plain-text and GitHub-annotation output for the agent-readiness check, and the exit rule for CI. Pure.

import type { Result } from './agentready.ts';

const MARK = { pass: 'ok  ', warn: 'warn', fail: 'FAIL', info: 'note' } as const;

/** The report as text: score, each check with its level, then every issue with where it is and its fix. */
export function formatText(r: Result): string {
  const out = [`${r.title}: ${r.score}/100 (${r.counted.operations} ${r.kind === 'mcp' ? 'tools' : 'operations'}, ${r.counted.fields} fields)`, ''];
  for (const c of r.checks) out.push(`  ${MARK[c.level]}  ${c.title}${c.level === 'pass' ? '' : ` (${c.detail})`}`);
  if (r.issues.length) {
    out.push('', 'Issues:');
    for (const i of r.issues) out.push(`  [${i.level}] ${i.code} at ${i.where}`, `      ${i.message}`, `      Fix: ${i.fix}`);
  }
  return out.join('\n');
}

const esc = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** GitHub Actions workflow commands: fail -> error, warn -> warning, info -> notice. */
export function githubAnnotations(r: Result, file?: string): string {
  const kind = { fail: 'error', warn: 'warning', info: 'notice' } as const;
  return r.issues.map((i) => `::${kind[i.level]}${file ? ` file=${esc(file)}` : ''},title=${esc(`${i.code} at ${i.where}`)}::${esc(`${i.message} Fix: ${i.fix}`)}`).join('\n');
}

/** CI exit rule: 1 when the score is under min, or any check failed (or warned, with strict). */
export function shouldFail(r: Result, o: { min?: number; strict?: boolean } = {}): boolean {
  return r.score < (o.min ?? 0) || r.issues.some((i) => i.level === 'fail' || (o.strict === true && i.level === 'warn'));
}
