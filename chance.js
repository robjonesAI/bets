// Win chance estimates for the bets board. Every number here is an estimate, never a grade: index.html decides hit or dead.
// Moneyline: ESPN's live win probability, or the sportsbook moneyline with the vig removed before kickoff.
// Spread and total: score so far, plus what the closing line expects from the time left, plus who has the ball and where.
// Player legs: stats so far, plus the player's season average for the time left.
const Chance = (() => {
  // How far games land from the closing line, in points, over a full game.
  const SD = { nfl: { margin: 13, total: 13.5 }, "college-football": { margin: 16, total: 16.5 }, nba: { margin: 12.5, total: 18 } };
  // How much a player's yards swing from game to game, as a share of the average.
  const SWING = { passing: 0.33, rushing: 0.6, receiving: 0.7 };

  const cdf = z => { // normal distribution
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const tail = Math.exp(-z * z / 2) * 0.3989423 * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return z > 0 ? 1 - tail : tail;
  };
  const inv = p => { let lo = -8, hi = 8; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; cdf(m) < p ? lo = m : hi = m; } return (lo + hi) / 2; };
  const num = v => v == null || v === "" || !Number.isFinite(+v) ? null : +v;
  const implied = ml => ml < 0 ? -ml / (100 - ml) : 100 / (100 + ml);

  // What the estimates need from one ESPN game summary.
  function read(d, league) {
    const c = d.header?.competitions?.[0] ?? {}, st = c.status ?? {}, state = st.type?.state ?? "pre";
    const side = h => c.competitors?.find(x => x.homeAway === h) ?? {};
    const odds = (d.pickcenter ?? []).find(o => o?.spread != null) ?? d.pickcenter?.[0] ?? {};
    const h = num(odds.homeTeamOdds?.moneyLine), a = num(odds.awayTeamOdds?.moneyLine);
    const wp = d.winprobability ?? [], pred = num(d.predictor?.homeTeam?.gameProjection);
    const [s, m = 0] = String(st.displayClock ?? "0:00").split(":").map(Number).reverse(), q = st.period ?? 1; // NBA's last minute reads "34.2"
    const quarter = league === "nba" ? 720 : 900, full = 4 * quarter;
    const secs = state === "pre" ? full : state === "post" ? 0 : q > 4 ? 300 : (4 - q) * quarter + (m * 60 + (s || 0) || 0);
    // Points the team with the ball can expect from this drive.
    let ball = 0, drive = 0;
    const end = d.drives?.current?.plays?.at(-1);
    if (state === "in" && st.type?.name !== "STATUS_HALFTIME" && end && !end.scoringPlay && end.end?.down > 0 && end.end.yardsToEndzone > 0) {
      drive = Math.max(0, 6 - 0.065 * end.end.yardsToEndzone) * Math.min(1, secs / 60);
      ball = String(end.end.team?.id) === String(side("home").team?.id) ? drive : -drive;
    }
    return { state, league: SD[league] ? league : "nfl", left: secs / full, hs: num(side("home").score) ?? 0, as: num(side("away").score) ?? 0,
      home: side("home").team?.abbreviation, spread: num(odds.spread), ou: num(odds.overUnder), ball, drive,
      ml: h && a ? implied(h) / (implied(h) + implied(a)) : pred != null ? pred / 100 : null,
      wp: state === "in" && wp.length ? num(wp.at(-1).homeWinPercentage) : null };
  }

  // Chance the home team wins by more than `by`, and chance of more than `line` total points.
  const margin = (g, by) => {
    const line = g.spread ?? (g.ml != null ? -inv(g.ml) * SD[g.league].margin : 0);
    return cdf((g.hs - g.as - line * g.left + g.ball - by) / (SD[g.league].margin * Math.sqrt(Math.max(g.left, 0.0005))));
  };
  const over = (g, line) => g.ou == null ? null
    : cdf((g.hs + g.as + g.ou * g.left + g.drive * 0.5 - line) / (SD[g.league].total * Math.sqrt(Math.max(g.left, 0.0005))));

  // Season average per game for a player, from ESPN's team stats.
  function average(stats, player, group, label) {
    const who = String(player).toLowerCase(), cat = (stats?.results ?? []).find(r => r.name === (group ?? "scoring"));
    const row = cat?.leaders?.find(l => String(l.athlete?.displayName ?? "").toLowerCase().includes(who));
    if (!row) return null;
    const pick = (set, ab) => num(row.statistics?.find(s => s.name === set)?.stats?.find(s => s.abbreviation === ab)?.value);
    const games = pick("general", "GP");
    const sum = group ? pick(group, label) : (pick("scoring", "RUSH") ?? 0) + (pick("scoring", "REC") ?? 0);
    return games && sum != null ? sum / games : null;
  }
  // Chance of `need` more yards when `mean` more are expected and `k` sets how steady the player is.
  const yards = (need, mean, k) => mean <= 0 ? 0 : cdf((1 - 1 / (9 * k) - Math.cbrt(need / mean)) * Math.sqrt(9 * k));
  const count = (need, mean) => { let miss = 0, term = Math.exp(-mean); for (let i = 0; i < need; i++) { miss += term; term *= mean / (i + 1); } return 1 - miss; };

  // Chance for one open leg, 0 to 1, or null when there is nothing to base it on. `have` is the player's stat so far.
  function leg(l, g, stats, have) {
    if (!g) return null;
    const home = l.team === g.home; let p = null;
    if (l.kind === "ml") { const h = g.wp ?? (g.state === "pre" ? g.ml : null) ?? (g.spread != null || g.ml != null ? margin(g, 0) : null); p = h == null ? null : home ? h : 1 - h; }
    else if (l.kind === "spread" && (g.spread != null || g.ml != null)) p = home ? margin(g, -l.line) : 1 - margin(g, l.line);
    else if (l.kind === "total") { p = over(g, l.line); if (p != null && l.side === "under") p = 1 - p; }
    else if (l.kind === "td" || l.kind === "stat") {
      const td = l.kind === "td", avg = average(stats, l.player, td ? null : l.group, td ? "TD" : l.label);
      if (avg == null) return null;
      const need = (td ? 1 : l.need) - (have ?? 0), left = Math.max(g.left, 0.0005);
      if (!td && l.label === "YDS") {
        const rate = (2 * avg + (have ?? 0)) / (2 + 1 - g.left); // today's pace counts for up to a third
        p = yards(need, rate * left, left / (SWING[l.group] ?? 0.6) ** 2);
      } else p = count(need, avg * left);
    }
    return p == null || !Number.isFinite(p) ? null : Math.min(0.99, Math.max(0.01, p));
  }

  // Legs of one game move together. Each open leg leans on the shared things that drive it, by these weights.
  function leans(l, g) {
    const dir = l.team === g?.home ? 1 : -1;
    if (l.kind === "ml" || l.kind === "spread") return { margin: dir };
    if (l.kind === "total") return { total: l.side === "under" ? -1 : 1 };
    const who = l.team + l.player;
    if (l.kind === "td") return { margin: 0.2 * dir, total: 0.3, [who]: 0.4 };
    if (l.group === "rushing") return { margin: 0.3 * dir, total: 0.1, [who]: 0.4 };
    return { total: 0.3, ["pass" + l.team]: l.group === "passing" ? 0.7 : 0.45, [who]: 0.4 };
  }
  function together(legs, g) {
    if (legs.length === 1) return legs[0].p;
    let seed = 7; // fixed, so the number only moves when the game does
    const rnd = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const ids = {}, id = k => ids[k] ??= Object.keys(ids).length;
    const set = legs.map(({ l, p }) => {
      const w = Object.entries(leans(l, g)), rest = Math.sqrt(Math.max(0, 1 - w.reduce((s, [, v]) => s + v * v, 0)));
      return { cut: inv(p), w: [...w, ...(rest > 0.001 ? [[["own", l.team, l.player, l.kind, l.group, l.label].join("|"), rest]] : [])].map(([k, v]) => [id(k), v]) };
    });
    const n = Object.keys(ids).length, z = new Float64Array(n), runs = 20000; let won = 0;
    for (let r = 0; r < runs; r++) {
      for (let i = 0; i < n; i++) z[i] = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
      if (set.every(s => s.w.reduce((t, [i, v]) => t + v * z[i], 0) < s.cut)) won++;
    }
    return won / runs;
  }
  // Chance for the whole bet. `open` is [{ l, p, game }] for the legs still undecided; null if any leg has no estimate.
  function bet(open, games) {
    if (open.some(o => o.p == null)) return null;
    const by = {}; for (const o of open) (by[o.game] ??= []).push(o);
    return Object.entries(by).reduce((t, [i, legs]) => t * together(legs, games[i]), 1);
  }
  const show = p => p < 0.01 ? "<1%" : p > 0.99 ? ">99%" : Math.round(p * 100) + "%";
  return { read, leg, bet, average, show };
})();
if (typeof module !== "undefined") module.exports = Chance;
