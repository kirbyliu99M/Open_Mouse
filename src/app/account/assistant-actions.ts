"use server";

/**
 * 「中斷連接」 on the account page (spec 3.7; Pencil AU-6; candidate, 未拍板).
 * The user id comes from the session only; the form names a family id or
 * "all", and `parseDisconnectTarget` rejects anything else. Off (a no-op
 * "error") when the OAuth env is not set, as the section is then not drawn.
 * Next.js checks a server action's Origin against the host before it runs.
 */
import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { log } from "@/server/log";
import {
  disconnectAssistants,
  parseDisconnectTarget,
} from "@/server/passport-mcp/oauth/connections";
import { createDrizzleGrantStore } from "@/server/passport-mcp/oauth/drizzle-grant-store";
import { errorKind, oauthConfigFromEnv } from "@/server/passport-mcp/oauth/env";

export type DisconnectState = "idle" | "error";

export async function disconnectAssistant(
  _previous: DisconnectState,
  formData: FormData,
): Promise<DisconnectState> {
  if (oauthConfigFromEnv() === null) return "error";
  const session = await auth();
  const uid = session?.user?.id;
  if (typeof uid !== "string" || uid === "") return "error";
  const target = parseDisconnectTarget(formData.get("target"));
  if (target === null) return "error";
  try {
    await disconnectAssistants(createDrizzleGrantStore(), uid, target);
  } catch (error) {
    log.error("passport_oauth.disconnect_failed", { kind: errorKind(error) });
    return "error";
  }
  revalidatePath("/account");
  return "idle";
}
