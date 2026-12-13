import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { scanMeasurements, scanSessions, scans } from "../../db/schema";
import { loadOwnedFit } from "../fit/core";
import { createDrizzleFitRepo } from "../fit/drizzle-repo";
import { createDrizzleSurveyReferenceSource } from "../fit/survey-reference-source";
import { createDrizzleScanRepo } from "../scans/drizzle-repo";
import type { HandRecord, LoadHandOptions } from "./protocol";

/**
 * The signed-in user's latest scan, scored with the same core as the results
 * page (`loadOwnedFit`: ownership check, listed catalogue, automatic survey
 * calibration). Read only; nothing is written.
 */
export function createLoadHand(userId: string) {
  const db = getDb();
  return async (opts: LoadHandOptions): Promise<HandRecord | null> => {
    const [latest] = await db
      .select({ scanId: scans.id, createdAt: scans.createdAt })
      .from(scans)
      .innerJoin(scanSessions, eq(scans.sessionId, scanSessions.id))
      .innerJoin(scanMeasurements, eq(scanMeasurements.scanId, scans.id))
      .where(eq(scanSessions.userId, userId))
      .orderBy(desc(scans.createdAt))
      .limit(1);
    if (!latest) return null;

    const result = await loadOwnedFit(
      latest.scanId,
      { userId, cookieSessionId: null },
      {
        includeVertical: false,
        ...(opts.gripStyle ? { gripStyle: opts.gripStyle } : {}),
      },
      {
        scanRepo: createDrizzleScanRepo(),
        fitRepo: createDrizzleFitRepo(),
        surveyReferences: createDrizzleSurveyReferenceSource(),
      },
    );
    if (result.status !== "ok") return null;
    return {
      fit: result.fit,
      measurements: result.measurements,
      scan: {
        scannedAt: latest.createdAt,
        calibrationMethod: result.calibrationMethod,
      },
    };
  };
}
