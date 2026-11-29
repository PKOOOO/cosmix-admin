import prismadb from "@/lib/prismadb";
import { notifyUser } from "@/lib/send-notification";
import { push } from "@/lib/i18n";

/**
 * C4 appointment reminders (29 Nov 2026). Run every 10 min by the Railway cron
 * `cron-expire-bookings` via GET /api/cron/booking-reminders.
 *
 * - "day":  ~24 h before the appointment ("Muistutus varauksesta").
 * - "soon": ~2 h before ("Varauksesi klo 14:00" + salon address).
 *
 * Only confirmed bookings, only customers who were signed in (notifyUser skips
 * the guest service user), in the customer's language. A reminder is skipped
 * when the booking was made after its moment had passed (someone booking for
 * this afternoon gets no "day" reminder, someone booking an hour ahead gets
 * none). Each booking is claimed with a conditional update before sending, so
 * overlapping runs never push twice. Several bookings of one customer at one
 * salon in the same run (one checkout) become one push.
 */

const HOUR = 60 * 60 * 1000;
const KINDS = {
  day: { before: 24 * HOUR, until: 2 * HOUR, field: "reminderDaySentAt" },
  soon: { before: 2 * HOUR, until: 0, field: "reminderSoonSentAt" },
} as const;
type Kind = keyof typeof KINDS;

export type ReminderResult = { day: number; soon: number };

async function run(kind: Kind, now: Date): Promise<number> {
  const { before, until, field } = KINDS[kind];
  const candidates = await prismadb.booking.findMany({
    where: {
      status: "confirmed",
      [field]: null,
      bookingTime: { gt: new Date(now.getTime() + until), lte: new Date(now.getTime() + before) },
    },
    select: {
      id: true, userId: true, bookingTime: true, createdAt: true, saloonId: true,
      service: { select: { name: true } },
      saloon: { select: { name: true, address: true } },
    },
    orderBy: { bookingTime: "asc" },
    take: 500,
  });

  const groups = new Map<string, typeof candidates>();
  for (const b of candidates) {
    // Booked after the reminder moment: the customer has just seen the time.
    if (b.createdAt.getTime() > b.bookingTime.getTime() - before) {
      await prismadb.booking.updateMany({ where: { id: b.id, [field]: null }, data: { [field]: now } });
      continue;
    }
    const claimed = await prismadb.booking.updateMany({ where: { id: b.id, [field]: null }, data: { [field]: now } });
    if (claimed.count !== 1) continue; // another run got it
    const key = `${b.userId}|${b.saloonId}`;
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }

  let sent = 0;
  for (const list of Array.from(groups.values())) {
    const first = list[0];
    const services = list.map((b) => b.service.name).join(", ");
    const message = kind === "day"
      ? push.reminderDay(services, first.saloon.name, first.bookingTime)
      : push.reminderSoon(services, first.saloon.name, first.saloon.address, first.bookingTime);
    await notifyUser(first.userId, message, { type: "booking_reminder", bookingId: first.id });
    sent += 1;
  }
  return sent;
}

export async function sendBookingReminders(now = new Date()): Promise<ReminderResult> {
  // "soon" first: a booking that is already within 2 h never also gets "day"
  // (the day window ends 2 h before), so order only matters for logs.
  const soon = await run("soon", now);
  const day = await run("day", now);
  return { day, soon };
}
