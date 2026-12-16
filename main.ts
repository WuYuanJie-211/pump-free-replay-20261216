// Entrypoint for the pump.fun 6h paper replay (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts`. This file speaks the replay wire
// protocol directly: it reads one JSON line at a time from stdin (hello,
// then one batch per slot, then done), keeps the account, curve reserves
// and in-flight orders current, asks the strategy in strategy.ts for the
// orders to send, and writes exactly one reply line per batch to stdout.
// Diagnostics, if any, go to stderr; stdout carries replies only.
//
// Determinism: nothing here reads the clock, the environment or a random
// source. Client ids are assigned in order (o1, o2, ...), maps iterate in
// insertion order, and amounts are written as canonical decimal strings,
// so two executions of the same batch stream produce byte-identical
// replies.

import { createStrategy, DEFAULT_PARAMS, type CurveLike, type HoldingLike, type OrderOut, type PendingLike } from './strategy.ts';

const BPS = 10000n;

interface Hello {
  type: 'hello';
  protocol: string;
  seed: string;
  capital: { lamports: string };
  caps: {
    max_open_positions: number;
    max_order_bps_of_real_reserve: number;
    max_orders_per_batch: number;
  };
  latency_slots: number;
  fees: { base_fee_lamports: string; priority_fee_lamports: string };
}

interface BatchMsg {
  type: 'batch';
  seq: number;
  slot: number;
  events: Array<Record<string, unknown>>;
  marks: Array<Record<string, unknown>>;
  fills: Array<Record<string, unknown>>;
  account: {
    cash_lamports: string;
    positions: Array<{ mint: string; token_amount: string; cost_lamports: string }>;
  };
}

class ReplayState {
  hello: Hello;
  seq = -1;
  slot = -1;
  cash: bigint;
  readonly positions = new Map<string, HoldingLike>();
  readonly curves = new Map<string, CurveLike & { reserves_slot: number }>();
  readonly pending = new Map<string, PendingLike & { seq: number; decided_slot: number }>();
  private usedIds = new Set<string>();
  private nextId = 1;

  constructor(hello: Hello) {
    this.hello = hello;
    this.cash = BigInt(hello.capital.lamports);
  }

  txFeeLamports(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  maxBuyLamports(mint: string): bigint {
    const c = this.curves.get(mint);
    if (c === undefined || c.complete) return 0n;
    return (c.real_quote_reserves * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / BPS;
  }

  committedPositionCount(): number {
    const mints = new Set<string>(this.positions.keys());
    for (const p of this.pending.values()) if (p.order.side === 'buy') mints.add(p.order.mint);
    return mints.size;
  }

  freeCashLamports(): bigint {
    const tx = this.txFeeLamports();
    let free = this.cash;
    for (const p of this.pending.values()) {
      free -= tx;
      if (p.order.side === 'buy') free -= BigInt((p.order as { quote_lamports: string }).quote_lamports);
    }
    return free;
  }

  clientId(): string {
    for (;;) {
      const id = `o${this.nextId++}`;
      if (!this.usedIds.has(id)) {
        this.usedIds.add(id);
        return id;
      }
    }
  }

  private newCurve(mint: string, created: number | null, slot: number): CurveLike & { reserves_slot: number } {
    const curve: CurveLike & { reserves_slot: number } = {
      created_slot: created,
      virtual_token_reserves: 0n,
      virtual_quote_reserves: 0n,
      real_token_reserves: 0n,
      real_quote_reserves: 0n,
      reserves_slot: slot,
      trades: 0,
      complete: false,
    };
    this.curves.set(mint, curve);
    return curve;
  }

  private setAccount(account: BatchMsg['account']): void {
    this.cash = BigInt(account.cash_lamports);
    this.positions.clear();
    for (const p of account.positions) {
      const tokens = BigInt(p.token_amount);
      if (tokens > 0n) this.positions.set(p.mint, { token_amount: tokens, cost_lamports: BigInt(p.cost_lamports) });
    }
  }

  applyBatch(batch: BatchMsg): void {
    this.seq = batch.seq;
    this.slot = batch.slot;
    for (const f of batch.fills) this.pending.delete(String(f.client_id));
    this.setAccount(batch.account);
    for (const m of batch.marks) {
      const mint = String(m.mint);
      const slot = Number(m.slot);
      const c = this.curves.get(mint);
      if (c !== undefined && slot < c.reserves_slot) continue;
      const curve = c ?? this.newCurve(mint, null, slot);
      curve.virtual_token_reserves = BigInt(String(m.virtual_token_reserves));
      curve.virtual_quote_reserves = BigInt(String(m.virtual_quote_reserves));
      curve.real_token_reserves = BigInt(String(m.real_token_reserves));
      curve.real_quote_reserves = BigInt(String(m.real_quote_reserves));
      curve.reserves_slot = slot;
    }
    for (const e of batch.events) {
      const mint = String(e.mint);
      const slot = Number(e.slot);
      if (e.event === 'CreateEvent') {
        const curve = this.newCurve(mint, slot, slot);
        curve.virtual_token_reserves = BigInt(String(e.virtual_token_reserves));
        curve.virtual_quote_reserves = BigInt(String(e.virtual_quote_reserves));
        curve.real_token_reserves = BigInt(String(e.real_token_reserves));
        curve.real_quote_reserves = 0n;
      } else if (e.event === 'TradeEvent') {
        const curve = this.curves.get(mint) ?? this.newCurve(mint, null, slot);
        curve.virtual_token_reserves = BigInt(String(e.virtual_token_reserves));
        curve.virtual_quote_reserves = BigInt(String(e.virtual_quote_reserves));
        curve.real_token_reserves = BigInt(String(e.real_token_reserves));
        curve.real_quote_reserves = BigInt(String(e.real_quote_reserves));
        curve.reserves_slot = slot;
        curve.trades += 1;
      } else if (e.event === 'CompleteEvent') {
        const curve = this.curves.get(mint) ?? this.newCurve(mint, null, slot);
        curve.complete = true;
      }
    }
  }

  recordOrders(orders: Array<Record<string, unknown>>): void {
    for (const order of orders) {
      const id = String(order.client_id);
      this.usedIds.add(id);
      this.pending.set(id, {
        order: order as PendingLike['order'] & { quote_lamports: string },
        seq: this.seq,
        decided_slot: this.slot,
      });
    }
  }
}

function toWireOrders(state: ReplayState, result: OrderOut[]): Array<Record<string, unknown>> {
  const cap = state.hello.caps.max_orders_per_batch;
  const out: Array<Record<string, unknown>> = [];
  // If the strategy ever returns more orders than the batch cap allows,
  // exits win the room: sells are sent before buys so a position can
  // always be closed, and the buys that do not fit are dropped.
  const ordered = result.length > cap ? [...result.filter((o) => o.side === 'sell'), ...result.filter((o) => o.side === 'buy')] : result;
  for (const o of ordered.slice(0, cap)) {
    const client_id = state.clientId();
    if (o.side === 'buy') {
      out.push({
        side: 'buy',
        client_id,
        mint: o.mint,
        quote_lamports: o.quote_lamports.toString(),
        max_slippage_bps: o.max_slippage_bps,
      });
    } else {
      out.push({
        side: 'sell',
        client_id,
        mint: o.mint,
        token_amount: o.token_amount.toString(),
        max_slippage_bps: o.max_slippage_bps,
      });
    }
  }
  return out;
}

async function* readLines(input: AsyncIterable<Uint8Array | string>): AsyncGenerator<string> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: Uint8Array[] = [];
  let size = 0;
  const take = (last: Uint8Array): string => {
    let bytes: Uint8Array = last;
    if (parts.length > 0) {
      bytes = new Uint8Array(size);
      let at = 0;
      for (const p of [...parts, last]) {
        bytes.set(p, at);
        at += p.byteLength;
      }
    }
    parts = [];
    size = 0;
    if (bytes.byteLength > 0 && bytes[bytes.byteLength - 1] === 0x0d) bytes = bytes.subarray(0, bytes.byteLength - 1);
    return decoder.decode(bytes);
  };
  for await (const chunk of input) {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    let start = 0;
    for (;;) {
      const nl = bytes.indexOf(0x0a, start);
      if (nl === -1) break;
      const piece = bytes.subarray(start, nl);
      size += piece.byteLength;
      yield take(piece);
      start = nl + 1;
    }
    if (start < bytes.byteLength) {
      const rest = new Uint8Array(bytes.subarray(start));
      size += rest.byteLength;
      parts.push(rest);
    }
  }
  if (size > 0) yield take(new Uint8Array(0));
}

async function main(): Promise<void> {
  const strategy = createStrategy(DEFAULT_PARAMS);
  let state: ReplayState | null = null;
  for await (const line of readLines(process.stdin)) {
    if (line.trim() === '') continue;
    const msg = JSON.parse(line) as { type?: string };
    if (msg.type === 'hello') {
      const hello = msg as unknown as Hello;
      if (hello.protocol !== 'agent-fun/replay/v2') {
        throw new Error(`unsupported protocol ${String(hello.protocol)}`);
      }
      state = new ReplayState(hello);
    } else if (msg.type === 'batch') {
      if (state === null) throw new Error('batch before hello');
      const batch = msg as unknown as BatchMsg;
      state.applyBatch(batch);
      const orders = toWireOrders(state, strategy.onBatch(state, batch));
      state.recordOrders(orders);
      process.stdout.write(`${JSON.stringify({ type: 'reply', seq: batch.seq, orders })}\n`);
    } else if (msg.type === 'done') {
      return;
    } else {
      throw new Error(`unknown message type ${String(msg.type)}`);
    }
  }
  throw new Error('input ended before done');
}

await main();
