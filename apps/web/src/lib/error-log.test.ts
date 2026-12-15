import { describe, expect, it } from "vitest";
import { errorType, fingerprint, formatErrorLine, safeRoute, tournamentCode } from "./error-log";

const NOW = new Date("2026-12-15T14:40:00.000Z");
const ctx = { routePath: "/c/[code]/score", routeType: "route", renderSource: "server-rendering" };

describe("formatErrorLine", () => {
  it("writes one JSON line with route, method, tournament code, type, fingerprint and timestamp", () => {
    const line = formatErrorLine(new TypeError("x is undefined"), { path: "/c/7KQ2/score?team=3", method: "POST" }, ctx, NOW);
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      level: "error",
      event: "request_error",
      at: "2026-12-15T14:40:00.000Z",
      method: "POST",
      route: "/c/[code]/score",
      routeType: "route",
      tournament: "7KQ2",
      errorType: "TypeError",
      fingerprint: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
  });

  it("never copies an email, a phone number, a licence, the query, cookies or the IP address", () => {
    const err = new Error("duplicate contact jean.dupont@example.org / 06 12 34 56 78 / licence 01234567 / Jean Dupont");
    const line = formatErrorLine(
      err,
      {
        path: "/c/7KQ2/inscription?contact_email=marie@example.org&phone=0611223344",
        method: "POST",
        headers: { cookie: "os_t_7KQ2=secret", "x-forwarded-for": "203.0.113.9" },
      } as never,
      { routePath: "/c/[code]/inscription", routeType: "route" },
      NOW,
    );
    for (const leak of ["@", "dupont", "Dupont", "Jean", "06 12", "0611223344", "01234567", "licence", "contact_email", "secret", "203.0.113", "inscription?"]) {
      expect(line).not.toContain(leak);
    }
    expect(JSON.parse(line).tournament).toBe("7KQ2");
  });

  it("keeps Next's digest (a hash) and survives non-Error values", () => {
    const rsc = Object.assign(new Error("hidden in production"), { digest: "1234567890" });
    expect(JSON.parse(formatErrorLine(rsc, { path: "/club", method: "GET" }, { routePath: "/(app)/club", routeType: "render" }, NOW)).digest).toBe("1234567890");
    const odd = JSON.parse(formatErrorLine("boom", { path: "/", method: "GET" }, {}, NOW));
    expect(odd.errorType).toBe("string");
    expect(odd.route).toBe("/");
    expect(odd.tournament).toBeUndefined();
  });
});

describe("safeRoute", () => {
  it("reduces a path without route template to safe segments (no query, no personal value)", () => {
    expect(safeRoute({ path: "/clubs/jean.dupont@example.org/membres?x=1", method: "GET" }, {})).toBe("/clubs/:x/membres");
    expect(safeRoute({ path: "/api/t/7KQ2/state", method: "GET" }, {})).toBe("/api/t/:x/state");
  });
});

describe("tournamentCode", () => {
  it("reads the short code of a tournament page or table API only", () => {
    expect(tournamentCode("/c/7KQ2")).toBe("7KQ2");
    expect(tournamentCode("/c/GP3M/equipes?vue=2")).toBe("GP3M");
    expect(tournamentCode("/api/t/7KQ2/commands")).toBe("7KQ2");
    expect(tournamentCode("/c/7KQ0")).toBeUndefined(); // 0 is not in the alphabet
    expect(tournamentCode("/concours/7KQ2")).toBeUndefined();
  });
});

describe("fingerprint", () => {
  it("is the same for two occurrences of the same bug with different values, different for another bug", () => {
    const a = new Error("team 12 not found");
    const b = new Error("team 47 not found");
    b.stack = a.stack!.replace("team 12", "team 47");
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(new Error("round not drawn"))).not.toBe(fingerprint(a));
  });

  it("names the error class only", () => {
    expect(errorType(new RangeError("x"))).toBe("RangeError");
    expect(errorType(Object.assign(new Error("x"), { name: "contient jean@example.org" }))).toBe("Error");
    expect(errorType(null)).toBe("null");
  });
});
