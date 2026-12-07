"use node";

import { ConvexError, v } from "convex/values";
import { api, internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { action } from "./_generated/server.js";
import { capturedPostOf, CRAWLER_USER_AGENT, isHttpsOn } from "./source_platform.js";

const MAX_HOPS = 5;
const FETCH_TIMEOUT_MS = 10_000;

/**
 * Add the publication behind a pasted link (ADR-095). A share link carries no
 * publication identity: its redirects are followed, only between pages of the
 * declared platforms, until one does.
 */
export const submitLink = action({
  args: { instanceId: v.string(), url: v.string() },
  handler: async (ctx, args): Promise<{ sourceId: Id<"sources">; duplicate: boolean }> => {
    const platforms = await ctx.runQuery(internal.manual_source_intake.platformsFor, { instanceId: args.instanceId });
    const identifies = (url: URL) =>
      platforms.some((p) => isHttpsOn(url.href, p.pageHosts) && capturedPostOf(p, `${url.hostname.toLowerCase().replace(/^www\./, "")}${url.pathname}`));
    const onPlatform = (url: URL) => platforms.some((p) => isHttpsOn(url.href, p.pageHosts)) && !url.username && !url.password && !url.port;

    let url = args.url;
    let current = URL.canParse(url.trim()) ? new URL(url.trim()) : undefined;
    for (let hop = 0; hop < MAX_HOPS && current && onPlatform(current) && !identifies(current); hop += 1) {
      const location = await redirectOf(current);
      if (!location) break;
      current = new URL(location, current);
      // The query and fragment of a redirect are tracking: the path identifies the publication.
      if (onPlatform(current) && identifies(current)) url = `${current.origin}${current.pathname}`;
    }
    return await ctx.runMutation(api.manual_source_intake.submitManualUrl, { instanceId: args.instanceId, url });
  },
});

async function redirectOf(url: URL): Promise<string | null> {
  try {
    const response = await fetch(url.href, { redirect: "manual", headers: { "user-agent": CRAWLER_USER_AGENT }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    return response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
  } catch {
    throw new ConvexError("Could not open this link. Try again, or paste the address of the publication itself.");
  }
}
