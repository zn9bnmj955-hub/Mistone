import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Weekly encrypted backup: .github/workflows/backup.yml + scripts/db-backup.sh / db-restore.sh.
// The full chain (dump → encrypt → decrypt → restore) is checked by hand against a second local
// Supabase stack (docs/DEPLOIEMENT.md, étape 10); these tests pin what must never regress.
const root = resolve(__dirname, "../../..");
const workflow = readFileSync(join(root, ".github/workflows/backup.yml"), "utf8");
const backupScript = join(root, "scripts/db-backup.sh");
const restoreScript = join(root, "scripts/db-restore.sh");
const hasAge = spawnSync("age", ["--version"]).status === 0;
const tmp = mkdtempSync(join(tmpdir(), "os-backup-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("backup workflow", () => {
  it("runs every week and on demand", () => {
    expect(workflow).toMatch(/schedule:\s*\n\s*- cron: "\d+ \d+ \* \* [0-6]"/);
    expect(workflow).toContain("workflow_dispatch");
  });

  it("takes the database address and the PUBLIC key from GitHub secrets only", () => {
    expect(workflow).toContain("SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}");
    expect(workflow).toContain("BACKUP_AGE_PUBLIC_KEY: ${{ secrets.BACKUP_AGE_PUBLIC_KEY }}");
    expect(workflow).not.toMatch(/postgres(ql)?:\/\//);
    expect(workflow).not.toMatch(/AGE-SECRET-KEY|PRIVATE/);
  });

  it("keeps only the encrypted file, at most 90 days (free plan)", () => {
    expect(workflow).toContain("*.tar.gz.age");
    const days = Number(/retention-days:\s*(\d+)/.exec(workflow)?.[1]);
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThanOrEqual(90);
    expect(workflow).not.toMatch(/set -x|cat .*\.sql/);
  });
});

describe("backup script", () => {
  function run(env: Record<string, string>) {
    const { PATH, HOME } = process.env;
    return spawnSync("bash", [backupScript, join(tmp, "out")], { env: { PATH, HOME, ...env }, encoding: "utf8" });
  }

  it("stops with a clear message when a secret is missing", () => {
    const r = run({ BACKUP_AGE_PUBLIC_KEY: "age1abc" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("SUPABASE_DB_URL manquant");
    expect(run({ SUPABASE_DB_URL: "postgresql://u:secret@h/db" }).stderr).toContain("BACKUP_AGE_PUBLIC_KEY manquant");
  });

  it("refuses a private key and never prints it", () => {
    const r = run({ SUPABASE_DB_URL: "postgresql://u:secret@h/db", BACKUP_AGE_PUBLIC_KEY: "AGE-SECRET-KEY-1XYZ" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("clé PUBLIQUE");
    expect(r.stderr + r.stdout).not.toContain("AGE-SECRET-KEY-1XYZ");
    expect(r.stderr + r.stdout).not.toContain("secret@h");
  });
});

describe.skipIf(!hasAge)("restore script", () => {
  it("decrypts with the private key and loads the files in order, in one transaction", () => {
    const key = join(tmp, "key.txt");
    execFileSync("age-keygen", ["-o", key], { stdio: "ignore" });
    const publicKey = execFileSync("age-keygen", ["-y", key], { encoding: "utf8" }).trim();

    // A backup as db-backup.sh builds it.
    const src = join(tmp, "src");
    execFileSync("mkdir", ["-p", src]);
    writeFileSync(join(src, "roles.sql"), 'ALTER ROLE "anon" SET "statement_timeout" TO \'3s\';\nGRANT SET ON PARAMETER "log_min_messages" TO "x";\n');
    writeFileSync(join(src, "schema.sql"), "-- schema\n");
    writeFileSync(join(src, "managed.sql"), "-- managed\n");
    writeFileSync(
      join(src, "data.sql"),
      'COPY "storage"."buckets_vectors" ("id") FROM stdin;\n\\.\n\nCOPY "public"."tournaments" ("id") FROM stdin;\nabc\n\\.\n',
    );
    writeFileSync(join(src, "history.sql"), "-- history\n");
    const file = join(tmp, "orgasport-test.tar.gz.age");
    execFileSync("bash", [
      "-c",
      `tar -C "${src}" -czf - roles.sql schema.sql managed.sql data.sql history.sql | age -r "${publicKey}" -o "${file}"`,
    ]);
    expect(readFileSync(file).subarray(0, 21).toString()).toBe("age-encryption.org/v1");

    // Fake psql: records its arguments and the files it was given.
    const bin = join(tmp, "bin");
    execFileSync("mkdir", ["-p", bin]);
    const log = join(tmp, "psql.log");
    writeFileSync(
      join(bin, "psql"),
      `#!/usr/bin/env bash\nfor a in "$@"; do echo "ARG $a" >> "${log}"; done\nwhile [ $# -gt 0 ]; do if [ "$1" = --file ]; then echo "FILE $(basename "$2")" >> "${log}"; cat "$2" >> "${log}"; fi; shift; done\n`,
    );
    chmodSync(join(bin, "psql"), 0o755);

    const r = spawnSync("bash", [restoreScript, file, key, "postgresql://target"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    const out = readFileSync(log, "utf8");
    expect(out).toContain("ARG --single-transaction");
    expect(out).toContain("ARG ON_ERROR_STOP=1");
    const order = [...out.matchAll(/^FILE (.*)$/gm)].map((m) => m[1]);
    expect(order).toEqual(["roles-restore.sql", "schema.sql", "managed.sql", "data-restore.sql", "history.sql"]);
    expect(out).toContain('ALTER ROLE "anon"');
    expect(out).not.toContain("GRANT SET ON PARAMETER"); // granted by Supabase itself
    expect(out).not.toContain("buckets_vectors"); // empty table: nothing to load
    expect(out).toContain('COPY "public"."tournaments" ("id") FROM stdin;\nabc\n\\.');
  });

  it("refuses to open the backup with another key", () => {
    const other = join(tmp, "other.txt");
    execFileSync("age-keygen", ["-o", other], { stdio: "ignore" });
    const file = join(tmp, "orgasport-test.tar.gz.age");
    expect(existsSync(file)).toBe(true);
    const r = spawnSync("bash", [restoreScript, file, other, "postgresql://target"], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
  });
});
