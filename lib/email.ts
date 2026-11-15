import nodemailer from 'nodemailer';
import { formatEur, type Locale } from './i18n';

// Email goes through Resend's HTTP API when RESEND_API_KEY is set. Railway's
// Hobby plan blocks outbound SMTP, so the SMTP transport below only works on
// Pro (or locally). Short timeouts: a blocked SMTP port used to hang for
// nodemailer's default 2 minutes per email.
const RESEND_API_KEY = process.env.RESEND_API_KEY;

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587'),
  secure: false, // true for 465, false for other ports
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASSWORD,
  },
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
});

async function sendWithResend(to: string, subject: string, html: string, text: string) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM || process.env.SMTP_FROM,
      to: [to],
      subject,
      html,
      text,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend ${res.status}: ${json?.message ?? 'send failed'}`);
  return json.id as string;
}

// ─── Booking email templates ─────────────────────────────────────────────────
// Email clients (Gmail, Outlook) ignore <style> blocks and modern CSS, so the
// layout is tables with inline styles only.

const C = {
  brown: '#423120',
  beige: '#D7C3A7',
  sand: '#F4EDE5',
  line: '#EFE4D6',
  muted: '#8A7A6A',
  white: '#FFFFFF',
};
const SERIF = "'Philosopher', Georgia, 'Times New Roman', serif";
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const T = {
  fi: {
    service: 'Palvelu', salon: 'Salonki', address: 'Osoite', date: 'Päivä', time: 'Aika', paid: 'Maksettu',
    at: (time: string) => `klo ${time}`,
    notes: 'Lisätiedot',
    customerTitle: 'Varauksesi on vahvistettu',
    customerIntro: (name: string, salon: string) => `Kiitos, ${name}! Odotamme sinua ${salon}-salongissa.`,
    changeCall: (phone: string) => `Jos haluat muuttaa tai perua varauksen, soita salonkiin: ${phone}.`,
    changeContact: 'Jos haluat muuttaa tai perua varauksen, ota yhteyttä salonkiin.',
    customerSubject: (salon: string, date: string, time: string) => `Varaus vahvistettu – ${salon}, ${date} klo ${time}`,
    customer: 'Asiakas', phone: 'Puhelin', email: 'Sähköposti', paidOnline: 'Maksettu verkossa',
    salonTitle: 'Uusi varaus',
    salonIntro: 'Asiakas on varannut ja maksanut ajan. Asiakkaalta ei peritä maksua paikan päällä.',
    salonFooter: 'Näet ja hallitset varauksia Kosmiks-sovelluksessa.',
    salonSubject: (service: string, date: string, time: string) => `Uusi varaus: ${service}, ${date} klo ${time}`,
  },
  en: {
    service: 'Service', salon: 'Salon', address: 'Address', date: 'Date', time: 'Time', paid: 'Paid',
    at: (time: string) => time,
    notes: 'Notes',
    customerTitle: 'Your booking is confirmed',
    customerIntro: (name: string, salon: string) => `Thank you, ${name}! ${salon} is looking forward to seeing you.`,
    changeCall: (phone: string) => `To change or cancel your booking, call the salon: ${phone}.`,
    changeContact: 'To change or cancel your booking, contact the salon.',
    customerSubject: (salon: string, date: string, time: string) => `Booking confirmed – ${salon}, ${date} at ${time}`,
    customer: 'Customer', phone: 'Phone', email: 'Email', paidOnline: 'Paid online',
    salonTitle: 'New booking',
    salonIntro: 'A customer has booked and paid. Nothing is charged at the salon.',
    salonFooter: 'You can see and manage bookings in the Kosmiks app.',
    salonSubject: (service: string, date: string, time: string) => `New booking: ${service}, ${date} at ${time}`,
  },
};

type BookingEmailData = {
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  saloonName: string;
  saloonAddress?: string | null;
  saloonPhone?: string | null;
  serviceName: string;
  bookingTime: string;
  bookingDate: string;
  totalAmount: number;
  notes?: string;
};

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


function firstName(name: string) {
  return name.trim().split(/\s+/)[0] || name;
}

/** One label/value row of the booking summary. Values are escaped here. */
function row(label: string, value: string, last = false) {
  return `
    <tr>
      <td style="padding:12px 0;${last ? '' : `border-bottom:1px solid ${C.line};`}font-family:${SANS};font-size:14px;color:${C.muted};width:38%;vertical-align:top;">${label}</td>
      <td style="padding:12px 0;${last ? '' : `border-bottom:1px solid ${C.line};`}font-family:${SANS};font-size:15px;color:${C.brown};font-weight:600;text-align:right;vertical-align:top;">${escapeHtml(value)}</td>
    </tr>`;
}

/** The shared frame: wordmark, white card, footer. */
// Served from public/; email clients need an absolute URL.
const LOGO_URL = 'https://www.kosmiks.com/email-logo.png';
const LOGO_WIDTH = 50;
const LOGO_HEIGHT = 72;

function layout({ lang, preheader, title, intro, body, footer }: {
  lang: Locale; preheader: string; title: string; intro: string; body: string; footer: string;
}) {
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <title>${escapeHtml(title)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Philosopher:wght@700&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${C.sand};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.sand};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
          <tr>
            <td style="background:${C.white};border-radius:20px;padding:32px 28px;">
              <img src="${LOGO_URL}" alt="Kosmiks" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" style="display:block;margin:0 auto 24px;border:0;outline:none;width:${LOGO_WIDTH}px;height:${LOGO_HEIGHT}px;">
              <h1 style="margin:0 0 8px;font-family:${SERIF};font-size:26px;line-height:1.25;font-weight:700;color:${C.brown};">${title}</h1>
              <p style="margin:0 0 24px;font-family:${SANS};font-size:15px;line-height:1.55;color:${C.muted};">${intro}</p>
              ${body}
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:24px 12px 0;font-family:${SANS};font-size:13px;line-height:1.6;color:${C.muted};">
              ${footer}<br>
              <a href="https://www.kosmiks.com" style="color:${C.muted};text-decoration:underline;">kosmiks.com</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function notesBlock(lang: Locale, notes?: string) {
  if (!notes) return '';
  return `
    <div style="margin-top:20px;padding:14px 16px;background:${C.sand};border-radius:12px;font-family:${SANS};font-size:14px;line-height:1.5;color:${C.brown};">
      <span style="color:${C.muted};">${T[lang].notes}</span><br>${escapeHtml(notes)}
    </div>`;
}

// Email to the customer once their payment is confirmed.
export function generateUserBookingConfirmationEmail(data: BookingEmailData, lang: Locale = 'fi') {
  const { customerName, saloonName, saloonAddress, saloonPhone, serviceName, bookingTime, bookingDate, totalAmount, notes } = data;
  const t = T[lang];
  const name = firstName(customerName);

  const rows = [
    row(t.service, serviceName),
    row(t.salon, saloonName),
    ...(saloonAddress ? [row(t.address, saloonAddress)] : []),
    row(t.date, bookingDate),
    row(t.time, t.at(bookingTime)),
    row(t.paid, formatEur(totalAmount, lang), true),
  ].join('');

  const html = layout({
    lang,
    preheader: `${serviceName}, ${bookingDate} ${t.at(bookingTime)} – ${saloonName}`,
    title: t.customerTitle,
    intro: escapeHtml(t.customerIntro(name, saloonName)),
    body: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>${notesBlock(lang, notes)}`,
    footer: escapeHtml(saloonPhone ? t.changeCall(saloonPhone) : t.changeContact),
  });

  const text = [
    t.customerTitle,
    ``,
    t.customerIntro(name, saloonName),
    ``,
    `${t.service}: ${serviceName}`,
    `${t.salon}: ${saloonName}`,
    ...(saloonAddress ? [`${t.address}: ${saloonAddress}`] : []),
    `${t.date}: ${bookingDate}`,
    `${t.time}: ${t.at(bookingTime)}`,
    `${t.paid}: ${formatEur(totalAmount, lang)}`,
    ...(notes ? [``, `${t.notes}: ${notes}`] : []),
    ``,
    saloonPhone ? t.changeCall(saloonPhone) : t.changeContact,
    ``,
    `Kosmiks – kosmiks.com`,
  ].join('\n');

  return { subject: t.customerSubject(saloonName, bookingDate, bookingTime), html, text };
}

// Email to the salon owner about a new paid booking.
export function generateSalonNotificationEmail(data: BookingEmailData & { salonEmail: string }, lang: Locale = 'fi') {
  const { customerName, customerEmail, customerPhone, serviceName, bookingTime, bookingDate, totalAmount, notes } = data;
  const t = T[lang];

  const rows = [
    row(t.customer, customerName),
    row(t.service, serviceName),
    row(t.date, bookingDate),
    row(t.time, t.at(bookingTime)),
    ...(customerPhone ? [row(t.phone, customerPhone)] : []),
    ...(customerEmail ? [row(t.email, customerEmail)] : []),
    row(t.paidOnline, formatEur(totalAmount, lang), true),
  ].join('');

  const html = layout({
    lang,
    preheader: `${customerName} – ${serviceName}, ${bookingDate} ${t.at(bookingTime)}`,
    title: t.salonTitle,
    intro: t.salonIntro,
    body: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>${notesBlock(lang, notes)}`,
    footer: t.salonFooter,
  });

  const text = [
    t.salonTitle,
    ``,
    t.salonIntro,
    ``,
    `${t.customer}: ${customerName}`,
    `${t.service}: ${serviceName}`,
    `${t.date}: ${bookingDate}`,
    `${t.time}: ${t.at(bookingTime)}`,
    ...(customerPhone ? [`${t.phone}: ${customerPhone}`] : []),
    ...(customerEmail ? [`${t.email}: ${customerEmail}`] : []),
    `${t.paidOnline}: ${formatEur(totalAmount, lang)}`,
    ...(notes ? [``, `${t.notes}: ${notes}`] : []),
    ``,
    t.salonFooter,
  ].join('\n');

  return { subject: t.salonSubject(serviceName, bookingDate, bookingTime), html, text };
}

// Function to send email
export async function sendEmail(to: string, subject: string, html: string, text: string) {
  try {
    const mailOptions = {
      from: process.env.SMTP_FROM,
      to: to,
      subject: subject,
      html: html,
      text: text,
    };

    if (RESEND_API_KEY) {
      const id = await sendWithResend(to, subject, html, text);
      console.log('Email sent successfully (Resend):', id);
      return { success: true, messageId: id };
    }
    const result = await transporter.sendMail(mailOptions);
    console.log('Email sent successfully:', result.messageId);
    return { success: true, messageId: result.messageId };
  } catch (error) {
    console.error('Error sending email:', error);
    return { success: false, error: error };
  }
}

// Function to send booking confirmation to user
export async function sendBookingConfirmationToUser(bookingData: BookingEmailData, lang: Locale = 'fi') {
  const emailContent = generateUserBookingConfirmationEmail(bookingData, lang);
  return await sendEmail(
    bookingData.customerEmail,
    emailContent.subject,
    emailContent.html,
    emailContent.text
  );
}

// Function to send booking notification to salon
export async function sendBookingNotificationToSalon(bookingData: BookingEmailData & { salonEmail: string }, lang: Locale = 'fi') {
  const emailContent = generateSalonNotificationEmail(bookingData, lang);
  return await sendEmail(
    bookingData.salonEmail,
    emailContent.subject,
    emailContent.html,
    emailContent.text
  );
}
