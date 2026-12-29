// The fact sheet a written recap is allowed to use, and the checker that holds
// it to that. The rule: CODE decides every fact, the writer only chooses which
// facts make a story and how to tell it. Anything in the prose that is not in
// the fact sheet fails the check, and the template recap goes out instead.

import fs from 'node:fs';
import path from 'node:path';
import { analyzeWeek } from './dfs.mjs';

const r2 = n => Math.round(n * 100) / 100;
const f2 = n => Number(n).toFixed(2);

/** Everything true about the latest week that a story could be built from. */
export function buildFacts({ state, week, dataDir }) {
  const { league, payouts, standings, brackets } = state;
  const analysis = analyzeWeek(week);
  const nameOf = u => league.members.find(m => m.username === u)?.name || u;
  const idx = state.weeks.findIndex(w => w.week === week.week);
  const prior = state.weeks.slice(0, idx);
  const regEnd = league.schedule.regularSeasonWeeks[1];

  // How each manager did against THEIR OWN season so far - the raw material
  // for "nobody saw that coming" and "what happened to him".
  const vsSelf = week.rows.map(r => {
    const mine = prior.map(w => w.rows.find(x => x.username === r.username)?.points).filter(v => v != null);
    const avg = mine.length ? r2(mine.reduce((a, b) => a + b, 0) / mine.length) : null;
    return { username: r.username, points: r.points, seasonAvgBefore: avg, delta: avg == null ? null : r2(r.points - avg) };
  }).filter(x => x.delta != null).sort((a, b) => b.delta - a.delta);

  const weeklyWinsBefore = u => prior.filter(w => w.isRegular && w.winners.includes(u)).length;
  const lastWinWeek = u => [...prior].reverse().find(w => w.isRegular && w.winners.includes(u))?.week ?? null;

  // Last season, for callbacks.
  let lastSeason = null;
  try {
    const hist = JSON.parse(fs.readFileSync(path.join(dataDir, 'history/2025-26.json'), 'utf8'));
    const teams = Object.keys(hist.weeklyPoints);
    const pf = Object.fromEntries(teams.map(t => [t, r2(hist.weeklyPoints[t].slice(0, 14).reduce((a, b) => a + (b ?? 0), 0))]));
    lastSeason = { season: hist.season, pointsForWeeks1to14: Object.fromEntries(league.members.filter(m => pf[m.username] != null).map(m => [m.username, pf[m.username]])) };
  } catch { /* no history, no callbacks */ }

  // Who earlier written recaps already made fun of - spread it around.
  const recentlyRoasted = [];
  for (let w = week.week - 1; w >= week.week - 2; w--) {
    const rec = readWritten(dataDir, state.season, w);
    if (rec?.roasted) recentlyRoasted.push(...rec.roasted.map(u => ({ username: u, week: w })));
  }

  const facts = {
    league: league.leagueName, season: league.seasonLabel, teams: league.members.length,
    week: week.week,
    phase: week.isPlayoff ? 'playoff week' : week.week === regEnd ? 'final week of the regular season' : 'regular season',
    weeklyPrize: week.isRegular ? `$${week.cashPerWinner}${week.winners.length > 1 ? ' each' : ''}` : 'none (playoffs)',
    results: week.rows.map((r, i) => ({
      place: i + 1, username: r.username, realName: nameOf(r.username), points: f2(r.points),
      roto: week.isPlayoff ? r.bracketRoto : r.roto, bracket: r.bracket || null,
      lineupSubmitted: r.entered, status: r.status,
    })),
    winners: week.winners, leagueHigh: f2(week.leagueHigh), leagueLow: f2(week.leagueLow), leagueAvg: f2(week.leagueAvg),
    marginOfVictory: week.rows.length > 1 ? f2(week.rows[0].points - week.rows[1].points) : null,
    winnerContext: week.winners.map(u => ({
      username: u, weeklyWinsBeforeThisWeek: weeklyWinsBefore(u), previousWinWeek: lastWinWeek(u),
    })),
    // Season context for EVERY team, including this week, so "worst week of
    // the year", "best since Week 6" or "N roto from the cut" can be backed by
    // the sheet instead of guessed. (The first Week 14 draft was rejected for
    // exactly that claim.)
    seasonContext: week.rows.map(r => {
      const hist = state.weeks.slice(0, idx + 1)
        .map(w => ({ week: w.week, points: w.rows.find(x => x.username === r.username)?.points })).filter(x => x.points != null);
      const best = hist.reduce((a, b) => (b.points > a.points ? b : a), hist[0]);
      const worst = hist.reduce((a, b) => (b.points < a.points ? b : a), hist[0]);
      const s = standings.find(x => x.username === r.username);
      const cutN = league.schedule.playoffTeams;
      return {
        username: r.username,
        seasonBest: { points: f2(best.points), week: best.week },
        seasonWorst: { points: f2(worst.points), week: worst.week },
        thisWeekIsSeasonBest: best.week === week.week, thisWeekIsSeasonWorst: worst.week === week.week,
        weeksPlayed: hist.length,
        // Most recent first, this week included - for slumps and streaks.
        lastFourWeeks: hist.slice(-4).reverse().map(x => ({ week: x.week, points: f2(x.points) })),
        ...(week.isPlayoff ? {} : {
          rank: s.rank, roto: s.roto,
          rotoBehindLeader: standings[0].roto - s.roto,
          rotoFromLastPlayoffSpot: s.roto - standings[cutN - 1].roto,
        }),
      };
    }),
    biggestOverperformers: vsSelf.slice(0, 3).map(x => ({ ...x, points: f2(x.points), seasonAvgBefore: f2(x.seasonAvgBefore), delta: f2(x.delta) })),
    biggestUnderperformers: vsSelf.slice(-3).reverse().map(x => ({ ...x, points: f2(x.points), seasonAvgBefore: f2(x.seasonAvgBefore), delta: f2(x.delta) })),
    soloStarts: analysis.uniques.slice(0, 5).map(p => ({ player: p.player, fpts: p.fpts, onlyManager: p.username })),
    leveragePlays: analysis.leverage.slice(0, 5).map(p => ({ player: p.player, fpts: p.fpts, ownedPct: r2(p.drafted * 100) })),
    busts: analysis.busts.filter(b => b.drafted >= 0.25).slice(0, 4).map(p => ({ player: p.player, fpts: p.fpts, ownedPct: r2(p.drafted * 100), startedBy: p.ownedBy })),
    bestPossibleLineup: { total: f2(analysis.best.total), leftOnTable: f2(analysis.best.total - week.leagueHigh) },
    missedLineups: week.rows.filter(r => !r.entered && r.status !== 'wrong_contest').map(r => ({ username: r.username, offense: r.offenseNo, status: r.status, scoredAs: f2(r.points) })),
    standings: !week.isPlayoff ? standings.map(s => ({
      rank: s.rank, username: s.username, roto: s.roto, pointsFor: f2(s.pointsFor), weeklyWins: s.weeklyWins,
      movement: s.movement, prevRank: s.prevRank,
    })) : null,
    playoffCut: !week.isPlayoff ? { teams: league.schedule.playoffTeams, final: state.regComplete } : null,
    regularSeasonPayouts: state.regComplete ? payouts.regularSeason.places.map(p => ({ place: p.place, username: standings[p.place - 1].username, amount: `$${p.amount}` })) : null,
    brackets: brackets ? {
      championship: brackets.playoffs.map(r => ({ rank: r.rank, seed: r.seed, username: r.username, roto: r.roto, points: f2(r.pointsFor), byWeek: r.byWeek, status: r.status })),
      toiletBowl: brackets.toilet.map(r => ({ rank: r.rank, seed: r.seed, username: r.username, roto: r.roto, points: f2(r.pointsFor), byWeek: r.byWeek, status: r.status })),
      payouts: { championship: payouts.playoffs.places.map(p => `$${p.amount}`), toiletBowl: payouts.toiletBowl.places.map(p => `$${p.amount}`) },
      weeksLeft: state.playoffWeeksTotal - state.playoffWeeksPlayed,
    } : null,
    lastSeason,
    recentlyRoasted,
  };
  return facts;
}

export function writtenPath(dataDir, season, week) {
  return path.join(dataDir, 'recaps', `${season}-w${String(week).padStart(2, '0')}.json`);
}
export function readWritten(dataDir, season, week) {
  try { return JSON.parse(fs.readFileSync(writtenPath(dataDir, season, week), 'utf8')); } catch { return null; }
}

/**
 * Hard checks on a written recap. Returns a list of problems; empty = pass.
 *   - every number in the prose must exist in the fact sheet (small counts are fine)
 *   - every league username mentioned must be a real member
 *   - only <b> and <span class="cash"> markup
 *   - 3 to 7 paragraphs, none of them a wall
 */
export function checkWritten(rec, facts, members) {
  const problems = [];
  const paras = rec?.paragraphs;
  if (!Array.isArray(paras) || paras.length < 3 || paras.length > 7) problems.push(`needs 3-7 paragraphs, got ${paras?.length ?? 0}`);
  if (!rec?.headline || rec.headline.length > 90) problems.push('needs a headline under 90 characters');
  const text = [rec?.headline || '', ...(paras || [])].join('\n');

  const allowedNums = new Set();
  const walk = v => {
    if (v == null) return;
    if (typeof v === 'number' || typeof v === 'string') {
      for (const m of String(v).matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
        const n = m[0].replace(/,/g, '');
        allowedNums.add(n);
        const x = Number(n);
        if (!Number.isNaN(x)) { allowedNums.add(String(x)); allowedNums.add(x.toFixed(1)); allowedNums.add(x.toFixed(2)); allowedNums.add(String(Math.round(x))); }
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(facts);
  const plain = text.replace(/<[^>]+>/g, ' ');
  const usernames = new Set(members.map(m => m.username.toLowerCase()));
  // Strip usernames before scanning numbers, so "Zste2311" is not read as 2311.
  let scan = plain;
  for (const m of members) scan = scan.replace(new RegExp(m.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  for (const m of scan.matchAll(/\$?\d[\d,]*(?:\.\d+)?%?/g)) {
    const n = m[0].replace(/[$,%]/g, '');
    const x = Number(n);
    if (Number.isInteger(x) && x <= 20) continue;         // counts, weeks, places
    if (!allowedNums.has(n) && !allowedNums.has(String(x))) problems.push(`number not in the fact sheet: ${m[0]}`);
  }
  for (const tag of text.matchAll(/<\/?([a-z]+)([^>]*)>/gi)) {
    const ok = tag[1].toLowerCase() === 'b' || (tag[1].toLowerCase() === 'span' && (/class="cash"/.test(tag[2]) || tag[0].startsWith('</')));
    if (!ok) problems.push(`markup not allowed: ${tag[0]}`);
  }
  for (const p of paras || []) if (p.replace(/<[^>]+>/g, '').length > 650) problems.push('a paragraph runs over 650 characters');
  for (const u of rec?.roasted || []) if (!usernames.has(String(u).toLowerCase())) problems.push(`roasted someone who is not in the league: ${u}`);
  return problems;
}
