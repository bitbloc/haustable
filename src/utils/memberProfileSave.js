// Only the member themself or an admin may update a row in `profiles`. When someone else tries, the
// database does not report an error: it answers "0 rows updated". Checking `error` alone therefore
// reads a refused save as a success, so ask for the updated row back and treat "no row" as not saved.

/**
 * Update one member's profile. Resolves only when the database confirms the row was written;
 * otherwise throws the database error, or an Error with `notSavedMessage` when no row was updated.
 */
export async function saveMemberProfile(client, profileId, changes, notSavedMessage = 'ไม่มีสิทธิ์แก้ข้อมูลสมาชิกรายนี้') {
    const { data, error } = await client
        .from('profiles')
        .update(changes)
        .eq('id', profileId)
        .select('id');

    if (error) throw error;
    if (!data || data.length === 0) throw new Error(notSavedMessage);
}
