// What a page may load and keep for a member who only typed a phone number.
// Knowing a number is not proof of being that person, so this is the front of a paper
// stamp card and nothing more: no birthday, gender, LINE id, spending or visit history.
export const MEMBER_CARD_FIELDS = [
    'id',
    'display_name',
    'nickname',
    'phone_number',
    'xhaus_balance',
    'drink_stamp_count',
    'free_drink_quota',
    'current_tier'
];

export const MEMBER_CARD_SELECT = MEMBER_CARD_FIELDS.join(', ');

export const toMemberCard = (profile) => (
    profile
        ? Object.fromEntries(MEMBER_CARD_FIELDS.filter(key => key in profile).map(key => [key, profile[key]]))
        : null
);

/** Keep the member on this phone so the next visit opens straight away. */
export const saveMemberCard = (profile) => {
    localStorage.setItem('customer_member_profile', JSON.stringify(toMemberCard(profile)));
};
