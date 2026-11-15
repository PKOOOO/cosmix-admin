import { NextResponse } from "next/server";
import { createClerkClient } from "@clerk/backend";
import prismadb from "@/lib/prismadb";
import { getEndUser } from "@/lib/admin-access";
import { balanceForSaloon } from "@/lib/payouts";
import { deletePrivateDocument } from "@/lib/r2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-User-Token",
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

const blocked = (code: string, status = 409) =>
  NextResponse.json({ error: code, code }, { status, headers: corsHeaders });

/**
 * DELETE /api/user/account — the signed-in person deletes their own account.
 *
 * Bookkeeping law keeps payment records for years, so nothing financial is
 * removed: the person is erased instead (name, email, phone, notes, push
 * tokens, application details and documents), their Clerk login is deleted,
 * and a provider's salon is hidden from customers. Reviews stay, without a name.
 *
 * Refused (409, `code`) while it would hurt someone:
 *   admin              — admins are removed by another admin
 *   upcoming_bookings  — the customer has an upcoming booking
 *   provider_upcoming  — the provider's salon has upcoming bookings
 *   provider_balance   — the provider still has money to withdraw
 */
export async function DELETE() {
  const user = await getEndUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: corsHeaders });
  if (user.isAdmin) return blocked("admin", 403);

  const now = new Date();
  const upcoming = { status: { in: ["confirmed", "pending"] }, bookingTime: { gt: now } };

  // Pending bookings older than an hour are abandoned checkouts, not real bookings.
  const customerUpcoming = await prismadb.booking.count({
    where: {
      userId: user.id,
      bookingTime: { gt: now },
      OR: [{ status: "confirmed" }, { status: "pending", createdAt: { gt: new Date(now.getTime() - 60 * 60 * 1000) } }],
    },
  });
  if (customerUpcoming > 0) return blocked("upcoming_bookings");

  const saloons = await prismadb.saloon.findMany({ where: { userId: user.id, deletedAt: null }, select: { id: true } });
  for (const s of saloons) {
    const providerUpcoming = await prismadb.booking.count({ where: { saloonId: s.id, ...upcoming, status: "confirmed" } });
    if (providerUpcoming > 0) return blocked("provider_upcoming");
    const balance = await balanceForSaloon(s.id, now);
    if (balance.available > 0) return blocked("provider_balance");
  }

  // 1. Remove the login first: if Clerk refuses, nothing has changed yet.
  try {
    const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY ?? "" });
    await clerk.users.deleteUser(user.clerkId);
  } catch (error: any) {
    // Already gone at Clerk (404) is fine — carry on with the data.
    if (error?.status !== 404) {
      console.error("[ACCOUNT_DELETE] Clerk deletion failed", user.id, error?.status ?? error);
      return NextResponse.json({ error: "Could not delete the login. Please try again." }, { status: 502, headers: corsHeaders });
    }
  }

  // 2. Erase the person, keep anonymous records.
  const application = await prismadb.providerApplication.findUnique({ where: { userId: user.id } });
  const anonEmail = `deleted-${user.id}@deleted.kosmiks.invalid`;

  await prismadb.$transaction([
    prismadb.pushToken.deleteMany({ where: { userId: user.id } }),
    prismadb.booking.updateMany({
      where: { OR: [{ userId: user.id }, { customerEmail: user.email }] },
      data: { customerName: null, customerEmail: null, customerPhone: null, notes: null },
    }),
    prismadb.saloon.updateMany({ where: { userId: user.id }, data: { deletedAt: now, phone: null } }),
    ...(application
      ? [prismadb.providerApplication.update({
          where: { id: application.id },
          data: {
            firstName: null, lastName: null, phone: null, address: null, neighbourhood: null,
            legalName: null, dateOfBirth: null, finnishId: null, nationality: null,
            bankAccountName: null, iban: null, qualificationDocs: [], documentUrls: [],
          },
        })]
      : []),
    prismadb.user.update({
      where: { id: user.id },
      data: { clerkId: `deleted_${user.id}`, email: anonEmail, name: null, pushToken: null, deletedAt: now },
    }),
  ]);

  // 3. Qualification documents (private storage). Best effort — the
  //    references are already gone from the database.
  for (const doc of application?.qualificationDocs ?? []) {
    await deletePrivateDocument(doc).catch((e) => console.error("[ACCOUNT_DELETE] Could not delete document", e));
  }

  console.log("[ACCOUNT_DELETE] Account deleted", user.id);
  return NextResponse.json({ deleted: true }, { headers: corsHeaders });
}

export const runtime = "nodejs";
