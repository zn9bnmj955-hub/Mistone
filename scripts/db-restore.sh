#!/usr/bin/env bash
# Restaure une sauvegarde faite par scripts/db-backup.sh (workflow GitHub « Sauvegarde de la base »).
#
#   scripts/db-restore.sh SAUVEGARDE.tar.gz.age CLE_PRIVEE.txt "postgresql://...base cible..."
#
# - SAUVEGARDE.tar.gz.age : le fichier téléchargé depuis GitHub (onglet Actions, artefact du lancement) ;
# - CLE_PRIVEE.txt : la clé privée age du propriétaire (ligne AGE-SECRET-KEY-…), jamais sur GitHub ;
# - la base cible doit être une base Supabase NEUVE (nouveau projet, ou base locale remise à zéro
#   SANS données) : la restauration crée les tables, elle ne fusionne pas avec des données existantes.
# Tout se fait en une seule transaction : en cas d'erreur, la base cible reste telle quelle.
# Pré-requis : age, tar et psql (PostgreSQL 15 ou plus récent).
set -euo pipefail
umask 077

backup="${1:?Usage : scripts/db-restore.sh SAUVEGARDE.tar.gz.age CLE_PRIVEE.txt URL_BASE_CIBLE}"
key="${2:?Clé privée age manquante (fichier contenant AGE-SECRET-KEY-…)}"
target="${3:?Adresse de la base cible manquante (postgresql://…)}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

age -d -i "$key" -o - "$backup" | tar -C "$work" -xzf -
for f in roles.sql schema.sql managed.sql data.sql history.sql; do
  [ -s "$work/$f" ] || { echo "Sauvegarde incomplète : $f manquant." >&2; exit 1; }
done

# Les droits sur des paramètres du serveur (GRANT SET ON PARAMETER …) appartiennent à Supabase,
# qui les a déjà posés sur toute base neuve, et seul Supabase peut les donner : on les retire.
grep -v '^GRANT SET ON PARAMETER' "$work/roles.sql" > "$work/roles-restore.sql" || true
# Une table vide n'a rien à recharger : on retire ses lignes « COPY … \. » (sans perte). Certaines
# tables internes de Supabase (ex. storage.buckets_vectors) sont fermées au rôle postgres, et même
# une copie vide y serait refusée.
awk '/^COPY .* FROM stdin;$/ { held = $0; next }
     held != "" { if ($0 != "\\.") print held ORS $0; held = ""; next }
     { print }' "$work/data.sql" > "$work/data-restore.sql"

echo "Restauration dans la base cible (une seule transaction)…"
# session_replication_role = replica : les données sont rechargées telles quelles, sans
# relancer les déclencheurs (ils ont déjà agi au moment où les données ont été écrites).
psql --single-transaction --variable ON_ERROR_STOP=1 --quiet --no-psqlrc \
  --file "$work/roles-restore.sql" \
  --file "$work/schema.sql" \
  --file "$work/managed.sql" \
  --command 'SET session_replication_role = replica' \
  --file "$work/data-restore.sql" \
  --file "$work/history.sql" \
  --dbname "$target" >/dev/null
echo "Restauration terminée."
