import { describe, expect, it } from "vitest";
import { REQUIRED_ENV, checkEnv, missingEnv } from "./env";

const complete = Object.fromEntries(REQUIRED_ENV.map(({ name }) => [name, "valeur"]));

describe("missingEnv", () => {
  it("lists nothing when every required variable is set", () => {
    expect(missingEnv(complete)).toEqual([]);
  });

  it("lists absent and blank variables, in a stable order", () => {
    const env = { ...complete, CRON_SECRET: undefined, TURNSTILE_SECRET_KEY: "   ", STAFF_SESSION_SECRET: "" };
    expect(missingEnv(env)).toEqual(["STAFF_SESSION_SECRET", "CRON_SECRET", "TURNSTILE_SECRET_KEY"]);
  });

  it("covers the variables the server code really reads", () => {
    const names = REQUIRED_ENV.map((v) => v.name);
    for (const name of [
      "STAFF_SESSION_SECRET",
      "CRON_SECRET",
      "SUPABASE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "NEXT_PUBLIC_SITE_URL",
      "TURNSTILE_SECRET_KEY",
    ]) {
      expect(names).toContain(name);
    }
    expect(missingEnv({})).toEqual(names);
  });
});

describe("checkEnv", () => {
  it("is ok when nothing is missing, even in production", () => {
    expect(checkEnv({ ...complete, NODE_ENV: "production" })).toEqual({ level: "ok" });
  });

  it("refuses to start in production, with the names but never the values", () => {
    const result = checkEnv({ ...complete, NODE_ENV: "production", STRIPE_WEBHOOK_SECRET: "", SUPABASE_SECRET_KEY: undefined });
    expect(result.level).toBe("fatal");
    if (result.level === "ok") return;
    expect(result.missing).toEqual(["SUPABASE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]);
    expect(result.message).toContain("ne démarre pas");
    expect(result.message).toContain("STRIPE_WEBHOOK_SECRET");
    expect(result.message).not.toContain("valeur");
  });

  it("only warns in development", () => {
    const result = checkEnv({ ...complete, NODE_ENV: "development", CRON_SECRET: "" });
    expect(result.level).toBe("warn");
    if (result.level === "ok") return;
    expect(result.missing).toEqual(["CRON_SECRET"]);
  });

  it("only warns in production when ENV_CHECK=warn (local test of the production build)", () => {
    expect(checkEnv({ NODE_ENV: "production", ENV_CHECK: "warn" }).level).toBe("warn");
  });

  it("never blocks the build", () => {
    expect(checkEnv({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" })).toEqual({ level: "ok" });
  });
});
