import { Prisma } from "@prisma/client";
import prismadb from "@/lib/prismadb";

/**
 * When a salon is busy. Shared by the time picker
 * (GET /api/public/saloons/[id]/available-slots) and checkout
 * (POST /api/checkout), so the times offered and the times accepted always
 * follow the same rule: a provider can't do two treatments at once, so every
 * booking at the salon that isn't cancelled blocks its time — including
 * unpaid `pending` ones until they expire (lib/expire-bookings.ts).
 */

export const MINUTE_MS = 60_000;
export const DEFAULT_DURATION = 60;
const DAY_MS = 24 * 60 * MINUTE_MS;

type Db = Prisma.TransactionClient | typeof prismadb;

export type Interval = { start: number; end: number };

/** serviceId → minutes, for everything this salon offers. */
export async function salonDurations(saloonId: string, db: Db = prismadb): Promise<Map<string, number>> {
  const rows = await db.saloonService.findMany({
    where: { saloonId, saloon: { deletedAt: null } },
    select: { serviceId: true, durationMinutes: true },
  });
  return new Map(rows.map((s) => [s.serviceId, s.durationMinutes || DEFAULT_DURATION]));
}

/**
 * Busy intervals at a salon between `from` and `to`. Looks back one extra day
 * so a late booking running past midnight still blocks.
 */
export async function busyIntervals(
  saloonId: string,
  from: Date,
  to: Date,
  durations: Map<string, number>,
  db: Db = prismadb,
): Promise<Interval[]> {
  const bookings = await db.booking.findMany({
    where: {
      saloonId,
      bookingTime: { gte: new Date(from.getTime() - DAY_MS), lt: to },
      status: { not: "cancelled" },
    },
    select: { bookingTime: true, serviceId: true },
  });
  return bookings.map((b) => {
    const start = new Date(b.bookingTime).getTime();
    return { start, end: start + (durations.get(b.serviceId) ?? DEFAULT_DURATION) * MINUTE_MS };
  });
}

export function overlaps(start: number, end: number, busy: Interval[]): boolean {
  return busy.some((b) => start < b.end && b.start < end);
}

/**
 * Serialises checkouts for one salon until the surrounding transaction ends,
 * so two customers paying for the same time at the same moment can't both
 * pass the overlap check. Lock salons in a fixed order to avoid deadlocks.
 */
export async function lockSalon(tx: Prisma.TransactionClient, saloonId: string) {
  await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${"booking:" + saloonId}))) AS locked`;
}
