// Rotisserie scoring engine. Ported formula-for-formula from the retired
// "Church League Standings" workbook so results are bit-identical to prior seasons.
//
//   Weekly roto points = Excel RANK(score, all_scores_that_week, 1)   [ascending]
//     -> with 17 teams the week's high scorer gets 17, the low scorer gets 1.
//     -> Excel tie behavior preserved: tied teams SHARE a rank and the next is skipped.
//        (Two teams tied for the weekly high both get 16, and nobody gets 17.)
//
//   Season rank = RANK(cumRoto, all, 0) + COUNT(cumRoto == mine AND pointsFor > mine)
//     -> exactly the workbook's RANK+SUMPRODUCT construction.
//
//   Weeks 15-18 reset every tally to zero and rank WITHIN each bracket only,
//   so the 7-team playoff pool maxes at 7 roto points per week and the
//   10-team Toilet Bowl maxes at 10.

import fs from 'node:fs';
import path from 'node:path';
import { parseContestStandings } from './csv.mjs';

/** Excel RANK(value, range, 1) - ascending, ties share the lower rank. */
export function rankAsc(value, values) {
  let less = 0;
  for (const v of values) if (v < value) less++;
  return less + 1;
}
/** Excel RANK(value, range, 0) - descending, ties share the better rank. */
export function rankDesc(value, values) {
  let greater = 0;
  for (const v of values) if (v > value) greater++;
  return greater + 1;
}
const r2 = n => Math.round(n * 100) / 100;

export function loadWeekFiles(dataDir, season) {
  const dir = path.join(dataDir, 'weeks');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map(f => {
      const m = f.match(new RegExp(`^${season}-w(\\d{1,2})\\.csv$`, 'i'));
      return m ? { week: Number(m[1]), file: path.join(dir, f), name: f } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.week - b.week);
}

/**
 * @returns the complete computed league state consumed by the site + email builders.
 */
export function computeSeason({ league, overrides, payouts, dataDir }) {
  const season = String(league.season);
  const members = league.members;
  const byUsername = new Map(members.map(m => [m.username.toLowerCase(), m]));
  const [regStart, regEnd] = league.schedule.regularSeasonWeeks;
  const [poStart, poEnd] = league.schedule.playoffWeeks;
  const seasonOverrides = (overrides && overrides[season]) || {};

  const files = loadWeekFiles(dataDir, season);
  const warnings = [];
  const offenseCount = new Map(members.map(m => [m.username, 0]));
  const weeks = [];
  let bracketOf = null;   // username -> 'playoffs' | 'toilet', once the regular season is in

  for (const { week, file, name } of files) {
    const raw = parseContestStandings(fs.readFileSync(file, 'utf8'));
    const wOverrides = seasonOverrides[String(week)] || {};

    // Reconcile DK entry names against the roster.
    const entryByUser = new Map();
    for (const e of raw.entries) {
      const m = byUsername.get(e.username.toLowerCase());
      if (!m) {
        warnings.push(`Week ${week} (${name}): entry "${e.username}" is not in data/league.json members. Its score is ignored.`);
        continue;
      }
      entryByUser.set(m.username, e);
    }
    for (const m of members) {
      if (!entryByUser.has(m.username) && !wOverrides[m.username]) {
        // no entry and no ruling -> automatic no-show
      }
    }

    // League low is the lowest score an actual submitted lineup produced.
    const submitted = [...entryByUser.values()].map(e => e.points).filter(p => p !== null);
    const leagueLow = submitted.length ? Math.min(...submitted) : 0;

    // Commissioner ruling, 2026-12-14: in Weeks 15-18 a missed lineup takes the
    // low of the team's OWN bracket, not the whole league's. Brackets come from
    // the final regular-season standings, which are complete by the time a
    // playoff week is read (files are processed in week order).
    const isPO = week >= poStart && week <= poEnd;
    if (isPO && !bracketOf) {
      const reg = weeks.filter(w => w.isRegular);
      if (reg.length >= regEnd - regStart + 1) {
        bracketOf = new Map(buildStandings(members, reg).map((s, i) =>
          [s.username, i < league.schedule.playoffTeams ? 'playoffs' : 'toilet']));
      }
    }
    const lowFor = username => {
      if (!isPO || !bracketOf) return { low: leagueLow, label: 'league low' };
      const b = bracketOf.get(username);
      const sc = [...entryByUser].filter(([u, e]) => bracketOf.get(u) === b && e.points !== null).map(([, e]) => e.points);
      return {
        low: sc.length ? Math.min(...sc) : leagueLow,
        label: sc.length ? (b === 'playoffs' ? 'Championship low' : 'Toilet Bowl low') : 'league low',
      };
    };

    // Resolve every roster member's official score for the week.
    const rows = [];
    for (const m of members) {
      const entry = entryByUser.get(m.username) || null;
      const ov = wOverrides[m.username] || null;
      const entered = !!entry;
      let points, status, fine = 0, note = ov?.note || '';

      // Entered, but in the wrong DK contest, and let off: not a missed lineup.
      const letOff = ov?.ruling === 'wrong_contest';
      if (!entered && !letOff) offenseCount.set(m.username, offenseCount.get(m.username) + 1);
      const offenseNo = entered || letOff ? null : offenseCount.get(m.username);

      if (ov) {
        switch (ov.ruling) {
          case 'late_lineup':
            points = req(ov, week, m, 'late_lineup'); status = 'late_free'; break;
          case 'wrong_contest':
            points = req(ov, week, m, 'wrong_contest'); status = 'wrong_contest'; break;
          case 'fine_paid':
            points = req(ov, week, m, 'fine_paid'); status = 'late_paid';
            fine = league.penalty.subsequentFine; break;
          case 'league_low':
            points = lowFor(m.username).low; status = 'league_low'; break;
          case 'score':
            points = req(ov, week, m, 'score'); status = 'manual'; break;
          default:
            throw new Error(`Unknown ruling "${ov.ruling}" for ${m.username} week ${week} in data/overrides.json`);
        }
      } else if (entered) {
        points = entry.points; status = 'ok';
      } else {
        // No lineup, no ruling. Default to the low (the league's, or the
        // bracket's in the playoffs) and flag it for the commissioner.
        const { low, label } = lowFor(m.username);
        points = low;
        status = offenseNo === 1 ? 'missed_first' : 'league_low';
        warnings.push(
          offenseNo === 1
            ? `Week ${week}: ${m.username} submitted no lineup (offense #1 - entitled to a free late lineup). Defaulted to the ${label} ${r2(low)}. Add a "late_lineup" ruling in data/overrides.json to credit their real score.`
            : `Week ${week}: ${m.username} submitted no lineup (offense #${offenseNo}). The ${label} ${r2(low)} applied. If they paid the $${league.penalty.subsequentFine}, add a "fine_paid" ruling in data/overrides.json.`
        );
      }

      rows.push({
        username: m.username, name: m.name || '',
        points: r2(points), entered, status, offenseNo, fine, note,
        lowLabel: entered ? null : lowFor(m.username).label,
        lineup: entry ? entry.lineup : [],
        dkRank: entry ? entry.rank : null,
      });
    }

    // Weekly roto points over ALL roster members, Excel-ascending.
    const allScores = rows.map(r => r.points);
    for (const r of rows) r.roto = rankAsc(r.points, allScores);

    const high = Math.max(...allScores);
    const winners = rows.filter(r => r.points === high).map(r => r.username);
    const isRegular = week >= regStart && week <= regEnd;

    weeks.push({
      week, file: name, isRegular,
      isPlayoff: week >= poStart && week <= poEnd,
      rows: rows.sort((a, b) => b.points - a.points),
      leagueLow: r2(leagueLow), leagueHigh: r2(high),
      leagueAvg: r2(allScores.reduce((a, b) => a + b, 0) / allScores.length),
      winners,
      cashPerWinner: isRegular ? r2(payouts.weekly.amount / winners.length) : 0,
      players: raw.players,
    });
  }

  const regWeeks = weeks.filter(w => w.isRegular);
  const poWeeks = weeks.filter(w => w.isPlayoff);

  const standings = buildStandings(members, regWeeks);
  const prevStandings = buildStandings(members, regWeeks.slice(0, -1));
  const prevRank = new Map(prevStandings.map(s => [s.username, s.rank]));
  // Movement is meaningless until at least two weeks exist: with zero weeks
  // every team ties at 0 roto and would read as a 16-place fall.
  const hasPrior = regWeeks.length >= 2;
  for (const s of standings) {
    const p = hasPrior ? prevRank.get(s.username) : null;
    s.prevRank = p ?? null;
    s.movement = p == null ? null : p - s.rank;
  }

  // Bracket split is only meaningful once the regular season is complete.
  const regComplete = regWeeks.length >= (regEnd - regStart + 1);
  const playoffPool = standings.slice(0, league.schedule.playoffTeams).map(s => s.username);
  const toiletPool = standings.slice(league.schedule.playoffTeams).map(s => s.username);

  // Brackets exist from the moment the regular season is final - seeded and
  // sitting at zero before a playoff snap - so the site and the email can show
  // who is in which bracket during the week between Week 14 and Week 15.
  const poTotal = poEnd - poStart + 1;
  const poRemaining = poTotal - poWeeks.length;
  const seedOf = new Map(standings.map(s => [s.username, s.rank]));
  const brackets = regComplete ? {
    playoffs: buildBracket(members, poWeeks, playoffPool, seedOf, poRemaining, payouts.playoffs.places.length),
    toilet: buildBracket(members, poWeeks, toiletPool, seedOf, poRemaining, payouts.toiletBowl.places.length),
  } : null;

  // Tag each playoff week's rows with the bracket they play in and their roto
  // WITHIN it, and name each bracket's weekly high. The league-wide roto on the
  // row stays as-is (it is what the regular-season matrix would have shown).
  if (brackets) {
    const which = new Map([...playoffPool.map(u => [u, 'playoffs']), ...toiletPool.map(u => [u, 'toilet'])]);
    for (const w of poWeeks) {
      w.bracketWinners = {};
      for (const key of ['playoffs', 'toilet']) {
        const inB = w.rows.filter(r => which.get(r.username) === key);
        const scores = inB.map(r => r.points);
        for (const r of inB) { r.bracket = key; r.bracketRoto = rankAsc(r.points, scores); }
        const hi = Math.max(...scores);
        w.bracketWinners[key] = inB.filter(r => r.points === hi).map(r => r.username);
      }
    }
  }

  const phase = !regComplete ? 'regular'
    : poWeeks.length === 0 ? 'seeded'
    : poRemaining > 0 ? 'playoffs' : 'complete';

  return {
    season, league, payouts,
    generatedAt: new Date().toISOString(),
    weeks, standings, brackets, phase,
    playoffWeeksPlayed: poWeeks.length, playoffWeeksTotal: poTotal,
    playoffPool, toiletPool, regComplete,
    lastWeek: weeks.length ? weeks[weeks.length - 1].week : null,
    nextWeek: nextWeekNumber(weeks, regStart, poEnd),
    warnings,
  };
}

function req(ov, week, m, ruling) {
  if (typeof ov.points !== 'number') {
    throw new Error(`data/overrides.json: ruling "${ruling}" for ${m.username} week ${week} requires a numeric "points" value.`);
  }
  return ov.points;
}

function buildStandings(members, weeks) {
  const out = members.map(m => {
    const mine = weeks.map(w => w.rows.find(r => r.username === m.username)).filter(Boolean);
    return {
      username: m.username, name: m.name || '',
      roto: mine.reduce((a, r) => a + r.roto, 0),
      pointsFor: r2(mine.reduce((a, r) => a + r.points, 0)),
      weeklyWins: weeks.filter(w => w.winners.includes(m.username)).length,
      best: mine.length ? r2(Math.max(...mine.map(r => r.points))) : 0,
      worst: mine.length ? r2(Math.min(...mine.map(r => r.points))) : 0,
      avg: mine.length ? r2(mine.reduce((a, r) => a + r.points, 0) / mine.length) : 0,
      misses: mine.filter(r => !r.entered && r.status !== 'wrong_contest').length,
      fines: mine.reduce((a, r) => a + r.fine, 0),
      byWeek: Object.fromEntries(weeks.map((w, i) => [w.week, {
        points: mine[i]?.points ?? null, roto: mine[i]?.roto ?? null,
        status: mine[i]?.status ?? null,
      }])),
    };
  });
  const rotos = out.map(o => o.roto);
  for (const o of out) {
    // Workbook formula: RANK(desc) + count of teams tied on roto with MORE points-for.
    o.rank = rankDesc(o.roto, rotos)
      + out.filter(x => x.roto === o.roto && x.pointsFor > o.pointsFor).length;
  }
  return out.sort((a, b) => a.rank - b.rank);
}

/**
 * Weeks 15-18: tallies reset to zero and roto is ranked within the bracket only.
 *
 * Also does the "who can still win money" arithmetic. Each remaining week a
 * team earns between 1 and N roto points (N = bracket size), so a team is
 * mathematically alive for a paid place if its best case can at least TIE the
 * worst case of the team currently holding that place - ties then go to
 * points-for, which nobody can project. Clinched means its worst case beats
 * everyone else's best case for that place.
 */
function buildBracket(members, poWeeks, pool, seedOf, remaining, paidPlaces) {
  const poolSet = new Set(pool);
  const rows = members.filter(m => poolSet.has(m.username)).map(m => ({
    username: m.username, name: m.name || '', seed: seedOf.get(m.username),
    roto: 0, pointsFor: 0, byWeek: {},
  }));
  for (const w of poWeeks) {
    const inPool = w.rows.filter(r => poolSet.has(r.username));
    const scores = inPool.map(r => r.points);
    for (const r of inPool) {
      const roto = rankAsc(r.points, scores);
      const t = rows.find(x => x.username === r.username);
      t.roto += roto; t.pointsFor = r2(t.pointsFor + r.points);
      t.byWeek[w.week] = { points: r.points, roto };
    }
  }
  if (!poWeeks.length) {
    // Nothing played: everyone is 0-0, so the honest order is the seed order.
    rows.sort((a, b) => a.seed - b.seed);
    rows.forEach(r => { r.rank = null; r.status = 'alive'; });
    return rows;
  }
  const rotos = rows.map(r => r.roto);
  for (const r of rows) {
    r.rank = rankDesc(r.roto, rotos)
      + rows.filter(x => x.roto === r.roto && x.pointsFor > r.pointsFor).length;
  }
  rows.sort((a, b) => a.rank - b.rank);

  const N = rows.length;
  const best = r => r.roto + remaining * N;
  const worst = r => r.roto + remaining * 1;
  for (const r of rows) {
    const others = rows.filter(x => x !== r);
    // The team that would sit in the last paid place if r were not there.
    const othersByWorst = others.map(worst).sort((a, b) => b - a);
    const cutWorst = othersByWorst[paidPlaces - 1] ?? -Infinity;
    const othersByBest = others.map(best).sort((a, b) => b - a);
    if (remaining === 0) r.status = r.rank <= paidPlaces ? 'paid' : 'out';
    else if (worst(r) > (othersByBest[0] ?? -Infinity)) r.status = 'clinched_first';
    else if (worst(r) > (othersByBest[paidPlaces - 1] ?? -Infinity)) r.status = 'clinched_money';
    else if (best(r) >= cutWorst) r.status = 'alive';
    else r.status = 'eliminated';
  }
  return rows;
}

function nextWeekNumber(weeks, regStart, poEnd) {
  const have = new Set(weeks.map(w => w.week));
  for (let w = regStart; w <= poEnd; w++) if (!have.has(w)) return w;
  return null;
}
