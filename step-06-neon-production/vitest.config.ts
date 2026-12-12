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

// The Worker cannot see .dev.vars, so the tests that need the dev branch get
// this flag at build time instead (see test/app-role.test.ts). A placeholder
// host means the branch is not set up yet.
const hasDevBranch = (() => {
  const value = localHyperdriveConnectionString() ?? "";
  // .dev.vars.example ships a placeholder host; treat it as not set up.
  return value.startsWith("postgres") && !value.includes("@host/");
})();

export default defineConfig({
  plugins: [
    // Runs the tests inside the Workers runtime, using this step's
    // cloudflare.config.ts so the test Worker matches the deployed one.
    cloudflareTest({
      config: true,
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
  },
});

