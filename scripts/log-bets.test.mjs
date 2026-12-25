import test from "node:test";
import assert from "node:assert/strict";
import { gradeLeg, gradeBet, merge } from "./log-bets.mjs";
const player = (name, stats) => ({ athlete: { displayName: name }, stats });
const g = { away: "NE", home: "KC", as: 20, hs: 27, state: "post", completed: true, box: { players: [
  { team: { abbreviation: "KC" }, statistics: [
    { name: "passing", labels: ["YDS", "TD"], athletes: [player("Patrick Mahomes", ["250", "2"])] },
    { name: "receiving", labels: ["YDS", "TD"], athletes: [player("Travis Kelce", ["60", "1"])] }] }] } };
const live = { ...g, state: "in", completed: false };
const r = (leg, game = g) => gradeLeg(leg, game).result;
test("legs", () => {
  assert.equal(r({ kind: "ml", team: "KC" }), "hit");
  assert.equal(r({ kind: "ml", team: "NE" }), "miss");
  assert.equal(r({ kind: "spread", team: "KC", line: -6.5 }), "hit");
  assert.equal(r({ kind: "spread", team: "KC", line: -7 }), "push");
  assert.equal(r({ kind: "spread", team: "NE", line: 6.5 }), "miss");
  assert.equal(r({ kind: "total", side: "over", line: 47 }), "push");
  assert.equal(r({ kind: "total", side: "over", line: 40.5 }, live), "hit");
  assert.equal(r({ kind: "total", side: "under", line: 50.5 }, live), "pending");
  assert.equal(r({ kind: "total", side: "under", line: 50.5 }), "hit");
  assert.equal(r({ kind: "td", team: "KC", player: "Kelce" }), "hit");
  assert.equal(r({ kind: "td", team: "KC", player: "Mahomes" }), "miss"); // passing TDs are not anytime TDs
  assert.equal(r({ kind: "stat", team: "KC", player: "Mahomes", group: "passing", label: "TD", need: 2 }), "hit");
  assert.equal(r({ kind: "ml", team: "KC" }, { ...g, completed: false }), "check");
  assert.equal(r({ kind: "ml", team: "KC", status: "dead" }), "miss");
});
const bet = { id: "a", stake: 10, toWin: 50, games: [{ start: "2026-01-01T00:00:00Z" }], legs: [{ kind: "ml", team: "KC" }, { kind: "td", team: "KC", player: "Kelce" }] };
test("bets", () => {
  assert.deepEqual([gradeBet(bet, [g]).result, gradeBet(bet, [g]).profit], ["won", 50]);
  const lost = gradeBet({ ...bet, legs: [{ kind: "ml", team: "KC" }, { kind: "ml", team: "NE", status: "dead" }] }, [live]);
  assert.deepEqual([lost.result, lost.profit, lost.final], ["lost", -10, false]);
  const gift = { ...bet, free: true }, giftLost = gradeBet({ ...gift, legs: [{ kind: "ml", team: "NE" }] }, [g]);
  assert.deepEqual([giftLost.result, giftLost.profit, gradeBet(gift, [g]).profit], ["lost", 0, 50]);
  assert.equal(gradeBet({ ...bet, legs: [bet.legs[0], { kind: "spread", team: "KC", line: -7 }] }, [g]).result, "check");
});
test("merge", () => {
  const done = gradeBet(bet, [g]), before = Date.parse("2025-12-31"), after = Date.parse("2026-01-02");
  assert.equal(merge([done], [bet], after)[0].final, true);             // finished bets are left alone
  assert.equal(merge([done], [], after).length, 1);                     // leaving the board keeps the history
  assert.equal(merge([{ ...bet, final: false }], [], before).length, 0); // cancelled before kickoff
  assert.equal(merge([{ ...bet, final: false }], [], after).length, 1);
  const edited = { ...bet, legs: [bet.legs[0]] };
  assert.equal(merge([done], [edited], after)[0].final, false);         // an edit triggers a regrade
});
