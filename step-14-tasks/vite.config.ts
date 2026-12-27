import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// `cf dev` and `cf build` delegate to Vite, which needs Cloudflare's plugin
// to serve and bundle the Worker described in cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflare()],
});
