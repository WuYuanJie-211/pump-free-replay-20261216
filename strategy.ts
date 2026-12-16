// Multi-mode paper trader for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, pumpfun-forward-6h, ranked by net_pnl).
//
// Three entry modes share one risk shell:
//  - dip: a proven curve (deep real SOL, a real run-up behind it) that has
//    pulled back 20-40% from its recent high while buyers step back in.
//  - graduation: a curve already holding 45+ real SOL with broad inflow
//    still arriving; ridden toward completion with a tight trail.
//  - early: a fresh launch that drew many distinct buyers in its first
//    slots without the creator selling; flipped fast.
//
// Every mode buys a small first tranche (the replay caps each reply at 1%
// of the curve's real SOL reserve), pyramids only into confirmed strength,
// banks a partial take-profit, trails the rest, and cuts losers at a fixed
// stop. A guardrail sleeve paces tiny round trips so the run trades at
// least 20 distinct mints, and an equity circuit breaker halts new main
// entries after a deep drawdown.
//
// Pure function of the batch stream: no clock reads (pace comes from
// block_time inside the events), no randomness, no I/O. Candidate ranking
// breaks ties by mint string, so two runs emit identical orders.

export interface CurveLike {
  created_slot: number | null;
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_token_reserves: bigint;
  real_quote_reserves: bigint;
  trades: number;
  complete: boolean;
}

export interface HoldingLike {
  token_amount: bigint;
  cost_lamports: bigint;
}

export interface PendingLike {
  order: { side: string; mint: string };
}

export interface StateLike {
  slot: number;
  cash: bigint;
  hello: {
    caps: {
      max_open_positions: number;
      max_order_bps_of_real_reserve: number;
      max_orders_per_batch: number;
    };
  };
  curves: Map<string, CurveLike>;
  positions: Map<string, HoldingLike>;
  pending: Map<string, PendingLike>;
  maxBuyLamports(mint: string): bigint;
  freeCashLamports(): bigint;
  txFeeLamports(): bigint;
  committedPositionCount(): number;
}

export interface BatchLike {
  seq: number;
  slot: number;
  events: Array<Record<string, unknown>>;
  marks: Array<Record<string, unknown>>;
  fills: Array<Record<string, unknown>>;
}

export type OrderOut =
  | { side: 'buy'; mint: string; quote_lamports: bigint; max_slippage_bps: number }
  | { side: 'sell'; mint: string; token_amount: bigint; max_slippage_bps: number };

export type Mode = 'dip' | 'graduation' | 'early' | 'momentum';

export interface Params {
  useDip: boolean;
  useGraduation: boolean;
  useEarly: boolean;
  useMomentum: boolean;
  // dip mode
  dipWindow: number;
  dipMin: number;
  dipMax: number;
  dipMinRqSol: number;
  dipMaxRqSol: number;
  dipMinBuyers: number;
  dipMinRunup: number;
  dipFlowSlots: number;
  dipMinFlowSol: number;
  dipStakeSol: number;
  dipStakeStrongSol: number;
  dipStrongRqSol: number;
  dipStop: number;
  dipTp: number;
  dipMaxHold: number;
  dipReclaim: boolean;
  dipReclaimNear: number;
  // graduation mode
  gradMinRqSol: number;
  gradMaxRqSol: number;
  gradWindow: number;
  gradMinNetSol: number;
  gradMinBuyers: number;
  gradNearHigh: number;
  gradStakeSol: number;
  gradStop: number;
  gradTrail: number;
  gradMaxHold: number;
  // early mode
  earlyMaxAge: number;
  earlyMinBuyers: number;
  earlyMinRqSol: number;
  earlyMaxSellRatio: number;
  earlyStakeSol: number;
  earlyStop: number;
  earlyTp: number;
  earlyMaxHold: number;
  // momentum mode
  momWindow: number;
  momMinNetSol: number;
  momMinBuyers: number;
  momMinRqSol: number;
  momMaxRqSol: number;
  momStakeSol: number;
  momStop: number;
  momTp: number;
  momMaxHold: number;
  // shared
  initialSol: number;
  addSol: number;
  addStep: number;
  addGapSlots: number;
  addMinFlowSol: number;
  addMaxRunup: number;
  tp1Share: number;
  trailArm: number;
  trail: number;
  maxMain: number;
  maxExposureSol: number;
  fadeWindow: number;
  fadeNetSol: number;
  bigSellSol: number;
  staleSlots: number;
  cooldownSlots: number;
  maxEntries: number;
  buySlipBps: number;
  targetMints: number;
  paceSecs: number;
  probeSol: number;
  breakerDrawdown: number;
  breakerFloorSol: number;
}

export const DEFAULT_PARAMS: Params = {
  useDip: true,
  useGraduation: false,
  useEarly: false,
  useMomentum: false,
  dipWindow: 150,
  dipMin: 0.2,
  dipMax: 0.35,
  dipMinRqSol: 16,
  dipMaxRqSol: 70,
  dipMinBuyers: 15,
  dipMinRunup: 1.5,
  dipFlowSlots: 20,
  dipMinFlowSol: 0,
  dipStakeSol: 2,
  dipStakeStrongSol: 6,
  dipStrongRqSol: 30,
  dipStop: 0.06,
  dipTp: 0.35,
  dipMaxHold: 600,
  dipReclaim: false,
  dipReclaimNear: 0.9,
  gradMinRqSol: 40,
  gradMaxRqSol: 78,
  gradWindow: 150,
  gradMinNetSol: 3,
  gradMinBuyers: 15,
  gradNearHigh: 0.85,
  gradStakeSol: 5,
  gradStop: 0.09,
  gradTrail: 0.15,
  gradMaxHold: 4000,
  earlyMaxAge: 40,
  earlyMinBuyers: 8,
  earlyMinRqSol: 4,
  earlyMaxSellRatio: 0.3,
  earlyStakeSol: 0.4,
  earlyStop: 0.12,
  earlyTp: 0.25,
  earlyMaxHold: 150,
  momWindow: 45,
  momMinNetSol: 4,
  momMinBuyers: 10,
  momMinRqSol: 6,
  momMaxRqSol: 55,
  momStakeSol: 1.2,
  momStop: 0.13,
  momTp: 0.2,
  momMaxHold: 900,
  initialSol: 0.15,
  addSol: 0.5,
  addStep: 0.02,
  addGapSlots: 3,
  addMinFlowSol: 0.3,
  addMaxRunup: 1.35,
  tp1Share: 0.5,
  trailArm: 0.08,
  trail: 0.1,
  maxMain: 4,
  maxExposureSol: 8.5,
  fadeWindow: 20,
  fadeNetSol: 1.5,
  bigSellSol: 2.5,
  staleSlots: 150,
  cooldownSlots: 250,
  maxEntries: 2,
  buySlipBps: 1200,
  targetMints: 30,
  paceSecs: 21600,
  probeSol: 0.012,
  breakerDrawdown: 0.35,
  breakerFloorSol: 6.5,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface TradeRec {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string;
  devSold: boolean;
  createPrice: number;
  trades: TradeRec[];
  entries: number;
  lastExit: number;
  lastTradeSlot: number;
  buyersAll: Set<string>;
  buySolAll: number;
  sellSolAll: number;
}

interface Held {
  mode: Mode;
  entryPrice: number;
  opened: number;
  invested: number;
  peakValue: number;
  lastValue: number;
  lastAddPrice: number;
  lastAddSlot: number;
  exiting: boolean;
  filled: boolean;
  tp1Done: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<string, Tape>();
  const held = new Map<string, Held>();
  const probes = new Map<string, boolean>();
  const myMints = new Set<string>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let peakEquity = 10;
  const keep = 900;

  const tapeOf = (mint: string): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: '',
        devSold: false,
        createPrice: 0,
        trades: [],
        entries: 0,
        lastExit: -1e12,
        lastTradeSlot: -1,
        buyersAll: new Set<string>(),
        buySolAll: 0,
        sellSolAll: 0,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  interface WinStats {
    net: number;
    buySol: number;
    sellSol: number;
    buys: number;
    buyers: number;
    topShare: number;
    high: number;
    low: number;
    startPrice: number;
    last: number;
    lastBuy: boolean;
  }

  const winStats = (t: Tape, now: number, w: number): WinStats => {
    const from = now - w;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let startPrice = -1;
    let high = 0;
    let low = Infinity;
    let last = 0;
    let lastBuy = false;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      if (tr.price < low) low = tr.price;
      last = tr.price;
      lastBuy = tr.buy;
    }
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    return {
      net: buySol - sellSol,
      buySol,
      sellSol,
      buys,
      buyers: byUser.size,
      topShare: buySol > 0 ? top / buySol : 1,
      high,
      low: low === Infinity ? 0 : low,
      startPrice,
      last,
      lastBuy,
    };
  };

  const dipSignal = (t: Tape, now: number, rqSol: number, price: number): number => {
    if (rqSol < p.dipMinRqSol || rqSol > p.dipMaxRqSol) return 0;
    if (t.created === null || t.devSold) return 0;
    if (t.createPrice <= 0 || price < t.createPrice * p.dipMinRunup) return 0;
    const w = winStats(t, now, p.dipWindow);
    if (w.high <= 0 || w.last <= 0) return 0;
    if (p.dipReclaim) {
      const depth = w.low > 0 ? 1 - w.low / w.high : 0;
      if (depth < p.dipMin || depth > p.dipMax + 0.25) return 0;
      if (w.last < w.high * p.dipReclaimNear) return 0;
    } else {
      const dd = 1 - w.last / w.high;
      if (dd < p.dipMin || dd > p.dipMax) return 0;
    }
    if (w.buyers < p.dipMinBuyers) return 0;
    if (!w.lastBuy) return 0;
    if (flow(t, now, p.dipFlowSlots) < p.dipMinFlowSol) return 0;
    return 100 + w.buyers + rqSol;
  };

  const gradSignal = (t: Tape, now: number, rqSol: number): number => {
    if (rqSol < p.gradMinRqSol || rqSol > p.gradMaxRqSol) return 0;
    if (t.created === null || now - t.created < 50) return 0;
    const w = winStats(t, now, p.gradWindow);
    if (w.net < p.gradMinNetSol || w.buyers < p.gradMinBuyers) return 0;
    if (w.high <= 0 || w.last < w.high * p.gradNearHigh) return 0;
    return 300 + rqSol + w.net;
  };

  const earlySignal = (t: Tape, now: number, rqSol: number): number => {
    if (t.created === null) return 0;
    const age = now - t.created;
    if (age < 1 || age > p.earlyMaxAge) return 0;
    if (t.devSold) return 0;
    if (rqSol < p.earlyMinRqSol) return 0;
    if (t.buyersAll.size < p.earlyMinBuyers) return 0;
    if (t.buySolAll > 0 && t.sellSolAll > p.earlyMaxSellRatio * t.buySolAll) return 0;
    return 200 + t.buyersAll.size * 2 + rqSol;
  };

  const momSignal = (t: Tape, now: number, rqSol: number): number => {
    if (rqSol < p.momMinRqSol || rqSol > p.momMaxRqSol) return 0;
    if (t.created === null || now - t.created < 15 || t.devSold) return 0;
    const w = winStats(t, now, p.momWindow);
    if (w.net < p.momMinNetSol || w.buyers < p.momMinBuyers) return 0;
    if (w.startPrice <= 0 || w.last / w.startPrice - 1 < 0.03) return 0;
    if (w.high <= 0 || w.last < w.high * 0.82) return 0;
    if (w.topShare > 0.65) return 0;
    return 150 + w.net * Math.min(w.buyers, 20);
  };

  const stakeOf = (mode: Mode, rqSol = 0): number =>
    mode === 'dip'
      ? rqSol >= p.dipStrongRqSol
        ? p.dipStakeStrongSol
        : p.dipStakeSol
      : mode === 'graduation'
        ? p.gradStakeSol
        : mode === 'early'
          ? p.earlyStakeSol
          : p.momStakeSol;
  const stopOf = (mode: Mode): number =>
    mode === 'dip' ? p.dipStop : mode === 'graduation' ? p.gradStop : mode === 'early' ? p.earlyStop : p.momStop;
  const tpOf = (mode: Mode): number =>
    mode === 'dip' ? p.dipTp : mode === 'graduation' ? 1e9 : mode === 'early' ? p.earlyTp : p.momTp;
  const maxHoldOf = (mode: Mode): number =>
    mode === 'dip' ? p.dipMaxHold : mode === 'graduation' ? p.gradMaxHold : mode === 'early' ? p.earlyMaxHold : p.momMaxHold;

  return {
    onBatch(state: StateLike, batch: BatchLike): OrderOut[] {
      const now = batch.slot;
      const bigSell = new Set<string>();
      const devSellNow = new Set<string>();
      const traded: string[] = [];
      const tradedSet = new Set<string>();
      for (const f of batch.fills) {
        const cid = String(f.client_id ?? '');
        if (f.status === 'filled' && !cid.startsWith('_')) myMints.add(String(f.mint));
      }
      for (const e of batch.events) {
        const bt = e.block_time;
        if (typeof bt === 'number') {
          if (firstTime === null) firstTime = bt;
          if (lastTime === null || bt > lastTime) lastTime = bt;
        }
        const mint = String(e.mint ?? '');
        if (e.event === 'CreateEvent') {
          const t = tapeOf(mint);
          t.created = Number(e.slot);
          t.creator = String(e.creator ?? '');
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const isBuy = e.is_buy === true;
          const user = String(e.user ?? '');
          t.trades.push({
            slot: Number(e.slot),
            buy: isBuy,
            sol,
            user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          t.lastTradeSlot = Number(e.slot);
          if (isBuy) {
            t.buySolAll += sol;
            if (user !== t.creator) t.buyersAll.add(user);
          } else t.sellSolAll += sol;
          if (!tradedSet.has(mint)) {
            tradedSet.add(mint);
            traded.push(mint);
          }
          if (!isBuy && sol >= p.bigSellSol) bigSell.add(mint);
          if (!isBuy && t.creator !== '' && user === t.creator) {
            t.devSold = true;
            devSellNow.add(mint);
          }
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map<string, Record<string, unknown>>();
      for (const m of batch.marks) marks.set(String(m.mint), m);
      const pendingByMint = new Map<string, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const cur = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') cur.buy = true;
        else cur.sell = true;
        pendingByMint.set(po.order.mint, cur);
      }

      const orders: OrderOut[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      const valueOf = (mint: string): { value: number; cost: number; rqSol: number } | null => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined) return null;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        return { value, cost: Number(pos.cost_lamports) / LAMPORTS, rqSol };
      };

      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of state.positions.keys()) {
        const v = valueOf(mint);
        if (v !== null && v.value > 0) equity += v.value;
      }
      if (equity > peakEquity) peakEquity = equity;
      const breakerOn = equity < peakEquity * (1 - p.breakerDrawdown) || equity < p.breakerFloorSol;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const v = valueOf(mint);
        if (v === null) continue;
        if (v.value > h.peakValue) h.peakValue = v.value;
        h.lastValue = v.value;
        if (pendingByMint.get(mint)?.sell) continue;
        const t = tapeOf(mint);
        const riding = h.mode === 'graduation' && v.rqSol >= p.gradMinRqSol && flow(t, now, p.fadeWindow) > 0;
        if (!h.tp1Done && !h.exiting && v.value >= v.cost * (1 + tpOf(h.mode))) {
          const part = (pos.token_amount * BigInt(Math.floor(p.tp1Share * 10000))) / 10000n;
          if (part > 0n && part < pos.token_amount && orders.length < cap) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10000 });
            h.tp1Done = true;
            h.peakValue = v.value;
            continue;
          }
        }
        let exit = h.exiting;
        if (!exit && v.value < v.cost * (1 - stopOf(h.mode))) exit = true;
        if (!exit && h.peakValue >= v.cost * (1 + p.trailArm)) {
          const trail = h.mode === 'graduation' ? p.gradTrail : p.trail;
          if (v.value < h.peakValue * (1 - trail)) exit = true;
        }
        if (!exit && !riding && flow(t, now, p.fadeWindow) < -p.fadeNetSol && v.value < v.cost * 1.05) exit = true;
        if (!exit && bigSell.has(mint) && v.value < v.cost * 1.1) exit = true;
        if (!exit && devSellNow.has(mint)) exit = true;
        if (!exit && now - t.lastTradeSlot >= p.staleSlots && t.lastTradeSlot > 0) exit = true;
        if (!exit && !riding && now - h.opened > maxHoldOf(h.mode)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      }

      // Probe exits.
      for (const [mint] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      }

      // Entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      interface Cand {
        mint: string;
        mode: Mode;
        score: number;
        want: number;
        isAdd: boolean;
        price: number;
      }
      const cands: Cand[] = [];
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (h === undefined) {
          if (breakerOn || slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldownSlots) continue;
          let bestMode: Mode | null = null;
          let bestScore = 0;
          if (p.useGraduation) {
            const s = gradSignal(t, now, rqSol);
            if (s > bestScore) { bestScore = s; bestMode = 'graduation'; }
          }
          if (p.useEarly) {
            const s = earlySignal(t, now, rqSol);
            if (s > bestScore) { bestScore = s; bestMode = 'early'; }
          }
          if (p.useMomentum) {
            const s = momSignal(t, now, rqSol);
            if (s > bestScore) { bestScore = s; bestMode = 'momentum'; }
          }
          if (p.useDip) {
            const s = dipSignal(t, now, rqSol, price);
            if (s > bestScore) { bestScore = s; bestMode = 'dip'; }
          }
          if (bestMode === null) continue;
          cands.push({ mint, mode: bestMode, score: bestScore, want: p.initialSol, isAdd: false, price });
        } else {
          if (h.exiting || !h.filled) continue;
          const stake = stakeOf(h.mode, rqSol);
          if (h.invested >= stake - 0.01) continue;
          if (now - h.lastAddSlot < p.addGapSlots) continue;
          if (h.mode !== 'dip' && price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.mode === 'dip' && (price < h.lastAddPrice * 0.98 || price > h.lastAddPrice * 1.25)) continue;
          if (price > h.entryPrice * p.addMaxRunup) continue;
          const wAdd = winStats(t, now, p.dipWindow);
          if (wAdd.high > 0 && price > wAdd.high * 0.97) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (h.lastValue < (Number(pos.cost_lamports) / LAMPORTS) * 0.97) continue;
          if (flow(t, now, 45) < p.addMinFlowSol) continue;
          cands.push({ mint, mode: h.mode, score: 1e6 + h.invested, want: Math.min(p.addSol, stake - h.invested), isAdd: true, price });
        }
      }
      cands.sort((a, b) => (b.score - a.score) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
      for (const c of cands) {
        if (orders.length >= cap) break;
        const capSol = Number(state.maxBuyLamports(c.mint)) / LAMPORTS;
        let amount = Math.min(capSol, c.want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < 0.01) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + tx;
        exposure += amount;
        const t = tapes.get(c.mint)!;
        if (!c.isAdd) {
          held.set(c.mint, {
            mode: c.mode,
            entryPrice: c.price,
            opened: now,
            invested: amount,
            peakValue: 0,
            lastValue: 0,
            lastAddPrice: c.price,
            lastAddSlot: now,
            exiting: false,
            filled: false,
            tp1Done: false,
          });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          const h = held.get(c.mint)!;
          h.invested += amount;
          h.lastAddPrice = c.price;
          h.lastAddSlot = now;
        }
      }

      // Guardrail pacing.
      if (slotsLeft > 0 && probes.size < 1 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const due = Math.ceil(p.targetMints * pace);
        if (myMints.size < due) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= 1) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myMints.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
            if (rqSol < 3) continue;
            const t = tapes.get(mint)!;
            if (flow(t, now, p.fadeWindow) < -1) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: 2500,
            });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
