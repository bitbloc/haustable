import { describe, it, expect } from 'vitest'
import { tableLevel } from '../link.js'

const NOW = Date.parse('2026-12-27T12:00:00Z')
const at = minutes => new Date(NOW + minutes * 60000).toISOString()
const TABLES = Array.from({ length: 11 }, (_, i) => ({ id: i + 1, is_active: true }))
const seated = (id, minutes = -30) => ({ table_id: id, status: 'seated', booking_type: 'walk_in', booking_time: at(minutes), end_time: at(minutes + 120) })
const seatedAt = n => TABLES.slice(0, n).map(t => seated(t.id))

// "มีโต๊ะว่าง" / "ใกล้เต็ม" on /link
describe('tableLevel', () => {
    it('says almost full from 8 of 11 tables', () => {
        expect(tableLevel(TABLES, [], NOW)).toBe('free')
        expect(tableLevel(TABLES, seatedAt(7), NOW)).toBe('free')
        expect(tableLevel(TABLES, seatedAt(8), NOW)).toBe('busy')
        expect(tableLevel(TABLES, seatedAt(11), NOW)).toBe('busy')
    })
    it('counts a table once, however many bills it has', () => {
        expect(tableLevel(TABLES, [...seatedAt(7), seated(1), seated(2)], NOW)).toBe('free')
    })
    it('keeps a long sitting, but not a bill someone forgot to close', () => {
        expect(tableLevel(TABLES, [...seatedAt(7), seated(8, -200)], NOW)).toBe('busy')
        expect(tableLevel(TABLES, [...seatedAt(7), seated(8, -300)], NOW)).toBe('free')
    })
    it('holds a booked table from an hour before until the booking ends', () => {
        const booked = minutes => [...seatedAt(7), { table_id: 8, status: 'confirmed', booking_type: 'dine_in', booking_time: at(minutes) }]
        expect([-150, -60, 45, 90].map(m => tableLevel(TABLES, booked(m), NOW))).toEqual(['free', 'busy', 'busy', 'free'])
    })
    it('leaves out pickups, closed bills and tables that are not in use', () => {
        const extra = [
            { ...seated(8), booking_type: 'pickup' },
            { ...seated(9), status: 'completed' },
            seated(99)
        ]
        expect(tableLevel(TABLES, [...seatedAt(7), ...extra], NOW)).toBe('free')
        expect(tableLevel(TABLES.map(t => ({ ...t, is_active: t.id <= 8 })), seatedAt(6), NOW)).toBe('busy')
    })
    it('says nothing when the tables are not known', () => {
        expect(tableLevel([], seatedAt(3), NOW)).toBe('')
        expect(tableLevel(null, null, NOW)).toBe('')
    })
})
