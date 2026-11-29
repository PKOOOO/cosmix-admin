import Stripe from "stripe";
import prismadb from "@/lib/prismadb";
import { stripe } from "@/lib/stripe";
import { confirmPendingBookings } from "@/lib/booking-confirmation";

/**
 * Frees the time of checkouts that were opened and never paid (29 Nov 2026).
 *
 * POST /api/checkout creates `pending` bookings before the customer pays, and
 * they block their time like any booking (lib/booking-slots.ts). Stripe never
 * cancels an abandoned PaymentIntent by itself, so without this job an
 * abandoned checkout blocked its slot forever.
 *
 * For every pending booking older than EXPIRE_AFTER_MINUTES, Stripe decides:
 * - paid (succeeded / processing) → confirmed, in case the app's PATCH and
 *   the webhook both missed it. A late payment is never lost.
 * - not paid → the PaymentIntent is cancelled FIRST, so the customer can no
 *   longer pay for a time that is about to be given away, then the bookings
 *   are cancelled. If cancelling fails because the payment just went
 *   through, the bookings are confirmed instead.
 * - Stripe unreachable → left alone until the next run.
 *
 * No push or email is sent: the customer never finished booking.
 * Run by the Railway cron service `cron-expire-bookings` (every 10 min) via
 * GET /api/cron/expire-bookings, so a slot is held for at most ~40 min.
 */

export const EXPIRE_AFTER_MINUTES = 30;
const REASON = "Payment not completed";
const PAID: Stripe.PaymentIntent.Status[] = ["succeeded", "processing"];

export type ExpiryResult = { checked: number; cancelled: number; confirmed: number; skipped: number };

async function cancelBookings(ids: string[]) {
  const { count } = await prismadb.booking.updateMany({
    where: { id: { in: ids }, status: "pending" },
    data: { status: "cancelled", cancelReason: REASON },
  });
  return count;
}

async function confirm(ids: string[]) {
  const rows = await prismadb.booking.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } });
  await confirmPendingBookings(rows);
  return rows.filter((r) => r.status === "pending").length;
}

export async function expireAbandonedBookings(now = new Date()): Promise<ExpiryResult> {
  const cutoff = new Date(now.getTime() - EXPIRE_AFTER_MINUTES * 60_000);
  const stale = await prismadb.booking.findMany({
    where: { status: "pending", createdAt: { lt: cutoff } },
    select: { id: true, paymentIntentId: true },
    take: 500,
  });

  const result: ExpiryResult = { checked: stale.length, cancelled: 0, confirmed: 0, skipped: 0 };

  // Checkout failed before a PaymentIntent existed: nothing can pay for these.
  const noIntent = stale.filter((b) => !b.paymentIntentId).map((b) => b.id);
  if (noIntent.length) result.cancelled += await cancelBookings(noIntent);

  // One PaymentIntent can pay for several bookings.
  const byIntent = new Map<string, string[]>();
  for (const b of stale) {
    if (!b.paymentIntentId) continue;
    byIntent.set(b.paymentIntentId, [...(byIntent.get(b.paymentIntentId) ?? []), b.id]);
  }

  for (const [intentId, ids] of Array.from(byIntent)) {
    try {
      let intent = await stripe.paymentIntents.retrieve(intentId);

      if (PAID.includes(intent.status)) {
        result.confirmed += await confirm(ids);
        continue;
      }

      if (intent.status !== "canceled") {
        try {
          intent = await stripe.paymentIntents.cancel(intentId, { cancellation_reason: "abandoned" });
        } catch (error) {
          // Most likely the customer paid between retrieve and cancel.
          intent = await stripe.paymentIntents.retrieve(intentId);
          if (PAID.includes(intent.status)) {
            result.confirmed += await confirm(ids);
            continue;
          }
          if (intent.status !== "canceled") throw error;
        }
      }

      result.cancelled += await cancelBookings(ids);
    } catch (error) {
      result.skipped += ids.length;
      console.error("[EXPIRE_BOOKINGS] Left for the next run:", intentId, error instanceof Error ? error.message : error);
    }
  }

  return result;
}
