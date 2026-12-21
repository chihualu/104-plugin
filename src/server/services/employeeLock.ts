import type { Prisma } from '@prisma/client';

// Existing duplicates must remain valid. Serialize new binds and grants on the
// same employee key even if there is no row yet for SELECT ... FOR UPDATE.
export async function lockEmployee(tx: Prisma.TransactionClient, company: string, internal: string, empId: string) {
  const key = JSON.stringify(['employee', company, internal, empId]);
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}
