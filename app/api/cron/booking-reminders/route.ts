import { NextResponse } from "next/server";
import { sendBookingReminders } from "@/lib/booking-reminders";

// Every 10 minutes, from the Railway cron service `cron-expire-bookings`
// (its CRON_PATH lists both cron paths): C4 appointment reminders
// (lib/booking-reminders.ts). Needs `Authorization: Bearer $CRON_SECRET`.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await sendBookingReminders();
    console.log(`[CRON_BOOKING_REMINDERS] day ${result.day}, soon ${result.soon}`);
    return NextResponse.json(result);
  } catch (error) {
    console.error("[CRON_BOOKING_REMINDERS]", error);
    return NextResponse.json({ error: "Reminders failed" }, { status: 500 });
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
