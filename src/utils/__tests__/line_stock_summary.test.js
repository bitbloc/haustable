import { describe, it, expect } from 'vitest'
import {
    quarterText, remainingText, changeText, unitLabel, categoryKey, summarize, buildStockSummaryMessage, buildRestockMessage,
} from '../../../supabase/functions/line-webhook/stockSummary.ts'

const tx = (name, category, change, type, current, extra = {}) => ({
    quantity_change: change,
    transaction_type: type,
    stock_items: { id: name, name, unit: extra.unit || 'bottle', category, current_quantity: current, min_stock_threshold: extra.min || 0, reorder_point: extra.reorder || 0 },
})

function texts(node, out = []) {
    if (!node || typeof node !== 'object') return out
    if (node.type === 'text') out.push(node.text)
    for (const v of Object.values(node)) {
        if (Array.isArray(v)) v.forEach(c => texts(c, out))
        else if (v && typeof v === 'object') texts(v, out)
    }
    return out
}

describe('quarter display', () => {
    it('rounds to the nearest quarter the eye can check', () => {
        expect(quarterText(1.65)).toBe('1 ¾')
        expect(quarterText(0.3)).toBe('¼')
        expect(quarterText(0.5)).toBe('½')
        expect(quarterText(0.1)).toBe('<¼')
        expect(quarterText(2.9)).toBe('3')
        expect(quarterText(3)).toBe('3')
    })

    it('says what is on the shelf', () => {
        expect(remainingText(0, 'bottle')).toBe('หมด')
        expect(remainingText(0.3, 'unit')).toBe('เปิดอยู่ 1 เหลือ 30%')
        expect(remainingText(1.35, 'box')).toBe('1 กล่อง + เปิดอยู่ 1 เหลือ 35%')
        expect(remainingText(1.5, 'box')).toBe('1 กล่อง + เปิดอยู่ 1 เหลือ 50%')
        expect(remainingText(2, 'pack')).toBe('2 แพ็ค')
        expect(remainingText(1.995, 'bottle')).toBe('2 ขวด')
        expect(remainingText(-3, 'bottle')).toBe('ติดลบ 3 ขวด')
        expect(remainingText(1.7, { unit: 'kg', usage_unit: 'g', conversion_factor: 1000 })).toBe('1 กก. 700 ก.')
        expect(remainingText(5.967, { unit: 'gallon', usage_unit: 'ml', conversion_factor: 1000 })).toBe('5 แกลลอน 967 มล.')
        expect(remainingText(2.345, 'kg')).toBe('2.35 กก.')
        expect(changeText(-0.65, 'box')).toBe('-0.65 กล่อง')
        expect(changeText(-0.3, { unit: 'kg', usage_unit: 'g', conversion_factor: 1000 })).toBe('-300 ก.')
        expect(changeText(2, 'unit')).toBe('+2 หน่วย')
    })

    it('says a crate of bottles in crates and bottles', () => {
        const singha = { unit: 'crate', pack_unit: 'crate', usage_unit: 'bottle', conversion_factor: 12 }
        expect(remainingText(1.4167, singha)).toBe('17 ขวด (1 ลัง + 5 ขวด)')
        expect(remainingText(0.4167, singha)).toBe('5 ขวด')
        expect(remainingText(5.0002, singha)).toBe('60 ขวด (5 ลัง)')
        expect(changeText(-0.0833, singha)).toBe('-1 ขวด')
        expect(changeText(2, singha)).toBe('+2 ลัง')
        expect(changeText(-1.0833, singha)).toBe('-1 ลัง + 1 ขวด')
        expect(unitLabel('crate')).toBe('ลัง')
    })

    it('speaks Thai units and categories', () => {
        expect(unitLabel('gallon')).toBe('แกลลอน')
        expect(unitLabel('portion')).toBe('สูตร')
        expect(unitLabel('ม้วน')).toBe('ม้วน')
        expect(categoryKey('Homemade').label).toBe('ทำเองในร้าน')
        expect(categoryKey(null).label).toBe('ไม่ระบุหมวด')
        expect(categoryKey('Seasonal').label).toBe('Seasonal')
    })
})

describe('summary card', () => {
    const rows = [
        tx('Asahi Draft', 'bar', 2, 'in', 1.35, { unit: 'unit' }),
        tx('Asahi Draft', 'bar', 0.35, 'set', 1.35, { unit: 'unit' }),
        tx('Asahi Draft', 'bar', -1, 'out', 1.35, { unit: 'unit' }),
        tx('นมข้นจืด', 'bar', -0.65, 'set', 0.85, { unit: 'box', reorder: 1 }),
        tx('น้ำยาเช็ดโต๊ะ', 'supplies', -0.7, 'set', 0.3, { unit: 'unit', min: 0.5 }),
        tx('ทิชชู่', 'supplies', -3, 'out', 0, { unit: 'แพ็ค' }),
    ]

    it('one line per item, grouped in shop order', () => {
        const groups = summarize(rows)
        expect(groups.map(g => g.label)).toEqual(['บาร์', 'ของใช้ในร้าน'])
        expect(groups[0].items.map(i => i.name)).toEqual(['นมข้นจืด', 'Asahi Draft']) // needs attention first
        const asahi = groups[0].items[1]
        expect(asahi.moves).toBe(3)
        expect(asahi.inQty).toBe(2)
        expect(asahi.outQty).toBe(-1)
        expect(asahi.counts).toBe(1)
    })

    it('builds an overview plus one page per category, no emoji, no empty text', () => {
        const msg = buildStockSummaryMessage(rows, 'อัพเดทสต๊อกวันนี้', '17 พฤศจิกายน 2569')
        expect(msg.type).toBe('flex')
        expect(msg.contents.type).toBe('carousel')
        expect(msg.contents.contents).toHaveLength(3)
        const all = texts(msg.contents)
        for (const s of all) {
            expect(String(s).trim().length).toBeGreaterThan(0)
            expect(/\p{Extended_Pictographic}/u.test(s)).toBe(false)
        }
        expect(all).toContain('ต้องดูแล')
        expect(all).toContain('1 หน่วย + เปิดอยู่ 1 เหลือ 35%')
        // Legacy rows (no reason): stock out now reads เบิก (was ใช้)
        expect(all).toContain('รับเข้า +2 หน่วย, เบิก -1 หน่วย, นับแล้ว (+0.35 หน่วย)')
        expect(all.join(' ')).not.toContain('·')
        expect(all).toContain('เหลือน้อย')
        expect(all).toContain('หมด')
        expect(msg.altText).toContain('ต้องดูแล 3')
    })

    it('handles an empty day and stays inside LINE limits on a big day', () => {
        expect(buildStockSummaryMessage([], 'อัพเดทสต๊อกวันนี้', 'x').contents.type).toBe('bubble')
        const many = Array.from({ length: 400 }, (_, i) => tx(`ของ ${i}`, ['bar', 'sauce', 'veg', 'dry', 'meat'][i % 5], -0.25, 'set', 2))
        const msg = buildStockSummaryMessage(many, 'อัพเดทสต๊อกวันนี้', 'x')
        expect(msg.contents.contents.length).toBeLessThanOrEqual(12)
        expect(new TextEncoder().encode(JSON.stringify(msg.contents)).length).toBeLessThanOrEqual(49000)
    })
})

describe('activity by ledger reason', () => {
    // r(name, change, type, reason, ref_type): one ledger row on a dummy item
    const r = (name, change, type, reason, ref, extra = {}) => ({
        ...tx(name, extra.category || 'bar', change, type, extra.current ?? 5, { unit: extra.unit || 'unit' }),
        reason, ref_type: ref ?? null,
    })
    const line = (rows, name) => {
        const all = texts(buildStockSummaryMessage(rows, 'อัพเดทสต๊อกวันนี้', 'x').contents)
        return all[all.lastIndexOf(name) + 1]
    }
    const POST = 'sale_post'

    it('words each kind on its own', () => {
        expect(line([r('A', 3, 'in', 'purchase')], 'A')).toBe('รับเข้า +3 หน่วย')
        expect(line([r('A', 2, 'in', 'adjust')], 'A')).toBe('รับเข้า +2 หน่วย')
        expect(line([r('A', 2, 'in', 'transfer')], 'A')).toBe('รับเข้า +2 หน่วย')
        expect(line([r('A', 4, 'in', 'production_in', 'production')], 'A')).toBe('ผลิต +4 หน่วย')
        expect(line([r('A', -2, 'out', 'sale', POST)], 'A')).toBe('ขาย -2 หน่วย')
        expect(line([r('A', -1, 'out', 'production_out', 'production')], 'A')).toBe('ใช้ผลิต -1 หน่วย')
        expect(line([r('A', -1, 'out', 'waste')], 'A')).toBe('ของเสีย -1 หน่วย')
        expect(line([r('A', -1, 'out', 'staff_meal')], 'A')).toBe('พนักงานกิน -1 หน่วย')
        expect(line([r('A', -2, 'out', 'adjust')], 'A')).toBe('เบิก -2 หน่วย')
        expect(line([r('A', -2, 'out', 'transfer')], 'A')).toBe('เบิก -2 หน่วย')
        expect(line([r('A', -0.5, 'set', 'count_adjust', 'count_session')], 'A')).toBe('นับแล้ว (-0.5 หน่วย)')
    })

    it('says a mix on one item in card order', () => {
        const rows = [
            r('A', -1, 'set', 'count_adjust', 'count_session'),
            r('A', -2, 'out', 'adjust'),
            r('A', -1, 'out', 'staff_meal'),
            r('A', -1, 'out', 'waste'),
            r('A', -3, 'out', 'production_out', 'production'),
            r('A', -4, 'out', 'sale', POST),
            r('A', 6, 'in', 'production_in', 'production'),
            r('A', 5, 'in', 'purchase'),
        ]
        expect(line(rows, 'A')).toBe('รับเข้า +5 หน่วย, ผลิต +6 หน่วย, ขาย -4 หน่วย, ใช้ผลิต -3 หน่วย, ของเสีย -1 หน่วย, พนักงานกิน -1 หน่วย, เบิก -2 หน่วย, นับแล้ว (-1 หน่วย)')
    })

    it('nets sales against voided bills', () => {
        expect(line([r('A', -5, 'out', 'sale', POST), r('A', 2, 'in', 'sale_void', POST)], 'A')).toBe('ขาย -3 หน่วย')
        // More given back than sold in the period
        expect(line([r('A', -1, 'out', 'sale', POST), r('A', 3, 'in', 'sale_void', POST)], 'A')).toBe('คืนจากบิล +2 หน่วย')
        // Fully netted out: nothing to say about sales
        expect(line([r('A', -2, 'out', 'sale', POST), r('A', 2, 'in', 'sale_void', POST)], 'A')).toBe('ไม่มีการเปลี่ยนแปลง')
        // Rounding crumbs never reach the card
        expect(line([r('A', -1.00004, 'out', 'sale', POST), r('A', 1, 'in', 'sale_void', POST)], 'A')).toBe('ไม่มีการเปลี่ยนแปลง')
    })

    it('adds poster waste to manual waste, net', () => {
        expect(line([r('A', -1, 'out', 'waste'), r('A', -2, 'out', 'waste', POST)], 'A')).toBe('ของเสีย -3 หน่วย')
        expect(line([r('A', -2, 'out', 'waste', POST), r('A', 1, 'in', 'waste', POST)], 'A')).toBe('ของเสีย -1 หน่วย')
    })

    it('a base made in the shop, and the raw stock it used', () => {
        const rows = [
            r('เบสต้มยำ', 3, 'in', 'production_in', 'production', { category: 'homemade' }),
            r('ตะไคร้', -0.4, 'out', 'production_out', 'production', { category: 'veg', unit: 'kg' }),
        ]
        expect(line(rows, 'เบสต้มยำ')).toBe('ผลิต +3 หน่วย')
        expect(line(rows, 'ตะไคร้')).toBe('ใช้ผลิต -0.4 กก.')
        const g = summarize(rows)
        expect(g.find(x => x.label === 'ทำเองในร้าน').items[0].inQty).toBe(3)
    })

    it('legacy rows with no reason read as before, except stock out is เบิก', () => {
        expect(line([tx('A', 'bar', 2, 'in', 5, { unit: 'unit' })], 'A')).toBe('รับเข้า +2 หน่วย')
        expect(line([tx('A', 'bar', -1, 'out', 5, { unit: 'unit' })], 'A')).toBe('เบิก -1 หน่วย')
        expect(line([tx('A', 'bar', 0.5, 'set', 5, { unit: 'unit' }), tx('A', 'bar', 0, 'audit', 5, { unit: 'unit' })], 'A')).toBe('นับ 2 ครั้ง (+0.5 หน่วย)')
        // An unknown future reason falls back to the sign
        expect(line([r('A', 1, 'in', 'something_new')], 'A')).toBe('รับเข้า +1 หน่วย')
    })

    it('opening rows are a restatement, never a receipt', () => {
        expect(line([r('A', 4, 'set', 'opening')], 'A')).toBe('นับแล้ว (+4 หน่วย)')
        expect(line([r('A', 4, 'in', 'opening')], 'A')).toBe('นับแล้ว (+4 หน่วย)')
        expect(line([r('A', 4, 'set', 'opening'), r('A', 2, 'in', 'purchase')], 'A')).toBe('รับเข้า +2 หน่วย, นับแล้ว (+4 หน่วย)')
    })

    it('overview lists the kinds of movement, items per kind', () => {
        const rows = [
            r('A', 5, 'in', 'purchase'),
            r('A', -2, 'out', 'sale', POST),
            r('B', -1, 'out', 'sale', POST),
            r('B', -1, 'out', 'staff_meal'),
            r('C', 3, 'in', 'production_in', 'production', { category: 'homemade' }),
            r('D', -1, 'out', 'production_out', 'production', { category: 'veg' }),
            r('D', -0.5, 'set', 'count_adjust', 'count_session', { category: 'veg' }),
            r('E', -1, 'out', 'adjust', null, { category: 'veg' }),
            r('E', -1, 'out', 'waste', POST, { category: 'veg' }),
        ]
        const msg = buildStockSummaryMessage(rows, 'อัพเดทสต๊อกวันนี้', 'x')
        const ov = texts(msg.contents.contents[0])
        const at = ov.indexOf('ความเคลื่อนไหว')
        expect(at).toBeGreaterThan(ov.indexOf('แยกตามหมวด'))
        expect(ov.slice(at + 1, at + 11)).toEqual([
            'รับเข้า', '1 รายการ',
            'ผลิต', '1 รายการ',
            'ขาย', '2 รายการ',
            'ของเสีย', '1 รายการ',
            'เบิก', '2 รายการ', // B by staff meal, E by withdrawal
        ])
        expect(ov.slice(at + 11, at + 13)).toEqual(['นับ', '1 รายการ'])
        expect(ov).not.toContain('ใช้ผลิต')
        expect(ov).not.toContain('พนักงานกิน')
        expect(msg.altText).toBe('อัพเดทสต๊อกวันนี้, 5 รายการ')
    })

    it('a busy live-deduction day of ~120 items stays inside LINE limits and says pages were left out', () => {
        const cats = ['bar', 'homemade', 'sauce', 'meat', 'veg', 'dry', 'frozen', 'supplies']
        const rows = []
        for (let i = 0; i < 120; i++) {
            const o = { category: cats[i % cats.length], current: i % 9 === 0 ? 0 : 3 }
            const n = `วัตถุดิบทดสอบชื่อยาวพอสมควร ${i}`
            rows.push(
                r(n, 2, 'in', 'purchase', null, o),
                r(n, -1.25, 'out', 'sale', POST, o),
                r(n, 0.25, 'in', 'sale_void', POST, o),
                r(n, -0.5, 'out', 'waste', POST, o),
                r(n, -0.25, 'out', 'adjust', null, o),
                r(n, 0.1, 'set', 'count_adjust', 'count_session', o),
            )
        }
        const msg = buildStockSummaryMessage(rows, 'อัพเดทสต๊อกวันนี้', '28 พฤศจิกายน 2569')
        const json = JSON.stringify(msg.contents)
        expect(msg.contents.contents.length).toBeLessThanOrEqual(12)
        expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(49000)
        expect(texts(msg.contents).some(t => /^แสดง \d+ จาก \d+ หน้า/.test(t))).toBe(true)
    })

    it('no middle dots, emoji or empty text anywhere', () => {
        const rows = [
            r('A', 5, 'in', 'purchase'), r('A', -2, 'out', 'sale', POST), r('A', 3, 'in', 'sale_void', POST),
            r('B', -1, 'out', 'waste'), r('B', -1, 'out', 'staff_meal'), r('B', 2, 'set', 'opening', null, { current: -1 }),
            r('C', 3, 'in', 'production_in', 'production', { current: 0 }),
        ]
        const msg = buildStockSummaryMessage(rows, 'อัพเดทสต๊อกวันนี้', 'x')
        const json = JSON.stringify(msg)
        expect(json).not.toContain('·')
        expect(json).not.toMatch(/\p{Extended_Pictographic}/u)
        expect(texts(msg.contents).every(t => typeof t === 'string' && t.trim().length > 0)).toBe(true)
    })
})

describe('restock card (stbuy)', () => {
    const item = (name, category, qty, extra = {}) => ({ id: name, name, category, unit: 'bottle', current_quantity: qty, min_stock_threshold: extra.min || 0, reorder_point: extra.reorder || 0 })

    it('lists only what needs buying, grouped by category, most urgent first', () => {
        const msg = buildRestockMessage([
            item('Gin', 'bar', 0),
            item('Tonic', 'bar', 3, { reorder: 4 }),
            item('Rum', 'bar', 1, { min: 2 }),
            item('Vodka', 'bar', 9, { reorder: 2 }),
            item('Pork', 'meat', 0),
        ], 'ของที่ต้องซื้อ (3 วัน)', '24 พฤศจิกายน 2569')
        const all = texts(msg.contents)
        expect(all).not.toContain('Vodka')
        expect(all).toContain('จุดสั่ง 4 ขวด')
        expect(all).toContain('ขั้นต่ำ 2 ขวด')
        expect(all).toContain('ควรสั่ง')
        expect(all.indexOf('Gin')).toBeLessThan(all.indexOf('Rum'))
        expect(all.indexOf('Rum')).toBeLessThan(all.indexOf('Tonic'))
        expect(msg.contents.contents.map(b => b.header.contents[0].text)).toEqual(['บาร์', 'เนื้อสัตว์'])
        expect(msg.altText).toContain('ต้องซื้อ 4 รายการ')
        expect(all.every(t => typeof t === 'string' && t.length > 0)).toBe(true)
        expect(JSON.stringify(msg)).not.toMatch(/\p{Extended_Pictographic}/u)
    })

    it('says so when nothing needs buying', () => {
        const msg = buildRestockMessage([item('Vodka', 'bar', 9, { reorder: 2 })], 'ของที่ต้องซื้อ (24 ชม.)', 'x')
        expect(msg.contents.type).toBe('bubble')
        expect(texts(msg.contents)).toContain('ไม่มีของต้องซื้อ ทุกรายการยังอยู่เหนือจุดสั่ง')
    })
})
