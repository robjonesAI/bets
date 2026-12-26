// Copies every bet from bets.json into history.json and grades it from ESPN box scores.
// Grading follows index.html, plus pushes and called-off games.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";

function statOf(box, team, player, group, label) {
  let sum = null; const names = new Set(), who = String(player).toLowerCase();
  for (const side of box?.players ?? []) {
    if (team && side.team?.abbreviation !== team) continue;
    for (const g of side.statistics ?? []) {
      if (group ? g.name !== group : g.name === "passing") continue;
      const i = (g.labels ?? []).indexOf(label); if (i < 0) continue;
      for (const a of g.athletes ?? []) {
        const name = String(a.athlete?.displayName ?? "");
        if (!name.toLowerCase().includes(who)) continue;
        names.add(name); sum = (sum ?? 0) + (parseFloat(a.stats?.[i]) || 0);
      }
    }
  }
  return { sum, names: [...names] };
}

// result: hit, miss, push, pending, or check (a person has to decide). value: the leg's number.
export function gradeLeg(leg, g) {
  const manual = { hit: "hit", dead: "miss" }[leg.status];
  if (manual) return { result: manual, value: "set by hand" };
  if (!g || g.state === "pre") return { result: "pending" };
  const fin = g.state === "post";
  if (fin && !g.completed) return { result: "check", note: "Game was called off" };
  if (leg.kind === "ml" || leg.kind === "spread") {
    const away = leg.team === g.away;
    if (!away && leg.team !== g.home) return { result: "check", note: leg.team + " is not in this game" };
    const me = away ? g.as : g.hs, them = away ? g.hs : g.as, diff = me - them + (leg.kind === "spread" ? leg.line : 0);
    return { result: !fin ? "pending" : diff > 0 ? "hit" : diff < 0 ? "miss" : "push", value: me + "-" + them };
  }
  if (leg.kind === "total") {
    const sum = g.as + g.hs, over = leg.side !== "under";
    const result = sum > leg.line ? (over ? "hit" : "miss") : !fin ? "pending" : sum === leg.line ? "push" : over ? "miss" : "hit";
    return { result, value: String(sum) };
  }
  if (leg.kind !== "td" && leg.kind !== "stat") return { result: fin ? "check" : "pending", ...(fin && { note: "Needs grading by hand" }) };
  const td = leg.kind === "td", label = td ? "TD" : leg.label;
  const { sum, names } = statOf(g.box, leg.team, leg.player, td ? null : leg.group, label);
  const out = { result: (sum ?? 0) >= (td ? 1 : leg.need) ? "hit" : fin ? "miss" : "pending", value: (sum ?? 0) + " " + label };
  if (names.length > 1) out.note = "Matched more than one player: " + names.join(", ");
  else if (fin && sum === null) out.note = "Not in the box score. If he did not play, this leg may be void";
  return out;
}

export function gradeBet(bet, games) {
  const legs = bet.legs.map(l => ({ ...l, ...gradeLeg(l, games[l.game ?? 0]) }));
  const is = r => legs.filter(l => l.result === r).length;
  let result = "open", profit = 0;
  if (is("miss")) { result = "lost"; profit = bet.free ? 0 : -bet.stake; } // free: a gift or free roll, so a loss costs nothing
  else if (is("pending")) result = "open";
  else if (is("hit") === legs.length) { result = "won"; profit = bet.toWin; }
  else if (is("push") === legs.length) result = "push";
  else result = "check"; // a pushed or called-off leg changes the payout, so ask Rob
  // Losing bets stay unfinished until every game ends, so the other legs get real results too.
  return { ...bet, legs, result, profit, final: !is("pending") };
}

const plain = b => { // the bet as written in bets.json, without grading
  const { result, profit, final, ...bet } = b;
  return { ...bet, legs: b.legs.map(({ result, value, note, ...l }) => l) };
};

// bets.json wins for any bet it holds. A bet taken off it before kickoff was cancelled; after kickoff it still counts.
export function merge(history, board, now) {
  const onBoard = new Map(board.map(b => [b.id, b]));
  const kept = history.filter(h => onBoard.has(h.id) || h.final || Math.min(...h.games.map(g => Date.parse(g.start))) <= now);
  const out = kept.map(h => {
    const b = onBoard.get(h.id); onBoard.delete(h.id);
    return b && JSON.stringify(plain(h)) !== JSON.stringify(b) ? { ...b, result: "open", profit: 0, final: false } : h;
  });
  for (const b of onBoard.values()) out.push({ ...b, result: "open", profit: 0, final: false });
  return out.sort((a, b) => Date.parse(b.games[0].start) - Date.parse(a.games[0].start) || a.id.localeCompare(b.id));
}

async function fetchGame(gm) {
  const r = await fetch(`${ESPN}${gm.league === "nba" ? "basketball" : "football"}/${gm.league ?? "nfl"}/summary?event=${gm.event}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`ESPN ${r.status} for ${gm.name}`);
  const d = await r.json(), c = d.header?.competitions?.[0], st = c?.status?.type;
  if (!st) throw new Error("No game status for " + gm.name);
  const side = h => c.competitors?.find(x => x.homeAway === h);
  return { away: side("away")?.team?.abbreviation, home: side("home")?.team?.abbreviation, as: +(side("away")?.score ?? 0), hs: +(side("home")?.score ?? 0),
    state: st.state, completed: !!st.completed, box: d.boxscore };
}

async function main() {
  const read = f => { const d = JSON.parse(readFileSync(f, "utf8")); return [...(d.bets ?? []), ...(d.boardOnly ?? [])]; };
  const now = Date.now(), cache = new Map(); let failed = false;
  const bets = merge(existsSync("history.json") ? read("history.json") : [], read("bets.json"), now);
  for (const [i, bet] of bets.entries()) {
    if (bet.final) continue;
    try {
      const games = await Promise.all(bet.games.map(gm => {
        if (Date.parse(gm.start) > now) return null;
        if (!cache.has(gm.event)) cache.set(gm.event, fetchGame(gm));
        return cache.get(gm.event);
      }));
      bets[i] = gradeBet(plain(bet), games);
      console.log(bets[i].id, bets[i].result, bets[i].legs.map(l => `${l.name}: ${l.result} ${l.value ?? ""} ${l.note ?? ""}`));
    } catch (e) { failed = true; console.error(bet.id, e.message); }
  }
  writeFileSync("history.json", JSON.stringify({ bets }, null, 2) + "\n");
  if (failed) process.exitCode = 1;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
