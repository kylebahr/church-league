// Playoff weeks use TWO DraftKings contests, one per bracket, so each bracket
// sees only its own leaderboard. Scoring must not care: the two exports are
// merged into ONE week file in DK's own format, and the engine reads it exactly
// as it reads a single-contest week. Brackets come from the regular season, not
// from which contest someone happened to enter.
//
// What the merge has to get right:
//   - %Drafted in each export is relative to THAT contest (7 or 10 entries).
//     Combined ownership is recomputed from the actual lineups over everyone.
//   - Someone who entered the wrong bracket's contest is still scored, in their
//     real bracket, and flagged.
//   - Someone who entered BOTH contests keeps the entry from their own
//     bracket's contest; the other is dropped and flagged.

import { parseCsv, parseContestStandings } from './csv.mjs';

const HEADER = ['Rank', 'EntryId', 'EntryName', 'TimeRemaining', 'Points', 'Lineup', '', 'Player', 'Roster Position', '%Drafted', 'FPTS'];

const q = v => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * @param exports   [{ name, text }] - the raw DK CSVs
 * @param bracketOf Map(username lowercased -> 'playoffs' | 'toilet') or null
 * @returns { csv, notes: string[], files: [{ name, bracket, entrants }] }
 */
export function mergeExports(exports, bracketOf) {
  const notes = [];
  const files = exports.map(({ name, text }) => {
    const rows = parseCsv(text);
    const header = rows[0].map(h => h.trim());
    const col = n => header.findIndex(h => h.toLowerCase() === n.toLowerCase());
    const c = { rank: col('Rank'), id: col('EntryId'), entry: col('EntryName'), time: col('TimeRemaining'), pts: col('Points'), lineup: col('Lineup') };
    const parsed = parseContestStandings(text);
    const entryRows = rows.slice(1).filter(r => (r[c.entry] ?? '').trim()).map(r => ({
      username: r[c.entry].trim(), entryId: r[c.id] ?? '', time: r[c.time] ?? '',
      points: Number(String(r[c.pts] ?? '').replace(/[$,]/g, '')), lineupRaw: r[c.lineup] ?? '',
    }));
    // Which bracket is this contest? Whichever most of its entrants belong to.
    const votes = { playoffs: 0, toilet: 0 };
    for (const e of entryRows) { const b = bracketOf?.get(e.username.toLowerCase()); if (b) votes[b]++; }
    const bracket = !bracketOf ? null : votes.playoffs >= votes.toilet ? 'playoffs' : 'toilet';
    return { name, bracket, entryRows, parsed };
  });

  if (bracketOf && files.length === 2 && files[0].bracket === files[1].bracket) {
    notes.push(`Both exports look like the ${files[0].bracket === 'playoffs' ? 'Championship' : 'Toilet Bowl'} contest - check you exported both brackets.`);
  }

  // One entry per manager.
  const chosen = new Map();
  for (const f of files) {
    for (const e of f.entryRows) {
      const key = e.username.toLowerCase();
      const home = bracketOf?.get(key) || null;
      const label = b => (b === 'playoffs' ? 'Championship' : 'Toilet Bowl');
      if (home && f.bracket && home !== f.bracket) {
        notes.push(`${e.username} entered the ${label(f.bracket)} contest but plays in the ${label(home)} - scored in the ${label(home)} anyway.`);
      }
      const prev = chosen.get(key);
      if (!prev) { chosen.set(key, { ...e, from: f }); continue; }
      const keepNew = home && f.bracket === home && prev.from.bracket !== home;
      notes.push(`${e.username} entered BOTH contests - kept the ${keepNew ? label(f.bracket) : label(prev.from.bracket)} entry.`);
      if (keepNew) chosen.set(key, { ...e, from: f });
    }
  }
  const entries = [...chosen.values()].sort((a, b) => b.points - a.points);

  // Player table, rebuilt over the combined field: one row per (player, slot),
  // ownership = share of ALL kept lineups that started him in that slot.
  const fpts = new Map();
  for (const f of files) for (const p of f.parsed.players) if (p.fpts !== null) fpts.set(p.player, p.fpts);
  const count = new Map();
  for (const e of entries) {
    const lu = f => f.parsed.entries.find(x => x.username === e.username)?.lineup || [];
    for (const s of lu(e.from)) {
      const k = `${s.player}\u0000${s.slot}`;
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  const players = [...count.entries()].map(([k, n]) => {
    const [player, slot] = k.split('\u0000');
    return { player, slot, drafted: n / entries.length, fpts: fpts.get(player) ?? '' };
  }).sort((a, b) => b.drafted - a.drafted || a.player.localeCompare(b.player));

  const lines = [HEADER.join(',')];
  const n = Math.max(entries.length, players.length);
  for (let i = 0; i < n; i++) {
    const e = entries[i], p = players[i];
    lines.push([
      e ? i + 1 : '', e?.entryId ?? '', e ? q(e.username) : '', e?.time ?? '', e ? e.points : '', e ? q(e.lineupRaw) : '', '',
      p ? q(p.player) : '', p?.slot ?? '', p ? `${(p.drafted * 100).toFixed(2)}%` : '', p ? p.fpts : '',
    ].join(','));
  }
  return {
    csv: lines.join('\n') + '\n', notes,
    files: files.map(f => ({ name: f.name, bracket: f.bracket, entrants: f.entryRows.length })),
  };
}
