// Templated weekly recap. Deterministic: same inputs always produce the same
// prose, so the site and the email never disagree. Phrasing is varied by week
// number rather than randomness so rebuilds are stable.

import path from 'node:path';
import { readWritten } from './storylines.mjs';

const DATA_DIR = path.resolve(import.meta.dirname, '../../data');
const r2 = n => Math.round(n * 100) / 100;
const money = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const pick = (arr, seed) => arr[seed % arr.length];

/**
 * The written recap for this week, if league.json says to use written recaps
 * and one was saved and passed its checks. Otherwise null, and the template
 * below is used - the template is always the fallback.
 */
export function writtenFor(state, week) {
  if (state.league.recapStyle !== 'written') return null;
  const rec = readWritten(DATA_DIR, state.season, week.week);
  return rec && rec.checks === 'passed' && Array.isArray(rec.paragraphs) ? rec : null;
}

export function buildRecap({ state, week, analysis, ledger }) {
  const written = writtenFor(state, week);
  if (written) return written.paragraphs;
  const { standings, league, payouts } = state;
  const seed = week.week;
  const rows = week.rows;
  const top = rows[0], second = rows[1], last = rows[rows.length - 1];
  const nameOf = u => (state.league.members.find(m => m.username === u)?.name) || u;
  const P = [];

  // --- the win
  const margin = r2(top.points - second.points);
  const cash = week.isRegular ? week.cashPerWinner : 0;
  if (week.winners.length > 1) {
    P.push(week.isRegular
      ? `<b>${week.winners.join(' and ')}</b> both posted <b>${top.points}</b> and split the weekly prize ${week.winners.length} ways at <span class="cash">${money(cash)}</span> apiece. Of all the ways to win money, tying is the least satisfying.`
      : `<b>${week.winners.join(' and ')}</b> both posted <b>${top.points}</b> for the league's high score. In a playoff week that is worth roto, not cash.`);
  } else {
    const verbs = ['took the week', 'ran away with it', 'won the week outright', 'posted the high score'];
    P.push(
      `<b>${top.username}</b> ${pick(verbs, seed)} with <b>${top.points}</b>` +
      (week.isRegular ? `, good for <span class="cash">${money(cash)}</span>.` : '.') +
      (margin > 20
        ? ` That is a <b>${margin}</b>-point margin over ${second.username} — not close, not lucky.`
        : margin < 3
          ? ` ${second.username} missed it by <b>${margin}</b>.` + (week.isRegular ? ` Somewhere in that lineup is a decision worth ${money(cash)}.` : '')
          : ` ${second.username} finished ${margin} back.`)
    );
  }

  // --- what actually won it
  const lev = analysis.leverage[0];
  const uni = analysis.uniques[0];
  if (uni && uni.fpts > 25) {
    P.push(`The week's sharpest call: <b>${uni.player}</b> for <b>${uni.fpts}</b>, started by exactly one manager in the league — ${uni.username}. Everyone else watched.`);
  } else if (lev && lev.drafted <= 0.25 && lev.fpts > 20) {
    P.push(`Best leverage play of the week was <b>${lev.player}</b>: <b>${lev.fpts}</b> points at just ${pctS(lev.drafted)} rostered.`);
  }

  // --- the bust
  const bust = analysis.busts.find(b => b.drafted >= 0.3);
  if (bust) {
    P.push(`<b>${bust.player}</b> was the trap. ${pctS(bust.drafted)} of the league started him and he returned <b>${bust.fpts}</b>. ${bust.ownedBy} of you have only yourselves to blame.`);
  }

  // --- left on the table
  const best = analysis.best;
  if (best.total > top.points) {
    P.push(`The best lineup buildable from the players this league actually started was worth <b>${best.total}</b>. The winning score was ${top.points}. Collectively you left <b>${r2(best.total - top.points)}</b> points in the bin.`);
  }

  // --- the floor
  const floorLines = [
    `Bottom of the week: <b>${last.username}</b> at <b>${last.points}</b>.`,
    `Somebody has to finish last. This week it was <b>${last.username}</b> with <b>${last.points}</b>.`,
    `<b>${last.username}</b> brought up the rear at <b>${last.points}</b>.`,
  ];
  P.push(`${pick(floorLines, seed)} League average was ${week.leagueAvg}, and ${rows.filter(r => r.points > week.leagueAvg).length} of ${rows.length} cleared it.`);

  // --- missed lineups
  const missed = rows.filter(r => !r.entered && r.status !== 'wrong_contest');
  if (missed.length) {
    const bits = missed.map(r => {
      if (r.status === 'late_free') return `${r.username} (offense #${r.offenseNo}, free pass used)`;
      if (r.status === 'late_paid') return `${r.username} (offense #${r.offenseNo}, paid the ${money(league.penalty.subsequentFine)})`;
      return `${r.username} (offense #${r.offenseNo}, took the ${r.lowLabel || 'league low'} of ${r.points})`;
    });
    P.push(`No lineup submitted: <b>${bits.join(', ')}</b>. Every degenerate finds a way to get their bets in on time.`);
  }

  // --- the race. What "the race" means depends on where the season is.
  // Only the latest week gets it (plus the week that closed the regular season,
  // whose story is fixed): it describes the standings NOW, so on an older
  // week's page it would narrate a race that has since moved on.
  const regEnd = league.schedule.regularSeasonWeeks[1];
  if (week.week === state.lastWeek || (week.week === regEnd && state.regComplete)) {
    P.push(...raceParagraphs({ state, week }));
  }

  return P;
}

function raceParagraphs({ state, week }) {
  const { standings, league, payouts, brackets } = state;
  const out = [];
  const regEnd = league.schedule.regularSeasonWeeks[1];
  const cutN = league.schedule.playoffTeams;

  // The week that closes the regular season: the cut is final, say so.
  if (week.isRegular && week.week === regEnd && state.regComplete) {
    const champ = standings[0], last = standings[cutN - 1], miss = standings[cutN];
    const rs = payouts.regularSeason.places;
    out.push(
      `That is the regular season. <b>${champ.username}</b> wins it on <b>${champ.roto}</b> roto points ` +
      `and banks <span class="cash">${money(rs[0].amount)}</span>; ` +
      rs.slice(1).map(p => `${standings[p.place - 1].username} takes ${money(p.amount)}`).join(', ') + `.`
    );
    if (last && miss) {
      out.push(
        `<b>${last.username}</b> grabs the last Championship spot at <b>${last.roto}</b>. ` +
        `<b>${miss.username}</b> ` + (last.roto === miss.roto
          ? `finished level on roto and loses it on points-for` : `misses by <b>${last.roto - miss.roto}</b>`) +
        ` and leads the ${league.schedule.toiletBowlTeams}-team Toilet Bowl in instead.`
      );
    }
    out.push(`Everything resets to zero for Weeks ${league.schedule.playoffWeeks.join('&ndash;')}.`);
    return out;
  }

  // A playoff week: the brackets are the story.
  if (week.isPlayoff && brackets) {
    const left = state.playoffWeeksTotal - state.playoffWeeksPlayed;
    const line = (rows, label, places) => {
      const lead = rows[0], second = rows[1];
      const alive = rows.filter(r => r.status === 'alive' || r.status.startsWith('clinched')).length;
      if (left === 0) {
        return `<b>${lead.username}</b> wins the ${label}` +
          ` and <span class="cash">${money(places[0].amount)}</span>.`;
      }
      return `${label}: <b>${lead.username}</b> leads on <b>${lead.roto}</b>` +
        (second ? `, ${second.username} ${lead.roto === second.roto ? 'level and behind on points-for' : `${lead.roto - second.roto} back`}` : '') +
        `. ${alive} of ${rows.length} can still finish in the money with ${left} week${left === 1 ? '' : 's'} left.`;
    };
    const bw = week.bracketWinners || {};
    if (bw.playoffs?.length) {
      out.push(`Inside the Championship bracket the week went to <b>${bw.playoffs.join(' and ')}</b>; in the Toilet Bowl, <b>${(bw.toilet || []).join(' and ')}</b>.`);
    }
    out.push(line(brackets.playoffs, 'Championship', payouts.playoffs.places));
    out.push(line(brackets.toilet, 'Toilet Bowl', payouts.toiletBowl.places));
    return out;
  }

  // Regular season: the cut.
  const leader = standings[0];
  const bubble = standings[cutN - 1];
  const firstOut = standings[cutN];
  if (week.isRegular && state.weeks.length > 1 && bubble && firstOut) {
    out.push(
      `<b>${leader.username}</b> leads the season at <b>${leader.roto}</b> roto points. ` +
      `The playoff cut sits at <b>${bubble.roto}</b> — ` +
      `${bubble.username} holds the last spot, ${firstOut.username} is ` +
      (bubble.roto === firstOut.roto ? `level on roto and losing the points-for tiebreak` : `<b>${bubble.roto - firstOut.roto}</b> back`) + `.`
    );
  }
  return out;
}

/** One-line summary for email subject lines and cards. */
export function recapHeadline(week) {
  const w = week.winners;
  return w.length > 1
    ? `Week ${week.week}: ${w.join(' & ')} tie at ${week.leagueHigh}`
    : `Week ${week.week}: ${w[0]} wins with ${week.leagueHigh}`;
}

const pctS = d => (d * 100).toFixed(1) + '%';
