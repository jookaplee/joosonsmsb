// Using a saved contact: call, WhatsApp, e-mail, or save it into the phone's contacts.

import { phoneInfo, waUrl } from '../../../shared/whatsapp.ts';
import { toVCard, type CardFields } from '../../../shared/cards.ts';

export const telUrl = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/** wa.me link for a number that can take a WhatsApp chat (null otherwise). */
export function whatsappUrl(phone: string | null | undefined, text = ''): string | null {
  if (!phone) return null;
  const info = phoneInfo(phone);
  return info.intl ? waUrl(info.intl, text) : null;
}

/** A follow-up e-mail, opened in the phone's or computer's mail app. */
export function mailUrl(o: { to: string; name: string | null; source: string | null; senderName: string; senderCompany: string; lang: 'ms' | 'en' }): string {
  const greeting = o.name ? o.name : '';
  const subject =
    o.lang === 'en' ? `Nice to meet you${o.senderCompany ? ` - ${o.senderCompany}` : ''}` : `Salam perkenalan${o.senderCompany ? ` daripada ${o.senderCompany}` : ''}`;
  const body =
    o.lang === 'en'
      ? `Dear ${greeting || 'Sir/Madam'},\n\nThank you for your time${o.source ? ` at ${o.source}` : ''}. As promised, here are our details. We would be glad to send our catalogue and prices for your needs.\n\nBest regards,\n${o.senderName}\n${o.senderCompany}`
      : `Salam sejahtera ${greeting || 'tuan/puan'},\n\nTerima kasih atas masa tuan/puan${o.source ? ` di ${o.source}` : ''}. Seperti yang dibincangkan, berikut maklumat kami. Kami sedia menghantar katalog dan harga mengikut keperluan tuan/puan.\n\nSekian, terima kasih.\n${o.senderName}\n${o.senderCompany}`;
  return `mailto:${encodeURIComponent(o.to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.trim())}`;
}

const fileName = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'kenalan';

/** Saves contacts as a .vcf file (the phone offers to add them to its contacts). */
export function downloadVCards(list: { fields: CardFields; note?: string | null }[], name?: string): void {
  if (!list.length) return;
  const text = list.map((c) => toVCard(c.fields, { note: c.note })).join('\r\n');
  const blob = new Blob([text], { type: 'text/vcard;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${fileName(name ?? list[0].fields.name ?? list[0].fields.company ?? 'kenalan')}.vcf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
