"use server";

/**
 * 「刪除」 on a row of 「使用回報」 (report_outcome storage; candidate, 未拍板
 * 2026-12-15). The user id comes from the session only; the form names a row
 * id, and the delete matches it AND the owner (`deleteOwnOutcome`). Next.js
 * checks a server action's Origin against the host before it runs.
 */
import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { log } from "@/server/log";
import { errorKind } from "@/server/passport-mcp/oauth/env";
import {
  deleteOwnOutcome,
  type OutcomeDeleteState,
} from "@/server/passport-mcp/outcome-account";
import { createDrizzlePassportOutcomeRepo } from "@/server/passport-mcp/outcome-repo";

export async function deleteOutcome(
  _previous: OutcomeDeleteState,
  formData: FormData,
): Promise<OutcomeDeleteState> {
  const result = await deleteOwnOutcome(
    {
      getUserId: async () => {
        const uid = (await auth())?.user?.id;
        return typeof uid === "string" ? uid : null;
      },
      repo: createDrizzlePassportOutcomeRepo(),
      onError: (error) =>
        log.error("passport_mcp.outcome_delete_failed", {
          kind: errorKind(error),
        }),
    },
    formData,
  );
  if (result === "idle") revalidatePath("/account");
  return result;
}
