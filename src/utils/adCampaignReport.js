// A campaign is scoped by both source and medium. An event is never a receipt.
export function campaignFor(row) {
    const legacy = row.staff_remark?.match(/\[AD: ([^\]]+)\]/i)?.[1]?.split(' · ')
    const source = row.utm_source || legacy?.[0] || row.source?.match(/^(?:online|ad):(.+)$/i)?.[1]
    const campaign = row.utm_campaign || legacy?.[1] || ''
    return {
        source: source || (row.attributed_at || campaign || row.metadata?.has_google_click || row.metadata?.gclid || row.metadata?.gbraid || row.metadata?.wbraid ? 'unassigned' : 'direct_organic'),
        medium: row.utm_medium || legacy?.[2] || '',
        campaign
    }
}

export function campaignRow(groups, item) {
    const label = campaignFor(item)
    const key = JSON.stringify([label.source, label.medium, label.campaign])
    return groups[key] ??= {
        ...label, visits: 0, directions: 0, contacts: 0, orders: 0, explores: 0,
        conversions: 0, settled: 0, revenue: 0
    }
}

// Input dates cover creation time, not payment time. Do not join by session alone:
// a returning customer can have multiple orders or a different campaign.
export function addSettledBookings(groups, bookings) {
    const seen = new Set()
    let revenue = 0
    for (const bill of bookings) {
        if (!bill.id || seen.has(bill.id) || !['completed', 'paid', 'success'].includes(bill.status)) continue
        const amount = Number(bill.total_amount || 0)
        if (!Number.isFinite(amount)) continue
        seen.add(bill.id)
        const group = campaignRow(groups, bill)
        group.settled++
        group.revenue += amount
        revenue += amount
    }
    return { count: seen.size, revenue }
}

export function campaignUrl({ source, medium, campaign }) {
    const url = new URL('/link', window.location.origin)
    url.searchParams.set('utm_source', source)
    if (medium) url.searchParams.set('utm_medium', medium)
    if (campaign) url.searchParams.set('utm_campaign', campaign)
    return url.href
}
