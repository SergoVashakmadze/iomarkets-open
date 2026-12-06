#!/usr/bin/env node
// Agent-readiness check for financial APIs, command line. Node 24 runs it as is (no build, no install; it imports only files in this folder):
//
//   node aicheck/cli.ts openapi.json                 check an OpenAPI (3.x or Swagger 2) description, JSON
//   node aicheck/cli.ts https://api.example.com/openapi.json
//   node aicheck/cli.ts --mcp https://example.com/mcp   read a remote MCP server's tools/list (no tool is called)
//   node aicheck/cli.ts tools.json                   a saved tools/list result
//   cat openapi.json | node aicheck/cli.ts -
//     --json            the full result as JSON
//     --github          GitHub annotations (errors, warnings, notices)
//     --min-score 90    exit 1 under this score (default: only failed checks fail the run)
//     --strict          warnings fail too
//
// Exit 0 when it passes, 1 when it does not, 2 when the input could not be read.

import { readFileSync } from 'node:fs';
import { checkAgentReadiness, checkMcpTools, fetchMcpTools, fetchSpec, type Result } from './src/agentready.ts';
import { checkUrl } from './src/url.ts';
import { formatText, githubAnnotations, shouldFail } from './src/agentready-report.ts';

const args = process.argv.slice(2);
const flag = (f: string) => {
  const i = args.indexOf(f);
  if (i !== -1) args.splice(i, 1);
  return i !== -1;
};
const option = (f: string) => {
  const i = args.indexOf(f);
  if (i === -1) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const die = (m: string): never => {
  console.error(m);
  process.exit(2);
};

if (flag('--help') || flag('-h')) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const json = flag('--json');
const github = flag('--github');
const strict = flag('--strict');
const mcp = option('--mcp');
const minRaw = option('--min-score');
const min = minRaw === undefined ? undefined : Number(minRaw);
if (min !== undefined && !(min >= 0 && min <= 100)) die('--min-score is a number from 0 to 100.');

let result: Result | { error: string };
let label = args[0];
if (mcp) {
  const u = checkUrl(mcp);
  if ('error' in u) die(u.error);
  const t = await fetchMcpTools(u as URL);
  result = 'error' in t ? t : checkMcpTools(t.tools);
  label = mcp;
} else {
  const src = args[0];
  if (!src) die('Give an OpenAPI or tools/list JSON file, a URL, "-" for standard input, or --mcp <url>. See --help.');
  let text: string;
  if (/^https?:\/\//i.test(src)) {
    const u = checkUrl(src);
    if ('error' in u) die(u.error);
    const f = await fetchSpec(u as URL);
    if ('error' in f) die(f.error);
    text = (f as { text: string }).text;
  } else {
    try {
      text = readFileSync(src === '-' ? 0 : src, 'utf8');
    } catch {
      die(`Could not read ${src}.`);
      text = '';
    }
  }
  result = checkAgentReadiness(text);
}
if ('error' in result) die(result.error);
const r = result as Result;
console.log(json ? JSON.stringify(r, null, 2) : github ? githubAnnotations(r, label?.startsWith('http') ? undefined : label) || `Agent readiness ${r.score}/100: no issues.` : formatText(r));
process.exit(shouldFail(r, { min, strict }) ? 1 : 0);
