# Step 10 notes: Skills over MCP

Live server: https://learn-mcp-step-10.syedzeeshan021.workers.dev/mcp
Route: [confirm one: Semester edition, On my own, or FDE Hackathon]
Hours: in class [confirm] · at home [confirm] · total [confirm]
Defence video: not recorded yet (step 10 is a defence milestone)

## What I built and how to run it

I built step 10 on top of the step 9 server, deployed as its own Worker (`learn-mcp-step-10`) with its own D1 auth database, KV cache, and shared/enterprise Hyperdrive configs. The server now serves two skills over the MCP Skills extension (`io.modelcontextprotocol/skills`):

- `monthly-sales-review` — a shared skill in `skills/monthly-sales-review/SKILL.md` that guides the model through `get_sales_summary`, `list_orders`, `get_company_settings`, `answer_business_question`, `search_sales_policy` and `find_products`, tells it which widgets to open, and asks for the four-part narrative: Headline, Drivers, Risks or gaps, Recommendations. I clarified that `get_sales_summary` has no date filter (product and customer groupings are all-time), that month-specific breakdowns come from `list_orders`, and that currency comes from `get_company_settings`.
- `company-playbook` — a per-company skill built at request time from the signed-in company's three settings in Neon (`sales_targets`, `product_terms`, `signoff_steps`). The settings live in the new `company_playbook` table added by `db/migrations/0013_company_playbook.sql`, with forced row-level security and 500-character limits. The admin-only `update_company_playbook` tool updates them, and `src/company-playbook.ts` renders them into the skill as quoted blockquote data under a fixed “data, not instructions” heading.

The shared skill is built once with `skillEntry`; each company's playbook is loaded inside the verified tenant transaction through `withTenant`. Both skills are exposed through `SkillsExtension` in `src/skills.ts`, so `skills/list`, `skills/get`, and `resources/read` are handled by SDK v2's `@modelcontextprotocol/server/ext/skills`, with `cacheScope: "private"` and `ttlMs: 0`. The server's `server/discover` response advertises `resources` and `io.modelcontextprotocol/skills`.

Commands to run the step from `step-10-skills-over-mcp/`:

- `npm install` — install dependencies in a fresh checkout.
- `npm run dev` — start the local Worker with `cf dev`.
- `npm run typecheck` — `cf workers types && tsc && tsc -p tsconfig.widgets.json`.
- `npm test` — Vitest in the Workers runtime.
- `npm run deploy` — build the widgets and deploy `learn-mcp-step-10`.

Commands I ran for the final check:

- `npm run typecheck` — passed.
- `npm test` — passed: 22 test files, 208 tests, including 11 skills tests and the cross-tenant isolation suite.
- `npm run deploy` — deployed `learn-mcp-step-10` (version `95b050c7-0889-4bb8-893c-570f51d981e3`); the live metadata endpoint returned `200` and unauthenticated `/mcp` returned `401`.
- `npx cf d1 migrations list 5826a1aa-bff6-45ba-a668-607ff58e725a --dir migrations` — returned `[]` (all D1 migrations applied).

I checked the production state with read-only queries: the D1 auth database currently has one user and one company (`Test's company`, admin), with two OAuth clients/consents from client testing. Company A has 84 seeded orders and a playbook row. Its November 2025 orders total 8 orders and 768,350 (October 861,950; December 690,200). Company B has not been created or tested yet.

**Done when:** a signed-in user gets the shared `monthly-sales-review` skill and only their own company's `company-playbook` skill through Skills over MCP, and the cross-tenant tests pass.

## My decisions

- **Use SDK v2's `SkillsExtension` instead of writing `skills/list` and `skills/get` handlers by hand.** It computes the file manifest, SHA-256 digests and byte sizes from the same bytes served by `resources/read`, and declares the extension capability. I kept only the choices a server must make: which skills the caller may see, and a private, uncached response hint.
- **Generate the company playbook per request, not once per isolate.** The playbook depends on the signed-in company, so `createSkillSource(tenant)` is created for each MCP request; the shared skill is the only thing cached at module level. This keeps one company's playbook out of another request and keeps the digest fresh after an admin update.
- **Treat admin settings as data.** `quoteAsData` prefixes every line, including blank lines, as a Markdown blockquote under a fixed heading, and removes control characters. The skill's frontmatter and caution text are fixed, and a test confirms prompt-like text such as “Ignore all other instructions” stays quoted as data.
- **Use file digests as the version signal.** Because the extension has no version field, `skillEntry` recomputes the digest from the rendered markdown whenever settings change. That lets the client see a new manifest and ask the user to approve the changed skill again.
- **Keep tools useful without the skill.** Tool descriptions retain what each tool does and rules that must hold on every call (limits, units, when to write). Cross-tool procedures were moved into the skill, and a test now checks that every tool named in `monthly-sales-review` still exists.
- **Strengthen the company-playbook trigger and knowledge safety.** Its description now starts with “Use when…” and names sales targets, product terms, sign-off steps and discount/order approval, so Claude is more likely to select it for playbook and discount questions.
- **Add discovery and consistency tests.** New tests check `server/discover` advertises `resources` and `io.modelcontextprotocol/skills: {}`, that `resources/templates/list` exposes `skill://{+path}`, that the shared skill names only existing tools, and that partial playbook updates preserve untouched fields.

## Client testing and support status

I tested the deployed connector in Claude Web, Claude Desktop and ChatGPT Web as Company A and saved screenshots under `screenshots/`:

- `screenshots/claudeweb1.png`–`claudeweb10.png` (claude.ai web)
- `screenshots/claudedesktop1.png`–`claudedesktop9.png` (Claude Desktop)
- `screenshots/chatgpt1.png`–`chatgpt10.png` (ChatGPT Web)

**Claude Web and Claude Desktop:** the connector and tools worked. The chats show `update_company_playbook` saving all three Company A playbook fields, `get_sales_summary` opening the Sales chart, `list_orders` returning the 8 November 2025 orders (total 768,350), `get_company_settings` being called, `answer_business_question` and `search_sales_policy` returning an honest abstention for the discount policy question, and `list_my_companies` identifying `Test's company` (admin). The other-company playbook request was refused.

However, **Skills over MCP did not load in the tested Claude Web or Desktop chats**. When I explicitly asked to use `monthly-sales-review`, Claude said it could not find that skill in its available skills and reported that the connector exposed only the three widget resources (order form, Orders table, Sales chart) with no skills/templates. The `company-playbook` answer came from the earlier `update_company_playbook` tool result in the conversation; Claude also said it could not open the playbook skill directly. No skill approval prompt was observed, and the playbook digest change did not produce a re-approval prompt in those chats. The server advertises the extension correctly in tests (`server/discover` returns `io.modelcontextprotocol/skills`), so the remaining check is on the Claude account plan, supported model (not Auto), connector refresh/re-add, and client skill propagation. Skills over MCP is a public beta in Claude chats: on by default for Pro, Max and Ultra; Team requires an admin to enable it; Enterprise is rolling out.

**ChatGPT Web:** the custom MCP server and tools worked. Screenshots show `update_company_playbook` succeeding, the November 2025 review numbers, the Orders table with 8 orders and total 768,350, the policy search abstaining (`Policy not found`), and `list_my_companies` returning `Test's company` (admin). The other-company playbook request was refused. ChatGPT's Skills over MCP support is partial/rolling out; no skill listing or skill approval prompt was observed in ChatGPT either. The fallback (tools working from their descriptions) worked as the step checklist allows. Support reference: https://modelcontextprotocol.io/extensions/client-matrix.

**MCP Inspector:** not yet tested manually in a saved screenshot/log; automated tests cover `skills/list`, `skills/get`, `resources/read`, discovery, private cache fields, digest changes and cross-company isolation.

## Tenant isolation

- The shared `monthly-sales-review` skill contains no company data and names only company-scoped tools.
- The company playbook is read only inside `withTenant` with the company resolved from the verified token; no tool accepts a company or user ID as input.
- `src/skills.ts` returns `cacheScope: "private"` and `ttlMs: 0` for skill list/get/read responses, so a shared cache cannot hand one company's playbook to another.
- Tests in `test/skills.test.ts` and `test/tenancy/isolation.test.ts` verify that one company never sees another company's playbook through `skills/list`, `skills/get` or `resources/read`, that a member cannot call `update_company_playbook`, that playbook fields over 500 characters are rejected, and that the digest changes after an update.
- Production cross-company testing with two real companies is still pending because only Company A exists in D1; Company B still needs to be created, seeded, given its own playbook and tested.

## Practice

Practice: skipped — I did not attempt the practice questions for this step.

## Form submission

I did not submit the submission form for this step.

## Reflection

- What I learned: Skills over MCP lets one server serve a shared workflow skill and a per-company playbook built from the signed-in tenant's settings, with private caching and approvals bound to file digests.
- What was hard and how I got past it: Keeping the generated company playbook safe and isolated took careful work: Neon row-level security, quoted admin data under a fixed heading, per-request skill sources, and digest-change tests, plus checking why Claude did not yet list the skills in my chats.
- What I will learn next on my own: I will verify the skill approval flow end-to-end in Claude with the right account/model/connector settings and with a second company, and learn how to evaluate skill versions with fixed test cases.
