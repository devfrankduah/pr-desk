import type { Ledger } from "./ledger.ts";
import type { DeskModel } from "./models.ts";
import type { LoadedQueue } from "./queue.ts";

/** What every job needs: the queue, a model to ask, and the ledger. */
export type Desk = LoadedQueue & { model: DeskModel; ledger: Ledger };

export type Settled<Value> =
  | { ok: true; value: Value }
  | { ok: false; error: unknown };

export async function settle<Value>(
  work: Promise<Value>,
): Promise<Settled<Value>> {
  try {
    return { ok: true, value: await work };
  } catch (error) {
    return { ok: false, error };
  }
}
