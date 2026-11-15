import type { Metadata } from "next";

// Linked from Google Play (account deletion requirement), so it must stay
// publicly reachable at https://www.kosmiks.com/delete-account.

export const metadata: Metadata = {
  title: "Delete your account – Kosmiks",
  description: "How to delete your Kosmiks account and what happens to your data.",
};

const CONTACT_EMAIL = "support@kosmiks.com";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-xl font-bold">{title}</h2>
      <div className="mt-3 space-y-3 leading-relaxed text-zinc-700">{children}</div>
    </section>
  );
}

export default function DeleteAccountPage() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-12">
      <h1 className="text-3xl font-bold">Tilin poistaminen · Delete your account</h1>

      <Section title="Sovelluksessa">
        <p>
          Avaa Kosmiks-sovellus → Profiili → Asetukset → <strong>Poista tili</strong>. Vahvista
          kirjoittamalla POISTA. Tili poistetaan heti.
        </p>
        <p>
          Jos sinulla ei ole enää sovellusta, lähetä sähköpostia osoitteeseen{" "}
          <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> siitä
          osoitteesta, jolla kirjauduit, niin poistamme tilin 30 päivän kuluessa.
        </p>
      </Section>

      <Section title="In the app">
        <p>
          Open the Kosmiks app → Profile → Settings → <strong>Delete account</strong>, and confirm by
          typing DELETE. Your account is deleted straight away.
        </p>
        <p>
          No longer have the app? Email{" "}
          <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> from the address
          you signed in with, and we delete the account within 30 days.
        </p>
      </Section>

      <Section title="What is deleted · Mitä poistetaan">
        <p>
          Your login, name, email address, phone number, booking notes and notification settings.
          For service providers also the application details (incl. bank details) and uploaded
          documents, and the salon is removed from the app.
        </p>
        <p>
          Kirjautumistietosi, nimesi, sähköpostisi, puhelinnumerosi, varausten lisätiedot ja
          ilmoitusasetukset. Palveluntarjoajilta myös hakemuksen tiedot (myös pankkitiedot) ja ladatut
          asiakirjat, ja salonki poistuu sovelluksesta.
        </p>
      </Section>

      <Section title="What is kept · Mitä säilytetään">
        <p>
          Finnish bookkeeping law requires payment records to be kept for six years. Bookings and
          payouts are therefore kept without your name or contact details. Reviews you wrote stay
          visible without your name. Stripe keeps its own records of payments under its own terms.
        </p>
        <p>
          Kirjanpitolaki edellyttää maksutietojen säilyttämistä kuusi vuotta, joten varaukset ja
          maksut säilytetään ilman nimeäsi tai yhteystietojasi. Kirjoittamasi arviot jäävät näkyviin
          ilman nimeä. Stripe säilyttää omat maksutietonsa omien ehtojensa mukaan.
        </p>
      </Section>

      <Section title="When deletion has to wait · Milloin poisto odottaa">
        <p>
          You can&apos;t delete the account while you have an upcoming booking, or — as a service
          provider — upcoming bookings at your salon or earnings you haven&apos;t withdrawn yet.
        </p>
        <p>
          Tiliä ei voi poistaa, jos sinulla on tuleva varaus, tai palveluntarjoajana salongissasi on
          tulevia varauksia tai nostamattomia tuloja.
        </p>
      </Section>
    </main>
  );
}
