import { checkEnv } from "@/lib/env";

/**
 * Runs once when a server instance starts (Next.js instrumentation hook).
 * Production with a required variable missing: the server refuses to start,
 * with the list of missing names in the logs (never their values). This is
 * deliberate: a misconfigured deployment fails at once, visibly, instead of
 * failing on a tournament day (PIN refused, payments never published,
 * registrations refused…). Development: a warning only.
 */
export function register() {
  // Node.js server only (the check would repeat for nothing in the edge runtime).
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const result = checkEnv(process.env);
  if (result.level === "ok") return;
  if (result.level === "warn") {
    console.warn(result.message);
    return;
  }
  console.error(result.message);
  throw new Error(`Variables d'environnement manquantes : ${result.missing.join(", ")}`);
}
