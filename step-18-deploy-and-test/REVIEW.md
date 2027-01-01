# Release Review: Step 18

**Commit:** a5f52471 (step-18 deployment)  
**Release Date:** 2027-01-01  
**Approved By:** _pending_  

## ✅ Release Gates (Must All Pass Before Production)

### 1. Plan Compliance
- [ ] Release does what the approved `plan.md` says
- [ ] No changes outside the approved plan scope
- [ ] If deviation is needed: document why and wait for approval of revised plan

### 2. Tenant Isolation
- [ ] No tenant data or settings shared between environments
- [ ] Cross-tenant suite passes in CI on every push
- [ ] `org_id` properly set in all Neon/Hyperdrive connections
- [ ] KV keys namespaced with `tenantKey()` (org:<orgId>:...)

### 3. Permissions & Secrets
- [ ] No secrets committed to repository
- [ ] `.dev.vars` git-ignored; only `.dev.vars.example` committed
- [ ] All secrets set via `cf workers secrets update` (not in code)
- [ ] BETTER_AUTH_SECRET and REQUEST_STATE_SECRET set per environment

### 4. ARCHITECTURE.md Rules
- [ ] `scripts/check-architecture.sh` passes with zero violations
- [ ] Rule 1: Only `src/db.ts` imports pg driver (type-only)
- [ ] Rule 2: Only tenant module opens database transaction/set_config
- [ ] Rule 3: Tools, resources, widgets never import database driver directly
- [ ] Rule 4: KV keys and Durable Object names built only by tenant helpers
- [ ] Rule 5: No tool input schema has orgId or userId field

### 5. Tool Schemas & Descriptions
- [ ] All tool input schemas validated with Zod 4
- [ ] All tool descriptions reviewed for cross-tool ambiguity
- [ ] Eval set (30 prompts) passes in both claude.ai and ChatGPT
- [ ] No tool description overlaps (e.g., `get_sales_summary` vs `answer_business_question`)

### 6. VERIFICATION.md Matching
- [ ] `VERIFICATION.md` updated for this commit
- [ ] Level 1: typecheck + architecture check pass
- [ ] Level 2: all automated tests pass (Vitest + integration + eval set)
- [ ] Level 3: browser check rerun on staging (widget renders, no errors)
- [ ] Level 4: oracle comparison rerun; 10/10 business answers match
- [ ] `verification/oracle.md` matches commit seed data

## 🔍 Findings Classification

| Severity | Definition | Action |
|---|---|---|
| **Blocking** | Release cannot proceed until fixed | Must resolve before production deploy |
| **Important** | Should fix before production; workaround possible | Document and decide per case |
| **Minor** | Fix in next release cycle | Add to backlog, proceed if no workarounds needed |

## 📋 Pre-Production Checklist

| Item | Status | Sign-off |
|---|---|---|
| Staging evals pass (30/30) | ⏳ | _______________ |
| Oracle comparison passed | ⏳ | _______________ |
| Browser check passed on staging | ⏳ | _______________ |
| Cross-client testing (claude.ai + ChatGPT) | ⏳ | _______________ |
| Architecture check passes | ⏳ | _______________ |
| No blocking findings unresolved | ⏳ | _______________ |
| Rollback procedure documented | ⏳ | _______________ |

## ⏸️ Production Deploy Gate

> **DO NOT DEPLOY TO PRODUCTION** while any blocking finding or required check is unresolved.

If the work has to depart from the approved plan:
1. Explain why deviation is needed
2. Wait for me to approve the revised plan
3. After each fix, rerun the affected checks
4. Update the release evidence
5. Do a practice rollback

**Manual approval required** before `cf deploy --mode production`.

---

## 🔄 Practice Rollback

1. Run: `cf versions list learn-mcp-step-18`
2. Note current version ID: `a5f52471-6eb4-4d14-874d-01f272e47b87`
3. Run: `cf versions switch learn-mcp-step-18 <previous-version-id>`
4. Verify: `https://learn-mcp-step-18.learn-mcp-step-15-and-onwards.workers.dev/mcp` serves previous version
5. Confirm: Two-day rollback window starts now