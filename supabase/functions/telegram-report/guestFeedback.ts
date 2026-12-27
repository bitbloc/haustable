// Text for the customer bill page: a guest's message to the shop, and the counts in the daily summary.
// Pure functions, so vitest can check them without Deno.

const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const LANG_LABEL: Record<string, string> = { en: 'อังกฤษ', zh: 'จีน', lo: 'ลาว' }

export type GuestFeedback = { message: string; table_name?: string | null; lang?: string | null }

// ลูกค้าโต๊ะ H9 บอกร้าน
export function buildGuestFeedbackMessage(f: GuestFeedback, time: string): string {
  const who = f.table_name ? `ลูกค้าโต๊ะ ${esc(f.table_name)}` : 'ลูกค้า'
  const lang = f.lang ? LANG_LABEL[f.lang] : ''
  return [
    `<b>${who} บอกร้าน</b>`,
    lang ? `${time} · หน้าภาษา${lang}` : time,
    `<blockquote>${esc(f.message)}</blockquote>`,
  ].join('\n')
}

export type BillPageCounts = { views: number; reviews: number; messages: number }

export function countBillPage(events: { event: string }[], messages: number): BillPageCounts {
  return {
    views: events.filter((e) => e.event === 'view').length,
    reviews: events.filter((e) => e.event === 'review').length,
    messages,
  }
}

// Pressing the button only opens Google: it never means a review was written, so say "กดไป Google".
export function billPageLine(c: BillPageCounts): string {
  if (!c.views && !c.reviews && !c.messages) return ''
  return `หน้าเช็คบิล: เปิด ${c.views} บิล · กดไป Google ${c.reviews} · บอกร้าน ${c.messages}`
}
