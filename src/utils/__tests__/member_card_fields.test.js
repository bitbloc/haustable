import { describe, it, expect, beforeEach } from 'vitest';
import { MEMBER_CARD_SELECT, toMemberCard, saveMemberCard } from '../memberCardFields.js';

const full = {
    id: 'm1', display_name: 'คุณทดสอบ', nickname: 'ทดสอบ', phone_number: '0899999999',
    xhaus_balance: 14, drink_stamp_count: 6, free_drink_quota: 0, current_tier: 'Haus Common',
    birth_day: 1, birth_month: 2, gender: 'Female', line_user_id: 'U1', role: 'customer',
    allergies: 'กุ้ง', admin_notes: 'x', total_earned_xhaus: 40,
};
const PRIVATE = ['birth_day', 'birth_month', 'gender', 'line_user_id', 'role', 'allergies', 'admin_notes', 'total_earned_xhaus'];

describe('member card opened by phone number', () => {
    beforeEach(() => localStorage.clear());

    it('asks the database for card fields only', () => {
        const asked = MEMBER_CARD_SELECT.split(', ');
        expect(asked).toEqual(expect.arrayContaining(['id', 'display_name', 'xhaus_balance', 'drink_stamp_count', 'free_drink_quota']));
        PRIVATE.forEach(field => expect(asked).not.toContain(field));
    });

    it('keeps nothing private on the phone, even from a full profile', () => {
        saveMemberCard(full);
        const kept = JSON.parse(localStorage.getItem('customer_member_profile'));
        expect(kept).toMatchObject({ id: 'm1', xhaus_balance: 14, drink_stamp_count: 6 });
        PRIVATE.forEach(field => expect(kept).not.toHaveProperty(field));
    });

    it('does not invent fields a partial profile lacks', () => {
        expect(toMemberCard({ id: 'm1', display_name: 'ก' })).toEqual({ id: 'm1', display_name: 'ก' });
        expect(toMemberCard(null)).toBeNull();
    });
});
