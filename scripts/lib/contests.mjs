// Which DraftKings contest each team enters for a given week. One place, so the
// site and every email say exactly the same thing.
//
// data/contests.json, per season and week:
//   "14": "https://..."                                    one contest for everyone
//   "15": { "playoffs": { "url": "...", "name": "..." },   split playoff week:
//           "toilet":   { "url": "...", "name": "..." } }  one contest per bracket

export const BRACKET_LABEL = { playoffs: 'Championship', toilet: 'Toilet Bowl' };

export function contestPlan({ league, contests, state, week }) {
  const home = league.links.leagueHome;
  const raw = (contests?.[String(league.season)] || {})[String(week)];
  const [ps, pe] = league.schedule.playoffWeeks;
  const isPO = week >= ps && week <= pe;
  const split = isPO && league.schedule.playoffContests === 'split' && !!state?.brackets;
  if (!split) {
    const url = typeof raw === 'string' ? raw : raw?.url || null;
    return { split: false, url: url || home, haveLink: !!url };
  }
  const side = key => {
    const v = raw && typeof raw === 'object' ? raw[key] : null;
    const rows = key === 'playoffs' ? state.brackets.playoffs : state.brackets.toilet;
    return {
      key, label: BRACKET_LABEL[key],
      url: v?.url || home, haveLink: !!v?.url,
      name: v?.name || null,
      teams: rows.map(r => r.username),
    };
  };
  const avoid = Array.isArray(raw?.avoid) ? raw.avoid : [];
  return { split: true, playoffs: side('playoffs'), toilet: side('toilet'), avoid, avoidNote: raw?.avoidNote || '', lobby: home };
}
