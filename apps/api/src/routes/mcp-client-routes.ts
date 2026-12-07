import type { McpDefaultClientDeps } from "../integrations/mcp-default-clients.js";
import {
  getMcpDefaultClients,
  removeMcpDefaultClient,
  saveMcpDefaultClient,
} from "../integrations/mcp-default-clients.js";
import {
  createMcpOAuthClient,
  listMcpOAuthClients,
  removeMcpOAuthClient,
  updateMcpOAuthClient,
} from "../integrations/mcp-oauth-clients.js";
import type { RouterContext } from "./context.js";

export function mcpClientRoutes(ctx: RouterContext, defaultClientDeps: McpDefaultClientDeps) {
  const { deps, authed } = ctx;
  return {
    oauthClients: {
      list: authed.mcp.oauthClients.list.handler(({ context }) =>
        listMcpOAuthClients(deps, context.actor),
      ),
      create: authed.mcp.oauthClients.create.handler(({ context, input }) =>
        createMcpOAuthClient(deps, context.actor, input),
      ),
      update: authed.mcp.oauthClients.update.handler(({ context, input }) =>
        updateMcpOAuthClient(deps, context.actor, input),
      ),
      remove: authed.mcp.oauthClients.remove.handler(({ context, input }) =>
        removeMcpOAuthClient(deps, context.actor, input.id),
      ),
    },
    defaultClients: {
      get: authed.mcp.defaultClients.get.handler(({ context }) =>
        getMcpDefaultClients(defaultClientDeps, context.actor),
      ),
      save: authed.mcp.defaultClients.save.handler(({ context, input }) =>
        saveMcpDefaultClient(defaultClientDeps, context.actor, input),
      ),
      remove: authed.mcp.defaultClients.remove.handler(({ context, input }) =>
        removeMcpDefaultClient(defaultClientDeps, context.actor, input.issuer),
      ),
    },
  };
}
