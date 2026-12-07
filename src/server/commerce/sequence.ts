import type { DocumentType } from "@/generated/prisma/client";
import type { TenantTx } from "@/server/db";

/**
 * Allocates the next value of a per-organisation, per-financial-year document sequence inside the
 * caller's transaction.
 *
 * The row is created on first use (INSERT … ON CONFLICT DO NOTHING) and then locked with
 * SELECT … FOR UPDATE, so concurrent allocations queue behind each other. Because the increment
 * belongs to the caller's transaction, a rolled-back issue releases its number again – invoice
 * numbers stay gapless and drafts (which never call this) never consume one.
 */
export async function nextSequenceValue(tx: TenantTx, organizationId: string, type: DocumentType, fiscalYear: string): Promise<number> {
  await tx.numberSequence.createMany({
    data: [{ organizationId, type, fiscalYear, nextValue: 1 }],
    skipDuplicates: true,
  });
  const rows = await tx.$queryRaw<{ nextValue: number }[]>`
    SELECT "nextValue" FROM "NumberSequence"
    WHERE "organizationId" = ${organizationId} AND "type" = ${type}::"DocumentType" AND "fiscalYear" = ${fiscalYear}
    FOR UPDATE`;
  const value = rows[0]?.nextValue;
  if (!value) throw new Error(`Number sequence ${type} ${fiscalYear} could not be locked.`);
  await tx.numberSequence.update({
    where: { organizationId_type_fiscalYear: { organizationId, type, fiscalYear } },
    data: { nextValue: { increment: 1 } },
  });
  return value;
}

/** Locks a tenant document row for the rest of the transaction (serialises status changes). */
export async function lockRow(tx: TenantTx, table: "Invoice" | "Quotation", id: string, organizationId: string): Promise<boolean> {
  const rows =
    table === "Invoice"
      ? await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice" WHERE "id" = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`
      : await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Quotation" WHERE "id" = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`;
  return rows.length > 0;
}
