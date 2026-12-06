// ═══════════════════════════════════════════════════════════════════════════
//   TOOL ECONOMY — toolboxes, tool scraps and crafting (WarEra v0.28.6)
//
//   Pure JS (no React, no network). Tool scraps cannot be traded, so they have
//   no market price: their gold value is the SHADOW PRICE of the account's own
//   scrap budget, which the toolboxes found by the employees' Luck refill.
//
//   Sources: devlogs v0.27 (toolbox odds, tools last ~500 worked hours),
//   v0.28.5 (every tool works in every company), v0.28.6 (Hammer crafting,
//   dismantling gives tool scraps); the game client build 1796490367186 (scrap
//   and craft table, luck config, trait effects); live data 2026-12-05
//   (durability falls in steps of 0.2 per worked hour; the API's
//   toolboxesPerHour equals Σ luck × 0.1 % × scavenger ×2 exactly).
//
//   Steady state, per day:
//   - A tool of tier t lasts 500 worked hours. Its dismantle value falls
//     linearly from craftScrap (3b) to baseScrap (b), so USING it consumes
//     bonusScrap = 2b tool scraps per tool life, found or crafted alike.
//   - Crafting turns 3b scraps + steel into a fresh tool, dismantling a fresh
//     tool gives the 3b back. So every toolbox adds E[3b] ≈ 39.3 scraps to the
//     budget, whether its tool is kept or dismantled; keeping one only saves
//     the steel of crafting it.
//   - Choosing a tier per worker is a multiple-choice knapsack. For a flow its
//     LP relaxation is exact (a worker may alternate between two tiers), so it
//     is solved as a small LP: one row per worker, one row for the scrap
//     budget and one per tier for the tools found in boxes, which need no
//     steel. The duals give the gold value of a tool scrap (the shadow price)
//     and of a found tool of each tier, hence the value of a toolbox.
// ═══════════════════════════════════════════════════════════════════════════

import {
  RULES, num, hasTrait, rawStatValue, statValue, empToolInfo,
} from "./employee-model.js";

// Client tables: production range, toolbox odds, dismantle yield floor(base + bonus × state/max)
// and craft cost (tool scraps + steel) per rarity tier.
export const TOOL_TIERS = [
  { tier: 1, rarity: "common",    lo: 3,  hi: 6,  drop: 0.35,  baseScrap: 2,   bonusScrap: 4,   craftScrap: 6,    craftSteel: 1 },
  { tier: 2, rarity: "uncommon",  lo: 7,  hi: 12, drop: 0.37,  baseScrap: 6,   bonusScrap: 12,  craftScrap: 18,   craftSteel: 2 },
  { tier: 3, rarity: "rare",      lo: 13, hi: 20, drop: 0.20,  baseScrap: 18,  bonusScrap: 36,  craftScrap: 54,   craftSteel: 4 },
  { tier: 4, rarity: "epic",      lo: 21, hi: 30, drop: 0.065, baseScrap: 54,  bonusScrap: 108, craftScrap: 162,  craftSteel: 8 },
  { tier: 5, rarity: "legendary", lo: 31, hi: 45, drop: 0.013, baseScrap: 162, bonusScrap: 324, craftScrap: 486,  craftSteel: 16 },
  { tier: 6, rarity: "mythic",    lo: 46, hi: 65, drop: 0.002, baseScrap: 486, bonusScrap: 972, craftScrap: 1458, craftSteel: 32 },
];
export const TOOL_LIFE_HOURS = 500;      // durability 100 → 0 at 0.2 per worked hour
export const TOOLBOX_PER_LUCK_HOUR = 0.001;
export const HANDY_PCT = 40;             // while holding a working tool
export const IMPROVISER_PCT = 25;        // while holding no working tool

const tierDef = t => TOOL_TIERS[t - 1] || null;
export const tierMeanPct = t => { const d = tierDef(t); return d ? (d.lo + d.hi) / 2 : 0; };
// Expected tool scraps of one toolbox (its tool dismantled fresh) ≈ 39.32, and its mean bonus.
export const EXPECTED_BOX_SCRAP = TOOL_TIERS.reduce((s, d) => s + d.drop * d.craftScrap, 0);
export const EXPECTED_BOX_PCT = TOOL_TIERS.reduce((s, d) => s + d.drop * (d.lo + d.hi) / 2, 0);

// Tool scraps from dismantling a tool of tier t at durability fraction f (0–1).
export function dismantleYield(t, f) {
  const d = tierDef(t);
  if (!d) return 0;
  return Math.floor(d.baseScrap + d.bonusScrap * Math.min(1, Math.max(0, num(f, 0))));
}

// ── Workers from the workforce model ────────────────────────────────────────
// valuePct: gold per day for +1 % production bonus = 24 h × gold/PP × base PP/h ÷ 100
// (PP/h = max(1, P)/4 × (1 + Σ%/100), so a tool's percent scales the base stat P incl. flats).
// A paused company does not work: no output, no tool wear, no toolbox finds.
export function toolWorkersFromModel(model) {
  const out = [];
  if (!model?.emps) return out;
  for (const e of model.emps.values()) {
    const firm = model.firms.get(e.firmId);
    if (!firm) continue;
    const raw = e.raw;
    const P = Math.max(RULES.minStat, num(rawStatValue(raw, "production"), RULES.minStat));
    const hours = firm.place?.disabled ? 0 : 24;
    const luck = Math.max(0, num(statValue(raw, "luck"), 0));
    const tool = empToolInfo(raw);
    out.push({
      id: e.id,
      name: raw?.name || e.id,
      firmId: firm.id,
      itemCode: firm.itemCode,
      hours,
      production: P,
      valuePct: hours * num(firm.g, 0) * (P / RULES.outputDivisor) / 100,
      handy: hasTrait(raw, "handy"),
      improviser: hasTrait(raw, "improviser"),
      scavenger: hasTrait(raw, "scavenger"),
      boxesPerDay: hours * luck * TOOLBOX_PER_LUCK_HOUR * (hasTrait(raw, "scavenger") ? 2 : 1),
      tool: tool ? {
        id: tool.id,
        code: tool.code,
        tier: tool.tier,
        rolled: num(tool.rolled, tierMeanPct(tool.tier)),
        durability: tool.durability != null && tool.maxDurability > 0 ? tool.durability / tool.maxDurability : 1,
        broken: !!tool.broken,
      } : null,
    });
  }
  return out;
}

// Bonus percent a worker gets from holding a working tool with `pct`, relative to holding none.
const traitShift = w => (w.handy ? HANDY_PCT : 0) - (w.improviser ? IMPROVISER_PCT : 0);
const holdGainPct = (w, pct) => pct + traitShift(w);

// ── Reroll threshold ────────────────────────────────────────────────────────
// Dismantling a FRESH tool returns its full craft scraps, so rerolling a roll costs only the
// steel of the new craft. Rolls are whole percents, uniform on [lo, hi]. With V = gold per 1 %
// over one tool life, keep a roll x iff V·x ≥ W, where W = −cost + E[max(V·X, W)].
// Returns the lowest roll worth keeping, or null when every roll is worth keeping.
// (On a worn tool only the remaining fraction of its life gains, so rerolling pays only fresh.)
export function rerollKeepFrom(t, valuePerPctLife, rerollCost) {
  const d = tierDef(t);
  if (!d || !(valuePerPctLife > 0)) return null;
  const xs = [];
  for (let x = d.lo; x <= d.hi; x++) xs.push(x);
  if (!(rerollCost > 0)) return d.hi > d.lo ? d.hi : null;
  let W = -Infinity;
  for (let it = 0; it < 500; it++) {
    const next = -rerollCost + xs.reduce((s, x) => s + Math.max(valuePerPctLife * x, W), 0) / xs.length;
    if (Math.abs(next - W) < 1e-9) { W = next; break; }
    W = next;
  }
  const keepFrom = xs.find(x => valuePerPctLife * x >= W - 1e-9);
  return keepFrom != null && keepFrom > d.lo ? keepFrom : null;
}

// ── Assignment of the tools already equipped (Hungarian method, maximizing) ──
function hungarianMax(value) {
  const n = value.length, m = n ? value[0].length : 0;
  if (!n || !m) return [];
  const INF = 1e18;
  const u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0);
  const p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(m + 1).fill(INF);
    const used = new Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = -value[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const rowToCol = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) rowToCol[p[j] - 1] = j - 1;
  return rowToCol;
}

// Moving a tool between employees is free and keeps its durability, and since v0.28.5 it
// works anywhere, so the working tools are matched to the workers that gain most from them.
// A held tool wears off 2b scraps per life, priced at scrapPrice (the plan's shadow price), and
// uses up its worth as a spare for its tier (supplyValue, the plan's μ per tool). A tool no worker
// earns that back with goes to storage: kept as a spare where μ > 0, otherwise dismantled.
// Every move has to earn minGainDay, otherwise the tool stays where it is.
export function planToolSwaps(workers, { minGainDay = 0.05, scrapPrice = 0, supplyValue = [] } = {}) {
  const ws = workers.filter(w => w.hours > 0);
  const tools = [];
  for (const w of workers) if (w.tool && !w.tool.broken) tools.push({ ...w.tool, holder: w.id });
  const spareValue = tool => Math.max(0, num(supplyValue[tool.tier - 1], 0));
  const wear = (w, tool) => (scrapPrice * (tierDef(tool.tier)?.bonusScrap || 0) + spareValue(tool)) * w.hours / TOOL_LIFE_HOURS;
  const holdValue = (w, tool) => w.valuePct * holdGainPct(w, tool.rolled) - wear(w, tool);
  const value = ws.map(w => [
    ...tools.map(tl => holdValue(w, tl) + (tl.holder === w.id ? minGainDay : 0)),
    ...ws.map(() => 0), // "no tool" columns
  ]);
  const match = hungarianMax(value);
  const newHolder = new Map(); // toolId -> workerId
  ws.forEach((w, i) => { const j = match[i]; if (j >= 0 && j < tools.length) newHolder.set(tools[j].id, w.id); });
  const byId = new Map(workers.map(w => [w.id, w]));
  let before = 0, after = 0;
  for (const tl of tools) {
    const h = byId.get(tl.holder);
    if (h && h.hours > 0) before += holdValue(h, tl);
    const nh = byId.get(newHolder.get(tl.id));
    if (nh) after += holdValue(nh, tl);
  }
  const moves = [];
  for (const tl of tools) {
    const to = newHolder.get(tl.id) ?? null;
    if (to === tl.holder) continue;
    moves.push({
      toolId: tl.id, code: tl.code, tier: tl.tier, rolled: tl.rolled, durability: tl.durability,
      from: tl.holder, to, spare: to == null && spareValue(tl) > 1e-9,
    });
  }
  moves.sort((a, b) => b.rolled - a.rolled);
  const holderOf = new Map(); // workerId -> tool after the swaps
  for (const tl of tools) { const to = newHolder.get(tl.id); if (to != null) holderOf.set(to, tl); }
  return { moves, gainPerDay: after - before, toolAfter: holderOf };
}

// ── A small dense simplex: max c·x  s.t.  A·x ≤ b, x ≥ 0, with b ≥ 0 ──────────
// The origin is feasible, so one phase suffices. Returns the primal x, the duals y of the rows
// (gold per unit of each right-hand side) and the optimum, or null if it fails to converge.
function simplexMax(c, A, b) {
  const m = A.length, n = c.length, W = n + m + 1;
  const T = A.map((row, i) => {
    const r = new Float64Array(W);
    for (let j = 0; j < n; j++) r[j] = row[j] || 0;
    r[n + i] = 1;
    r[W - 1] = Math.max(0, b[i]);
    return r;
  });
  const z = new Float64Array(W);
  for (let j = 0; j < n; j++) z[j] = -c[j];
  const basis = Array.from({ length: m }, (_, i) => n + i);
  const EPS = 1e-10, maxIt = 50 * (n + m) + 100, blandAfter = 10 * (n + m) + 50;
  for (let it = 0; it < maxIt; it++) {
    let e = -1;
    if (it < blandAfter) { // Dantzig, then Bland's rule against cycling
      let best = -EPS;
      for (let j = 0; j < W - 1; j++) if (z[j] < best) { best = z[j]; e = j; }
    } else {
      for (let j = 0; j < W - 1; j++) if (z[j] < -EPS) { e = j; break; }
    }
    if (e < 0) {
      const x = new Array(n).fill(0);
      basis.forEach((bj, i) => { if (bj < n) x[bj] = T[i][W - 1]; });
      return { x, y: Array.from({ length: m }, (_, i) => z[n + i]), value: z[W - 1] };
    }
    let r = -1, ratio = Infinity;
    for (let i = 0; i < m; i++) {
      const a = T[i][e];
      if (a <= EPS) continue;
      const q = T[i][W - 1] / a;
      if (q < ratio - 1e-12 || (q <= ratio + 1e-12 && r >= 0 && basis[i] < basis[r])) { ratio = q; r = i; }
    }
    if (r < 0) return null; // unbounded; cannot happen with the rows used here
    const pr = T[r], pv = pr[e];
    for (let j = 0; j < W; j++) pr[j] /= pv;
    for (let i = 0; i < m; i++) {
      if (i === r) continue;
      const row = T[i], f = row[e];
      if (f !== 0) for (let j = 0; j < W; j++) row[j] -= f * pr[j];
    }
    const f = z[e];
    for (let j = 0; j < W; j++) z[j] -= f * pr[j];
    basis[r] = e;
  }
  return null;
}

// ── The plan ────────────────────────────────────────────────────────────────
// input: { workers (toolWorkersFromModel), boxesPerDay (null = Σ worker luck), steelPrice,
//          stockScraps, stockDays, maxTier, minSwapGainDay }
export function planToolEconomy(input = {}) {
  const workers = Array.isArray(input.workers) ? input.workers : [];
  const steelPrice = Math.max(0, num(input.steelPrice, 0));
  const maxTier = Math.min(6, Math.max(1, Math.round(num(input.maxTier, 6))));
  const boxesFromLuck = workers.reduce((s, w) => s + num(w.boxesPerDay, 0), 0);
  const boxesPerDay = input.boxesPerDay != null && Number.isFinite(input.boxesPerDay) ? Math.max(0, input.boxesPerDay) : boxesFromLuck;
  const scrapIncome = boxesPerDay * EXPECTED_BOX_SCRAP;
  const stockScraps = Math.max(0, num(input.stockScraps, 0));
  const stockDays = Math.max(0, num(input.stockDays, 0));
  const stockPerDay = stockDays > 0 ? stockScraps / stockDays : 0;
  const budget = scrapIncome + stockPerDay;
  const life = w => (w.hours > 0 ? w.hours / TOOL_LIFE_HOURS : 0); // tools worn out per day

  // 1. The LP. Variables: x(w,t) = share of worker w's time on a tier-t tool (only where holding it
  //    gains anything), then craft(t) = tier-t tools crafted per day. Rows: Σ_t x(w,t) ≤ 1 per worker;
  //    Σ x(w,t)·2b_t·L_w ≤ scrap budget; Σ_w x(w,t)·L_w − craft(t) ≤ tier-t tools from boxes per day.
  const vars = [];
  workers.forEach((w, i) => {
    if (!(w.hours > 0)) return;
    for (let t = 1; t <= maxTier; t++) {
      const gain = w.valuePct * holdGainPct(w, tierMeanPct(t));
      if (gain > 1e-9) vars.push({ i, t, gain });
    }
  });
  const nx = vars.length, nVar = nx + maxTier;
  const cost = [...vars.map(v => v.gain), ...TOOL_TIERS.slice(0, maxTier).map(d => -steelPrice * d.craftSteel)];
  const rows = [], rhs = [];
  const workerRow = new Map();
  vars.forEach((v, j) => {
    if (!workerRow.has(v.i)) { workerRow.set(v.i, rows.length); rows.push(new Array(nVar).fill(0)); rhs.push(1); }
    rows[workerRow.get(v.i)][j] = 1;
  });
  const scrapRow = rows.length;
  rows.push([...vars.map(v => tierDef(v.t).bonusScrap * life(workers[v.i])), ...new Array(maxTier).fill(0)]);
  rhs.push(budget);
  const supplyRow = rows.length;
  for (let t = 1; t <= maxTier; t++) {
    const row = new Array(nVar).fill(0);
    vars.forEach((v, j) => { if (v.t === t) row[j] = life(workers[v.i]); });
    row[nx + t - 1] = -1;
    rows.push(row);
    rhs.push(boxesPerDay * tierDef(t).drop);
  }
  const lp = nx ? simplexMax(cost, rows, rhs) : null;
  const solved = !nx || !!lp;
  const share = workers.map(() => new Array(maxTier + 1).fill(0)); // [no tool, tier 1 … maxTier]
  if (lp) vars.forEach((v, j) => { share[v.i][v.t] = Math.min(1, Math.max(0, lp.x[j])); });
  for (const s of share) s[0] = Math.max(0, 1 - s.reduce((a, b, k) => a + (k ? b : 0), 0));
  const lambda = lp ? Math.max(0, lp.y[scrapRow]) : 0;
  const mu = TOOL_TIERS.map((d, k) => (lp && k < maxTier ? Math.max(0, lp.y[supplyRow + k]) : 0));

  // 2. Per worker and per tier.
  const tierAgg = TOOL_TIERS.map(d => ({
    tier: d.tier, workers: 0, toolsPerDay: 0, supplyPerDay: boxesPerDay * d.drop,
    keptPerDay: 0, craftPerDay: 0, dismantleFreshPerDay: 0, steelPerDay: 0,
    supplyValue: 0, foundToolValue: 0, rerollKeepFrom: null, valueLifeSum: 0, valueLifeWeight: 0,
  }));
  let gainPerDay = 0, scrapUsePerDay = 0;
  const planWorkers = workers.map((w, i) => {
    const L = life(w);
    const parts = [];
    let g = 0, sc = 0;
    for (let t = 1; t <= maxTier; t++) {
      const s = share[i][t];
      if (s <= 1e-6) continue;
      parts.push({ tier: t, share: s });
      g += s * w.valuePct * holdGainPct(w, tierMeanPct(t));
      sc += s * tierDef(t).bonusScrap * L;
      const a = tierAgg[t - 1];
      a.workers += s;
      a.toolsPerDay += s * L;
      if (L > 0) { a.valueLifeSum += s * w.valuePct / L; a.valueLifeWeight += s; }
    }
    if (parts.length && share[i][0] > 1e-6) parts.push({ tier: 0, share: share[i][0] });
    parts.sort((a, b) => b.share - a.share || b.tier - a.tier);
    gainPerDay += g;
    scrapUsePerDay += sc;
    const target = parts.length ? parts[0].tier : 0;
    const tdef = tierDef(target);
    return {
      id: w.id, name: w.name, firmId: w.firmId, itemCode: w.itemCode, valuePct: w.valuePct,
      handy: w.handy, improviser: w.improviser, scavenger: w.scavenger, hours: w.hours,
      target, mix: parts.length > 1 ? parts : null,
      gainPerDay: g, scrapPerDay: sc,
      // Below this roll a fresh tool of the target tier is worth dismantling and crafting again.
      rerollBelow: tdef && L > 0 ? rerollKeepFrom(target, w.valuePct / L, tdef.craftSteel * steelPrice) : null,
      tool: w.tool,
    };
  });
  let steelPerDay = 0;
  for (const a of tierAgg) {
    const d = tierDef(a.tier);
    a.keptPerDay = Math.min(a.supplyPerDay, a.toolsPerDay);
    a.craftPerDay = Math.max(0, a.toolsPerDay - a.supplyPerDay);
    a.dismantleFreshPerDay = Math.max(0, a.supplyPerDay - a.toolsPerDay);
    a.steelPerDay = a.craftPerDay * d.craftSteel;
    // A found tool of this tier: its scraps at the shadow price, plus the steel it saves.
    a.supplyValue = mu[a.tier - 1];
    a.foundToolValue = lambda * d.craftScrap + a.supplyValue;
    a.rerollKeepFrom = a.valueLifeWeight > 0
      ? rerollKeepFrom(a.tier, a.valueLifeSum / a.valueLifeWeight, d.craftSteel * steelPrice) : null;
    steelPerDay += a.steelPerDay;
  }
  const steelCostPerDay = steelPerDay * steelPrice;

  // 3. Value of one more toolbox: its expected scraps at the shadow price plus the expected steel
  // its tool saves where that tier is still crafted (the supply rows' duals).
  const steelSavedPerBox = TOOL_TIERS.reduce((s, d, k) => s + d.drop * mu[k], 0);
  const boxValue = lambda * EXPECTED_BOX_SCRAP + steelSavedPerBox;

  // 4. Every worker on one tier: the sweet-spot table.
  const working = workers.filter(w => w.hours > 0);
  const toolsNeedAll = working.reduce((s, w) => s + life(w), 0);
  const uniform = TOOL_TIERS.slice(0, maxTier).map(d => {
    const scrap = d.bonusScrap * toolsNeedAll;
    const gain = working.reduce((s, w) => s + w.valuePct * holdGainPct(w, tierMeanPct(d.tier)), 0);
    const steel = Math.max(0, toolsNeedAll - boxesPerDay * d.drop) * d.craftSteel;
    return {
      tier: d.tier, scrapPerDay: scrap, coverage: scrap > 0 ? budget / scrap : Infinity,
      gainPerDay: gain, steelPerDay: steel, netPerDay: gain - steel * steelPrice,
    };
  });
  let selfSufficientTier = 0;
  for (const u of uniform) if (u.coverage >= 1 - 1e-9) selfSufficientTier = u.tier;

  // 5. Today: the tools in use, broken tools and the free reshuffle of the working ones.
  let curScrapPerDay = 0, curGainPerDay = 0, broken = 0, withTool = 0;
  for (const w of workers) {
    if (!w.tool) continue;
    if (w.tool.broken) { broken++; continue; }
    withTool++;
    const d = tierDef(w.tool.tier);
    if (d) curScrapPerDay += d.bonusScrap * life(w);
    curGainPerDay += w.valuePct * holdGainPct(w, w.tool.rolled) * (w.hours > 0 ? 1 : 0);
  }
  const minAction = Math.max(0, num(input.minSwapGainDay, 0.05));
  const swaps = planToolSwaps(workers, { minGainDay: minAction, scrapPrice: lambda, supplyValue: mu });

  // 6. Per worker: the tool after the reshuffle against the plan. A tool already held needs no
  // steel, but it wears off its scraps (λ) and, kept as a spare, would stand in for a tool of its
  // tier (μ). It stays until it breaks unless the target tier beats it by the minimum gain per
  // action; switching early wastes nothing, because dismantling returns the unused rest.
  const netHold = (w, tier, pct) => w.valuePct * holdGainPct(w, pct)
    - life(w) * (lambda * (tierDef(tier)?.bonusScrap || 0) + (mu[tier - 1] || 0));
  for (const pw of planWorkers) {
    const id = String(pw.id);
    pw.gets = swaps.moves.find(m => String(m.to) === id) || null;
    pw.gives = swaps.moves.find(m => String(m.from) === id) || null;
    const after = swaps.toolAfter.get(pw.id) || null;
    const afterTier = after ? after.tier : 0;
    const targets = pw.mix ? pw.mix.map(x => x.tier) : [pw.target];
    let action;
    if (!(pw.hours > 0)) action = "paused";
    else if (pw.tool?.broken && !pw.gets) action = pw.target > 0 ? "broken" : "brokenDrop";
    else if (targets.includes(afterTier)) action = afterTier ? "fits" : "none";
    else if (!after) action = "give";
    else {
      const keep = netHold(pw, afterTier, after.rolled);
      const next = pw.target > 0 ? netHold(pw, pw.target, tierMeanPct(pw.target)) : 0;
      if (next - keep > minAction + 1e-9) {
        action = pw.target === 0 ? "remove" : afterTier < pw.target ? "up" : "down";
        pw.switchGainPerDay = next - keep;
        pw.oldTool = (mu[afterTier - 1] || 0) > 1e-9 ? "spare" : "dismantle";
      } else action = "later";
    }
    pw.toolAfter = after;
    pw.action = action;
  }

  return {
    solved, boxesPerDay, boxesFromLuck, scrapIncome, stockPerDay, budget,
    expectedBoxScrap: EXPECTED_BOX_SCRAP, expectedBoxPct: EXPECTED_BOX_PCT,
    toolsNeedPerDay: toolsNeedAll,
    lambda, binding: lambda > 1e-9, boxValue, steelSavedPerBox,
    luckPointPerDay: 24 * TOOLBOX_PER_LUCK_HOUR * boxValue,
    workers: planWorkers,
    tiers: tierAgg,
    gainPerDay, scrapUsePerDay, surplusPerDay: Math.max(0, budget - scrapUsePerDay),
    steelPerDay, steelCostPerDay, netGainPerDay: gainPerDay - steelCostPerDay,
    uniform, selfSufficientTier,
    current: { scrapPerDay: curScrapPerDay, gainPerDay: curGainPerDay, withTool, broken, workers: workers.length },
    swaps,
  };
}
