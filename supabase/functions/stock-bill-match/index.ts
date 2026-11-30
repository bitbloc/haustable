// stock-bill-match: read a purchase bill and match its lines to stock items, for the staff
// "รับของเข้า" page (/staff/stock/receive, button "อ่านจากบิล").
//
// Nothing here writes stock, expenses or aliases. The page shows the rows, staff confirm or fix
// them, the page's own receive_stock saves, and only then save_stock_bill_aliases remembers the
// confirmed lines (migration 20261130100000_stock_bill_aliases.sql).
//
// Access:  signed-in back-office staff only (public.is_backoffice_staff(), the same test
//          assert_stock_writer uses). Anything else gets 401 / 403.
// Request: POST JSON, at most 20 MB
//   { expense_id: uuid }                       read the bill photos already on that expense
//   { files: [{ mime_type, data }], vendor? }  a new photo / PDF (base64, up to 6 files)
// Reply:   200 { ok: true, bill, lines, expense, model, usage }
//          4xx/5xx { ok: false, error: CODE }
//   bill   { vendor, vendor_for_aliases, vendor_key, date, total, lines_sum, sum_matches }
//   lines  [{ line_no, code, bill_name, qty, bill_unit, line_total, kind, stock_item_id, source,
//             confidence, alternatives, factor, stock_qty, check, note }]   (see billMatch.ts)
//
// Deploy (not done by this change): npx supabase functions deploy stock-bill-match
// Secrets already set for the Claude adapter: ANTHROPIC_API_KEY (AI_PROVIDER=gemini turns it off).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { encode as encodeBase64 } from 'https://deno.land/std@0.168.0/encoding/base64.ts'
import { claudeEnabled, generateWithClaude, ClaudeCallError } from '../_shared/claude.ts'
import { BILL_MODEL, BILL_TIMEOUT_MS, MAX_FILES, buildBillRequest, parseBillAnswer } from './billPrompt.ts'
import type { BillFile } from './billPrompt.ts'
import { applyMatchLadder, linesSum, vendorKey } from './billMatch.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const MAX_BODY_BYTES = 20 * 1024 * 1024
const MAX_FILE_BYTES = 12 * 1024 * 1024
const FILE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ITEM_COLUMNS = 'id, name, category, unit, pack_size, pack_unit, usage_unit, conversion_factor, makro_id, item_type'

const reply = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
})

/** Same splitting rules as parseReceiptUrls (src/utils/receiptImageHelper.js). */
export function parseReceiptUrls(raw: unknown): string[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String)
  const trimmed = String(raw).trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try { const a = JSON.parse(trimmed); if (Array.isArray(a)) return a.filter(Boolean).map(String) } catch { /* fall through */ }
  }
  if (trimmed.includes('|||')) return trimmed.split('|||').map((s) => s.trim()).filter(Boolean)
  if (trimmed.includes('\n')) return trimmed.split('\n').map((s) => s.trim()).filter(Boolean)
  if (trimmed.includes('data:image/')) {
    const parts = trimmed.split(/(?=data:image\/)/g).map((s) => s.replace(/^,+|,+$/g, '').trim()).filter((s) => s.startsWith('data:image/'))
    if (parts.length) return parts
  }
  if (trimmed.includes(',')) return trimmed.split(',').map((s) => s.trim()).filter(Boolean)
  return [trimmed]
}

const sniffMime = (bytes: Uint8Array, fallback: string) => {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'application/pdf'
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return fallback
}

/**
 * The expense's stored pages as base64 files. Data URLs are used as they are; storage URLs are
 * fetched with the service role, and only from this project's own storage (no other hosts).
 */
async function loadStoredFiles(admin: any, supabaseUrl: string, raw: unknown): Promise<BillFile[]> {
  const ownHost = new URL(supabaseUrl).host
  const files: BillFile[] = []
  let total = 0
  for (const src of parseReceiptUrls(raw).slice(0, MAX_FILES)) {
    const dataUrl = src.match(/^data:([^;]+);base64,(.+)$/s)
    if (dataUrl) {
      const mime = dataUrl[1].toLowerCase()
      if (!FILE_TYPES.has(mime)) continue
      total += dataUrl[2].length
      if (total > MAX_BODY_BYTES) break
      files.push({ mime_type: mime, data: dataUrl[2] })
      continue
    }
    let url: URL
    try { url = new URL(src) } catch { continue }
    if (url.host !== ownHost) continue
    const m = url.pathname.match(/^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/)
    if (!m) continue
    const { data: blob, error } = await admin.storage.from(m[1]).download(decodeURIComponent(m[2]))
    if (error || !blob) { console.warn('[stock-bill-match] storage download failed:', error?.message); continue }
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (!bytes.length || bytes.length > MAX_FILE_BYTES) continue
    total += bytes.length
    if (total > MAX_BODY_BYTES) break
    const mime = sniffMime(bytes, String(blob.type || 'image/jpeg').toLowerCase())
    if (!FILE_TYPES.has(mime)) continue
    files.push({ mime_type: mime, data: encodeBase64(bytes) })
  }
  return files
}

/** Files sent by the page (a new photo or PDF). Null when one is not acceptable. */
function readInlineFiles(list: unknown): BillFile[] | null {
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_FILES) return null
  const files: BillFile[] = []
  for (const f of list) {
    const mime = String((f as any)?.mime_type || '').toLowerCase()
    let data = String((f as any)?.data || '')
    const prefixed = data.match(/^data:([^;]+);base64,(.+)$/s)
    if (prefixed) data = prefixed[2]
    if (!FILE_TYPES.has(mime) || !data || !/^[A-Za-z0-9+/=\s]+$/.test(data.slice(0, 2000))) return null
    files.push({ mime_type: mime, data })
  }
  return files
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return reply({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

  // 1. Back-office staff only.
  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return reply({ ok: false, error: 'UNAUTHORIZED' }, 401)
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  })
  const { data: userData, error: userErr } = await userClient.auth.getUser()
  if (userErr || !userData?.user) return reply({ ok: false, error: 'UNAUTHORIZED' }, 401)
  const { data: isStaff, error: staffErr } = await userClient.rpc('is_backoffice_staff')
  if (staffErr || isStaff !== true) return reply({ ok: false, error: 'FORBIDDEN' }, 403)

  // 2. The request.
  const raw = await req.text()
  if (raw.length > MAX_BODY_BYTES) return reply({ ok: false, error: 'PAYLOAD_TOO_LARGE' }, 413)
  let body: any
  try { body = JSON.parse(raw) } catch { return reply({ ok: false, error: 'BAD_JSON' }, 400) }
  if (!claudeEnabled()) return reply({ ok: false, error: 'AI_DISABLED' }, 503)

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
  let files: BillFile[] = []
  let expense: any = null
  let vendorHint = String(body?.vendor || '').slice(0, 200)
  if (body?.expense_id !== undefined && body?.expense_id !== null) {
    const id = String(body.expense_id)
    if (!UUID_RE.test(id)) return reply({ ok: false, error: 'BAD_REQUEST' }, 400)
    const { data, error } = await admin.from('store_expenses')
      .select('id, expense_date, title, vendor_name, amount, receipt_image_url').eq('id', id).maybeSingle()
    if (error) return reply({ ok: false, error: 'DB_ERROR' }, 500)
    if (!data) return reply({ ok: false, error: 'EXPENSE_NOT_FOUND' }, 404)
    files = await loadStoredFiles(admin, supabaseUrl, data.receipt_image_url)
    if (!files.length) return reply({ ok: false, error: 'NO_IMAGE' }, 422)
    expense = { id: data.id, expense_date: data.expense_date, title: data.title, vendor_name: data.vendor_name, amount: data.amount }
    vendorHint = data.vendor_name || vendorHint
  } else {
    const inline = readInlineFiles(body?.files)
    if (!inline) return reply({ ok: false, error: 'BAD_FILE' }, 400)
    files = inline
  }

  // 3. What can be received (raw items: bases are produced in the shop, never bought) and
  //    what this vendor's bills were matched to before.
  const { data: allItems, error: itemsErr } = await admin.from('stock_items').select(ITEM_COLUMNS).order('name')
  if (itemsErr) return reply({ ok: false, error: 'DB_ERROR' }, 500)
  const items = (allItems || []).filter((i: any) => (i.item_type ?? 'raw') === 'raw')

  const aliasCache = new Map<string, any[]>()
  const aliasesFor = async (vendor: string) => {
    const key = vendorKey(vendor)
    if (aliasCache.has(key)) return aliasCache.get(key)!
    const { data, error } = await userClient.rpc('stock_bill_aliases_for', { p_vendor: vendor })
    // Migration not applied yet: read the bill without remembered lines.
    if (error) console.warn('[stock-bill-match] aliases unavailable:', error.message)
    const rows = error ? [] : (data || [])
    aliasCache.set(key, rows)
    return rows
  }
  const hintAliases = vendorHint ? await aliasesFor(vendorHint) : []

  // 4. One Claude call.
  let answer: ReturnType<typeof parseBillAnswer>
  let modelVersion = BILL_MODEL
  let usage: Record<string, unknown> = {}
  try {
    const res = await generateWithClaude(
      buildBillRequest({ files, items, aliases: hintAliases, vendorHint }),
      { model: BILL_MODEL, timeoutMs: BILL_TIMEOUT_MS, maxRetries: 1, feature: 'stock_bill_match' },
    )
    modelVersion = res.modelVersion || BILL_MODEL
    usage = { input_tokens: res.usageMetadata?.promptTokenCount ?? null, output_tokens: res.usageMetadata?.candidatesTokenCount ?? null }
    answer = parseBillAnswer(res.candidates?.[0]?.content?.parts?.[0]?.text || '')
  } catch (e) {
    const err = e as ClaudeCallError
    console.error('[stock-bill-match] AI failed:', err?.status, err?.message)
    return reply({ ok: false, error: err?.message === 'BAD_ANSWER' ? 'BAD_ANSWER' : 'AI_FAILED', status: err?.status ?? 0 }, 502)
  }
  if (!answer.lines.length) return reply({ ok: false, error: 'NO_LINES' }, 422)

  // 5. Matching ladder: remembered > Makro code > the model's pick. Ids are checked against
  //    the list sent, so a made-up number never reaches the page.
  const vendorForAliases = vendorHint || answer.vendor
  const aliases = vendorForAliases ? await aliasesFor(vendorForAliases) : []
  const lines = applyMatchLadder(answer.lines, items, aliases)
  const sum = linesSum(lines)
  const total = answer.bill_total
  return reply({
    ok: true,
    bill: {
      vendor: answer.vendor || vendorHint,
      vendor_for_aliases: vendorForAliases,
      vendor_key: vendorKey(vendorForAliases),
      date: answer.bill_date || expense?.expense_date || '',
      total,
      lines_sum: sum,
      sum_matches: total !== null && total > 0 ? Math.abs(total - sum) <= 1 : null,
    },
    lines,
    expense,
    model: modelVersion,
    usage,
  })
})
