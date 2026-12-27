import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { findMemberByPhone, isPhoneComplete, linkMemberToBill, loadMember, registerMember, rememberMember } from '../utils/memberJoin';
import { saveMemberCard } from '../utils/memberCardFields';
import { isValidUuid } from '../utils/urlHelper';
import { billSummary, formatCoins, stampProgress } from './billPageState';

// The bill page a guest sees from "ask for the bill" until they leave. One layout for both steps, so
// when staff close the bill only the words and the total change under what the guest is doing.

const PRIMARY = 'bg-[var(--color-action)] hover:bg-[var(--color-action-hover)] text-[var(--color-cream)] border-[var(--color-action)]';
const PLUM = 'bg-[var(--color-plum)] hover:bg-[var(--color-plum-2)] text-[var(--color-cream)] border-[var(--color-plum)]';
const OUTLINE = 'bg-transparent hover:bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-ink)]';
const button = (tone) => `w-full min-h-14 px-4 rounded-sm border text-base leading-normal font-semibold flex items-center justify-center text-center transition-transform duration-150 active:scale-[0.99] motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-default ${tone}`;
const FIELD = 'w-full border border-[var(--color-ink)] rounded-sm bg-[var(--color-paper)] text-[var(--color-ink)] placeholder:text-[var(--color-neutral)] placeholder:opacity-100 focus:outline-2 focus:outline-offset-2 focus:outline-[var(--color-plum)]';
const SECTION = 'px-4 py-6 border-b border-[var(--color-rule)]';
const TITLE = 'text-xl leading-normal font-semibold text-[var(--color-ink)]';
const BODY = 'text-base leading-relaxed text-[var(--color-muted)] text-pretty';
const ERROR = 'mt-2 text-base leading-relaxed text-[var(--color-error)]';

function ReviewSection({ token, stage, reviewUrl, tt, lang }) {
    const [mode, setMode] = useState('ask'); // ask | write | sent
    const [message, setMessage] = useState('');
    const [sending, setSending] = useState(false);
    const [errorKey, setErrorKey] = useState(null);

    const reviewLink = (label, tone) => (
        <a
            href={reviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => logBillPage(token, 'review', stage)}
            className={button(tone)}
        >
            {label}
        </a>
    );

    const send = async (e) => {
        e.preventDefault();
        if (sending) return;
        if (!message.trim()) {
            setErrorKey('blTellEmpty');
            return;
        }
        setSending(true);
        setErrorKey(null);
        try {
            const { data, error } = await supabase.rpc('submit_customer_feedback', {
                p_tracking_token: token,
                p_message: message,
                p_lang: lang
            });
            if (error) throw error;
            if (data?.success) {
                setMode('sent');
                setMessage('');
            } else {
                setErrorKey(data?.reason === 'too_many' ? 'blTellTooMany' : 'blTellFailed');
            }
        } catch (err) {
            console.warn('[Bill] Message not sent:', err?.message);
            setErrorKey('blTellFailed');
        } finally {
            setSending(false);
        }
    };

    if (mode === 'write') {
        return (
            <form onSubmit={send} className={SECTION}>
                <h2 className={TITLE}><label htmlFor="bill-message">{tt('blTellShop')}</label></h2>
                <p className={BODY}>{tt('blTellBody')}</p>
                <textarea
                    id="bill-message"
                    autoFocus
                    rows={4}
                    maxLength={1000}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={tt('blTellPlaceholder')}
                    aria-describedby="bill-message-note"
                    className={`${FIELD} block mt-3 p-3 text-base leading-relaxed resize-none`}
                />
                <p id="bill-message-note" className={`${BODY} mt-2`}>{tt('blTellPrivacy')}</p>
                {errorKey && <p role="alert" className={ERROR}>{tt(errorKey)}</p>}
                <div className="grid gap-2 mt-4">
                    <button type="submit" disabled={sending} className={button(PRIMARY)}>
                        {tt(sending ? 'blTellSending' : 'blTellSend')}
                    </button>
                    {reviewLink(tt('blReviewInstead'), OUTLINE)}
                </div>
            </form>
        );
    }

    return (
        <section className={SECTION} aria-live="polite">
            <h2 className={TITLE}>{tt(mode === 'sent' ? 'blTellSentTitle' : 'blAskTitle')}</h2>
            <p className={BODY}>{tt(mode === 'sent' ? 'blTellSentBody' : 'blAskBody')}</p>
            <div className="grid gap-2 mt-4">
                {reviewLink(tt('blReviewGoogle'), PRIMARY)}
                {/* Shown to everyone, happy or not. Without the bill's token the message has nowhere to go. */}
                {mode === 'ask' && token && (
                    <button type="button" onClick={() => setMode('write')} className={button(OUTLINE)}>
                        {tt('blTellShop')}
                    </button>
                )}
            </div>
        </section>
    );
}

function JoinSection({ booking, stage, onJoined, tt }) {
    const [step, setStep] = useState('pitch'); // pitch | phone | name
    const [phone, setPhone] = useState('');
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [errorText, setErrorText] = useState('');

    const submit = async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!isPhoneComplete(phone)) return setErrorText(tt('toastPhoneRequired'));
        if (step === 'name' && !name.trim()) return setErrorText(tt('toastNameRequired'));
        setBusy(true);
        setErrorText('');
        try {
            const member = step === 'phone' ? await findMemberByPhone(phone) : await registerMember(name.trim(), phone);
            if (!member) {
                setStep('name');
                return;
            }
            rememberMember(member);
            // A closed bill cannot be credited any more, so only an open one takes the member
            const linked = stage === 'requested' && !booking.user_id && await linkMemberToBill(booking.id, member.id);
            onJoined(member, linked);
        } catch (err) {
            console.warn('[Bill] Join failed:', err?.message);
            setErrorText(tt(step === 'phone' ? 'toastMemberLookupFailed' : 'toastMemberRegisterFailed', { error: err.message }));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={SECTION}>
            <h2 className={TITLE}>{tt('blJoinTitle')}</h2>
            <p className={BODY}>{tt(stage === 'paid' ? 'blJoinBodyPaid' : 'blJoinBodyRequested')}</p>
            {step === 'pitch' ? (
                <button type="button" onClick={() => setStep('phone')} className={`${button(PLUM)} mt-4`}>
                    {tt('blJoinCta')}
                </button>
            ) : (
                <form onSubmit={submit} className="mt-4 grid gap-3">
                    <div>
                        <label htmlFor="bill-phone" className="block mb-1 text-base leading-normal font-semibold">{tt('blJoinPhone')}</label>
                        <input
                            id="bill-phone"
                            type="tel"
                            autoComplete="tel"
                            autoFocus
                            value={phone}
                            onChange={(e) => { setPhone(e.target.value); setStep('phone'); }}
                            placeholder="08X-XXX-XXXX"
                            className={`${FIELD} min-h-12 px-3 text-lg font-mono`}
                        />
                    </div>
                    {step === 'name' && (
                        <div>
                            <label htmlFor="bill-name" className="block mb-1 text-base leading-normal font-semibold">{tt('memberNameLabel')}</label>
                            <input
                                id="bill-name"
                                type="text"
                                autoComplete="name"
                                autoFocus
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder={tt('memberNamePlaceholder')}
                                className={`${FIELD} min-h-12 px-3 text-base`}
                            />
                        </div>
                    )}
                    {errorText && <p role="alert" className={ERROR}>{errorText}</p>}
                    <button type="submit" disabled={busy} className={button(PLUM)}>
                        {tt(step === 'name' ? (busy ? 'memberSaving' : 'memberRegister') : (busy ? 'memberSearching' : 'blJoinNext'))}
                    </button>
                </form>
            )}
        </section>
    );
}

function MemberSection({ member, booking, stage, justLinked, tt }) {
    const { have, left, free } = stampProgress(member);
    const isTheirBill = booking.user_id === member.id;
    const earned = Number(booking.xhaus_earned || 0);

    return (
        <section className={SECTION}>
            <div className="flex items-baseline justify-between gap-4">
                <h2 className={TITLE}>{tt('blStampsTitle')}</h2>
                <span className="font-mono font-medium text-2xl leading-normal">{have}/10</span>
            </div>
            <div aria-hidden="true" className="grid grid-cols-10 my-3 border border-[var(--color-plum)] divide-x divide-[var(--color-rule)]">
                {Array.from({ length: 10 }, (_, i) => (
                    <span
                        key={i}
                        className={`h-8 flex items-center justify-center font-mono text-base ${i < have ? 'bg-[var(--color-plum)] text-[var(--color-cream)]' : 'text-[var(--color-neutral)]'}`}
                    >
                        {i + 1}
                    </span>
                ))}
            </div>
            <p className={BODY}>{tt('blStampsLeft', { n: left })}</p>
            {free > 0 && <p className="text-base leading-relaxed font-semibold text-[var(--color-plum)]">{tt('blFreeDrinks', { n: free })}</p>}
            {/* A till that already has this table open does not see a member added now, so staff need the number */}
            {stage === 'requested' && isTheirBill && !justLinked && <p className={BODY}>{tt('blStampsAfterPay')}</p>}
            {stage === 'requested' && (justLinked || !booking.user_id) && member.phone_number && (
                <p className={BODY}>{tt('blStampsTellStaff', { phone: member.phone_number })}</p>
            )}
            {stage === 'paid' && isTheirBill && earned > 0 && (
                <dl className="mt-4 pt-3 border-t border-[var(--color-rule)] text-base leading-relaxed">
                    <div className="flex items-baseline justify-between gap-4">
                        <dt>{tt('blCoinsEarned')}</dt>
                        <dd className="font-mono font-medium">+{formatCoins(earned)}</dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4">
                        <dt>{tt('blCoinsTotal')}</dt>
                        <dd className="font-mono font-medium">{formatCoins(member.xhaus_balance)}</dd>
                    </div>
                </dl>
            )}
        </section>
    );
}

/** One row per bill and step in the database; never lets a counting problem reach the guest. */
function logBillPage(token, event, stage) {
    if (!token) return;
    supabase.rpc('log_bill_page_event', { p_tracking_token: token, p_event: event, p_stage: stage })
        .then(({ error }) => { if (error) console.debug('[Bill] Not counted:', error.message); }, () => {});
}

/** The member kept on this phone. Their card is read again after payment, when stamps are added. */
function usePhoneMember(booking, stage) {
    const [member, setMember] = useState(null);
    const [ready, setReady] = useState(false);
    const memberId = member?.id;

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const { data: { session } } = await supabase.auth.getSession();
                const saved = JSON.parse(localStorage.getItem('customer_member_profile') || 'null');
                const id = session?.user?.id || saved?.id;
                const fresh = isValidUuid(id) ? await loadMember(id) : null;
                if (alive && fresh) setMember(fresh);
            } catch (err) {
                console.warn('[Bill] Member card not loaded:', err?.message);
            } finally {
                if (alive) setReady(true);
            }
        })();
        return () => { alive = false; };
    }, []);

    const reload = useCallback(() => {
        if (!isValidUuid(memberId)) return;
        loadMember(memberId)
            .then(fresh => { if (fresh) { setMember(fresh); saveMemberCard(fresh); } })
            .catch(() => {});
    }, [memberId]);

    useEffect(() => {
        if (!isValidUuid(memberId)) return undefined;
        const channel = supabase
            .channel(`bill_page_member_${memberId}`)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${memberId}` }, reload)
            .subscribe();
        return () => { supabase.removeChannel(channel); };
    }, [memberId, reload]);

    // Coins and stamps land a moment after the bill closes; ask once more in case the live update is missed
    useEffect(() => {
        if (stage !== 'paid') return undefined;
        const timer = setTimeout(reload, 4000);
        return () => clearTimeout(timer);
    }, [stage, booking.xhaus_earned, reload]);

    return { member, setMember, ready };
}

export default function CustomerBillScreen({
    stage, booking, items, tableName, closedAt, reviewUrl, requesting, onCallAgain, onOrderMore, tt, loc, lang
}) {
    const [showItems, setShowItems] = useState(false);
    const [justLinked, setJustLinked] = useState(false);
    const { member, setMember, ready } = usePhoneMember(booking, stage);
    const { lines, count, total } = billSummary(booking, items);
    const isPaid = stage === 'paid';
    const token = booking.tracking_token;
    const seenBillRef = useRef(null);

    useEffect(() => {
        if (seenBillRef.current === booking.id) return;
        seenBillRef.current = booking.id;
        logBillPage(token, 'view', stage);
    }, [booking.id, token, stage]);

    const paidTime = isPaid && closedAt
        ? new Date(closedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' })
        : null;

    return (
        <div className="min-h-screen w-full bg-[var(--color-paper)] text-[var(--color-ink)] font-[var(--font-body)]">
            <header className="border-b border-[var(--color-rule)]">
                <div className="max-w-2xl mx-auto h-16 flex items-stretch divide-x divide-[var(--color-rule)]">
                    <div className="shrink-0 pl-4 pr-3 flex items-center">
                        <img src="/logo-inbaan-wordmark-plum-96.png" alt="ในบ้าน In the haus" width="175" height="96" className="h-10 w-auto" decoding="async" />
                    </div>
                    <div className="flex-1 min-w-0 pl-3 pr-4 flex items-center justify-between gap-3">
                        <span className="font-display text-xl leading-normal truncate">{tt('tableName', { table: tableName })}</span>
                        <span className="shrink-0 text-base leading-normal font-semibold text-[var(--color-plum)]">{tt(isPaid ? 'blStatusPaid' : 'blStatusRequested')}</span>
                    </div>
                </div>
            </header>

            <main>
                <div className="bg-[var(--color-plum)] text-[var(--color-cream)]">
                    <div className="max-w-2xl mx-auto">
                        <div className="px-4 pt-6 pb-2" aria-live="polite">
                            <h1 className="font-display text-[2rem] leading-normal text-balance">{tt(isPaid ? 'blTitlePaid' : 'blTitleRequested')}</h1>
                            <div className="mt-4 flex items-baseline justify-between gap-4">
                                <span className="text-base leading-normal">{tt(isPaid ? 'blTotalPaid' : 'blTotalDue')}</span>
                                <span className="font-mono font-medium text-[2.5rem] leading-tight">฿{total.toLocaleString('en-US')}</span>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setShowItems(open => !open)}
                            aria-expanded={showItems}
                            className="w-full min-h-12 px-4 border-t border-[var(--brand-plum-3)] flex items-center justify-between gap-4 text-base leading-normal cursor-pointer"
                        >
                            <span className="text-[var(--on-plum-2)]">{paidTime ? tt('blItemCountTime', { n: count, time: paidTime }) : tt('blItemCount', { n: count })}</span>
                            <span className="font-semibold underline underline-offset-4">{tt(showItems ? 'blHideItems' : 'blShowItems')}</span>
                        </button>
                        {showItems && (
                            <ul className="px-4 py-3 border-t border-[var(--brand-plum-3)] grid gap-2 text-base leading-relaxed">
                                {lines.map(item => (
                                    <li key={item.id} className="flex items-baseline justify-between gap-4">
                                        <span className="min-w-0"><span className="font-mono">{item.quantity}</span> {item.custom_name || (item.menu_items && loc(item.menu_items)) || tt('stItemFallback')}</span>
                                        <span className="shrink-0 font-mono">฿{(Number(item.price_at_time || 0) * (Number(item.quantity) || 1)).toLocaleString('en-US')}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {!isPaid && (
                            <button
                                type="button"
                                onClick={onCallAgain}
                                disabled={requesting}
                                className="w-full min-h-12 px-4 border-t border-[var(--brand-plum-3)] text-left text-base leading-normal font-semibold underline underline-offset-4 cursor-pointer disabled:opacity-60"
                            >
                                {tt(requesting ? 'signalSending' : 'blCallAgain')}
                            </button>
                        )}
                    </div>
                </div>

                <div className="max-w-2xl mx-auto">
                    <ReviewSection token={token} stage={stage} reviewUrl={reviewUrl} tt={tt} lang={lang} />
                    {ready && (member
                        ? <MemberSection member={member} booking={booking} stage={stage} justLinked={justLinked} tt={tt} />
                        : <JoinSection booking={booking} stage={stage} onJoined={(joined, linked) => { setMember(joined); setJustLinked(linked); }} tt={tt} />)}
                    <button type="button" onClick={onOrderMore} className="w-full min-h-14 px-4 py-4 mb-8 text-base leading-normal underline underline-offset-4 cursor-pointer">
                        {tt('blOrderMore')}
                    </button>
                </div>
            </main>
        </div>
    );
}
