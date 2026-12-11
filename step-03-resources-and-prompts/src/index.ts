import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

/**
 * Created once per Worker isolate, when the module first loads.
 *
 * The handler holds no request data. For every request it calls
 * createServer() from src/server.ts, which builds a new MCP server and
 * registers the tools, resources and prompts, then answers that one request.
 *
 * The handler also owns the `subscriptions/listen` bus. Its `notify` controls
 * publish change events to every open listen stream in this isolate, so the
 * server gets them and can announce a new or deleted note resource.
 */
const mcpHandler = createMcpHandler(() => createServer(mcpHandler.notify));

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
