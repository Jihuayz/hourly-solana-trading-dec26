// Hourly Solana trading bot (Dec 26 sprint): buy the dip, bank it.
//
// The scored window is 72 hourly bars after a warm-up, ranked by
// net PnL, and a prize needs beating buy-and-hold. Where a momentum
// bot chases strength, this one does the opposite trade: it waits
// for a symbol to get statistically cheap against its own last day
// of bars, buys the washout, and banks a small, quick profit when
// the price snaps back toward its mean. In a 72-bar window of
// memecoin hourly bars, those snap-backs happen far more often
// than clean trends.
//
// Every 4 scored bars it measures each symbol's z-score against
// its 24-bar mean and a 14-bar RSI. A dip buy needs z below -1.1
// and RSI under 38 (genuinely oversold), while two knife filters
// keep it out of free-fall: the price must still be above its
// 48-bar mean and down no more than 6% over 24 bars, so the dip
// is a pullback inside an uptrend, never a falling knife. Up to
// four dips are held at equal weight, 88% of equity deployed,
// each leg capped by the venue weight limit and skipped when the
// modelled pool impact exceeds 60 bps.
//
// Exits are the strategy, so they are checked every bar: bank
// +4% without arguing, cut -7% without hoping, and give up on a
// dip that has not worked within 18 bars. If no dip qualifies but
// the tape is broadly rising (most symbols above their 24-bar
// mean), the bot holds the two strongest 24-bar performers as a
// core instead of watching buy-and-hold win from cash.
//
// Guardrails: at least 8 trades are required to rank, so a quiet
// book forces rotations late in the window until fourteen orders
// have been sent. The stops plus the knife filters are what keep
// drawdown inside the 25% guardrail.
//
// Deterministic: no clock, no randomness, no network. Prices are
// compared as scaled bigints from the protocol; only ratios are
// taken as floats, which is exact enough for ranking.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const ENTRY_EVERY = 4; // scored bars between entry checks
const MAX_HOLDS = 4;
const DEPLOY = 0.88; // fraction of equity the book may use
const TAKE_PROFIT = 1.04; // bank a 4% snap-back
const STOP_LOSS = 0.93; // cut a dip down 7% from cost
const MAX_HOLD_BARS = 18; // a dip that has not worked by then is dead
const MAX_IMPACT_BPS = 60n;
const MAX_SLIPPAGE_BPS = 500;
const MIN_ORDERS = 14; // comfortably over the 8-trade guardrail
const FORCE_FROM = 44; // scored bar from which quiet books rotate

/** Close history per symbol, one entry per batch (null = no bar). */
const closes = new Map<string, (bigint | null)[]>();
/** Scored bar at which each held symbol was first seen held. */
const heldSince = new Map<string, number>();
let nextEntry = 0;
let entering: string[] | null = null;
let ordersSent = 0;
let lastForced = -100;

function series(symbol: string): number[] {
  const out: number[] = [];
  for (const c of closes.get(symbol) ?? []) if (c !== null) out.push(Number(c));
  return out;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

interface Stats {
  symbol: string;
  z: number;
  rsi: number;
  ret24: number;
  aboveMean: boolean;
  dip: boolean;
}

/** Oversold statistics for one symbol, or null without enough bars. */
function stats(symbol: string): Stats | null {
  const px = series(symbol);
  if (px.length < 16) return null;
  const last = px[px.length - 1];
  const day = px.slice(-Math.min(24, px.length));
  const sma24 = mean(day);
  const variance = mean(day.map((p) => (p - sma24) * (p - sma24)));
  const sd = Math.sqrt(variance);
  const z = sd > 0 ? (last - sma24) / sd : 0;
  // 14-bar RSI from average gains and losses.
  let gains = 0;
  let losses = 0;
  const look = Math.min(14, px.length - 1);
  for (let i = px.length - look; i < px.length; i++) {
    const change = px[i] / px[i - 1] - 1;
    if (change > 0) gains += change;
    else losses -= change;
  }
  const rsi = losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);
  const ret24 = px.length > 24 ? last / px[px.length - 25] - 1 : last / px[0] - 1;
  const sma48 = mean(px.slice(-Math.min(48, px.length)));
  // Knife filters: oversold, yes; in free-fall, no.
  const dip = z < -1.1 && rsi < 38 && last > sma48 && ret24 > -0.06;
  return { symbol, z, rsi, ret24, aboveMean: last > sma24, dip };
}

/**
 * Names to buy now, best first: deepest dips when any qualify,
 * otherwise a two-name momentum core in a broadly rising tape,
 * otherwise nothing (cash beats buy-and-hold in a falling tape).
 */
function candidates(state: BarsState): string[] {
  const all = state.hello.symbols
    .map(({ symbol }) => stats(symbol))
    .filter((x): x is Stats => x !== null);
  const dips = all
    .filter((x) => x.dip && !state.positions.has(x.symbol))
    .sort((a, b) => a.z - b.z)
    .map((x) => x.symbol);
  if (dips.length > 0) return dips;
  const rising = all.filter((x) => x.aboveMean).length;
  if (all.length > 0 && rising >= Math.ceil(all.length / 2) && mean(all.map((x) => x.ret24)) > 0) {
    return all
      .filter((x) => !state.positions.has(x.symbol) && x.ret24 > 0)
      .sort((a, b) => b.ret24 - a.ret24)
      .slice(0, 2)
      .map((x) => x.symbol);
  }
  return [];
}

/**
 * Last-resort rotation target for the trade-count guardrail: the
 * strongest 24-bar performer not already held, whatever the tape.
 * Only used late in the window when the book has been too quiet;
 * the position is one equal-weight leg and the exits still apply.
 */
function forcedCandidate(state: BarsState): string[] {
  const ranked = state.hello.symbols
    .map(({ symbol }) => stats(symbol))
    .filter((x): x is Stats => x !== null && !state.positions.has(x.symbol))
    .sort((a, b) => b.ret24 - a.ret24);
  return ranked.length > 0 ? [ranked[0].symbol] : [];
}

function buys(state: BarsState, want: string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const slots = Math.min(MAX_HOLDS, caps.max_open_positions) - state.positions.size;
  const chosen = want.slice(0, Math.max(0, Math.min(slots, caps.max_orders_per_bar)));
  if (chosen.length === 0) return [];
  // Equal weight across the whole book, not just the new buys.
  const bookSize = state.positions.size + chosen.length;
  const target = (BigInt(Math.round((DEPLOY / bookSize) * 10_000)) * state.equity) / BPS;
  const orders: BuyInput[] = [];
  let cashLeft = state.cash;
  for (const symbol of chosen) {
    if (state.close(symbol) === null || state.positions.has(symbol)) continue;
    const room = state.weightRoom(symbol);
    let spend = target;
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend <= 0n || spend < BigInt(fees.min_notional_quote_units)) continue;
    const impact = state.impactBps(symbol, spend);
    if (impact !== null && impact > MAX_IMPACT_BPS) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= spend;
  }
  return orders;
}

function sellAll(state: BarsState, symbols: string[]): OrderInput[] {
  return symbols
    .filter((s) => state.positions.has(s))
    .slice(0, state.hello.caps.max_orders_per_bar)
    .map((symbol) => ({
      side: 'sell' as const,
      symbol,
      qty: state.positions.get(symbol)!.qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    }));
}

/** Positions the every-bar exits want sold right now. */
function exits(state: BarsState, elapsed: number): string[] {
  const out: string[] = [];
  for (const [symbol, p] of state.positions) {
    if (!heldSince.has(symbol)) heldSince.set(symbol, elapsed);
    const value = state.value(symbol, p.qty);
    if (value <= 0n || p.cost <= 0n) continue;
    const ratio = Number(value) / Number(p.cost);
    const heldBars = elapsed - (heldSince.get(symbol) ?? elapsed);
    if (ratio >= TAKE_PROFIT || ratio <= STOP_LOSS) out.push(symbol);
    else if (heldBars >= MAX_HOLD_BARS && ratio < 1.01) out.push(symbol);
  }
  for (const symbol of [...heldSince.keys()]) {
    if (!state.positions.has(symbol)) heldSince.delete(symbol);
  }
  return out;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const list = closes.get(symbol) ?? [];
      list.push(state.close(symbol));
      closes.set(symbol, list);
    }
    if (state.warmingUp) return [];
    const elapsed = batch.seq - state.warmupBars;

    const finish = (orders: OrderInput[]): OrderInput[] => {
      ordersSent += orders.length;
      return orders;
    };

    if (entering !== null) {
      const want = entering;
      entering = null;
      return finish(buys(state, want));
    }

    const done = exits(state, elapsed);
    if (done.length > 0) return finish(sellAll(state, done));

    // Late-window trade-count guardrail: rotate the weakest holding
    // into the best fresh candidate until enough orders are sent.
    if (elapsed >= FORCE_FROM && elapsed <= 68 && ordersSent < MIN_ORDERS && elapsed - lastForced >= 3) {
      lastForced = elapsed;
      const fresh = candidates(state).length > 0 ? candidates(state) : forcedCandidate(state);
      if (state.positions.size > 0 && fresh.length > 0) {
        let weakest = '';
        let worst = Infinity;
        for (const [symbol, p] of state.positions) {
          const ratio = p.cost > 0n ? Number(state.value(symbol, p.qty)) / Number(p.cost) : 1;
          if (ratio < worst) {
            worst = ratio;
            weakest = symbol;
          }
        }
        entering = fresh;
        return finish(sellAll(state, [weakest]));
      }
      if (fresh.length > 0) return finish(buys(state, fresh));
      if (state.positions.size > 0) {
        // Nothing fresh to rotate into: bank the book and re-enter
        // next check, which still counts toward the trade guardrail.
        return finish(sellAll(state, [...state.positions.keys()].slice(0, 1)));
      }
    }

    if (elapsed < nextEntry) return [];
    nextEntry = elapsed + ENTRY_EVERY;
    return finish(buys(state, candidates(state)));
  },
});
