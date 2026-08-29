import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Request, type Response } from "express";
import { checkAuthConfig } from "./oura.js";
import { registerTools } from "./tools.js";

function buildServer(): McpServer {
  const server = new McpServer({ name: "oura-mcp-server", version: "1.0.0" });
  registerTools(server);
  return server;
}

// Shared secret check. Accepts the secret via:
//   - path segment:  /mcp/<SECRET>
//   - Authorization:  Bearer <SECRET>
//   - query param:    ?key=<SECRET>
// If MCP_SECRET is unset, the endpoint is open (not recommended for production).
function authorized(req: Request): boolean {
  const secret = process.env.MCP_SECRET;
  if (!secret) return true;
  if (req.params.secret === secret) return true;
  const auth = req.headers.authorization;
  if (auth && auth.replace(/^Bearer\s+/i, "") === secret) return true;
  if (typeof req.query.key === "string" && req.query.key === secret) return true;
  return false;
}

async function handleMcp(req: Request, res: Response): Promise<void> {
  if (!authorized(req)) {
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: missing or invalid MCP secret." },
      id: null,
    });
    return;
  }
  // Stateless: a fresh transport + server per request avoids request-id collisions and scales simply.
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

function main(): void {
  // Surfaces an unwritable token store at boot rather than on the restart weeks
  // later that would otherwise be the first sign of trouble.
  checkAuthConfig();

  const app = express();
  app.use(express.json({ limit: "4mb" }));

  app.get("/", (_req, res) => {
    res.json({ name: "oura-mcp-server", status: "ok", endpoint: "/mcp" });
  });
  app.get("/health", (_req, res) => res.json({ status: "healthy" }));

  // Both routes work; the secret-in-path form is the most portable across MCP clients.
  app.post("/mcp", handleMcp);
  app.post("/mcp/:secret", handleMcp);

  const port = parseInt(process.env.PORT || "3000", 10);
  app.listen(port, () => {
    console.error(`oura-mcp-server listening on :${port} (POST /mcp)`);
  });
}

main();
