import { forgetBotSecret, listVaultItems } from "@rakazo/adapters";
import type { Actor, BotSecretMetadata } from "@rakazo/contracts";
import type { RouterContext } from "./context.js";

export function botSecretsRoutes<TScope extends { userId: string; spaceId: string }>(
  ctx: RouterContext,
  helpers: {
    vaultScope: (actor: Actor) => TScope;
    botSecretMetadataDto: (
      row: Awaited<ReturnType<typeof listVaultItems>>[number],
    ) => BotSecretMetadata;
    saveVaultCredential: (
      deps: RouterContext["deps"],
      scope: TScope,
      input: never,
    ) => Promise<BotSecretMetadata>;
  },
) {
  const { deps, authed, repos } = ctx;
  return {
    list: authed.botSecrets.list.handler(async ({ context, input }) => {
      await repos.getBot(context.actor, input.botId);
      const rows = await listVaultItems(
        deps.prisma,
        deps.secrets,
        helpers.vaultScope(context.actor),
      );
      return rows.map(helpers.botSecretMetadataDto);
    }),
    put: authed.botSecrets.put.handler(async ({ context, input }) => {
      await repos.getBot(context.actor, input.botId);
      return helpers.saveVaultCredential(deps, helpers.vaultScope(context.actor), input as never);
    }),
    remove: authed.botSecrets.remove.handler(async ({ context, input }) => {
      await repos.getBot(context.actor, input.botId);
      const { removed } = await forgetBotSecret(
        deps.prisma,
        helpers.vaultScope(context.actor),
        input.name,
      );
      return { ok: true as const, removed };
    }),
  };
}
