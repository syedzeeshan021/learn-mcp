import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

/**
 * Created once per Worker isolate, when the module first loads.
 *
 * The handler itself holds no request data. For every request it calls
 * createServer() from src/server.ts, which builds a new MCP server and
 * registers the tools, then answers that one request.
 */
const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
