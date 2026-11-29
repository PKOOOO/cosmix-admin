/**
 * Server-side texts in the user's own language (pushes, emails).
 * The app saves each signed-in user's choice in `users.language`
 * (PUT /api/user/language). Finnish is the default, also for guests.
 */
export type Locale = "fi" | "en";
export const DEFAULT_LOCALE: Locale = "fi";

// Bookings are stored in UTC and the server runs in UTC; salons are in Finland.
export const SALON_TIME_ZONE = "Europe/Helsinki";

export function toLocale(value: unknown): Locale {
  return value === "en" ? "en" : DEFAULT_LOCALE;
}

const tag = (l: Locale) => (l === "en" ? "en-GB" : "fi-FI");

/** "14:00" — both languages use the 24-hour clock. */
export function formatTime(date: Date | string): string {
  return new Date(date).toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit", hour12: false, timeZone: SALON_TIME_ZONE,
  });
}

/** "maanantai 9. marraskuuta" / "Monday 9 November". */
export function formatLongDate(date: Date | string, l: Locale): string {
  return new Date(date).toLocaleDateString(tag(l), {
    weekday: "long", day: "numeric", month: "long", timeZone: SALON_TIME_ZONE,
  });
}

/** Compact label for push bodies: "ma 9.11. klo 14:00" / "Mon 9 Nov at 14:00". */
export function formatWhen(date: Date | string, l: Locale = DEFAULT_LOCALE): string {
  const d = new Date(date);
  if (l === "en") {
    const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: SALON_TIME_ZONE });
    return `${day} at ${formatTime(d)}`;
  }
  const weekday = d.toLocaleDateString("fi-FI", { weekday: "short", timeZone: SALON_TIME_ZONE });
  const dayMonth = d.toLocaleDateString("fi-FI", { day: "numeric", month: "numeric", timeZone: SALON_TIME_ZONE });
  return `${weekday} ${dayMonth} klo ${formatTime(d)}`;
}

export function formatEur(amount: number, l: Locale = DEFAULT_LOCALE): string {
  return new Intl.NumberFormat(tag(l), { style: "currency", currency: "EUR" }).format(amount);
}

/** Ends free text with a full stop so the next sentence doesn't run on. */
const sentence = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

export type PushText = { title: string; body: string };
/** A push built for the recipient's language. */
export type PushMessage = (l: Locale) => PushText;

const BOOKING_STATUS: Record<Locale, Record<string, string>> = {
  fi: { confirmed: "vahvistettu", cancelled: "peruttu", completed: "merkitty toteutuneeksi", pending: "palautettu odottamaan" },
  en: { confirmed: "confirmed", cancelled: "cancelled", completed: "marked as completed", pending: "set back to pending" },
};

/** Every push the server sends. Keep both languages side by side. */
export const push = {
  // Provider onboarding (P1–P6)
  phase1Submitted: (): PushMessage => (l) => l === "en"
    ? { title: "Application received", body: "We've got your details. We'll review them shortly." }
    : { title: "Hakemus vastaanotettu", body: "Saimme tietosi. Käsittelemme ne pian." },
  phase1Approved: (): PushMessage => (l) => l === "en"
    ? { title: "Phase 1 approved ✓", body: "Continue to phase 2 to verify your details." }
    : { title: "Vaihe 1 hyväksytty ✓", body: "Jatka vaiheeseen 2 ja vahvista tietosi." },
  phase2Submitted: (): PushMessage => (l) => l === "en"
    ? { title: "Documents received", body: "We're verifying your details now." }
    : { title: "Asiakirjat vastaanotettu", body: "Tarkistamme tietojasi parhaillaan." },
  phase2Approved: (): PushMessage => (l) => l === "en"
    ? { title: "Phase 2 approved ✓", body: "You're verified. Set up your salon to go live." }
    : { title: "Vaihe 2 hyväksytty ✓", body: "Tietosi on vahvistettu. Perusta salonkisi, niin pääset aloittamaan." },
  salonLive: (): PushMessage => (l) => l === "en"
    ? { title: "Your salon is live! 🎉", body: "You can now start accepting bookings." }
    : { title: "Salonkisi on nyt mukana! 🎉", body: "Voit nyt ottaa vastaan varauksia." },
  rejected: (reason: string): PushMessage => (l) => l === "en"
    ? { title: "Application update", body: reason ? `Your application wasn't approved. Reason: ${reason}` : "Your application wasn't approved." }
    : { title: "Hakemuksesi tila", body: reason ? `Hakemustasi ei hyväksytty. Syy: ${reason}` : "Hakemustasi ei hyväksytty." },
  payoutSent: (amount: number): PushMessage => (l) => l === "en"
    ? { title: "Payout sent 💸", body: `${formatEur(amount, l)} is on its way to your bank account.` }
    : { title: "Maksu lähetetty 💸", body: `${formatEur(amount, l)} on matkalla pankkitilillesi.` },

  // Admins (A1–A3)
  adminNewApplication: (name: string): PushMessage => (l) => l === "en"
    ? { title: "New application", body: `${name} applied — phase 1` }
    : { title: "Uusi hakemus", body: `${name} haki – vaihe 1` },
  adminPhase2Submitted: (name: string): PushMessage => (l) => l === "en"
    ? { title: "Verification submitted", body: `${name} submitted phase 2 documents` }
    : { title: "Vahvistus lähetetty", body: `${name} lähetti vaiheen 2 asiakirjat` },
  adminSalonLive: (name: string): PushMessage => (l) => l === "en"
    ? { title: "Salon setup complete", body: `${name} is now live` }
    : { title: "Salonki perustettu", body: `${name} on nyt mukana` },

  // Appointment reminders (C4): the day before and ~2 h before.
  reminderDay: (service: string, salon: string, at: Date | string): PushMessage => (l) => l === "en"
    ? { title: "Appointment reminder", body: `${service} at ${salon}, ${formatWhen(at, l)}` }
    : { title: "Muistutus varauksesta", body: `${service}, ${salon}, ${formatWhen(at, l)}` },
  reminderSoon: (service: string, salon: string, address: string | null, at: Date | string): PushMessage => (l) => l === "en"
    ? { title: `Your appointment at ${formatTime(at)}`, body: `${service} at ${salon}${address ? `, ${address}` : ""}` }
    : { title: `Varauksesi klo ${formatTime(at)}`, body: `${service}, ${salon}${address ? `, ${address}` : ""}` },

  // Bookings (C1–C3, P7, P8)
  bookingConfirmed: (service: string, salon: string, at: Date | string): PushMessage => (l) => l === "en"
    ? { title: "Booking confirmed ✓", body: `${service} at ${salon} on ${formatWhen(at, l)}` }
    : { title: "Varaus vahvistettu ✓", body: `${service}, ${salon}, ${formatWhen(at, l)}` },
  newBooking: (customer: string | null, service: string, at: Date | string): PushMessage => (l) => l === "en"
    ? { title: "New booking 🎉", body: `${customer || "A customer"} booked ${service} on ${formatWhen(at, l)}` }
    : { title: "Uusi varaus 🎉", body: `${customer || "Asiakas"} varasi: ${service}, ${formatWhen(at, l)}` },
  bookingUpdated: (service: string | null, salon: string, at: Date | string, status: string): PushMessage => (l) => {
    const s = BOOKING_STATUS[l][status];
    return l === "en"
      ? { title: "Booking updated", body: `Your ${service ?? "booking"} at ${salon} on ${formatWhen(at, l)} was ${s ?? `updated to ${status}`}.` }
      : { title: "Varausta päivitetty", body: `Varauksesi${service ? ` (${service})` : ""} – ${salon}, ${formatWhen(at, l)} – on ${s ?? `päivitetty: ${status}`}.` };
  },
  bookingCancelledBySalon: (salon: string, service: string | null, at: Date | string, reason: string | null, refunded: boolean): PushMessage => (l) => l === "en"
    ? {
        title: "Booking cancelled",
        body: [`${salon} cancelled your ${service ?? "booking"} on ${formatWhen(at, l)}.`, reason ? `Reason: ${sentence(reason)}` : null, refunded ? "Your payment will be refunded to your card." : null].filter(Boolean).join(" "),
      }
    : {
        title: "Varaus peruttu",
        body: [`${salon} perui varauksesi${service ? ` (${service})` : ""} ${formatWhen(at, l)}.`, reason ? `Syy: ${sentence(reason)}` : null, refunded ? "Maksu palautetaan kortillesi." : null].filter(Boolean).join(" "),
      },
  newReview: (rating: number, comment: string | null): PushMessage => (l) => ({
    title: l === "en" ? "New review ⭐" : "Uusi arvio ⭐",
    body: `${"★".repeat(rating)}${"☆".repeat(5 - rating)}${comment ? ` — "${comment.slice(0, 80)}"` : ""}`,
  }),
};
