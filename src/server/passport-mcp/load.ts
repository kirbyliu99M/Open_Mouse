import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { scanMeasurements, scanSessions, scans } from "../../db/schema";
import { randomUUID } from "node:crypto";
import { loadOwnedFit, scoreOwnedHand } from "../fit/core";
import { createDrizzleFitRepo } from "../fit/drizzle-repo";
import { createDrizzleSurveyReferenceSource } from "../fit/survey-reference-source";
import { createDrizzleScanRepo } from "../scans/drizzle-repo";
import type { HandRecord, LoadHandOptions } from "./protocol";
import { typedOwnedScan } from "./typed";

/**
 * The signed-in user's latest scan, scored with the same core as the results
 * page (`loadOwnedFit`: ownership check, listed catalogue, automatic survey
 * calibration). Read only; nothing is written. The scan's id goes back too,
 * for `report_outcome` (2026-12-15, candidate), which stores a report against it.
 *
 * With `opts.typed` (sizes the person typed in their assistant; demo prep
 * 2026-12-15, candidate, 未拍板) no scan is read: the typed hand is scored as
 * a manual-entry hand by the same core (`scoreOwnedHand`), under a throwaway
 * id, and `scan` is null. Nothing is stored.
 */
export function createLoadHand(userId: string) {
  const db = getDb();
  return async (opts: LoadHandOptions): Promise<HandRecord | null> => {
    if (opts.typed) {
      const scored = await scoreOwnedHand(
        randomUUID(),
        typedOwnedScan(opts.typed),
        { userId },
        { includeVertical: false, gripStyle: opts.typed.gripStyle },
        {
          fitRepo: createDrizzleFitRepo(),
          surveyReferences: createDrizzleSurveyReferenceSource(),
        },
      );
      return { fit: scored.fit, measurements: scored.measurements, scan: null };
    }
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
      scanId: latest.scanId,
      scan: {
        scannedAt: latest.createdAt,
        calibrationMethod: result.calibrationMethod,
      },
    };
  };
}
