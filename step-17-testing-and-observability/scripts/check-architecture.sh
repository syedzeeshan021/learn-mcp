#!/usr/bin/env bash
#
# Architecture check for learn-mcp-step-17 (see ARCHITECTURE.md).
#
# WHAT IT CANNOT CATCH
# --------------------
# This script greps source text, so it cannot catch:
#   - a tool description or prompt that misleads the model (only the eval set
#     and the manual pass see that);
#   - SQL inside a query module that filters by the wrong column, or forgets
#     org_id, even though row-level security stops it (review and tests);
#   - a rule broken through an indirection the patterns do not recognize
#     (for example a helper aliased at import time);
#   - the quality of naming, structure or error messages.
# It enforces the seven greppable boundaries in ARCHITECTURE.md and fails,
# naming the rule, file and line, when one is crossed. It also fails if a
# folder or file this check relies on is missing, so it cannot be silenced by
# deleting a directory. Exits non-zero on any violation.
#
# The allowlists below are part of the rules: a change may not edit a rule and
# the code it governs in one commit, and a person decides each list change.

set -u

cd "$(dirname "$0")/.."

failures=0
violations=0

fail() {
  # fail <rule> <file> <line> <detail>
  echo "ARCHITECTURE VIOLATION [$1] $2:$3"
  echo "    $4"
  failures=$((failures + 1))
}

missing() {
  echo "ARCHITECTURE CHECK BROKEN: $1"
  failures=$((failures + 1))
}

# --- required structure: the check fails, not passes, if a folder is gone ----

for folder in src src/sales src/retrieval src/reports src/events src/imports widgets; do
  if [ ! -d "$folder" ]; then
    missing "folder $folder does not exist; this check can no longer inspect the layers it guards"
  fi
done
for file in src/index.ts src/server.ts src/tenant.ts src/db.ts src/tenant-db.ts src/observability.ts evals/prompts.json; do
  if [ ! -f "$file" ]; then
    missing "file $file does not exist; this check can no longer inspect the layers it guards"
  fi
done

# Rule 1: only src/db.ts may import the pg driver as a value. Type-only
# imports are allowed in query modules: they say "a connected client was handed
# to me" and erase at build time.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 1: only src/db.ts imports the pg driver" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "tool or query code imports the database driver as a value; import the Client type instead and receive it from withTenant (ARCHITECTURE.md rule 1)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' --exclude-dir=dist -E "from[[:space:]]+[\"']pg[\"']" src widgets \
  | grep -v 'import type' \
  | grep -v '^src/db.ts:')

# Rule 2: only src/db.ts runs transaction control or set_config. The tenant
# setting must stay inside runAsTenant's transaction.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 2: only src/db.ts opens transactions or sets the tenant" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "transaction control or set_config outside src/db.ts bypasses the per-transaction tenant setting (ARCHITECTURE.md rule 2)"
done < <(grep -RIn --include='*.ts' -E '\b(BEGIN READ ONLY|BEGIN|COMMIT|ROLLBACK)\b|set_config\(' src \
  | grep -v '^src/db.ts:' \
  | grep -v -E 'client\.query\(\s*"ROLLBACK"\)\.catch' \
  | grep -v '\.catch(' )

# Rule 2 refinement: db.ts's own defensive ROLLBACK must not self-report.
# (Handled by the grep -v above; kept here as documentation.)

# Rule 3: only src/tenant-db.ts may call runAsTenant (the tenant router).
# src/db.ts is allowed too: it defines runAsTenant, and its forTenant wrapper
# is the step-6 shared-pool form kept for scripts and tests (ARCHITECTURE.md).
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 3: only src/tenant-db.ts routes tenants" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "runAsTenant is called outside the tenant router; route through withTenant so the binding choice stays in one place (ARCHITECTURE.md rule 3)"
done < <(grep -RIn --include='*.ts' 'runAsTenant' src \
  | grep -v -E '^src/(tenant-db|db)\.ts:' \
  | grep -v -E '(import|export|^\s*\*|//)')

# Rule 4: KV keys and Durable Object names are built only by tenantKey and
# tenantObjectName. Callers may pass the helper call inline as the KV method's
# first argument; storing a key in a variable first hides the company prefix.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  file="$(echo "$loc" | cut -d: -f1)"
  line="$(echo "$loc" | cut -d: -f2)"
  fail "rule 4: storage keys come only from the tenant helpers" \
    "$file" "$line" \
    "TENANT_CACHE is used without an inline tenantKey(...) call; a key built another way could cross companies (ARCHITECTURE.md rule 4)"
done < <(grep -RIn --include='*.ts' 'env\.TENANT_CACHE\.\(get\|put\|delete\)' src \
  | grep -v 'tenantKey(tenant, "settings")')

# Rule 4b: Durable Object naming. idFromName must take userStateName or
# eventsStateName, whose values are tenantObjectName(ctx) calls. Direct
# idFromName with any other argument would let a tool name another company's
# object.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 4: Durable Object names come only from the tenant helpers" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "idFromName is called with an argument other than the tenantObjectName-based helpers (ARCHITECTURE.md rule 4)"
done < <(grep -RIn --include='*.ts' 'idFromName(' src \
  | grep -v -E '^\S+:\s*[0-9]+:\s*(\*|//|/\*)' \
  | grep -v -E 'idFromName\((userStateName|eventsStateName)\(tenant\)\)')

# Rule 5: only the entrypoints read the secrets from the Worker env.
# auth.ts and confirmations.ts receive them through their typed arguments
# (AuthEnv, ConfirmationEnv); they never import the Worker env themselves.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  file="$(echo "$loc" | cut -d: -f1)"
  line="$(echo "$loc" | cut -d: -f2)"
  text="$(echo "$loc" | cut -d: -f3-)"
  fail "rule 5: only the entrypoints read secrets from env" \
    "$file" "$line" \
    "secret value $text is read outside the entrypoints (ARCHITECTURE.md rule 5)"
done < <(grep -RIn --include='*.ts' -E 'env\.(BETTER_AUTH_SECRET|REQUEST_STATE_SECRET)' src \
  | grep -v -E '^src/(index|server|auth|confirmations)\.ts:')

# Rule 5b: no module outside the allowlist may even name the secrets, so a
# new module cannot grow a secret dependency unnoticed. redaction.ts must name
# them to redact them; auth.ts and confirmations.ts receive them typed.
while ITS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 5: secrets are named only by the modules allowed to touch them" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "secret name appears in a module that is not allowed to touch secrets (ARCHITECTURE.md rule 5)"
done < <(grep -RIn --include='*.ts' -E '\b(BETTER_AUTH_SECRET|REQUEST_STATE_SECRET)\b' src \
  | grep -v -E '^src/(index|server|auth|confirmations|redaction)\.ts:')

# Rule 6: no tool input schema accepts an orgId or userId. The schemas are
# strict, so an undeclared key is rejected at runtime; this stops the field
# from being declared in the first place. server.ts is where every tool input
# schema is defined (with confirmations.ts supplying confirmation_token).
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 6: no tool input names a company or user ID" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "an input schema declares a tenant-identifying field; the company and user come only from the verified token (ARCHITECTURE.md rule 6)"
done < <(grep -nE '\s(org_?id|organization_?id|company_?id|user_?id|tenant_?id)\s*:' \
  src/server.ts src/reports/tasks.ts src/events/protocol.ts src/events/recent.ts src/imports/messages.ts src/reports/schema.ts \
  | grep -vE ':\s*(\*|//)')

# Rule 7: folder imports keep the layers apart. Only the entrypoint imports
# the server registration module.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: only src/index.ts imports src/server.ts" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "src/server.ts may only be imported by the entrypoint (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' -E "(from|import)[[:space:]]+[\"'](\./|\.\./)+server(\.ts|\.js)?[\"']" src \
  | grep -v '^src/index\.ts:')

# Rule 7b: nothing in src imports the entrypoint.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: nothing in src imports src/index.ts" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "src/index.ts is the entrypoint and must not be pulled into a module (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' -E "(from|import)[[:space:]]+[\"'](\./|\.\./)+index(\.ts|\.js)?[\"']" src)

# Rule 7c: only the tenant router imports the database module (apart from
# src/db.ts itself, which defines it).
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: only src/tenant-db.ts imports src/db.ts" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "database access goes through the tenant router, not a direct import of src/db.ts (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' -E "(from|import)[[:space:]]+[\"'](\./|\.\./)+db(\.ts|\.js)?[\"']" src \
  | grep -v -E '^src/(db|tenant-db)\.ts:')

# Rule 7d: query modules in the five query folders never import auth, the
# entrypoint or the registration module.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: query modules do not import auth, the entrypoint or server.ts" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "query code keeps to query/tenant layers; it must not pull in auth or request wiring (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' -E "(from|import)[[:space:]]+[\"'](\./|\.\./)+(auth|index|server)(\.ts|\.js)?[\"']" src/sales src/retrieval src/reports src/events src/imports)

# Rule 7e: production code and widgets never import test or script code.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: src and widgets never import test or scripts" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "production code and widgets must not depend on test or script code (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' --exclude-dir=dist -E "(from|import)[[:space:]]+[\"'](\./|\.\./)+(test|scripts)(/|[\"'])" src widgets)

# Rule 7f: widgets are standalone and never import server code.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: widgets never import src" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "widgets are self-contained and must not import server modules from src/ (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' --exclude-dir=dist -E "(from|import)[[:space:]]+[\"'](\./|\.\./)+src(/|[\"'])" widgets)

# Rule 7g: only src/widgets.ts reads the built widget HTML. Rule 1 already
# rejects a value import of pg in src/ and widgets/.
while IFS= read -r loc; do
  [ -n "$loc" ] || continue
  fail "rule 7: only src/widgets.ts reads widgets/dist" \
    "$(echo "$loc" | cut -d: -f1)" \
    "$(echo "$loc" | cut -d: -f2)" \
    "built widget HTML is loaded only through src/widgets.ts (ARCHITECTURE.md rule 7)"
done < <(grep -RIn --include='*.ts' --include='*.tsx' --exclude-dir=dist 'widgets/dist' src widgets \
  | grep -v '^src/widgets\.ts:')

# --- summary -----------------------------------------------------------------

if [ "$failures" -gt 0 ]; then
  echo ""
  echo "Architecture check FAILED with $failures violation(s)."
  exit 1
fi

echo "Architecture check passed: 7 rules, no violations."
exit 0
