"use server";

/**
 * Server actions of `/oauth/authorize` (spec 2.1 step 4 and 2.5; candidate,
 * 未拍板). Each takes the authorize return path as a bound argument and parses
 * it again before use (`safeAuthorizeReturnPath`): only a well-formed
 * `/oauth/authorize?...` built from validated fields is ever a redirect
 * target, so neither action can send the browser anywhere else.
 */
import { signIn, signOut } from "@/auth";
import { safeAuthorizeReturnPath } from "@/server/passport-mcp/oauth/authorize-page";
import { oauthConfigFromEnv } from "@/server/passport-mcp/oauth/env";

function target(returnPath: unknown): string {
  return safeAuthorizeReturnPath(returnPath, oauthConfigFromEnv()) ?? "/";
}

/**
 * Google sign-in, then back to the same authorize request. `prompt:
 * select_account` lets the person choose which Google account to connect
 * instead of silently reusing the one the browser is signed in to.
 */
export async function signInForAuthorize(returnPath: string): Promise<void> {
  await signIn(
    "google",
    { redirectTo: target(returnPath) },
    { prompt: "select_account" },
  );
}

/** 「不是你？換帳號」: sign out of this site, then back to the same request (the sign-in step). */
export async function switchAccount(returnPath: string): Promise<void> {
  await signOut({ redirectTo: target(returnPath) });
}
