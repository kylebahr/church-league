#!/usr/bin/env node
// Merge a playoff week's two DraftKings exports (Championship + Toilet Bowl
// contests) into one week file. Called by ingest.sh when it is given two CSVs.
//
//   node scripts/merge-week.mjs <out.csv> <export-a.csv> <export-b.csv>
//
// Prints one "NOTE:" line per thing the commissioner should know (wrong
// contest, double entry), and a coverage line ingest.sh checks.

import fs from 'node:fs';
import path from 'node:path';
import { computeSeason } from './lib/engine.mjs';
import { mergeExports } from './lib/merge.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const J = p => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));
const [out, ...inputs] = process.argv.slice(2);
if (!out || inputs.length < 2) { console.error('usage: merge-week.mjs <out.csv> <a.csv> <b.csv>'); process.exit(1); }

const league = J('league.json');
const state = computeSeason({ league, overrides: J('overrides.json'), payouts: J('payouts.json'), dataDir: DATA });
const bracketOf = state.regComplete ? new Map([
  ...state.playoffPool.map(u => [u.toLowerCase(), 'playoffs']),
  ...state.toiletPool.map(u => [u.toLowerCase(), 'toilet']),
]) : null;

const { csv, notes, files } = mergeExports(inputs.map(f => ({ name: path.basename(f), text: fs.readFileSync(f, 'utf8') })), bracketOf);
fs.writeFileSync(out, csv);
for (const f of files) console.log(`  ${f.name}: ${f.entrants} entries -> ${f.bracket === 'playoffs' ? 'Championship' : f.bracket === 'toilet' ? 'Toilet Bowl' : '?'} contest`);
for (const n of notes) console.log(`NOTE: ${n}`);
const roster = new Set(league.members.map(m => m.username.toLowerCase()));
const merged = csv.split('\n').slice(1).map(l => l.split(',')[2]).filter(Boolean);
console.log(`  merged: ${merged.length} entries, ${merged.filter(u => roster.has(u.toLowerCase())).length} of ${roster.size} on the roster`);
