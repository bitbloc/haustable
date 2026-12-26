import { supabase } from '../lib/supabaseClient';
import { MEMBER_CARD_SELECT, saveMemberCard } from './memberCardFields';

// Joining by phone number, shared by the table ordering page and the bill page.

export const cleanPhone = (value) => String(value || '').replace(/\D/g, '');
export const isPhoneComplete = (value) => cleanPhone(value).length >= 9;

/** Keep the member on this phone and tell the other pages. */
export const rememberMember = (member) => {
    saveMemberCard(member);
    window.dispatchEvent(new Event('customer_profile_updated'));
};

export const loadMember = async (id) => {
    const { data, error } = await supabase.from('profiles').select(MEMBER_CARD_SELECT).eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
};

export const findMemberByPhone = async (phone) => {
    const { data, error } = await supabase
        .from('profiles')
        .select(MEMBER_CARD_SELECT)
        .eq('phone_number', cleanPhone(phone))
        .limit(1)
        .maybeSingle();
    if (error) throw error;
    return data;
};

export const registerMember = async (name, phone) => {
    const phoneNumber = cleanPhone(phone);
    const { data, error } = await supabase.functions.invoke('manage-booking', {
        body: {
            action: 'register_account',
            email: `${phoneNumber}@inthehaus.com`,
            profileData: { display_name: name, phone_number: phoneNumber }
        }
    });
    if (error) throw error;
    if (data?.error || data?.success === false) throw new Error(data?.error || 'Failed to register member');

    const saved = data?.userId ? await loadMember(data.userId).catch(() => null) : null;
    return saved || {
        id: data?.userId || Date.now().toString(),
        display_name: name,
        phone_number: phoneNumber,
        role: 'customer',
        xhaus_balance: 0,
        drink_stamp_count: 0,
        free_drink_quota: 0
    };
};

/** Only ever claims a bill that has no member: re-checked in the database, in case two phones race. */
export const linkMemberToBill = async (bookingId, memberId) => {
    const { data, error } = await supabase
        .from('bookings')
        .update({ user_id: memberId })
        .eq('id', bookingId)
        .is('user_id', null)
        .select('id');
    return !error && data?.length > 0; // no row changed: someone else's member is already on the bill
};
