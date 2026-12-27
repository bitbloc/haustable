import { supabase } from '../lib/supabaseClient';
import { saveMemberCard } from './memberCardFields';

// Joining by phone number, shared by the table ordering page and the bill page.

export const cleanPhone = (value) => String(value || '').replace(/\D/g, '');
export const isPhoneComplete = (value) => cleanPhone(value).length >= 9;

/** Keep the member on this phone and tell the other pages. */
export const rememberMember = (member) => {
    saveMemberCard(member);
    window.dispatchEvent(new Event('customer_profile_updated'));
};

// Guests cannot read profiles: these database functions return the card fields and nothing else.
export const loadMember = async (id) => {
    const { data, error } = await supabase.rpc('member_card', { p_member_id: id });
    if (error) throw error;
    return data;
};

export const findMemberByPhone = async (phone) => {
    const { data, error } = await supabase.rpc('member_card_by_phone', { p_phone: cleanPhone(phone) });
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
