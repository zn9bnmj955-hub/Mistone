import { describe, expect, it } from "vitest";
import {
  applyCommand,
  createIdGenerator,
  defaultTournamentConfig,
  rulesFromSport,
  type Command,
  type EngineState,
} from "@orgasport/engine";
import { requireSport } from "@orgasport/sports";
import { flushOutbox, type FailedOp, type LocalCopy, type QueuedOp, type SendResult } from "./outbox";

/** Constat 40: the scoring table's sending loop (order, retries, refusals, duplicates). */

function makeState(): EngineState {
  const sport = requireSport("petanque");
  const state: EngineState = {
    tournament: { id: "t1", status: "check_in", startsAt: null, maxTeams: null, config: defaultTournamentConfig(sport) },
    rules: rulesFromSport(sport),
    teams: {},
    players: {},
    venues: {},
    rounds: {},
    matches: {},
    teamSecrets: {},
    registrations: {},
  };
  for (let i = 1; i <= 3; i++) {
    const id = `team-${i}`;
    state.teams[id] = { id, number: i, name: `Équipe ${i}`, club: null, status: "registered", seed: null, bracket: "main", checkedInAt: null };
  }
  return state;
}

const op = (n: number, cmd?: Command): QueuedOp => ({
  clientOpId: `op-${n}`,
  at: "2026-10-12T12:00:00.000Z",
  command: cmd ?? { type: "team.update", teamId: `team-${n}`, name: `Renommée ${n}` },
});

/** What the server does with an action: the engine's changes on its own state. */
function serverChanges(state: EngineState, q: QueuedOp) {
  return applyCommand(state, q.command, { now: q.at, newId: createIdGenerator(q.clientOpId), seed: q.clientOpId });
}

function harness(queue: QueuedOp[], replies: ((q: QueuedOp) => SendResult)[], serverState?: EngineState) {
  let local: LocalCopy | null = { version: 1, state: makeState() };
  let q = [...queue];
  const sent: string[] = [];
  const failed: FailedOp[] = [];
  const online: boolean[] = [];
  let reloads = 0;
  let unauthorized = 0;
  const fx = {
    getQueue: () => q,
    setQueue: (next: QueuedOp[]) => {
      q = next;
    },
    getLocal: () => local,
    setLocal: (next: LocalCopy) => {
      local = next;
    },
    send: async (o: QueuedOp) => {
      sent.push(o.clientOpId);
      const reply = replies.shift();
      if (!reply) throw new Error("unexpected send");
      return reply(o);
    },
    reload: async () => {
      reloads++;
      if (serverState) local = { version: 9, state: serverState };
    },
    setOnline: (v: boolean) => online.push(v),
    onUnauthorized: () => {
      unauthorized++;
    },
    onFailed: (f: FailedOp) => failed.push(f),
  };
  return {
    fx,
    get queue() {
      return q;
    },
    get local() {
      return local!;
    },
    sent,
    failed,
    online,
    get reloads() {
      return reloads;
    },
    get unauthorized() {
      return unauthorized;
    },
  };
}

const accepted = (version: number) => (q: QueuedOp): SendResult => ({
  status: 200,
  body: { ok: true, version, changes: serverChanges(makeState(), q).changes, duplicate: false },
});

describe("scoring table outbox", () => {
  it("sends in order and applies the confirmed changes to the local copy", async () => {
    const h = harness([op(1), op(2), op(3)], [accepted(2), accepted(3), accepted(4)]);
    expect(await flushOutbox(h.fx)).toBe("done");
    expect(h.sent).toEqual(["op-1", "op-2", "op-3"]);
    expect(h.queue).toEqual([]);
    expect(h.local.version).toBe(4);
    expect(h.local.state.teams["team-2"]!.name).toBe("Renommée 2");
    expect(h.reloads).toBe(0);
  });

  it("keeps the action at the head of the queue on 409 and sends it again on the next flush", async () => {
    const h = harness([op(1), op(2)], [() => ({ status: 409, body: {} }), accepted(2), accepted(3)]);
    expect(await flushOutbox(h.fx)).toBe("retry");
    expect(h.queue.map((q) => q.clientOpId)).toEqual(["op-1", "op-2"]);
    expect(h.failed).toEqual([]);
    expect(await flushOutbox(h.fx)).toBe("done");
    expect(h.sent).toEqual(["op-1", "op-1", "op-2"]);
    expect(h.queue).toEqual([]);
  });

  it("keeps the queue when the network is down, on 429 and on 5xx", async () => {
    for (const reply of [() => null, () => ({ status: 429, body: {} }), () => ({ status: 503, body: {} })]) {
      const h = harness([op(1)], [reply]);
      const outcome = await flushOutbox(h.fx);
      expect(outcome).toBe(reply() === null ? "offline" : "retry");
      expect(h.queue).toHaveLength(1);
    }
  });

  it("stops without losing anything on 401", async () => {
    const h = harness([op(1)], [() => ({ status: 401, body: {} })]);
    expect(await flushOutbox(h.fx)).toBe("unauthorized");
    expect(h.unauthorized).toBe(1);
    expect(h.queue).toHaveLength(1);
  });

  it("moves a refused action (422) to « failed », reloads and goes on with the next ones", async () => {
    const h = harness(
      [op(1), op(2)],
      [() => ({ status: 422, body: { ok: false, error: { code: "MATCH_DONE", details: { n: 3 } } } }), accepted(2)],
    );
    expect(await flushOutbox(h.fx)).toBe("done");
    expect(h.failed).toEqual([{ op: op(1), code: "MATCH_DONE", details: { n: 3 } }]);
    expect(h.reloads).toBe(1);
    expect(h.sent).toEqual(["op-1", "op-2"]);
    expect(h.queue).toEqual([]);
  });

  it("reloads the state when the server says « duplicate » (no changes), so the score stays on screen", async () => {
    // The first answer was lost: the server already has the action, at version 2.
    const server = serverChanges(makeState(), op(1)).state;
    const h = harness([op(1)], [() => ({ status: 200, body: { ok: true, version: 2, changes: [], duplicate: true } })], server);
    expect(await flushOutbox(h.fx)).toBe("done");
    expect(h.reloads).toBe(1);
    expect(h.queue).toEqual([]);
    expect(h.local.state.teams["team-1"]!.name).toBe("Renommée 1");
  });

  it("reloads when the version does not follow (another device was in between)", async () => {
    const h = harness([op(1)], [accepted(5)]);
    await flushOutbox(h.fx);
    expect(h.reloads).toBe(1);
  });

  it("does nothing more for an accepted action without any change at the same version", async () => {
    const h = harness([op(1)], [() => ({ status: 200, body: { ok: true, version: 1, changes: [], duplicate: false } })]);
    await flushOutbox(h.fx);
    expect(h.reloads).toBe(0);
    expect(h.local.version).toBe(1);
  });

  it("keeps an action queued while a send was in flight", async () => {
    const h = harness([op(1)], []);
    h.fx.send = async (o: QueuedOp) => {
      h.sent.push(o.clientOpId);
      if (o.clientOpId === "op-1") h.fx.setQueue([...h.fx.getQueue(), op(2)]);
      return accepted(Number(o.clientOpId.slice(3)) + 1)(o);
    };
    expect(await flushOutbox(h.fx)).toBe("done");
    expect(h.sent).toEqual(["op-1", "op-2"]);
    expect(h.local.version).toBe(3);
  });
});
