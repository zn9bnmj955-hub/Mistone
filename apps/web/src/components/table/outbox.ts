import { applyChanges, type Change, type Command, type EngineState } from "@orgasport/engine";

/**
 * Sending loop of the scoring table, without React nor browser globals, so it
 * can be tested on its own. The hook (store.ts) gives it the effects.
 *
 * Rules:
 * - the queue is sent in order, one action at a time;
 * - network down, 401, 409 (another device was faster), 429 and 5xx stop the
 *   loop and keep the action at the head of the queue (it is sent again later);
 * - any other refusal (422…) takes the action out of the queue into "failed"
 *   and reloads the state;
 * - an accepted action whose changes are known is applied to the local copy;
 *   otherwise (already received earlier = "duplicate", or unexpected version)
 *   the state is reloaded from the server, so nothing disappears from the screen.
 */

export interface QueuedOp {
  clientOpId: string;
  at: string;
  command: Command;
}

export type ErrorDetails = Record<string, string | number>;

export interface FailedOp {
  op: QueuedOp;
  code: string;
  details?: ErrorDetails;
}

export interface CommandResponseBody {
  ok?: boolean;
  version?: number;
  changes?: Change[];
  duplicate?: boolean;
  error?: { code: string; details?: ErrorDetails };
}

/** Result of one POST: `null` = the network did not answer. */
export type SendResult = { status: number; body: CommandResponseBody } | null;

export interface LocalCopy {
  version: number;
  state: EngineState;
}

export interface OutboxEffects {
  getQueue(): QueuedOp[];
  setQueue(q: QueuedOp[]): void;
  getLocal(): LocalCopy | null;
  setLocal(next: LocalCopy): void;
  send(op: QueuedOp): Promise<SendResult>;
  reload(): Promise<void>;
  setOnline(online: boolean): void;
  onUnauthorized(): void;
  onFailed(failed: FailedOp): void;
}

export type FlushOutcome = "done" | "offline" | "unauthorized" | "retry";

/** Status codes for which the action stays queued and is sent again later. */
export function isRetryable(status: number): boolean {
  return status === 409 || status === 429 || status >= 500;
}

export async function flushOutbox(fx: OutboxEffects): Promise<FlushOutcome> {
  for (;;) {
    const op = fx.getQueue()[0];
    if (!op) return "done";
    const res = await fx.send(op);
    if (!res) {
      fx.setOnline(false);
      return "offline";
    }
    fx.setOnline(true);
    if (res.status === 401) {
      fx.onUnauthorized();
      return "unauthorized";
    }
    if (isRetryable(res.status)) return "retry";
    const body = res.body;
    // Only the confirmed head of the queue leaves it (actions queued meanwhile stay behind).
    fx.setQueue(fx.getQueue().filter((q) => q.clientOpId !== op.clientOpId));
    if (res.status < 200 || res.status >= 300 || !body.ok) {
      fx.onFailed({ op, code: body.error?.code ?? "BAD_REQUEST", details: body.error?.details });
      await fx.reload();
      continue;
    }
    const current = fx.getLocal();
    if (!current) {
      await fx.reload();
      continue;
    }
    const changes = body.changes ?? [];
    if (!body.duplicate && changes.length > 0 && body.version === current.version + 1) {
      fx.setLocal({ version: body.version, state: applyChanges(current.state, changes) });
    } else if (body.duplicate || body.version !== current.version) {
      // Already applied by the server (retry after a lost answer), or another
      // device moved the version: the local copy does not have it, reload.
      await fx.reload();
    }
    // Accepted without any change at the same version (no-op): nothing to do.
  }
}
