#!/usr/bin/env node
// Builds the whole static site from data/ into site/.
//   node scripts/build.mjs
// Fails loudly on bad config or bad data rather than publishing something wrong.

import fs from 'node:fs';
import path from 'node:path';
import { computeSeason } from './lib/engine.mjs';
import { validatePayouts, buildLedger } from './lib/money.mjs';
import { analyzeWeek, analyzeSeason } from './lib/dfs.mjs';
import { buildRecap, recapHeadline, writtenFor } from './lib/recap.mjs';
import { rotoRace, barList } from './lib/chart.mjs';
import { contestPlan } from './lib/contests.mjs';
import { lockForWeek } from './lib/clock.mjs';
import {
  layout, hero, stat, stats, strip, panel, sheet, esc, money, moneyCell, num,
  movementCell, whoami, empty, perfMark,
  avatar, teamCell, rankChip, wkChip, cutRow, liveChip, heroAside,
  commishStrip, stripTags, resolveAvatarHues,
} from './lib/html.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(ROOT, 'site');
const J = p => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));

const league = J('league.json');
const payouts = J('payouts.json');
const overrides = J('overrides.json');
const contests = fs.existsSync(path.join(DATA, 'contests.json')) ? J('contests.json') : {};

validatePayouts(payouts, league);
const state = computeSeason({ league, overrides, payouts, dataDir: DATA });
// One distinct avatar hue per member, probed so no two teams ever collide.
resolveAvatarHues(league.members.map(m => m.username));
const ledger = buildLedger(state);
const perWeek = state.weeks.map(w => analyzeWeek(w));
const seasonDfs = state.weeks.length ? analyzeSeason(state.weeks) : null;
const lastWeek = state.weeks[state.weeks.length - 1] || null;
const lastAnalysis = perWeek[perWeek.length - 1] || null;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'src/assets'))) {
  fs.copyFileSync(path.join(ROOT, 'src/assets', f), path.join(OUT, 'assets', f));
}

const nameOf = u => league.members.find(m => m.username === u)?.name || '';
const wkFile = w => `week-${String(w).padStart(2, '0')}.html`;
const write = (f, html) => fs.writeFileSync(path.join(OUT, f), html);
const cutN = league.schedule.playoffTeams;
// Which contest(s) next week uses: one for everyone, or one per playoff bracket.
const PLAN = state.nextWeek ? contestPlan({ league, contests, state, week: state.nextWeek }) : null;
const enterHref = s => esc(s.url);

/* ------------------------------------------------------------------ banners */

/** Short phrases, not full sentences - this renders as one quiet line. */
function setupItems() {
  const missingNames = league.members.filter(m => !m.name).map(m => m.username);
  // data/emails.json is gitignored, so CI cannot see it - count the LEAGUE_EMAILS
  // secret there instead, or the public page reports a problem that is not real.
  // Only the count is ever used; no address reaches the built site.
  const countAddrs = list => list.filter(v => typeof v === 'string' && v.includes('@')).length;
  const emailsFile = path.join(DATA, 'emails.json');
  let emailCount = 0;
  if (process.env.LEAGUE_EMAILS) {
    emailCount = countAddrs(process.env.LEAGUE_EMAILS.split(/[,;\n]/).map(x => x.trim()));
  } else if (fs.existsSync(emailsFile)) {
    try {
      const j = JSON.parse(fs.readFileSync(emailsFile, 'utf8'));
      emailCount = countAddrs(Array.isArray(j) ? j : Object.values(j).flat());
    } catch { emailCount = 0; }
  }
  const items = [];
  if (missingNames.length) {
    items.push(missingNames.length === 1 ? 'one missing name' : `${missingNames.length} missing names`);
  }
  if (emailCount < league.members.length) items.push('emails not loaded');
  if (!league.members.some(m => m.paid)) items.push('no buy-ins marked paid');
  return items;
}

/** Loud, top-of-page. A missing lineup ruling IS league news. */
function warnings() {
  if (!state.warnings.length) return '';
  return `<div class="callout warn"><h3>Needs a ruling</h3><ul>${
    state.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>`;
}

/* ------------------------------------------------------------ phase copy */
const [REG_START, REG_END] = league.schedule.regularSeasonWeeks;
const [PO_START, PO_END] = league.schedule.playoffWeeks;

function heroEyebrow() {
  switch (state.phase) {
    case 'seeded': return `Regular season final &middot; playoffs start Week ${PO_START}`;
    case 'playoffs': return `Playoffs &middot; ${state.playoffWeeksPlayed} of ${state.playoffWeeksTotal} played`;
    case 'complete': return `${league.seasonLabel} &middot; final`;
    default: return `${state.weeks.filter(w => w.isRegular).length} of ${REG_END} played`;
  }
}
function heroSub(leader) {
  if (!state.weeks.length) return 'No weeks ingested yet.';
  const B = state.brackets;
  const left = state.playoffWeeksTotal - state.playoffWeeksPlayed;
  switch (state.phase) {
    case 'seeded':
      return `<b>${esc(leader.username)}</b> wins the regular season on ${leader.roto}.
        <b>${cutN}</b> teams reset to zero for the Championship, <b>${league.schedule.toiletBowlTeams}</b> for the Toilet Bowl.
        Weeks ${PO_START}&ndash;${PO_END}, roto ranked inside each bracket.`;
    case 'playoffs':
      return `<b>${esc(B.playoffs[0].username)}</b> leads the Championship on ${B.playoffs[0].roto},
        <b>${esc(B.toilet[0].username)}</b> leads the Toilet Bowl on ${B.toilet[0].roto}.
        ${left} week${left === 1 ? '' : 's'} left.`;
    case 'complete':
      return `<b>${esc(B.playoffs[0].username)}</b> is the champion. <b>${esc(B.toilet[0].username)}</b> wins the Toilet Bowl
        and their buy-in back. <b>${esc(leader.username)}</b> won the regular season.`;
    default:
      return `Cumulative rotisserie points, Weeks ${REG_START}&ndash;${REG_END}.
         <b>${esc(leader.username)}</b> leads on ${leader.roto} &mdash;
         <b>${cutN} of ${league.members.length}</b> advance to the Championship bracket.`;
  }
}

const STATUS_PILL = {
  clinched_first: '<span class="pill pill-win">Clinched 1st</span>',
  clinched_money: '<span class="pill pill-win">In the money</span>',
  alive: '<span class="pill pill-po">Alive</span>',
  eliminated: '<span class="pill pill-tb">Out of the money</span>',
  out: '<span class="pill pill-tb">&mdash;</span>',
};

/** "Find your name, enter that contest" - the most important thing on the page in a split week. */
function contestPanel() {
  const accent = { playoffs: 'var(--green)', toilet: 'var(--orange)' };
  const side = s => `<div class="ct-side" data-contest-side="${s.key}" style="--ct:${accent[s.key]}">
      <div class="ct-k">${s.label} &middot; ${s.teams.length} teams</div>
      <div class="ct-names">${s.teams.map(u => s.haveLink
        ? `<a data-team="${esc(u)}" href="${enterHref(s)}" target="_blank" rel="noopener">${esc(u)}</a>`
        : `<b data-team="${esc(u)}">${esc(u)}</b>`).join(' ')}</div>
      <div class="ct-lbl">${s.haveLink ? 'The contest DraftKings opens must be called' : 'Your contest is called'}</div>
      <div class="ct-name">${esc(s.name || `the ${s.label} contest`)}</div>
      <a class="btn btn-primary" href="${enterHref(s)}" target="_blank" rel="noopener">${s.haveLink ? `Enter the ${s.label} contest` : 'Open the league lobby'}</a>
    </div>`;
  const lock = lockLine();
  const linked = PLAN.playoffs.haveLink && PLAN.toilet.haveLink;
  return `<div id="your-contest">${panel({
    title: `Week ${state.nextWeek}: ${linked ? 'tap your name to enter your contest' : 'find your name, enter only that contest'}`,
    note: lock,
    head: whoami(league.members),
    body: `${PLAN.avoid.length ? `<div class="ct-stop"><b>Do not enter ${PLAN.avoid.map(a => `&ldquo;${esc(a)}&rdquo;`).join(' or ')}</b>
        <p>DraftKings creates it every week and may invite you to it. We can&rsquo;t delete it. It does not count, and a lineup there is scored as a missed lineup. ${esc(PLAN.avoidNote)}</p>
        <p><strong>Already in it?</strong> Enter your bracket&rsquo;s contest too, before lock. The same lineup is fine.</p></div>` : ''}
      <div class="grid-2" style="gap:26px">${side(PLAN.playoffs)}${side(PLAN.toilet)}</div>`,
  })}</div>`;
}
function lockLine() {
  const L = lockForWeek(league.schedule, state.nextWeek);
  return L?.label ? `locks ${esc(L.label)}` : '';
}

/** Both brackets, side by side. Before Week 15 they are the seedings at 0-0. */
function bracketPanels() {
  const B = state.brackets;
  const played = state.weeks.filter(w => w.isPlayoff);
  const seeded = !played.length;
  const one = (rows, bucket, title, key) => {
    const placeAmt = rank => bucket.places.find(p => p.place === rank)?.amount;
    const final = state.phase === 'complete';
    const head = `<th>#</th><th>Team</th><th class="num hide-sm">Seed</th>${
      played.map(w => `<th class="num hide-sm"><a href="${wkFile(w.week)}" style="color:inherit">W${w.week}</a></th>`).join('')
    }<th class="num">Roto</th><th class="num">Points</th><th>${seeded ? 'Pays' : final ? 'Won' : 'Status'}</th>`;
    const body = rows.map((r, i) => {
      const amt = placeAmt(r.rank);
      const status = seeded ? (i < bucket.places.length ? `<span style="color:var(--sheet-dim)">top ${bucket.places.length} paid</span>` : '')
        : final ? (amt ? `<span class="money-pos">${money(amt)}</span>` : '<span class="money-zero">&mdash;</span>')
        : `${STATUS_PILL[r.status] || ''}${amt ? ` <span style="color:var(--sheet-dim);font-weight:700">${money(amt)} now</span>` : ''}`;
      return `<tr data-team="${esc(r.username)}"${!seeded && r.rank === 1 ? ' class="leader"' : ''}>
        <td class="rk">${seeded ? r.seed : rankChip(r.rank)}</td>
        <td>${teamCell(r.username, r.name)}</td>
        <td class="num hide-sm soft">${r.seed}</td>
        ${played.map(w => {
          const c = r.byWeek[w.week];
          const top = c && c.roto === rows.length;
          return `<td class="num hide-sm" title="${c ? num(c.points) + ' pts' : ''}"${top ? ' style="font-weight:800;color:#e0491b"' : ''}>${c ? c.roto : '&mdash;'}</td>`;
        }).join('')}
        <td class="num fpts">${r.roto}</td>
        <td class="num">${num(r.pointsFor)}</td>
        <td>${status}</td>
      </tr>`;
    }).join('');
    const note = seeded
      ? `${rows.length} teams &middot; everyone starts at zero in Week ${PO_START} &middot; ${rows.length} roto for the week's best down to 1`
      : `${rows.length} down to 1 each week &middot; ${bucket.places.map(p => money(p.amount)).join(' / ')}`;
    return panel({
      title, note, flush: true, head: key === 'playoffs' ? whoami(league.members) : '',
      body: sheet(`<table class="dt"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`, true),
    });
  };
  return [
    one(B.playoffs, payouts.playoffs, state.phase === 'complete' ? 'Championship &mdash; Final' : 'Championship Bracket', 'playoffs'),
    one(B.toilet, payouts.toiletBowl, state.phase === 'complete' ? 'Toilet Bowl &mdash; Final' : 'Toilet Bowl', 'toilet'),
  ].join('\n');
}

/* ------------------------------------------------------- page: standings */
function pageIndex() {
  const s = state.standings;
  const leader = s[0];
  const bubble = s[cutN - 1], firstOut = s[cutN];
  const band = hero({
    title: 'Standings',
    chip: state.weeks.length ? liveChip(`Week ${state.lastWeek} Final`) : '',
    eyebrow: heroEyebrow(),
    sub: heroSub(leader),
    aside: heroAside({
      k: 'Next contest',
      v: state.nextWeek ? `Week ${state.nextWeek}` : 'Season complete',
      sub: !state.nextWeek ? '' : state.regComplete ? 'playoffs &middot; brackets only' : `${money(payouts.weekly.amount)} up`,
      rows: [
        ['Prize pool', money(payouts.poolTotal)],
        ['Buy-in', `${money(league.buyIn)} &times; ${league.members.length}`],
      ],
    }),
    buttons: [
      !state.nextWeek
        ? `<a class="btn btn-primary" href="money.html">Final Payouts</a>`
        : PLAN?.split
          ? `<a class="btn btn-primary" href="#your-contest">Which Week ${state.nextWeek} contest is mine?</a>`
          : `<a class="btn btn-primary" href="${esc(PLAN?.url || league.links.leagueHome)}" target="_blank" rel="noopener">Enter Week ${state.nextWeek} Contest</a>`,
      state.lastWeek
        ? `<a class="btn btn-ghost" href="${wkFile(state.lastWeek)}">Full Week ${state.lastWeek} Results</a>`
        : `<a class="btn btn-ghost" href="money.html">See the Money</a>`,
    ],
  });
  // Split playoff week: which contest to enter comes before everything else.
  const body = [PLAN?.split ? contestPanel() : '', warnings()];

  if (!state.weeks.length) {
    body.push(panel({ title: 'Waiting on Week 1', body: empty('No contest data yet', 'Drop a DraftKings CSV export into data/weeks/ and rebuild.') }));
    return layout({ title: 'Standings', page: 'index.html', league, state, band, body: body.join('\n') });
  }

  // The strip's five facts now live in the hero sub-headline and the aside, and
  // the Bubble stat duplicates the Bubble Watch panel below. Four cells fill the
  // slab exactly at auto-fit minmax(190px, 1fr).
  body.push(stats([
    stat({ k: `Week ${lastWeek.week} high`, v: num(lastWeek.leagueHigh), tone: 'orange',
           m: lastWeek.isRegular
             ? `${lastWeek.winners.map(esc).join(', ')} &middot; won ${money(lastWeek.cashPerWinner)}`
             : `${lastWeek.winners.map(esc).join(', ')} &middot; brackets play for the money now` }),
    stat({ k: 'League average', v: num(lastWeek.leagueAvg),
           m: `${lastWeek.rows.filter(r => r.points >= lastWeek.leagueAvg).length} of ${lastWeek.rows.length} cleared it` }),
    stat({ k: `Week ${lastWeek.week} low`, v: num(lastWeek.rows.at(-1).points), m: esc(lastWeek.rows.at(-1).username) }),
    stat({ k: 'Best possible', v: num(lastAnalysis.best.total), tone: 'orange',
           m: `${num(lastAnalysis.best.total - lastWeek.leagueHigh)} left in the bin` }),
  ]));

  // Once the regular season is final the brackets ARE the league, so they lead.
  if (state.brackets) body.push(bracketPanels());

  // recap
  const recap = buildRecap({ state, week: lastWeek, analysis: lastAnalysis, ledger });
  // First paragraph is the week's headline, so it reads as a lede. The
  // "Full Week N Results" button moved into the hero.
  const margin = lastWeek.rows.length > 1
    ? (lastWeek.rows[0].points - lastWeek.rows[1].points).toFixed(1) : null;
  const written = writtenFor(state, lastWeek);
  body.push(panel({
    title: written ? esc(written.headline) : `Week ${lastWeek.week} Recap`,
    tag: lastWeek.winners.length > 1
      ? `${lastWeek.winners.length}-way tie`
      : `${esc(lastWeek.winners[0])} by ${margin}`,
    note: 'auto-written from the contest export',
    body: `<div class="recap">
        <p class="lede">${recap[0]}</p>
        ${recap.length > 1 ? `<div class="recap-cols">${recap.slice(1).map(p => `<p>${p}</p>`).join('')}</div>` : ''}
      </div>`,
  }));

  // race chart
  const race = rotoRace({ state, weeks: state.weeks });
  if (race) body.push(panel({ title: 'The Race', note: 'cumulative roto points', body: race }));

  // standings table. The cut is a labelled divider row, so the Bracket column
  // is gone; Miss stays because it drives the fine ledger.
  const STANDINGS_COLS = 10;
  const row = t => `<tr data-team="${esc(t.username)}"${t.rank === 1 ? ' class="leader"' : ''}>
      <td class="rk">${rankChip(t.rank)}</td>
      <td>${teamCell(t.username, t.name)}</td>
      <td class="num fpts">${t.roto}</td>
      <td class="num" style="font-weight:600">${num(t.pointsFor)}</td>
      <td class="num soft hide-sm">${num(t.avg)}</td>
      <td class="num soft hide-sm">${num(t.best)}</td>
      <td class="num soft hide-sm">${num(t.worst)}</td>
      <td class="num" style="text-align:center">${wkChip(t.weeklyWins)}</td>
      <td class="num hide-sm" style="text-align:center">${t.misses ? `<span class="pill pill-miss">${t.misses}</span>` : '<span style="color:#b6bdc4">&mdash;</span>'}</td>
      <td class="num hide-sm">${movementCell(t.movement)}</td>
    </tr>`;

  const rowsHtml = (s.length > cutN ? [
    ...s.slice(0, cutN).map(row),
    cutRow(STANDINGS_COLS, state.regComplete ? {
      label: 'Final cut',
      note: `Top ${cutN} advanced to the Championship bracket &middot; the other ${s.length - cutN} play the Toilet Bowl`,
      right: `cleared at ${s[cutN - 1].roto}`,
    } : {
      label: 'Playoff cut',
      note: `Top ${cutN} advance to the Championship bracket &middot; everyone below resets into the Toilet Bowl`,
      right: `${s[cutN - 1].roto} pts to clear`,
    }),
    ...s.slice(cutN).map(row),
  ] : s.map(row)).join('\n');

  body.push(panel({
    title: state.regComplete ? 'Regular Season &mdash; Final' : 'Regular Season',
    note: state.regComplete
      ? `Weeks ${league.schedule.regularSeasonWeeks.join('&ndash;')} &middot; top ${payouts.regularSeason.places.length} paid &middot; tiebreaker is points-for`
      : 'tiebreaker is total points-for &middot; bracket projected',
    head: whoami(league.members),
    flush: true,
    body: sheet(`<table class="dt"><thead><tr>
      <th>#</th><th>Team</th>
      <th class="num">Roto</th><th class="num">Points For</th>
      <th class="num hide-sm">Avg</th><th class="num hide-sm">Best</th><th class="num hide-sm">Worst</th>
      <th class="num" style="text-align:center">Wk W</th>
      <th class="num hide-sm" style="text-align:center">Miss</th>
      <th class="num hide-sm">Trend</th>
    </tr></thead><tbody>${rowsHtml}</tbody></table>`, true),
  }));

  // bubble watch - only while there is still a bubble
  if (firstOut && !state.regComplete) {
    const near = s.slice(Math.max(0, cutN - 3), cutN + 3);
    body.push(panel({
      title: 'Bubble Watch',
      note: `the ${near.length === 6 ? 'six' : near.length} teams either side of the cut`,
      body: barList(near.map(t => ({
        label: t.username, sub: `${t.rank === cutN ? 'last team in' : t.rank === cutN + 1 ? 'first team out' : `${t.rank}${t.rank <= cutN ? ' in' : ' out'}`}`,
        value: t.roto, color: t.rank <= cutN ? 'var(--green)' : 'var(--red)',
      })), { fmt: v => `${v} pts` }),
    }));
  }

  // Housekeeping lives at the foot of the page, per the reference: a league
  // member should hit the standings, not the commissioner's to-do list.
  const setup = setupItems();
  if (setup.length) body.push(commishStrip(setup));

  return layout({ title: 'Standings', page: 'index.html', league, state, band, body: body.join('\n') });
}

/* ----------------------------------------------------------- page: weeks */
function pageWeeks() {
  const regWeeks = state.weeks.filter(w => w.isRegular);
  const allWeeks = [];
  for (let w = league.schedule.regularSeasonWeeks[0]; w <= league.schedule.playoffWeeks[1]; w++) allWeeks.push(w);
  const have = new Set(state.weeks.map(w => w.week));

  const band = hero({
    title: 'Weeks',
    eyebrow: `${state.weeks.length} of ${allWeeks.length} contests ingested`,
    sub: 'Every week, every score. Tap a week for lineups, leverage plays and the best possible build.',
  });
  const body = [
    `<div class="wk-nav" style="margin-bottom:18px">${allWeeks.map(w =>
      have.has(w) ? `<a href="${wkFile(w)}">W${w}</a>` : `<a class="future" href="#">W${w}</a>`).join('')}</div>`,
  ];

  if (!state.weeks.length) {
    body.push(panel({ body: empty('No weeks yet') }));
    return layout({ title: 'Weeks', page: 'weeks.html', league, state, band, body: body.join('\n') });
  }

  // two matrices: roto points and raw points
  const matrix = (metric, label) => {
    const rows = state.standings.map(t => {
      const cells = state.weeks.map(w => {
        const c = t.byWeek[w.week];
        if (!w.isRegular) {
          const r = w.rows.find(r => r.username === t.username);
          return cell(metric === 'roto' ? r?.bracketRoto : r?.points, metric, w, t.username);
        }
        return cell(metric === 'roto' ? c?.roto : c?.points, metric, w, t.username);
      });
      const total = metric === 'roto' ? t.roto : num(t.pointsFor);
      return `<tr data-team="${esc(t.username)}"${t.rank === 1 ? ' class="leader"' : ''}>
        <td>${teamCell(t.username, t.name)}</td>${cells.join('')}<td class="num fpts">${total}</td></tr>`;
    }).join('');
    return sheet(`<table class="dt"><thead><tr><th>Team</th>${
      state.weeks.map(w => `<th class="num"><a href="${wkFile(w.week)}" style="color:inherit">W${w.week}</a></th>`).join('')
    }<th class="num">${label}</th></tr></thead><tbody>${rows}</tbody></table>`, true);
  };
  const cell = (v, metric, w, username) => {
    if (v === null || v === undefined) return '<td class="num" style="color:var(--sheet-dim)">&mdash;</td>';
    const isWin = w.winners.includes(username);
    const row = w.rows.find(r => r.username === username);
    const topRoto = w.isPlayoff
      ? (row?.bracket === 'playoffs' ? league.schedule.playoffTeams : league.schedule.toiletBowlTeams)
      : w.rows.length;
    const style = metric === 'roto'
      ? (v >= topRoto ? 'font-weight:800;color:#e0491b' : w.isPlayoff ? 'font-style:italic' : '')
      : (isWin ? 'font-weight:800;color:#e0491b' : '');
    return `<td class="num" style="${style}">${metric === 'roto' ? v : num(v)}</td>`;
  };

  body.push(panel({
    title: 'Rotisserie Points by Week', flush: true,
    note: `high score each week = ${league.members.length} pts${state.playoffWeeksPlayed ? ' &middot; italic = playoff weeks, ranked inside each bracket and not in the total' : ''} &middot; scroll sideways`,
    head: whoami(league.members),
    body: matrix('roto', 'Total'),
  }));
  body.push(panel({
    title: 'Raw Fantasy Points by Week', flush: true,
    note: 'orange = that week\'s high score',
    body: matrix('points', 'Points For'),
  }));

  // week-by-week winners
  body.push(panel({
    title: 'Weekly Prize Winners', flush: true,
    note: `${money(payouts.weekly.amount)} per week, Weeks ${payouts.weekly.weeks.join('&ndash;')}`,
    body: sheet(`<table class="dt"><thead><tr><th>Week</th><th>Winner</th><th class="num">Score</th><th class="num">Margin</th><th class="num">Payout</th><th class="num hide-sm">Low</th><th class="num hide-sm">Avg</th></tr></thead>
    <tbody>${regWeeks.map(w => {
      const margin = w.rows.length > 1 ? Math.round((w.rows[0].points - w.rows[1].points) * 100) / 100 : 0;
      return `<tr><td class="rk"><a href="${wkFile(w.week)}" style="color:inherit;font-weight:800">W${w.week}</a></td>
      <td>${w.winners.length === 1
        ? teamCell(w.winners[0], nameOf(w.winners[0]))
        : `<span class="teamcell">${w.winners.map(u => avatar(u)).join('')}<span><b>${w.winners.map(esc).join(' + ')}</b></span></span>`}</td>
      <td class="num fpts">${num(w.leagueHigh)}</td>
      <td class="num">${w.winners.length > 1 ? 'tie' : num(margin)}</td>
      <td class="num"><span class="money-pos">${money(w.cashPerWinner)}${w.winners.length > 1 ? ' ea' : ''}</span></td>
      <td class="num hide-sm">${num(w.leagueLow)}</td><td class="num hide-sm">${num(w.leagueAvg)}</td></tr>`;
    }).join('')}</tbody></table>`),
  }));

  return layout({ title: 'Weeks', page: 'weeks.html', league, state, band, body: body.join('\n') });
}

/* ------------------------------------------------------ page: week detail */
function pageWeek(w, analysis) {
  const rows = w.rows;
  const allWeeks = state.weeks.map(x => x.week);
  const band = hero({
    title: `Week ${w.week}`,
    chip: liveChip('Final'),
    eyebrow: w.isRegular ? (w.week === REG_END ? 'Regular season &middot; final week' : 'Regular season')
      : `Playoffs &middot; week ${w.week - PO_START + 1} of ${state.playoffWeeksTotal}`,
    sub: `High <b>${num(w.leagueHigh)}</b> &middot; average ${num(w.leagueAvg)} &middot; low ${num(w.leagueLow)}.
          ${w.isRegular
            ? `${w.winners.map(esc).join(' and ')} ${w.winners.length > 1 ? 'split' : 'took'} ${money(w.cashPerWinner)}.`
            : `Championship week to <b>${(w.bracketWinners?.playoffs || []).map(esc).join(' and ')}</b>, Toilet Bowl to <b>${(w.bracketWinners?.toilet || []).map(esc).join(' and ')}</b>.`}`,
    aside: heroAside({
      k: 'Best possible',
      v: num(analysis.best.total),
      sub: `${num(analysis.best.total - w.leagueHigh)} unclaimed`,
      rows: [
        ['Entries', `${rows.filter(r => r.entered).length} of ${rows.length}`],
        ['Winner', w.winners.map(esc).join(' + ')],
      ],
    }),
  });
  const body = [
    `<div class="wk-nav" style="margin-bottom:18px">${allWeeks.map(x =>
      `<a href="${wkFile(x)}"${x === w.week ? ' aria-current="page"' : ''}>W${x}</a>`).join('')}</div>`,
    // Winner / Entries / Best Possible already sit in the hero aside above, so
    // this band carries what the aside does not, rather than repeating it.
    strip([
      ['High Score', num(w.leagueHigh)],
      ['Average', num(w.leagueAvg)],
      ['Low', num(w.leagueLow)],
      ['Payout', w.isRegular ? money(w.cashPerWinner) + (w.winners.length > 1 ? ' each' : '') : 'brackets only'],
      ['Roto Awarded', w.isPlayoff
        ? `${league.schedule.playoffTeams} / ${league.schedule.toiletBowlTeams} down to 1`
        : `${rows.length} down to 1`],
    ]),
  ];

  const recap = buildRecap({ state, week: w, analysis, ledger });
  body.push(panel({ title: `Week ${w.week} Recap`, body: `<div class="recap">${recap.map(p => `<p>${p}</p>`).join('')}</div>` }));

  // results
  body.push(panel({
    title: 'Results', flush: true, head: whoami(league.members),
    note: w.isPlayoff
      ? `roto is ranked inside each bracket: ${league.schedule.playoffTeams} tops the Championship, ${league.schedule.toiletBowlTeams} the Toilet Bowl`
      : `roto points: high score gets ${rows.length}`,
    body: sheet(`<table class="dt"><thead><tr><th>#</th><th>Team</th><th class="num">Points</th><th class="num">Roto</th>${w.isPlayoff ? '<th>Bracket</th>' : ''}<th class="num hide-sm">vs Avg</th><th>Status</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr data-team="${esc(r.username)}"${i === 0 ? ' class="leader"' : ''}>
      <td class="rk">${rankChip(i + 1)}</td>
      <td>${teamCell(r.username, r.name)}</td>
      <td class="num fpts">${num(r.points)}</td>
      <td class="num">${w.isPlayoff ? (r.bracketRoto ?? '&mdash;') : r.roto}</td>
      ${w.isPlayoff ? `<td>${r.bracket === 'playoffs' ? '<span class="pill pill-po">Championship</span>' : '<span class="pill pill-tb">Toilet Bowl</span>'}</td>` : ''}
      <td class="num hide-sm">${r.points >= w.leagueAvg ? `<span class="money-pos">+${num(r.points - w.leagueAvg)}</span>` : `<span class="money-neg">${num(r.points - w.leagueAvg)}</span>`}</td>
      <td>${statusPill(r, w)}</td>
    </tr>`).join('')}</tbody></table>`, true),
  }));

  // best possible lineup
  body.push(panel({
    title: 'Best Possible Lineup',
    note: 'the optimal build from every player this league started',
    body: `<div class="lu">
      <div class="lu-head"><b>League Optimal</b><span class="fp">${num(analysis.best.total)}</span></div>
      <table class="dt"><thead><tr><th>Pos</th><th>Player</th><th class="num">Owned</th><th class="num">FPTS</th></tr></thead>
      <tbody>${analysis.best.lineup.map(p => `<tr><td class="rk">${p.slot}</td>
        <td class="who">${esc(p.player)}</td>
        <td class="num">${(p.drafted * 100).toFixed(1)}%</td>
        <td class="num fpts">${num(p.fpts)} ${perfMark(p.fpts, 25)}</td></tr>`).join('')}</tbody></table>
      <div class="lu-foot">Total <span class="fp">${num(analysis.best.total)}</span></div>
    </div>
    <p style="font-size:12.5px;color:var(--text-faint);margin:12px 0 0">
      Winning score was ${num(w.leagueHigh)}, so <b style="color:var(--orange)">${num(analysis.best.total - w.leagueHigh)}</b> points went unclaimed.
    </p>`,
  }));

  // dfs tables
  body.push(`<div class="grid-2">
    ${panel({
      title: 'Leverage Plays', note: 'points &times; how few people had him', flush: true,
      body: sheet(`<table class="dt"><thead><tr><th>Player</th><th class="num">Owned</th><th class="num">FPTS</th><th class="num">Lev</th></tr></thead>
      <tbody>${analysis.leverage.slice(0, 10).map(p => `<tr><td class="who">${esc(p.player)}<small>${esc(p.pos)}</small></td>
        <td class="num">${(p.drafted * 100).toFixed(1)}%</td><td class="num fpts">${num(p.fpts)}</td>
        <td class="num" style="font-weight:800;color:#e0491b">${num(p.leverage)}</td></tr>`).join('')}</tbody></table>`),
    })}
    ${panel({
      title: 'Busts', note: 'heavily owned, badly burned', flush: true,
      body: sheet(`<table class="dt"><thead><tr><th>Player</th><th class="num">Owned</th><th class="num">Started By</th><th class="num">FPTS</th></tr></thead>
      <tbody>${analysis.busts.slice(0, 10).map(p => `<tr><td class="who">${esc(p.player)}<small>${esc(p.pos)}</small></td>
        <td class="num">${(p.drafted * 100).toFixed(1)}%</td><td class="num">${p.ownedBy}</td>
        <td class="num fpts">${num(p.fpts)} ${perfMark(p.fpts, 99)}</td></tr>`).join('')}</tbody></table>`),
    })}
  </div>`);

  if (analysis.uniques.length) {
    body.push(panel({
      title: 'Solo Starts', note: 'players exactly one manager rolled with', flush: true,
      body: sheet(`<table class="dt"><thead><tr><th>Player</th><th>Only Manager</th><th class="num">FPTS</th></tr></thead>
      <tbody>${analysis.uniques.slice(0, 14).map(p => `<tr data-team="${esc(p.username)}"><td class="who">${esc(p.player)}</td>
        <td>${teamCell(p.username, '')}</td><td class="num fpts">${num(p.fpts)} ${perfMark(p.fpts, 25)}</td></tr>`).join('')}</tbody></table>`),
    }));
  }

  // all lineups
  const lineups = rows.filter(r => r.lineup.length).map(r => {
    const fptsOf = new Map(analysis.players.map(p => [p.player, p.fpts]));
    const ownOf = new Map(analysis.players.map(p => [p.player, p.drafted]));
    const order = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'DST'];
    const lu = [...r.lineup].sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
    return `<div class="lu" style="margin-bottom:14px">
      <div class="lu-head">${avatar(r.username)}<b>${esc(r.username)}</b>${r.name && r.name !== r.username ? `<span style="color:#b9c0c6;font-size:12px">${esc(r.name)}</span>` : ''}<span class="fp">${num(r.points)}</span></div>
      <table class="dt"><thead><tr><th>Pos</th><th>Player</th><th class="num hide-sm">Own</th><th class="num">FPTS</th></tr></thead>
      <tbody>${lu.map(s => {
        const f = fptsOf.get(s.player.trim()) ?? null;
        const o = ownOf.get(s.player.trim()) ?? null;
        return `<tr><td class="rk">${s.slot}</td><td class="who">${esc(s.player)}</td>
          <td class="num hide-sm">${o === null ? '&mdash;' : (o * 100).toFixed(1) + '%'}</td>
          <td class="num fpts">${num(f)} ${f === null ? '' : perfMark(f, 25)}</td></tr>`;
      }).join('')}</tbody></table>
      <div class="lu-foot">Fantasy Points <span class="fp">${num(r.points)}</span></div>
    </div>`;
  }).join('');

  body.push(panel({
    title: 'Every Lineup', note: `${rows.filter(r => r.lineup.length).length} submitted`,
    body: `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:14px">${lineups}</div>`,
  }));

  return layout({ title: `Week ${w.week}`, page: wkFile(w.week), league, state, band, body: body.join('\n') });
}

function statusPill(r, w) {
  if (w.isRegular && w.winners.includes(r.username)) return `<span class="pill pill-win">Won ${money(w.cashPerWinner)}</span>`;
  if (w.isPlayoff && r.bracket && w.bracketWinners?.[r.bracket]?.includes(r.username)) {
    return `<span class="pill pill-win">Won the ${r.bracket === 'playoffs' ? 'Championship' : 'Toilet Bowl'} week</span>`;
  }
  switch (r.status) {
    case 'late_free': return `<span class="pill pill-late">Late &mdash; free pass #${r.offenseNo}</span>`;
    case 'late_paid': return `<span class="pill pill-late">Late &mdash; paid ${money(r.fine)}</span>`;
    case 'league_low': return `<span class="pill pill-miss">No lineup &mdash; ${esc(r.lowLabel || 'league low')}</span>`;
    case 'missed_first': return `<span class="pill pill-flag">No lineup &mdash; needs ruling</span>`;
    case 'manual': return `<span class="pill pill-late">Manual</span>`;
    default: return '<span style="color:var(--sheet-dim)">&mdash;</span>';
  }
}

/* ----------------------------------------------------------- page: money */
function pageMoney() {
  const L = ledger;
  const p = L.pool;
  const band = hero({
    title: 'Money',
    eyebrow: 'Every dollar accounted for',
    sub: `${money(payouts.poolTotal)} pool from ${league.members.length} buy-ins at ${money(league.buyIn)}.
          Projected awards move with the standings; banked money does not.`,
    aside: heroAside({
      k: 'Banked so far',
      v: money(p.banked),
      sub: `of ${money(p.total)}`,
      rows: [
        ['Weeks done', state.regComplete
          ? `${p.regWeekCount} + ${state.playoffWeeksPlayed} of ${state.playoffWeeksTotal} playoff`
          : `${p.weeksDone} of ${p.regWeekCount}`],
        ['Still to award', money(p.total - p.banked)],
      ],
    }),
  });
  const body = [
    strip([
      ['Prize Pool', money(p.total)],
      ['Weekly Paid', `${money(p.weeklyPaid)} of ${money(payouts.weekly.total)}`],
      ['Weeks Done', `${p.weeksDone} of ${p.regWeekCount}`],
      ['Season Awards', money(p.seasonBuckets)],
      ['Buy-ins In', `${money(p.buyInsCollected)}`],
      ['Outstanding', `${money(p.buyInsOutstanding)}`],
    ]),
  ];

  if (p.finesCollected) {
    body.push(`<div class="callout"><h3>Fines collected</h3><p style="margin:0">${money(p.finesCollected)} in late-lineup fines has been recorded. This is out-of-pocket money on top of the pool &mdash; decide where it goes and note it here.</p></div>`);
  }

  // ledger
  body.push(panel({
    title: 'Ledger', flush: true, head: whoami(league.members),
    note: 'projected awards are based on today\'s standings and will move',
    body: sheet(`<table class="dt"><thead><tr>
      <th>Team</th><th class="num">Wk Wins</th><th class="num">Weekly $</th>
      <th class="num">Banked</th><th class="num">Projected</th><th class="num">Total</th>
      <th class="num hide-sm">Buy-in</th><th class="num hide-sm">Fines</th><th class="num">Net</th>
    </tr></thead><tbody>${L.rows.map(r => `<tr data-team="${esc(r.username)}">
      <td>${teamCell(r.username, r.name)}</td>
      <td class="num">${r.weeklyWins || '<span style="color:var(--sheet-dim)">&mdash;</span>'}</td>
      <td class="num">${r.weeklyCash ? `<span class="money-pos">${money(r.weeklyCash)}</span>` : '<span class="money-zero">&mdash;</span>'}</td>
      <td class="num">${r.earnedTotal ? `<span class="money-pos">${money(r.earnedTotal)}</span>` : '<span class="money-zero">&mdash;</span>'}</td>
      <td class="num">${r.projectedTotal ? `<span style="color:var(--sheet-dim);font-weight:700">${money(r.projectedTotal)}</span>` : '<span class="money-zero">&mdash;</span>'}</td>
      <td class="num" style="font-weight:800">${money(r.total)}</td>
      <td class="num hide-sm"><span class="money-neg">${money(-r.buyIn)}</span>${r.paid ? '' : ' <span class="pill pill-miss">unpaid</span>'}</td>
      <td class="num hide-sm">${r.fines ? `<span class="money-neg">${money(-r.fines)}</span>` : '<span class="money-zero">&mdash;</span>'}</td>
      <td class="num fpts">${moneyCell(r.net)}</td>
    </tr>`).join('')}</tbody></table>`, true),
  }));

  // who is in the black
  const black = L.rows.filter(r => r.net > 0);
  body.push(panel({
    title: 'In the Black',
    note: `${black.length} of ${L.rows.length} are projected to profit`,
    body: black.length
      ? barList(L.rows.filter(r => r.total > 0).map(r => ({
          label: r.username, sub: r.earnedTotal ? `${money(r.earnedTotal)} banked` : 'projected only',
          value: r.total, color: r.net > 0 ? 'var(--green)' : 'var(--orange)',
        })), { fmt: money })
      : empty('Nobody is up yet', 'Every dollar so far is still a buy-in.'),
  }));

  // payout structure
  const bucket = (b, note) => `<div class="lu" style="margin-bottom:14px">
    <div class="lu-head"><b>${esc(b.label)}</b><span class="fp" style="color:var(--green)">${money(b.total)}</span></div>
    <table class="dt"><tbody>${(b.places || []).map(pl => `<tr>
      <td class="who">${ord(pl.place)} place</td><td class="num fpts">${money(pl.amount)}</td></tr>`).join('')}</tbody></table>
    ${note ? `<div class="lu-foot" style="text-transform:none;letter-spacing:0;font-weight:500">${note}</div>` : ''}
  </div>`;

  body.push(panel({
    title: `Payout Structure &mdash; ${money(payouts.poolTotal)}`,
    note: 'derived from the 21-team formula, rescaled to 17',
    body: `<div class="grid-2">
      <div>
        ${bucket({ label: payouts.weekly.label, total: payouts.weekly.total, places: [] },
          `${money(payouts.weekly.amount)} to the week's high scorer, Weeks ${payouts.weekly.weeks.join('&ndash;')}. Ties split.`)}
        ${bucket(payouts.regularSeason, `${state.regComplete ? 'Final. ' : ''}Paid after the Super Bowl, on cumulative roto points from Weeks ${REG_START}&ndash;${REG_END}.`)}
      </div>
      <div>
        ${bucket(payouts.playoffs, `Top ${cutN} teams reset to zero in Week 15. Top 3 aggregate scorers over Weeks 15&ndash;18.`)}
        ${bucket(payouts.toiletBowl, `The other ${league.schedule.toiletBowlTeams} reset to zero. Winner gets their full buy-in back.`)}
      </div>
    </div>
    <div class="callout" style="margin:4px 0 0"><h3>How this was derived</h3>
      <p style="margin:0 0 8px">${esc(payouts.derivation)}</p>
      <p style="margin:0"><b>Worth knowing:</b> holding the weekly prize at ${money(payouts.weekly.amount)} against a smaller pool means weekly money is now
      ${(100 * payouts.weekly.total / payouts.poolTotal).toFixed(1)}% of the pot, up from 26.7% at 21 teams. If you would rather restore the old
      proportions, drop the weekly to ${money(Math.round(payouts.poolTotal * 0.267 / 14))} and push the difference into the season buckets.
      It is one number in <code>data/payouts.json</code>.</p>
    </div>`,
  }));

  return layout({ title: 'Money', page: 'money.html', league, state, band, body: body.join('\n') });
}
const ord = n => ['', '1st', '2nd', '3rd', '4th', '5th'][n] || `${n}th`;

/* --------------------------------------------------------- page: players */
function pagePlayers() {
  const band = hero({
    title: 'Players',
    eyebrow: 'From the %Drafted and FPTS columns',
    sub: 'Ownership, leverage and chalk, pulled from the columns the spreadsheet threw away.',
  });
  const body = [];

  if (!seasonDfs) {
    body.push(panel({ body: empty('No player data yet') }));
    return layout({ title: 'Players', page: 'players.html', league, state, band, body: body.join('\n') });
  }

  const allLev = perWeek.flatMap(a => a.leverage.map(p => ({ ...p, week: a.week })))
    .sort((a, b) => b.leverage - a.leverage).slice(0, 20);
  const allBust = perWeek.flatMap(a => a.busts.map(p => ({ ...p, week: a.week })))
    .filter(p => p.drafted >= 0.3).sort((a, b) => a.fpts - b.fpts).slice(0, 20);
  const allUnique = perWeek.flatMap(a => a.uniques.map(p => ({ ...p, week: a.week })))
    .sort((a, b) => b.fpts - a.fpts).slice(0, 20);

  body.push(panel({
    title: 'Most Started', note: 'total roster spots the league has spent on each player', flush: true,
    body: sheet(`<table class="dt"><thead><tr><th>Player</th><th>Pos</th><th class="num">Starts</th>
      <th class="num hide-sm">Weeks</th><th class="num">Avg Wk</th><th class="num">Delivered</th></tr></thead>
    <tbody>${seasonDfs.mostStarted.map(p => `<tr><td class="who">${esc(p.player)}</td><td>${esc(p.pos)}</td>
      <td class="num fpts">${p.starts}</td>
      <td class="num hide-sm">${p.weeks}</td>
      <td class="num">${num(p.avgFpts)}</td>
      <td class="num" style="font-weight:800">${num(p.delivered)}</td></tr>`).join('')}</tbody></table>`)
      + `<p style="font-size:12.5px;color:var(--text-faint);margin:12px 0 0">
        <b>Avg Wk</b> is the player's own average score in weeks someone started him.
        <b>Delivered</b> is the total fantasy points he handed the league &mdash; his score each week
        multiplied by how many managers had him. It is the honest measure of who actually moved money.</p>`,
  }));

  body.push(`<div class="grid-2">
    ${panel({
      title: 'Season Leverage Board', note: 'the calls that actually mattered', flush: true,
      body: sheet(`<table class="dt"><thead><tr><th>Wk</th><th>Player</th><th class="num">Own</th><th class="num">FPTS</th></tr></thead>
      <tbody>${allLev.map(p => `<tr><td class="rk"><a href="${wkFile(p.week)}" style="color:inherit">${p.week}</a></td>
        <td class="who">${esc(p.player)}</td><td class="num">${(p.drafted * 100).toFixed(1)}%</td>
        <td class="num fpts">${num(p.fpts)} ${perfMark(p.fpts, 25)}</td></tr>`).join('')}</tbody></table>`),
    })}
    ${panel({
      title: 'Hall of Busts', note: 'chalk that cratered', flush: true,
      body: sheet(`<table class="dt"><thead><tr><th>Wk</th><th>Player</th><th class="num">Own</th><th class="num">FPTS</th></tr></thead>
      <tbody>${allBust.map(p => `<tr><td class="rk"><a href="${wkFile(p.week)}" style="color:inherit">${p.week}</a></td>
        <td class="who">${esc(p.player)}</td><td class="num">${(p.drafted * 100).toFixed(1)}%</td>
        <td class="num fpts">${num(p.fpts)}</td></tr>`).join('')}</tbody></table>`),
    })}
  </div>`);

  body.push(panel({
    title: 'Chalk Index', note: 'average ownership of the players you start &mdash; low means contrarian', flush: true,
    head: whoami(league.members),
    body: sheet(`<table class="dt"><thead><tr><th>#</th><th>Team</th><th class="num">Chalk</th><th>Most Started</th></tr></thead>
    <tbody>${seasonDfs.managers.map((m, i) => `<tr data-team="${esc(m.username)}">
      <td class="rk">${rankChip(i + 1)}</td>
      <td>${teamCell(m.username, m.name)}</td>
      <td class="num fpts">${(m.chalkiness * 100).toFixed(1)}%</td>
      <td>${m.favorite ? `${esc(m.favorite[0])} <span style="color:var(--sheet-dim)">&times;${m.favorite[1]}</span>` : '&mdash;'}</td>
    </tr>`).join('')}</tbody></table>`, true),
  }));

  if (allUnique.length) body.push(panel({
    title: 'Solo Starts of the Season', note: 'nobody else had him', flush: true,
    body: sheet(`<table class="dt"><thead><tr><th>Wk</th><th>Player</th><th>Manager</th><th class="num">FPTS</th></tr></thead>
    <tbody>${allUnique.map(p => `<tr data-team="${esc(p.username)}"><td class="rk"><a href="${wkFile(p.week)}" style="color:inherit">${p.week}</a></td>
      <td class="who">${esc(p.player)}</td><td>${teamCell(p.username, '')}</td>
      <td class="num fpts">${num(p.fpts)} ${perfMark(p.fpts, 25)}</td></tr>`).join('')}</tbody></table>`, true),
  }));

  return layout({ title: 'Players', page: 'players.html', league, state, band, body: body.join('\n') });
}

/* -------------------------------------------------------------- emit */
write('index.html', pageIndex());
write('weeks.html', pageWeeks());
write('money.html', pageMoney());
write('players.html', pagePlayers());
state.weeks.forEach((w, i) => write(wkFile(w.week), pageWeek(w, perWeek[i])));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
fs.writeFileSync(path.join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
fs.writeFileSync(path.join(OUT, 'data.json'), JSON.stringify({ state, ledger }, null, 1));

console.log(`Built ${4 + state.weeks.length} pages into site/`);
console.log(`  weeks ingested : ${state.weeks.map(w => w.week).join(', ') || 'none'}`);
console.log(`  next week      : ${state.nextWeek ?? 'season complete'}`);
console.log(`  pool           : ${money(payouts.poolTotal)} across ${league.members.length} teams`);
if (state.warnings.length) {
  console.log(`\n${state.warnings.length} thing(s) need a commissioner ruling:`);
  for (const w of state.warnings) console.log(`  ! ${w}`);
}
