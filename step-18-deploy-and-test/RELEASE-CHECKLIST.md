# Step 18 Release Checklist

## Versioning & Build

| Item | Status | Notes |
|---|---|---|
| **Build artifact created** | ✅ `cf build` completed | Bundle ID: a5f52471-6eb4-4d14-874d-01f272e47b87 |
| **Version tagged** | ⏳ `step-18-done` tag not yet pushed | Use GitHub Desktop: History → Create Tag → Push origin |
| **Changelog updated** | ⏳ Add release notes to CHANGELOG.md | Document: new features, bug fixes, deprecations |
| **Compatibility date verified** | ✅ `2027-01-01` in cloudflare.config.ts | Pinned workerd version |
| **Feature flags checked** | ⏳ Review all new tool descriptions for feature-flag readiness | |

## Gradual Rollout

| Item | Status | Notes |
|---|---|---|
| **Staging deploy completed** | ✅ `cf deploy --mode staging` | Isolated staging resources |
| **Evals pass on staging** | ⏳ Run manual test plan (30 prompts) | Record results in `evals/manual-results.md` |
| **Cross-client testing done** | ⏳ Test in claude.ai **and** ChatGPT | All 30 cases must pass |
| **Oracle comparison run** | ⏳ Rerun `npm run verify:oracle` on staging | Compare tool results with business oracle |
| **Browser check on staging** | ⏳ Level 3: Drive browser against staging /mcp | Record widget renders, console errors |

## Rollback Plan

| Item | Status | Notes |
|---|---|---|
| **Previous version ID recorded** | ✅ Step-17: `learn-mcp-step-17` ID known | Note: `cf versions list learn-mcp-step-18` |
| **Rollback command documented** | ⏳ `cf versions switch learn-mcp-step-18 <previous-version-id>` | Keep this in REVIEW.md |
| **Two-day rollback window** | ⏳ Constraint from step 18 case 1 | "For two days after a release, you must be able to go back" |
| **Rollback test performed** | ⏳ Practice rollback in non-production | Verify it works before production deploy |

## Logs & Traces to Watch

| Item | Tool/Command | What to Watch |
|---|---|---|
| **Structured logs** | `cf o11y telemetry query --view events` | Filter on `event = "tool_call"`: tool name, result, duration, orgId, userId, traceId |
| **Live tail** | `cf observability tail --worker learn-mcp-step-18` | Live `POST /mcp` events and OAuth protected-resource calls |
| **Metrics** | `cf o11y telemetry query --view calculations` | 24-hour `tool_call` count, average `durationMs` |
| **Traces** | Individual trace IDs from logs | Full span path: root → mcp.tool.call → db.transaction → connect |

---

# 📋 Production Deploy Gate

> **DO NOT DEPLOY TO PRODUCTION** while any blocking finding or required check is unresolved.

If the work has to depart from the approved plan:
1. Explain why deviation is needed
2. Wait for approval of revised plan
3. After each fix, rerun the affected checks
4. Update the release evidence
5. Do a practice rollback

**Manual approval required** before `cf deploy --mode production`.