import { createHash } from "node:crypto";
import {
  type ComparisonList,
  type ComparisonRecord,
  ComparisonRecordSchema,
  type ComparisonRunRequest,
  type ComparisonSummary,
  comparisonPageSize,
} from "@metis/contracts";
import { and, desc, eq } from "drizzle-orm";
import { Schema } from "effect";
import type { AppDatabase } from "../db/persistence";
import { matchupComparisons } from "../db/schema";
import {
  ComparisonNotFound,
  ComparisonRequestConflict,
  MatchupConflict,
  MatchupNotFound,
} from "../errors";

export type ComparisonDatabase = Pick<AppDatabase, "select" | "insert">;

type ComparisonRow = typeof matchupComparisons.$inferSelect;

export const comparisonRequestFingerprint = ({
  expectedRevision,
  date,
  slotId,
  candidateIds,
  seed,
  trialCount,
}: ComparisonRunRequest) =>
  createHash("sha256")
    .update(JSON.stringify({ expectedRevision, date, slotId, candidateIds, seed, trialCount }))
    .digest("hex");

const recordFor = (row: ComparisonRow): ComparisonRecord =>
  Schema.decodeUnknownSync(ComparisonRecordSchema)({
    id: row.id,
    matchupId: row.matchupId,
    matchupRevision: row.matchupRevision,
    decisionDate: row.decisionDate,
    slotId: row.slotId,
    candidateIds: row.candidateIds,
    createdAt: row.createdAt.toISOString(),
    snapshot: row.snapshot,
    result: row.result,
  });

export const findByRequestKey = (db: ComparisonDatabase, matchupId: string, requestKey: string) =>
  db
    .select()
    .from(matchupComparisons)
    .where(
      and(
        eq(matchupComparisons.matchupId, matchupId),
        eq(matchupComparisons.requestKey, requestKey),
      ),
    )
    .get();

export const resolveRetry = (
  db: ComparisonDatabase,
  matchupId: string,
  requestKey: string,
  fingerprint: string,
) => {
  const row = findByRequestKey(db, matchupId, requestKey);
  if (!row) return undefined;
  if (row.requestFingerprint !== fingerprint) {
    throw new ComparisonRequestConflict({
      message: "This request key was already used with different comparison inputs.",
    });
  }
  return recordFor(row);
};

export const readComparison = (db: ComparisonDatabase, matchupId: string, comparisonId: string) => {
  const row = db
    .select()
    .from(matchupComparisons)
    .where(
      and(eq(matchupComparisons.matchupId, matchupId), eq(matchupComparisons.id, comparisonId)),
    )
    .get();
  if (!row) throw new ComparisonNotFound();
  return recordFor(row);
};

export const listComparisons = (
  db: ComparisonDatabase,
  matchupId: string,
  offset: number,
): ComparisonList => {
  const rows = db
    .select()
    .from(matchupComparisons)
    .where(eq(matchupComparisons.matchupId, matchupId))
    .orderBy(desc(matchupComparisons.createdAt), desc(matchupComparisons.id))
    .limit(comparisonPageSize + 1)
    .offset(offset)
    .all();
  const comparisons = rows.slice(0, comparisonPageSize).map((row): ComparisonSummary => {
    const record = recordFor(row);
    const players = new Map(
      record.snapshot.candidate.players.map((player) => [player.nbaPlayerId, player.displayName]),
    );
    return {
      id: record.id,
      matchupId: record.matchupId,
      decisionDate: record.decisionDate,
      slot: record.snapshot.candidate.slot,
      candidates: record.candidateIds.flatMap((nbaPlayerId) => {
        const displayName = players.get(nbaPlayerId);
        return displayName === undefined ? [] : [{ nbaPlayerId, displayName }];
      }),
      ranking: record.result.reference.ranking,
      createdAt: record.createdAt,
    };
  });
  return { comparisons, hasMore: rows.length > comparisonPageSize };
};

export const insertComparison = (
  db: ComparisonDatabase,
  input: {
    readonly id: string;
    readonly matchupId: string;
    readonly requestKey: string;
    readonly requestFingerprint: string;
    readonly matchupRevision: number;
    readonly decisionDate: string;
    readonly slotId: number;
    readonly candidateIds: readonly number[];
    readonly createdAt: Date;
    readonly snapshot: ComparisonRecord["snapshot"];
    readonly result: ComparisonRecord["result"];
  },
) => {
  db.insert(matchupComparisons).values(input).run();
  return Schema.decodeUnknownSync(ComparisonRecordSchema)({
    id: input.id,
    matchupId: input.matchupId,
    matchupRevision: input.matchupRevision,
    decisionDate: input.decisionDate,
    slotId: input.slotId,
    candidateIds: input.candidateIds,
    createdAt: input.createdAt.toISOString(),
    snapshot: input.snapshot,
    result: input.result,
  });
};

export const ensureRevision = (
  current: { readonly revision: number } | undefined,
  expectedRevision: number,
) => {
  if (!current) throw new MatchupNotFound();
  if (current.revision !== expectedRevision) {
    throw new MatchupConflict({
      message: "This matchup changed while the comparison was running. Reload and try again.",
    });
  }
};
