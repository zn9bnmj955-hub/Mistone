/** Public configuration (safe in the browser). Secrets live in lib/supabase/admin.ts. */
export const env = {
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
  authProviders: (process.env.NEXT_PUBLIC_AUTH_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is "google" | "apple" => s === "google" || s === "apple"),
  turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
};

/**
 * Variables without which the production site cannot work correctly.
 * Checked once when the server starts (src/instrumentation.ts). Only names
 * live here, never values.
 */
export const REQUIRED_ENV = [
  { name: "NEXT_PUBLIC_SITE_URL", role: "adresse publique du site (liens des emails, QR codes, retours Stripe)" },
  { name: "NEXT_PUBLIC_SUPABASE_URL", role: "adresse du projet Supabase" },
  { name: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", role: "clé publique Supabase" },
  { name: "SUPABASE_SECRET_KEY", role: "clé secrète Supabase (écritures du serveur)" },
  { name: "STAFF_SESSION_SECRET", role: "signature des sessions de la table de marque (PIN)" },
  { name: "CRON_SECRET", role: "protection des tâches planifiées (tirages à l'heure, rappels)" },
  { name: "STRIPE_WEBHOOK_SECRET", role: "vérification des paiements Stripe (publication des concours)" },
  { name: "TURNSTILE_SECRET_KEY", role: "anti-robots des inscriptions en ligne (clé secrète)" },
  { name: "NEXT_PUBLIC_TURNSTILE_SITE_KEY", role: "anti-robots des inscriptions en ligne (clé publique)" },
] as const;

export type EnvSource = Record<string, string | undefined>;

/** Names of the required variables that are absent or blank, in REQUIRED_ENV order. */
export function missingEnv(source: EnvSource): string[] {
  return REQUIRED_ENV.filter(({ name }) => !source[name]?.trim()).map(({ name }) => name);
}

export type EnvCheck =
  | { level: "ok" }
  | { level: "warn" | "fatal"; missing: string[]; message: string };

/**
 * Startup check. Development (or ENV_CHECK=warn, to try the production build
 * locally): warning only. Production: "fatal", the server refuses to start.
 * The build phase is not production: nothing is checked there.
 */
export function checkEnv(source: EnvSource): EnvCheck {
  if (source.NEXT_PHASE === "phase-production-build") return { level: "ok" };
  const missing = missingEnv(source);
  if (missing.length === 0) return { level: "ok" };
  const fatal = source.NODE_ENV === "production" && source.ENV_CHECK !== "warn";
  const lines = REQUIRED_ENV.filter(({ name }) => missing.includes(name)).map(({ name, role }) => `  - ${name} : ${role}`);
  const message = [
    fatal
      ? `OrgaSport ne démarre pas : ${missing.length} variable(s) d'environnement obligatoire(s) manquante(s).`
      : `OrgaSport (avertissement) : ${missing.length} variable(s) d'environnement manquante(s), obligatoire(s) en production.`,
    ...lines,
    fatal
      ? "Ajoutez-les chez l'hébergeur (Netlify > Site configuration > Environment variables), puis redéployez. Voir .env.example et docs/DEPLOIEMENT.md."
      : "Voir .env.example. Le site démarre quand même (développement ou ENV_CHECK=warn).",
  ].join("\n");
  return { level: fatal ? "fatal" : "warn", missing, message };
}
