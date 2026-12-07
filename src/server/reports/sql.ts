/**
 * SQL building blocks shared by the report queries. Every query that uses these still filters
 * each tenant table by `"organizationId"` explicitly – these helpers only build expressions.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import type { Granularity } from "./math";

/**
 * Bucket key (yyyy-MM-dd of the bucket start) for a timestamp column. Timestamps are stored in
 * UTC, so they are shifted into the report time zone before truncating. Use with `GROUP BY 1`.
 */
export function tsBucket(column: Prisma.Sql, unit: Granularity, tz: string): Prisma.Sql {
  return Prisma.sql`to_char(date_trunc(${unit}::text, (${column} AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text), 'YYYY-MM-DD')`;
}

/** Bucket key for a calendar-date column (stored as UTC midnight, e.g. invoice dates). */
export function dateBucket(column: Prisma.Sql, unit: Granularity): Prisma.Sql {
  return Prisma.sql`to_char(date_trunc(${unit}::text, ${column}), 'YYYY-MM-DD')`;
}

/** Month key ("yyyy-MM") of a timestamp column in the report time zone. */
export function tsMonth(column: Prisma.Sql, tz: string): Prisma.Sql {
  return Prisma.sql`to_char((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text, 'YYYY-MM')`;
}

/** `AND <column> = value` when value is set, nothing otherwise. */
export function andEq(column: Prisma.Sql, value: string | null | undefined): Prisma.Sql {
  return value ? Prisma.sql`AND ${column} = ${value}` : Prisma.empty;
}

export const sql = Prisma.sql;
export const empty = Prisma.empty;
export const raw = Prisma.raw;
export const join = Prisma.join;

/** Runs a read-only report query (always written with explicit organisation filters). */
export function query<T>(statement: Prisma.Sql): Promise<T[]> {
  return prisma.$queryRaw<T[]>(statement);
}

/** Lookup of user display names (users may have left the organisation but still own records). */
export async function userNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!unique.length) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}
