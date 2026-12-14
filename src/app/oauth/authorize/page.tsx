import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { oauthCopy } from "@/lib/copy/oauth";
import { readAccountEmail } from "@/server/account/profile";
import { isAuthConfigured } from "@/server/auth/config";
import { getLocale } from "@/server/i18n/getLocale";
import { buildAuthorizePageModel } from "@/server/passport-mcp/oauth/authorize-page";
import { systemRuntime } from "@/server/passport-mcp/oauth/config";
import { oauthConfigFromEnv } from "@/server/passport-mcp/oauth/env";
import { signInForAuthorize, switchAccount } from "./actions";
import { ConsentView, MessageView, SignInView } from "./ConsentView";
import "./oauth.css";

/**
 * `GET /oauth/authorize`: the hand-passport connector's sign-in and consent
 * page (spec 3.3, decisions 2026-12-13; candidate, 未拍板). Every decision is
 * made by `buildAuthorizePageModel`; this file only renders it.
 *
 * Headers, as they are: the site-wide `Referrer-Policy:
 * strict-origin-when-cross-origin` stays (red-team 1: `no-referrer` here would
 * make the consent POST carry `Origin: null`), the CSP's `frame-ancestors
 * 'none'` blocks click-jacking, and the page is dynamic (it reads the
 * session), which Next serves with `Cache-Control: private, no-cache,
 * no-store`. `robots.ts` also disallows `/oauth/`.
 */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: oauthCopy(await getLocale()).metaTitle,
    robots: { index: false, follow: false },
  };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

interface SessionUser {
  id: string;
  name: string | null;
  image: string | null;
}

export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const config = oauthConfigFromEnv();
  if (!config) notFound();
  const [locale, query] = await Promise.all([getLocale(), searchParams]);
  const copy = oauthCopy(locale);

  const signedIn: { user: SessionUser | null } = { user: null };
  const model = await buildAuthorizePageModel({
    query,
    config,
    authConfigured: isAuthConfigured(),
    getUserId: async () => {
      const session = await auth();
      const user = session?.user;
      if (!user?.id) return null;
      signedIn.user = {
        id: user.id,
        name: user.name ?? null,
        image: user.image ?? null,
      };
      return user.id;
    },
    runtime: systemRuntime,
  });

  switch (model.kind) {
    case "not-found":
      return notFound();
    case "redirect":
      // A page render's redirect() is a 307 (red-team 1: stated as it is).
      return redirect(model.url);
    case "invalid-link":
      return (
        <MessageView
          title={copy.interstitial.errorTitles.invalid_link}
          body={copy.interstitial.errorBodies.invalid_link}
        />
      );
    case "unavailable":
      return (
        <MessageView
          title={copy.unavailableTitle}
          body={copy.unavailableBody}
        />
      );
    case "sign-in":
      return (
        <SignInView
          copy={copy}
          label={model.label}
          backUrl={model.backUrl}
          signInAction={signInForAuthorize.bind(null, model.returnPath)}
        />
      );
    case "consent": {
      // An extra: the page still renders, showing the name, if the read fails.
      const email = await readAccountEmail(model.userId).catch(() => null);
      return (
        <ConsentView
          copy={copy}
          label={model.label}
          host={model.host}
          backUrl={model.backUrl}
          account={{
            email,
            name: signedIn.user?.name ?? null,
            image: signedIn.user?.image ?? null,
          }}
          fields={model.fields}
          canSave={model.canSave}
          switchAccountAction={switchAccount.bind(null, model.returnPath)}
        />
      );
    }
  }
}
