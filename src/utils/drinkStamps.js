import { supabase } from '../lib/supabaseClient';
import { addToOfflineQueue, isOnline } from './offlineHelper';
import { isNetworkError } from '../hooks/usePOSOrder';

// Drink stamps (10 free 1) for a closed bill. The database counts each bill at most once
// (award_booking_drink_stamps), so a bill whose answer got lost can safely be sent again.

/** A menu item's own setting wins over its category's. Accepts a cart line or an order_items row. */
function earnsStamp(item) {
    if (!item || item.is_reward) return false;
    const menuItem = item.menu_items || item;
    const settings = [
        menuItem.is_drink_stamp_eligible,
        item.is_drink_stamp_eligible,
        menuItem.menu_categories?.is_drink_stamp_eligible,
        item.menu_categories?.is_drink_stamp_eligible,
    ];
    return settings.find((value) => typeof value === 'boolean') || false;
}

/** Cups that earn a stamp. The cup paid for with a free drink does not earn one. */
export function countStampDrinks(items, useFreeDrinkQuota = false) {
    const cups = (items || []).reduce((sum, item) => (earnsStamp(item) ? sum + (parseInt(item.quantity) || 1) : sum), 0);
    return useFreeDrinkQuota ? Math.max(0, cups - 1) : cups;
}

/**
 * Settle the stamps and the free cup of a bill that has just been closed. Never throws: the bill is
 * already paid, and an error here must not look like a checkout that failed.
 *
 * status: 'none'    nothing to settle
 *         'awarded' saved, `stampCount` is the member's new number
 *         'already' this bill was counted before, nothing changed
 *         'queued'  no answer from the database: kept on this device and sent when it is back
 *         'refused' the database said no; sending it again would not help, so it is not queued
 */
export async function settleDrinkStamps({ profileId, bookingId, items = [], useFreeDrinkQuota = false }) {
    if (!profileId || !bookingId) return { status: 'none', drinks: 0 };

    let drinks = countStampDrinks(items, useFreeDrinkQuota);
    const nothingToSettle = () => drinks === 0 && !useFreeDrinkQuota;
    const queue = () => {
        if (nothingToSettle()) return { status: 'none', drinks };
        addToOfflineQueue('drink_stamp_update', { bookingId, profileId, eligibleDrinkCount: drinks, useFreeDrinkQuota });
        return { status: 'queued', drinks };
    };

    // A bill opened offline has no row in the database until the queue creates it
    if (!isOnline() || String(bookingId).startsWith('local_')) return queue();

    try {
        // supabase-js does not throw when the network is down: it returns the failure in `error`
        const { data: savedItems, error: itemsError } = await supabase
            .from('order_items')
            .select('quantity, menu_items(id, name, is_drink_stamp_eligible, category_id, menu_categories(name, is_drink_stamp_eligible))')
            .eq('booking_id', bookingId);
        if (isNetworkError(itemsError)) return queue();
        if (savedItems?.length > 0) drinks = countStampDrinks(savedItems, useFreeDrinkQuota);
        if (nothingToSettle()) return { status: 'none', drinks };

        const { data, error } = await supabase.rpc('award_booking_drink_stamps', {
            p_booking_id: bookingId,
            p_user_id: profileId,
            p_stamp_count: drinks,
            p_quota_used: useFreeDrinkQuota ? 1 : 0,
        });
        if (isNetworkError(error)) return queue();
        if (error || !data?.[0]) {
            console.error('Drink stamps refused by the database (not queued):', error);
            return { status: 'refused', drinks };
        }
        return { status: data[0].awarded ? 'awarded' : 'already', drinks, stampCount: data[0].new_stamp_count };
    } catch (err) {
        // A refusal is returned, never thrown, so whatever lands here is not an answer
        console.error('Drink stamps not confirmed, queued:', err);
        return queue();
    }
}
