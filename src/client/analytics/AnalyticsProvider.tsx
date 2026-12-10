"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { useConsent } from "@/client/consent/consent";
import { startAnalytics } from "./client";
import { disableGa4, enableGa4, ga4PageView, ga4Step } from "./ga4";
import { internalVisitor } from "./internalVisitor";
import { analyticsMutedPath } from "./mutedPaths";
import { track } from "./track";

/**
 * Starts PostHog once and sends `$pageview` on each App Router path change.
 * GA4 follows the cookie choice: loaded on "granted", switched off (and its
 * cookies deleted) on "denied", and never loaded before a choice is made.
 */
export function AnalyticsProvider() {
  const pathname = usePathname();
  const consent = useConsent();
  const step = ga4Step(consent);
  const ga4On = step === "enable";
  // The hidden tester page sends no page view (mutedPaths.ts).
  const muted = analyticsMutedPath(pathname);
  useEffect(() => {
    startAnalytics();
  }, []);
  useEffect(() => {
    if (!muted) track("$pageview", {});
  }, [pathname, muted]);
  useEffect(() => {
    if (step === "enable") enableGa4();
    else if (step === "disable") disableGa4();
  }, [step]);
  // After the effect above, so GA4 is active by the time the first page
  // view is sent; again on every route change and when consent is given.
  useEffect(() => {
    // A browser the team marked as its own sends no GA4 page view either
    // (internalVisitor.ts); track() covers every other event.
    if (ga4On && !muted && !internalVisitor()) ga4PageView();
  }, [pathname, ga4On, muted]);
  return null;
}
