import type { Instrumentation } from "next";
import { checkEnv } from "@/lib/env";
import { formatErrorLine } from "@/lib/error-log";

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

/**
 * Every server error (pages, route handlers, server actions, proxy): ONE JSON
 * line in the logs (Netlify: Functions logs), without any personal data —
 * route template, method, tournament code, error type and fingerprint only
 * (see lib/error-log.ts). Never throws: logging must not add a second error.
 */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  try {
    console.error(formatErrorLine(err, request, context));
  } catch {
    console.error('{"level":"error","event":"request_error","errorType":"unloggable"}');
  }
};
