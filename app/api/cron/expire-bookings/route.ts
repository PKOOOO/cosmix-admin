import { NextResponse } from "next/server";
import { expireAbandonedBookings } from "@/lib/expire-bookings";

// Every 10 minutes, triggered by the Railway cron service
// `cron-expire-bookings`: frees the time of checkouts that were opened and
// never paid (lib/expire-bookings.ts). The cron sends `Authorization: Bearer
// $CRON_SECRET`; without CRON_SECRET set this route refuses every call.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await expireAbandonedBookings();
    console.log(
      `[CRON_EXPIRE_BOOKINGS] checked ${result.checked}, cancelled ${result.cancelled}, confirmed ${result.confirmed}, skipped ${result.skipped}`,
    );
    return NextResponse.json(result);
  } catch (error) {
    console.error("[CRON_EXPIRE_BOOKINGS]", error);
    return NextResponse.json({ error: "Expiry failed" }, { status: 500 });
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
