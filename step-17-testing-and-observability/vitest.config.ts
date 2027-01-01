import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { localHyperdriveConnectionString, readDevVars } from "./dev-vars.ts";

// The Workers pool starts every binding declared in cloudflare.config.ts, and
// a Hyperdrive binding needs a local connection string. `cf dev` and this
// runner both read .dev.vars through dev-vars.ts. Values already set in the
// environment win.
for (const [key, value] of Object.entries(readDevVars())) {
  if (process.env[key] === undefined) {
    process.env[key] = value;
  }
}

// Tests and CI never call Workers AI: they use the deterministic embedder, so
// they need no network, no token and no Cloudflare login. The test Worker reads
// this through the EMBEDDER binding in cloudflare.config.ts.
process.env.EMBEDDER = "test";

// A local test HMAC key for confirmation requestState. Production supplies
// a real Worker secret; this keeps unit tests independent of .dev.vars.
if (process.env.REQUEST_STATE_SECRET === undefined) {
  process.env.REQUEST_STATE_SECRET =
    "test-request-state-secret-0123456789abcdef0123456789abcdef";
}

// A local test secret for Better Auth sessions, cookies and OAuth state. CI has
// no .dev.vars, so without this every session cookie would be signed with no
// secret and treated as signed out. A real .dev.vars value still wins locally.
if (process.env.BETTER_AUTH_SECRET === undefined) {
  process.env.BETTER_AUTH_SECRET =
    "test-better-auth-secret-0123456789abcdef0123456789abcdef";
}

/**
 * A local Hyperdrive string counts as configured when it is a Postgres URL for
 * a real host. Placeholders (`.dev.vars.example`, or the fail-closed enterprise
 * stand-in) do not, so the tests that need that branch skip instead of failing
 * to connect.
 */
function isConfiguredBranch(value: string | undefined): boolean {
  const url = value ?? "";
  return (
    url.startsWith("postgres") &&
    !url.includes("@host/") &&
    !url.toLowerCase().includes("paste-") &&
    !url.toLowerCase().includes("not-created")
  );
}

const hasDevBranch = isConfiguredBranch(localHyperdriveConnectionString());
const hasEnterpriseBranch = isConfiguredBranch(
  localHyperdriveConnectionString("HYPERDRIVE_ENTERPRISE"),
);

export default defineConfig({
  plugins: [
    // Runs the tests inside the Workers runtime, using this step's
    // cloudflare.config.ts so the test Worker matches the deployed one.
    cloudflareTest({
      config: true,
      // The AI binding is remote by nature. Tests use the deterministic
      // embedder, so keeping bindings local means no Cloudflare login and no
      // accidental spend when the suite runs in CI.
      remoteBindings: false,
    }),
  ],
  // The database tests talk to a remote Neon branch through Hyperdrive. The
  // default 5 seconds is shorter than a cold branch's first round trip.
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  define: {
    __HAS_DEV_BRANCH__: JSON.stringify(hasDevBranch),
    __HAS_ENTERPRISE_BRANCH__: JSON.stringify(hasEnterpriseBranch),
  },
});
