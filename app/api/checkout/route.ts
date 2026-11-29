import Stripe from "stripe";
import { NextResponse } from "next/server";
import prismadb from "@/lib/prismadb";
import { confirmPendingBookings } from "@/lib/booking-confirmation";
import { getEndUser } from "@/lib/admin-access";
import { busyIntervals, DEFAULT_DURATION, lockSalon, MINUTE_MS, overlaps, salonDurations } from "@/lib/booking-slots";

// Thrown inside the booking transaction when the chosen time was taken in the
// meantime; answered with 409 { code: "slot_taken" } and nothing is created.
class SlotTakenError extends Error {}

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, PATCH",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

// Initialize Stripe lazily to check for missing env vars
const getStripe = () => {
    if (!process.env.STRIPE_SECRET_KEY) {
        throw new Error("STRIPE_SECRET_KEY is not configured");
    }
    return new Stripe(process.env.STRIPE_SECRET_KEY, {
        apiVersion: "2025-11-17.clover",
        typescript: true,
    });
};

export async function OPTIONS() {
    return NextResponse.json({}, { headers: corsHeaders });
}

export async function POST(req: Request) {
    try {
        // Check for required environment variables
        if (!process.env.STRIPE_SECRET_KEY) {
            console.error('[CHECKOUT_POST] Missing STRIPE_SECRET_KEY');
            return NextResponse.json(
                { error: "Payment system not configured" },
                { status: 500, headers: corsHeaders }
            );
        }

        const { saloonServiceIds, customerInfo } = await req.json();
        
        // NB: customerInfo carries PII (name, email, phone) — never log it.
        console.log('Checkout request received:', {
            saloonServiceIds,
            serviceCount: Array.isArray(saloonServiceIds) ? saloonServiceIds.length : 0,
            bookingTime: customerInfo?.bookingTime,
            hasEmail: !!customerInfo?.email,
            hasPhone: !!customerInfo?.phone,
        });
        

        // The chosen start time must be a real, future time (1 min slack for
        // a customer who taps "Pay" right at the slot's start).
        const bookingTime = new Date(customerInfo?.bookingTime);
        if (Number.isNaN(bookingTime.getTime()) || bookingTime.getTime() < Date.now() - MINUTE_MS) {
            return NextResponse.json(
                { error: "This time is no longer available", code: "slot_taken" },
                { status: 409, headers: corsHeaders }
            );
        }

        // Calculate total amount and validate services
        let totalAmount = 0;
        const servicesData: Array<{
            saloonService: any;
            saloonId: string;
            serviceId: string;
        }> = [];
        
        for (const saloonServiceId of saloonServiceIds) {
            const [saloonId, serviceId] = saloonServiceId.split(':');
            
            // Get the saloon service details
            const saloonService = await prismadb.saloonService.findFirst({
                where: {
                    saloonId: saloonId,
                    serviceId: serviceId,
                    saloon: { deletedAt: null },
                },
                include: {
                    saloon: {
                        include: {
                            user: true // Include salon owner for email
                        }
                    },
                    service: true
                }
            });
            
            if (!saloonService) {
                return NextResponse.json(
                    { error: `Service not found: ${saloonServiceId}` },
                    { status: 404, headers: corsHeaders }
                );
            }
            
            totalAmount += saloonService.price;
            servicesData.push({ saloonService, saloonId, serviceId });
        }

        // Resolve the acting user from the verified Clerk token (X-User-Token).
        // getEndUser() never returns the synthetic service identity — attaching
        // bookings to that shared row is what corrupted ownership previously.
        // Anonymous checkout is a supported flow, so a missing, unverifiable or
        // service-only credential degrades to the customer-payload path rather
        // than blocking a paid booking.
        let userId: string;

        const endUser = await getEndUser();

        if (endUser) {
            // Verified signed-in customer — attach to their real row.
            userId = endUser.id;
        } else {
            // Try to find existing user by email first
            const existingByEmail = customerInfo?.email
                ? await prismadb.user.findFirst({ where: { email: customerInfo.email } })
                : null;

            if (existingByEmail) {
                userId = existingByEmail.id;
            } else {
                // Create a temporary user for anonymous bookings
                const tempUser = await prismadb.user.create({
                    data: {
                        clerkId: `temp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                        email: customerInfo?.email ?? `unknown+${Date.now()}@example.com`,
                        name: customerInfo?.name ?? 'Unknown',
                    }
                });
                userId = tempUser.id;
            }
        }

        // Re-check the time and create the bookings (pending until payment) in
        // one transaction, holding a per-salon lock: the time picker only hid
        // taken times when it loaded, so two customers paying for the same
        // time at the same moment would otherwise both get it.
        let bookings: Awaited<ReturnType<typeof prismadb.booking.create>>[];
        try {
            bookings = await prismadb.$transaction(async (tx) => {
                const saloonIds = Array.from(new Set(servicesData.map(d => d.saloonId))).sort();
                for (const id of saloonIds) await lockSalon(tx, id);

                for (const id of saloonIds) {
                    const durations = await salonDurations(id, tx);
                    const busy = await busyIntervals(id, bookingTime, new Date(bookingTime.getTime() + 24 * 60 * MINUTE_MS), durations, tx);
                    for (const { serviceId } of servicesData.filter(d => d.saloonId === id)) {
                        const start = bookingTime.getTime();
                        const end = start + (durations.get(serviceId) ?? DEFAULT_DURATION) * MINUTE_MS;
                        if (overlaps(start, end, busy)) throw new SlotTakenError();
                    }
                }

                const created = [];
                for (const { saloonService, saloonId, serviceId } of servicesData) {
                    created.push(await tx.booking.create({
                        data: {
                            userId: userId,
                            saloonId: saloonId,
                            serviceId: serviceId,
                            bookingTime,
                            status: 'pending', // Pending until payment is confirmed
                            paymentMethod: 'online',
                            totalAmount: saloonService.price,
                            notes: customerInfo.notes || '',
                            customerName: customerInfo.name,
                            customerPhone: customerInfo.phone,
                            customerEmail: customerInfo.email,
                        }
                    }));
                }
                return created;
            });
        } catch (error) {
            if (error instanceof SlotTakenError) {
                console.log('[CHECKOUT_POST] Slot taken in the meantime:', { bookingTime: bookingTime.toISOString() });
                return NextResponse.json(
                    { error: "This time was just booked by someone else", code: "slot_taken" },
                    { status: 409, headers: corsHeaders }
                );
            }
            throw error;
        }

        // Create Stripe PaymentIntent
        // Funds are credited to the platform Stripe account; providers are paid out
        // manually via SEPA bank transfer (see /api/provider/revenue for the 10% fee math).
        const stripe = getStripe();

        // bookingIds metadata is kept for reconciliation in the Stripe dashboard
        // only — PATCH no longer verifies against it, so the 500-char metadata
        // cap can no longer cause a false rejection. Ownership is established by
        // Booking.paymentIntentId, stamped below.
        const bookingIdsCsv = bookings.map(b => b.id).join(',');

        const intentParams: Stripe.PaymentIntentCreateParams = {
            amount: Math.round(totalAmount * 100),
            currency: 'eur',
            automatic_payment_methods: { enabled: true },
            metadata: {
                // Truncated for very large orders; informational only.
                bookingIds: bookingIdsCsv.slice(0, 500),
                bookingIdCount: String(bookings.length),
                customerEmail: customerInfo.email,
                customerName: customerInfo.name,
            },
        };

        let paymentIntent: Stripe.PaymentIntent;
        try {
            paymentIntent = await stripe.paymentIntents.create(intentParams);
        } catch (error) {
            // No payment can happen for these bookings: free their time now
            // instead of leaving it blocked until they expire.
            await prismadb.booking.updateMany({
                where: { id: { in: bookings.map(b => b.id) }, status: 'pending' },
                data: { status: 'cancelled', cancelReason: 'Payment could not be started' },
            });
            throw error;
        }

        // Bind each booking to the PaymentIntent that pays for it. This is the
        // authoritative ownership link PATCH checks, and unlike Stripe metadata
        // it has no length ceiling.
        await prismadb.booking.updateMany({
            where: { id: { in: bookings.map(b => b.id) } },
            data: { paymentIntentId: paymentIntent.id },
        });

        console.log('PaymentIntent created:', paymentIntent.id);

        // Return the client secret and booking info
        const response = {
            success: true,
            paymentIntentClientSecret: paymentIntent.client_secret,
            publishableKey: process.env.NEXT_PUBLIC_STRIPE_PUBLISH_KEY,
            bookingIds: bookings.map(b => b.id),
            amount: totalAmount,
            paymentMethod: 'online',
            status: 'pending'
        };
        
        console.log('Checkout response:', { ...response, paymentIntentClientSecret: '***hidden***' });
        
        return NextResponse.json(response, { headers: corsHeaders });
        
    } catch (error) {
        console.error('[CHECKOUT_POST] Error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        console.error('[CHECKOUT_POST] Error message:', errorMessage);
        return NextResponse.json(
            { error: errorMessage },
            { status: 500, headers: corsHeaders }
        );
    }
}

// Endpoint to confirm booking after payment success (called from mobile app)
export async function PATCH(req: Request) {
    try {
        const { bookingIds, paymentIntentId } = await req.json();
        
        console.log('Confirming bookings:', { bookingIds, paymentIntentId });
        
        if (!bookingIds || !Array.isArray(bookingIds) || bookingIds.length === 0) {
            return NextResponse.json(
                { error: "Missing booking IDs" },
                { status: 400, headers: corsHeaders }
            );
        }

        // STEP 1: a confirmation is only meaningful alongside its payment.
        if (!paymentIntentId || typeof paymentIntentId !== 'string') {
            return NextResponse.json(
                { error: "Missing paymentIntentId" },
                { status: 400, headers: corsHeaders }
            );
        }

        // STEP 2: load the bookings up front. Previously a bad id threw a raw
        // Prisma error out of the loop and surfaced as a 500.
        const existingBookings = await prismadb.booking.findMany({
            where: { id: { in: bookingIds } },
            select: { id: true, status: true, userId: true, paymentIntentId: true },
        });

        if (existingBookings.length !== bookingIds.length) {
            return NextResponse.json(
                { error: "One or more bookings not found" },
                { status: 404, headers: corsHeaders }
            );
        }

        // STEPS 3 & 4: verify the payment with Stripe, and that these bookings
        // belong to it.
        //
        // This runs AFTER the customer's card has been charged, so the failure
        // policy is asymmetric on purpose:
        //   - Stripe answers, and the answer is "not paid" or "not yours" → reject.
        //   - Stripe cannot be reached (network / 5xx / timeout) → allow, and log
        //     loudly. A paid customer must never be stranded by an API blip.
        // A definitive 4xx (e.g. "no such payment_intent") is an ANSWER, not a
        // blip — failing open there would let any forged id bypass the check.
        try {
            const stripe = getStripe();
            const intent = await stripe.paymentIntents.retrieve(paymentIntentId);

            // 'processing' is included deliberately: automatic_payment_methods
            // allows non-card methods that settle asynchronously and sit in
            // 'processing' at this point in the flow.
            const PAID_STATUSES = ['succeeded', 'processing'];
            if (!PAID_STATUSES.includes(intent.status)) {
                console.warn('[CHECKOUT_PATCH] PaymentIntent not paid:', {
                    paymentIntentId,
                    status: intent.status,
                });
                return NextResponse.json(
                    { error: "Payment not completed" },
                    { status: 402, headers: corsHeaders }
                );
            }

            // Ownership: every booking must be bound to THIS PaymentIntent.
            // Matching on the column rather than Stripe metadata means there is
            // no length ceiling and no order size that can slip the check.
            const foreign = existingBookings.filter(
                b => b.paymentIntentId !== null && b.paymentIntentId !== paymentIntentId
            );
            if (foreign.length > 0) {
                console.warn('[CHECKOUT_PATCH] Bookings belong to a different payment:', {
                    paymentIntentId,
                    bookingIds: foreign.map(b => b.id),
                });
                return NextResponse.json(
                    { error: "Bookings do not belong to this payment" },
                    { status: 403, headers: corsHeaders }
                );
            }

            // Rows predating this column carry null. Fall back to the metadata
            // subset check for them, and if that is unavailable too, allow with
            // a warning — a legacy customer must not be stranded post-charge.
            const legacy = existingBookings.filter(b => b.paymentIntentId === null);
            if (legacy.length > 0) {
                const csv = intent.metadata?.bookingIds;
                if (csv) {
                    const paidIds = new Set(csv.split(',').filter(Boolean));
                    const unmatched = legacy.filter(b => !paidIds.has(b.id));
                    if (unmatched.length > 0) {
                        console.warn('[CHECKOUT_PATCH] Legacy bookings not covered by this payment:', {
                            paymentIntentId,
                            bookingIds: unmatched.map(b => b.id),
                        });
                        return NextResponse.json(
                            { error: "Bookings do not belong to this payment" },
                            { status: 403, headers: corsHeaders }
                        );
                    }
                } else {
                    console.warn('[CHECKOUT_PATCH] Legacy bookings with no metadata to verify against; allowing', {
                        paymentIntentId,
                        bookingIds: legacy.map(b => b.id),
                    });
                }
            }
        } catch (stripeError: any) {
            const statusCode = stripeError?.statusCode;
            const isDefinitiveRejection =
                stripeError?.type === 'StripeInvalidRequestError' ||
                (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500);

            if (isDefinitiveRejection) {
                console.error('[CHECKOUT_PATCH] Stripe rejected paymentIntentId:', {
                    paymentIntentId,
                    message: stripeError?.message,
                });
                return NextResponse.json(
                    { error: "Payment could not be verified" },
                    { status: 402, headers: corsHeaders }
                );
            }

            console.error('[CHECKOUT_PATCH] Stripe unreachable — allowing confirmation (fail-open):', {
                paymentIntentId,
                message: stripeError?.message,
            });
        }

        // STEP 5: identity cross-check, logged but NOT enforced. Step 4 already
        // establishes ownership, and legitimate mismatches exist (customer signs
        // in between POST and PATCH, or POST went out anonymously), which would
        // strand a paid customer if enforced.
        const endUser = await getEndUser();
        if (endUser) {
            const mismatched = existingBookings.filter(b => b.userId !== endUser.id);
            if (mismatched.length > 0) {
                console.warn('[CHECKOUT_PATCH] Identity mismatch (not enforced):', {
                    callerUserId: endUser.id,
                    bookingIds: mismatched.map(b => b.id),
                });
            }
        }

        // STEP 6: only pending bookings transition (shared with the Stripe webhook).
        const { confirmedIds, alreadyConfirmed } = await confirmPendingBookings(existingBookings);

        return NextResponse.json({
            success: true,
            message: 'Booking confirmed! You will receive a confirmation email shortly.',
            bookingIds,
            // Which ids this call actually transitioned vs. which were already
            // confirmed by an earlier attempt. A retry returns 200 with an empty
            // `confirmed` list rather than re-notifying.
            confirmed: confirmedIds,
            alreadyConfirmed,
            status: 'confirmed'
        }, { headers: corsHeaders });

    } catch (error) {
        console.error('[CHECKOUT_PATCH] Error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        return NextResponse.json(
            { error: errorMessage },
            { status: 500, headers: corsHeaders }
        );
    }
}

export const runtime = "nodejs";
