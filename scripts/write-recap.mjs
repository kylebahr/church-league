#!/usr/bin/env node
// The written recap: code builds the facts, Claude picks the story and writes
// it, code checks it, and the template recap goes out if anything fails.
//
//   node scripts/write-recap.mjs facts               # write out/recap-facts.json for the latest week
//   node scripts/write-recap.mjs generate            # write + check + save data/recaps/<season>-wNN.json
//   node scripts/write-recap.mjs check <file.json>   # run the hard checks on a draft
//   node scripts/write-recap.mjs install <file.json> # check, then save it as this week's recap
//
// generate uses the Claude CLI (`claude -p`) on this Mac, so it needs that
// logged in. It never fails the ingest: on any problem it exits 0 with no file
// written, and the site and email use the template recap as before.
//
// Whether a saved written recap is USED is data/league.json "recapStyle":
// "template" (default) or "written".

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { computeSeason } from './lib/engine.mjs';
import { validatePayouts } from './lib/money.mjs';
import { buildFacts, checkWritten, writtenPath } from './lib/storylines.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const J = p => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));
const league = J('league.json'), payouts = J('payouts.json'), overrides = J('overrides.json');
validatePayouts(payouts, league);
const state = computeSeason({ league, overrides, payouts, dataDir: DATA });

const [cmd = 'facts', arg] = process.argv.slice(2);
const wIdx = process.argv.indexOf('--week');
const week = wIdx > 0 ? state.weeks.find(w => w.week === Number(process.argv[wIdx + 1])) : state.weeks.at(-1);
if (!week) { console.log('No weeks ingested.'); process.exit(0); }
const facts = buildFacts({ state, week, dataDir: DATA });
const style = fs.readFileSync(path.join(DATA, 'recap-style.md'), 'utf8');

const save = rec => {
  const p = writtenPath(DATA, state.season, week.week);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ week: week.week, ...rec, savedAt: new Date().toISOString() }, null, 2) + '\n');
  console.log(`saved ${path.relative(ROOT, p)}`);
};

if (cmd === 'facts') {
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  const p = path.join(ROOT, 'out', 'recap-facts.json');
  fs.writeFileSync(p, JSON.stringify(facts, null, 2));
  console.log(`fact sheet for week ${week.week}: ${path.relative(ROOT, p)}`);
  process.exit(0);
}

if (cmd === 'check' || cmd === 'install') {
  const rec = JSON.parse(fs.readFileSync(arg, 'utf8'));
  const problems = checkWritten(rec, facts, league.members);
  if (problems.length) { console.log('FAIL\n  - ' + problems.join('\n  - ')); process.exit(1); }
  console.log(`PASS: week ${week.week} recap, ${rec.paragraphs.length} paragraphs`);
  if (cmd === 'install') save({ ...rec, by: rec.by || 'claude (in session)', checks: 'passed' });
  process.exit(0);
}

if (cmd !== 'generate') { console.error(`unknown command ${cmd}`); process.exit(1); }

// The watcher runs under launchd with a bare PATH, so find the CLI explicitly.
const HOME = process.env.HOME || '';
const claude = process.env.CL_CLAUDE
  || [path.join(HOME, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find(p => fs.existsSync(p))
  || 'claude';

// Auth: a long-lived token for the PERSONAL account (from `claude setup-token`),
// kept outside the repo in a file only this Mac user can read. Using it means
// the writer works no matter which account the browser or the interactive CLI
// is signed into during the week. Never logged, never committed.
const TOKEN_FILE = path.join(HOME, '.config/church-league/claude-token');
const env = { ...process.env };
if (!env.CLAUDE_CODE_OAUTH_TOKEN && fs.existsSync(TOKEN_FILE)) {
  const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t;
}
const ask = prompt => execFileSync(claude, ['-p', '--output-format', 'text'], {
  input: prompt, encoding: 'utf8', timeout: 90000, maxBuffer: 4 << 20, env,
  stdio: ['pipe', 'pipe', 'pipe'],
});
const jsonOf = s => JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));

const writerPrompt = feedback => `${style}

## This week's fact sheet (the ONLY source of facts)
\`\`\`json
${JSON.stringify(facts, null, 1)}
\`\`\`
${feedback ? `\n## Your last draft was rejected. Fix exactly these problems:\n${feedback}\n` : ''}
Reply with JSON only, no prose around it:
{"storyline": "<one line: the story you chose and why>", "headline": "<under 70 chars>", "paragraphs": ["<p1>", "..."], "roasted": ["<usernames you poked fun at>"]}`;

const reviewPrompt = rec => `You are the last reader before this goes to 17 friends in a church fantasy league.
Check the draft against the fact sheet and the style rules. Flag ONLY real problems:
- any claim, number, name, player or causal statement not supported by the fact sheet
- anything that mocks a person rather than a lineup decision, or touches family, job, faith, looks, money or life outside the league
- anyone in recentlyRoasted being roasted again

## Style rules
${style}

## Fact sheet
\`\`\`json
${JSON.stringify(facts, null, 1)}
\`\`\`

## Draft
\`\`\`json
${JSON.stringify(rec, null, 1)}
\`\`\`

Reply with JSON only: {"ok": true|false, "problems": ["..."]}`;

let feedback = '';
for (let attempt = 1; attempt <= 3; attempt++) {
  let rec;
  try { rec = jsonOf(ask(writerPrompt(feedback))); }
  catch (e) { console.log(`writer failed (${String(e.message).split('\n')[0]}) - template recap stays`); process.exit(0); }
  const hard = checkWritten(rec, facts, league.members);
  let soft = [];
  if (!hard.length) {
    try { const rv = jsonOf(ask(reviewPrompt(rec))); if (!rv.ok) soft = rv.problems || ['reviewer rejected it']; }
    catch (e) { soft = [`review failed: ${String(e.message).split('\n')[0]}`]; }
  }
  if (!hard.length && !soft.length) {
    save({ ...rec, by: 'claude -p', attempt, checks: 'passed' });
    process.exit(0);
  }
  feedback = [...hard, ...soft].map(p => `- ${p}`).join('\n');
  console.log(`attempt ${attempt} rejected:\n${feedback}`);
}
console.log('Three drafts rejected - template recap stays.');
