#!/usr/bin/env bash
# Sauvegarde chiffrée de la base Supabase (utilisée par .github/workflows/backup.yml).
#
#   SUPABASE_DB_URL=postgresql://...  BACKUP_AGE_PUBLIC_KEY=age1...  scripts/db-backup.sh DOSSIER
#
# Produit DOSSIER/orgasport-AAAA-MM-JJ-HHMM.tar.gz.age : une archive (roles.sql, schema.sql,
# managed.sql, data.sql, history.sql, faite avec `supabase db dump` et psql) chiffrée avec la CLÉ PUBLIQUE age. Seule la clé
# privée (gardée par le propriétaire, jamais sur GitHub) peut l'ouvrir : voir scripts/db-restore.sh.
# Aucune donnée en clair n'est écrite dans le journal ; les fichiers en clair sont dans un
# dossier temporaire privé, effacé à la fin (même en cas d'erreur).
set -euo pipefail
umask 077

out="${1:?Usage : scripts/db-backup.sh DOSSIER_DE_SORTIE}"
if [ -z "${SUPABASE_DB_URL:-}" ]; then
  echo "Secret SUPABASE_DB_URL manquant (adresse de connexion à la base)." >&2
  exit 1
fi
if [ -z "${BACKUP_AGE_PUBLIC_KEY:-}" ]; then
  echo "Secret BACKUP_AGE_PUBLIC_KEY manquant (clé publique age, commence par age1)." >&2
  exit 1
fi
case "$BACKUP_AGE_PUBLIC_KEY" in
  age1*) ;;
  *) echo "BACKUP_AGE_PUBLIC_KEY doit être une clé PUBLIQUE age (commence par age1), jamais la clé privée." >&2; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "Export des rôles, de la structure, des données et de l'historique des migrations…"
supabase db dump --db-url "$SUPABASE_DB_URL" --role-only -f "$work/roles.sql" >/dev/null
supabase db dump --db-url "$SUPABASE_DB_URL" -f "$work/schema.sql" >/dev/null
supabase db dump --db-url "$SUPABASE_DB_URL" --data-only --use-copy -f "$work/data.sql" >/dev/null
# Historique des migrations : après une restauration, `supabase db push` saura ce qui est déjà appliqué.
supabase db dump --db-url "$SUPABASE_DB_URL" -s supabase_migrations -f "$work/history-schema.sql" >/dev/null
supabase db dump --db-url "$SUPABASE_DB_URL" -s supabase_migrations --data-only --use-copy \
  -f "$work/history-data.sql" >/dev/null
cat "$work/history-schema.sql" "$work/history-data.sql" > "$work/history.sql"

# `supabase db dump` ne garde pas ce que nos migrations ont ajouté dans les schémas gérés par
# Supabase (auth, storage, realtime) : déclencheurs sur auth.users (création du profil) et règles
# d'accès (ex. écoute du direct sur realtime.messages). On les recrée ici en SQL rejouable.
psql "$SUPABASE_DB_URL" --no-psqlrc --quiet --tuples-only --no-align -v ON_ERROR_STOP=1 \
  -o "$work/managed.sql" <<'SQL'
set search_path = '';
select '-- Objets ajoutés par OrgaSport dans les schémas gérés par Supabase';
select format('DROP TRIGGER IF EXISTS %I ON %I.%I;', t.tgname, n.nspname, c.relname)
       || chr(10) || pg_get_triggerdef(t.oid) || ';'
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
join pg_proc f on f.oid = t.tgfoid
join pg_namespace fn on fn.oid = f.pronamespace
where not t.tgisinternal
  and n.nspname in ('auth', 'storage', 'realtime')
  and fn.nspname not in ('auth', 'storage', 'realtime', 'extensions', 'pg_catalog')
order by n.nspname, c.relname, t.tgname;
select format('DROP POLICY IF EXISTS %I ON %I.%I;', p.polname, n.nspname, c.relname)
       || chr(10)
       || format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s', p.polname, n.nspname, c.relname,
                 case when p.polpermissive then 'PERMISSIVE' else 'RESTRICTIVE' end,
                 case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE'
                               when 'd' then 'DELETE' else 'ALL' end,
                 case when p.polroles = '{0}' then 'PUBLIC'
                      else (select string_agg(quote_ident(r.rolname), ', ') from pg_roles r
                            where r.oid = any (p.polroles)) end)
       || coalesce(' USING (' || pg_get_expr(p.polqual, p.polrelid) || ')', '')
       || coalesce(' WITH CHECK (' || pg_get_expr(p.polwithcheck, p.polrelid) || ')', '') || ';'
from pg_policy p
join pg_class c on c.oid = p.polrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('auth', 'storage', 'realtime')
order by n.nspname, c.relname, p.polname;
SQL

# Garde-fou : un export vide ou incomplet ne doit jamais passer pour une sauvegarde.
for table in tournaments payments; do
  if ! grep -q "COPY \"public\".\"$table\"" "$work/data.sql"; then
    echo "Export incomplet : la table public.$table est absente des données." >&2
    exit 1
  fi
done
if ! grep -q 'CREATE TABLE IF NOT EXISTS "public"."tournaments"' "$work/schema.sql"; then
  echo "Export incomplet : la structure de la base est absente." >&2
  exit 1
fi

mkdir -p "$out"
file="$out/orgasport-$(date -u +%Y-%m-%d-%H%M).tar.gz.age"
tar -C "$work" -czf - roles.sql schema.sql managed.sql data.sql history.sql | age -r "$BACKUP_AGE_PUBLIC_KEY" -o "$file"
echo "Sauvegarde chiffrée : $(basename "$file") ($(du -h "$file" | cut -f1))"
