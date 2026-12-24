import type { McpServer } from "@modelcontextprotocol/server";
import {
  SkillsExtension,
  skillEntry,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import { env } from "cloudflare:workers";
import monthlySalesReviewMarkdown from "../skills/monthly-sales-review/SKILL.md?raw";
import {
  readCompanyPlaybook,
  renderCompanyPlaybookSkill,
} from "./company-playbook";
import type { Tenant } from "./tenant";
import { withTenant } from "./tenant-db";

/**
 * Skills over MCP for this server.
 *
 * `SkillsExtension` registers the `skill://` resource template, answers
 * `skills/list` and `skills/get`, serves skill files through `resources/read`,
 * verifies skill entries, and declares the `io.modelcontextprotocol/skills`
 * capability. We only supply a `SkillSource`: which entries this caller may
 * see and read, and how these responses may be cached.
 *
 * The shared skill is the same bytes for every company and is built once per
 * isolate. The source is created per server with the verified tenant, so the
 * company playbook is generated only for that caller's company and never
 * shared between requests or companies.
 */

/** The resource URI of the shared monthly-sales-review skill's SKILL.md. */
export const MONTHLY_SALES_REVIEW_URI =
  "skill://monthly-sales-review/SKILL.md";

/** The resource URI of the per-company company-playbook skill's SKILL.md. */
export const COMPANY_PLAYBOOK_URI = "skill://company-playbook/SKILL.md";

let monthlySalesReviewEntry: Promise<Skill> | undefined;

/**
 * The skill entry (frontmatter, SHA-256 digests and byte sizes) from the same
 * markdown bytes that `resources/read` serves. Built once because the shared
 * skill is immutable for the life of the isolate.
 */
function sharedMonthlySalesReview(): Promise<Skill> {
  monthlySalesReviewEntry ??= skillEntry("monthly-sales-review", {
    "SKILL.md": monthlySalesReviewMarkdown,
  });
  return monthlySalesReviewEntry;
}

type LoadedPlaybook = {
  markdown: string;
  entry: Skill;
};

/**
 * Read the caller's playbook from its own database through the tenant router
 * and build the skill entry from those exact bytes.
 *
 * No cache: the digest changes whenever the settings change, so the client
 * sees new content and asks the user to approve the skill again. The source
 * is per request, so this reads under the verified tenant and never accepts a
 * company ID from input.
 */
async function loadCompanyPlaybook(tenant: Tenant): Promise<LoadedPlaybook> {
  const playbook = await withTenant(env, tenant, (client, orgId) =>
    readCompanyPlaybook(client, orgId),
  );
  const markdown = renderCompanyPlaybookSkill(playbook);
  const entry = await skillEntry("company-playbook", {
    "SKILL.md": markdown,
  });
  return { markdown, entry };
}

/** The skills this caller may see, get and read. */
function createSkillSource(tenant: Tenant): SkillSource {
  // One request's list/get/read may ask for the playbook more than once; keep
  // the same bytes and digest for that request only.
  let playbookPromise: Promise<LoadedPlaybook> | undefined;
  function companyPlaybook(): Promise<LoadedPlaybook> {
    playbookPromise ??= loadCompanyPlaybook(tenant);
    return playbookPromise;
  }

  return {
    async list() {
      return {
        skills: [
          await sharedMonthlySalesReview(),
          (await companyPlaybook()).entry,
        ],
      };
    },
    async get(uri) {
      if (uri === MONTHLY_SALES_REVIEW_URI) {
        return sharedMonthlySalesReview();
      }
      if (uri === COMPANY_PLAYBOOK_URI) {
        return (await companyPlaybook()).entry;
      }
      return undefined;
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      if (uri === MONTHLY_SALES_REVIEW_URI) {
        return {
          text: monthlySalesReviewMarkdown,
          mimeType: "text/markdown",
        };
      }
      if (uri === COMPANY_PLAYBOOK_URI) {
        return {
          text: (await companyPlaybook()).markdown,
          mimeType: "text/markdown",
        };
      }
      return undefined;
    },
  };
}

/**
 * Attach the Skills over MCP extension to one request's server.
 *
 * Cache scope is deliberately private and `ttlMs` is zero: the listing and
 * the company playbook depend on the caller's company, so they must never be
 * shared by a public cache, and a changed playbook digest should be observed
 * immediately. Must run before the server connects.
 */
export function registerSkills(server: McpServer, tenant: Tenant): void {
  const skills = new SkillsExtension({
    source: createSkillSource(tenant),
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
  skills.attach(server);
}
