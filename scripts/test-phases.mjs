#!/usr/bin/env node
// Phase test: replays a whole season, regular season through Week 18, in a
// throwaway copy of the repo and checks every page and email at each phase
// change. It exists because the playoffs happen once a year: code that only
// runs four weeks a year is the code that ships broken.
//
//   node scripts/test-phases.mjs
//
// Real CSVs are reused (cycled) to stand in for weeks that have not happened,
// so scores are fake but every code path is real. Nothing is sent: emails run
// with --dry and no credentials. Runs on every deploy, next to validate-engine.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { lockForWeek } from './lib/clock.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const league = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/league.json'), 'utf8'));
const S = league.schedule;
const [REG_END] = [S.regularSeasonWeeks[1]];
const [PO_START, PO_END] = S.playoffWeeks;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-phases-'));
for (const d of ['scripts', 'src', 'data']) fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true });
const weeksDir = path.join(tmp, 'data/weeks');
const real = fs.readdirSync(path.join(ROOT, 'data/weeks')).filter(f => f.endsWith('.csv')).sort();
if (!real.length) { console.log('No week CSVs yet - nothing to replay.'); process.exit(0); }
fs.rmSync(weeksDir, { recursive: true, force: true });
fs.mkdirSync(weeksDir);
fs.rmSync(path.join(tmp, 'data/emails.json'), { force: true });

const env = { ...process.env };
for (const k of ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'LEAGUE_EMAILS']) delete env[k];
const run = (...args) => execFileSync(process.execPath, args, { cwd: tmp, env, encoding: 'utf8' });
const read = f => fs.readFileSync(path.join(tmp, f), 'utf8');
const strip = html => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ');

let fails = 0;
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) fails++; };
const absent = (text, needles, where) => {
  for (const n of needles) check(!text.includes(n), `${where}: no "${n}"`);
};

// Phrases that are only true in the regular season. Any of them in a playoff
// page or email means a regular-season template leaked through.
const REGULAR_ONLY = ['$0', 'playoff cut sits', 'last playoff spot', 'Playoff cut', 'Bubble Watch',
  'make the Championship bracket', 'bracket projected', 'split the weekly prize'];

function ingestThrough(week) {
  for (let w = 1; w <= week; w++) {
    const dest = path.join(weeksDir, `${league.season}-w${String(w).padStart(2, '0')}.csv`);
    if (!fs.existsSync(dest)) fs.copyFileSync(path.join(ROOT, 'data/weeks', real[(w - 1) % real.length]), dest);
  }
  run('scripts/build.mjs');
  const out = run('scripts/email.mjs', 'standings', '--dry');
  return { subject: (out.match(/^subject\s*:\s*(.*)$/m) || [])[1] || '', email: read('out/email-standings.html') };
}

console.log(`\nWeek ${REG_END} - the regular season closes`);
{
  const { subject, email } = ingestThrough(REG_END);
  const index = read('site/index.html');
  const data = JSON.parse(read('site/data.json'));
  check(data.state.phase === 'seeded', `phase is "seeded" (got ${data.state.phase})`);
  check(subject.startsWith('Regular season final'), `email subject announces it: "${subject}"`);
  check(strip(email).includes('The Brackets'), 'email lists the brackets');
  check(index.includes('Championship Bracket') && index.includes('Toilet Bowl'), 'site shows both brackets before Week 15');
  check(index.includes('Regular Season &mdash; Final'), 'site marks the regular season final');
  absent(index, ['Bubble Watch', 'bracket projected', 'pts to clear'], 'site');
  absent(strip(email), ['make the Championship bracket', 'playoff cut sits'], 'email');
  const seeds = data.state.brackets.playoffs.length + data.state.brackets.toilet.length;
  check(seeds === league.members.length, `every team is in exactly one bracket (${seeds})`);
  const projected = data.ledger.rows.flatMap(r => r.projected).filter(p => /Playoffs|Toilet/.test(p.label));
  check(!projected.length, 'no bracket money projected before a playoff game is played');
  check(data.ledger.rows.some(r => r.earned.some(e => /Regular Season.* - 1st$/.test(e.label))), 'regular-season money is banked');
}

for (let w = PO_START; w <= PO_END; w++) {
  const last = w === PO_END;
  console.log(`\nWeek ${w} - ${last ? 'the season ends' : 'a playoff week'}`);
  const { subject, email } = ingestThrough(w);
  const index = read('site/index.html');
  const week = read(`site/week-${w}.html`);
  const data = JSON.parse(read('site/data.json'));
  check(data.state.phase === (last ? 'complete' : 'playoffs'), `phase is "${data.state.phase}"`);
  check(last ? /wins the Church League/.test(subject) : /leads the Championship/.test(subject), `subject: "${subject}"`);
  absent(strip(email), REGULAR_ONLY, 'email');
  absent(strip(index), REGULAR_ONLY.filter(x => x !== '$0'), 'site index');
  absent(strip(week), ['Won $0', '$0', 'playoff cut sits'], `week-${w} page`);
  check(week.includes('Championship</span>') || week.includes('pill-po'), `week-${w} page shows each team's bracket`);
  const rows = data.state.weeks.find(x => x.week === w).rows;
  check(rows.every(r => r.bracket && r.bracketRoto >= 1), 'every row has a bracket and bracket roto');
  const maxP = Math.max(...rows.filter(r => r.bracket === 'playoffs').map(r => r.bracketRoto));
  check(maxP <= S.playoffTeams, `Championship roto tops out at ${S.playoffTeams} (got ${maxP})`);
  if (last) {
    const banked = data.ledger.rows.reduce((a, r) => a + r.earnedTotal, 0);
    check(Math.round(banked) === data.state.payouts.poolTotal, `every dollar banked at the end ($${banked})`);
    check(!index.includes('Enter Week  Contest'), 'no empty "Enter Week" button once the season is over');
  }
}

console.log(`\nWeek ${PO_START} again - one no-show in each bracket`);
{
  // Ruling 2026-12-14: a playoff no-show takes the low of THEIR bracket.
  const data0 = JSON.parse(read('site/data.json'));
  const champ = data0.state.playoffPool.at(-1), toilet = data0.state.toiletPool.at(-1);
  const f = path.join(weeksDir, `${league.season}-w${String(PO_START).padStart(2, '0')}.csv`);
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  // Blank the entry half of the row (DK puts the player table on the same
  // lines), which is exactly how a no-show looks: absent from the entries.
  const drop = u => {
    const i = lines.findIndex(l => l.split(',')[2]?.toLowerCase() === u.toLowerCase());
    if (i >= 0) lines[i] = lines[i].replace(/^([^,]*,){6}/, ',,,,,,');
    return i >= 0;
  };
  check(drop(champ) && drop(toilet), `removed ${champ} (Championship) and ${toilet} (Toilet Bowl) from the export`);
  fs.writeFileSync(f, lines.join('\n'));
  run('scripts/build.mjs');
  const data = JSON.parse(read('site/data.json'));
  const rows = data.state.weeks.find(x => x.week === PO_START).rows;
  const lowOf = b => Math.min(...rows.filter(r => r.bracket === b && r.entered).map(r => r.points));
  const c = rows.find(r => r.username === champ), t = rows.find(r => r.username === toilet);
  check(c.points === lowOf('playoffs') && c.lowLabel === 'Championship low', `${champ} gets the Championship low ${lowOf('playoffs')} (got ${c.points}, ${c.lowLabel})`);
  check(t.points === lowOf('toilet') && t.lowLabel === 'Toilet Bowl low', `${toilet} gets the Toilet Bowl low ${lowOf('toilet')} (got ${t.points}, ${t.lowLabel})`);
  check(data.state.warnings.some(w => w.includes('Championship low')), 'the commissioner warning names the bracket low');
}

console.log('\nWritten-recap checker');
{
  // The checker is what stands between a writer's mistake and 17 inboxes, so
  // prove it rejects the classic mistakes and lets a clean draft through.
  const { buildFacts, checkWritten } = await import(path.join(tmp, 'scripts/lib/storylines.mjs'));
  const { computeSeason } = await import(path.join(tmp, 'scripts/lib/engine.mjs'));
  const J = f => JSON.parse(fs.readFileSync(path.join(tmp, 'data', f), 'utf8'));
  const st = computeSeason({ league: J('league.json'), overrides: J('overrides.json'), payouts: J('payouts.json'), dataDir: path.join(tmp, 'data') });
  const wk = st.weeks.at(-1);
  const facts = buildFacts({ state: st, week: wk, dataDir: path.join(tmp, 'data') });
  const top = wk.rows[0];
  const good = { headline: 'A test headline', roasted: [top.username], paragraphs: [
    `<b>${top.username}</b> posted <b>${top.points.toFixed(2)}</b>.`, 'Second paragraph.', 'Third paragraph.'] };
  check(!checkWritten(good, facts, league.members).length, 'a clean draft passes');
  const bad = (label, mut) => {
    const d = JSON.parse(JSON.stringify(good)); mut(d);
    check(checkWritten(d, facts, league.members).length > 0, `rejects ${label}`);
  };
  bad('an invented score', d => { d.paragraphs[1] = 'Someone scored 987.65 this week.'; });
  bad('a rounded score that is not in the data', d => { d.paragraphs[1] = `About ${Math.round(top.points) + 3} points.`; });
  bad('markup other than <b> and cash spans', d => { d.paragraphs[1] = '<a href="x">click</a>'; });
  bad('roasting someone not in the league', d => { d.roasted = ['nobody_here_123']; });
  bad('too few paragraphs', d => { d.paragraphs = d.paragraphs.slice(0, 2); });
}

console.log('\nLock times');
for (let w = 1; w <= PO_END; w++) {
  const L = lockForWeek(S, w);
  if (!L) { check(false, `week ${w}: no lock (is schedule.weekOneThursday set?)`); continue; }
  if (L.unknown) { console.log(`  note week ${w}: lock not set yet - its reminders will hold until it is`); continue; }
  const ok = !Number.isNaN(L.at.getTime());
  check(ok, `week ${w}: ${L.label} -> ${L.at.toLocaleString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fails) { console.error(`\nFAIL: ${fails} check(s).`); process.exit(1); }
console.log('\nPASS: regular season -> brackets -> champion, every page and email checked.');
