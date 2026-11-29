import React, { useState, useEffect, Suspense, lazy } from 'react';
import { FileText, X, Loader2, Receipt, Printer, Edit3 } from 'lucide-react';
import { getShortBookingId, extractCashDetails } from '../utils/printerHelper';
import { supabase } from '../lib/supabaseClient';
import { parseTableTransferInfo } from '../utils/tableTransferHelper';
import { getBookingPaymentBreakdown } from '../utils/shiftHelper';
import { getBookingSplitRounds } from '../utils/splitPaymentHelper';
import { isLinemanBooking, LINEMAN_NOTE_TH } from '../utils/linemanHelper';
// Loaded only when staff open "issue / print tax invoice". They pull in the PDF library (~680 KB),
// which otherwise had to be parsed every time REPORTS, CRM or a bill opened on the Sunmi.
const TaxInvoiceModal = lazy(() => import('../components/admin/tax/TaxInvoiceModal'));
const TaxInvoicePrintView = lazy(() => import('../components/admin/tax/TaxInvoicePrintView'));

const getBookingPaymentMethod = (b) => {
    if (!b) return 'CASH';
    const breakdown = getBookingPaymentBreakdown(b);
    if (breakdown.isSplit) return breakdown.methodLabel.toUpperCase();
    if (breakdown.credit > 0) return 'CREDIT CARD';
    if (breakdown.qr > 0) return 'QR TRANSFER';
    return 'CASH';
};

class ModalErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, error: null };
    }
    static getDerivedStateFromError(error) {
        return { hasError: true, error };
    }
    componentDidCatch(error, errorInfo) {
        console.error("POSBillDetailsModal error caught:", error, errorInfo);
    }
    render() {
        if (this.state.hasError) {
            return (
                <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/60 p-4 font-sans">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 flex flex-col gap-4 border border-[#D1D1CD]">
                        <div className="flex justify-between items-center border-b pb-3">
                            <h3 className="font-bold text-red-600 text-sm">Bill Details Display Notice</h3>
                            <button onClick={this.props.onClose} className="p-1 hover:bg-gray-100 rounded cursor-pointer">
                                <X size={18} />
                            </button>
                        </div>
                        <p className="text-xs text-gray-600">
                            ไม่สามารถแสดงรายละเอียดบิลนี้ได้เนื่องจากรูปแบบข้อมูล (Error: {String(this.state.error?.message || 'Data format mismatch')})
                        </p>
                        <button onClick={this.props.onClose} className="w-full bg-[#1A1A1A] text-white py-2 rounded text-xs font-mono font-bold cursor-pointer">
                            CLOSE
                        </button>
                    </div>
                </div>
            );
        }
        return this.props.children;
    }
}

function POSBillDetailsContent({ booking: initialBooking, onClose }) {
    const [fetchedBooking, setFetchedBooking] = useState(null);
    const [showTaxModal, setShowTaxModal] = useState(false);
    const [printInvoiceData, setPrintInvoiceData] = useState(null);
    const [existingInvoice, setExistingInvoice] = useState(null);
    const [companySettings, setCompanySettings] = useState(() => {
        try {
            const local = localStorage.getItem('onhaus_tax_settings');
            return local ? JSON.parse(local) : {};
        } catch {
            return {};
        }
    });

    const booking = fetchedBooking || initialBooking;

    const fetchExistingInvoice = React.useCallback(async (bId) => {
        if (!bId) return;
        try {
            const { data, error } = await supabase
                .from('tax_invoices')
                .select('*')
                .eq('booking_id', bId)
                .neq('status', 'cancelled')
                .order('created_at', { ascending: false })
                .limit(1);

            if (!error && data && data.length > 0) {
                setExistingInvoice(data[0]);
            } else {
                setExistingInvoice(null);
            }
        } catch {
            setExistingInvoice(null);
        }
    }, []);

    useEffect(() => {
        if (booking?.id) {
            fetchExistingInvoice(booking.id);
        }
    }, [booking?.id, fetchExistingInvoice]);

    useEffect(() => {
        supabase
            .from('app_settings')
            .select('key, value')
            .or('key.like.tax_%,key.eq.receipt_shop_logo_url,key.eq.shop_logo_url')
            .not('key', 'eq', 'tax_signature_image')
            .then(({ data }) => {
                if (data && data.length > 0) {
                    const map = data.reduce((acc, item) => ({ ...acc, [item.key]: item.value }), {});
                    setCompanySettings(map);
                }
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        if (initialBooking?.id && (!initialBooking.order_items || initialBooking.order_items.length === 0 || !initialBooking.profiles)) {
            supabase
                .from('bookings')
                .select(`
                    *,
                    profiles ( id, display_name, nickname, phone_number, current_tier ),
                    tables_layout (table_name),
                    order_items (
                        id,
                        quantity,
                        price_at_time,
                        selected_options,
                        menu_item_id,
                        menu_items (
                            name,
                            category_id
                        )
                    ),
                    promotion_codes (code)
                `)
                .eq('id', initialBooking.id)
                .maybeSingle()
                .then(({ data, error }) => {
                    if (!error && data) {
                        setFetchedBooking(data);
                    }
                })
                .catch(() => {});
        }
    }, [initialBooking]);

    if (!booking) return null;

    const shortId = getShortBookingId(booking);
    const orderPlacedAtRaw = booking.created_at || booking.order_time || (booking.booking_type !== 'dine_in' && booking.booking_type !== 'pickup' ? booking.booking_time : null) || new Date().toISOString();
    const orderPlacedStr = new Date(orderPlacedAtRaw).toLocaleString('th-TH', { 
        year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' 
    });
    const bookingTimeStr = booking.booking_time ? new Date(booking.booking_time).toLocaleString('th-TH', { 
        year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' 
    }) : '-';
    
    const isPickup = booking.booking_type === 'pickup';
    const isDineInBooking = booking.booking_type === 'dine_in';
    const profileObj = Array.isArray(booking.profiles) ? booking.profiles[0] : booking.profiles;
    const tableObj = Array.isArray(booking.tables_layout) ? booking.tables_layout[0] : booking.tables_layout;
    const tableName = tableObj?.table_name || booking.table_name || (isPickup ? 'PICK' : '-');

    const transfer = parseTableTransferInfo(booking);

    return (
        <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/60 p-4 font-sans">
            <div className="bg-[#ECECE9] rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden border border-[#D1D1CD]">
                {/* Header */}
                <div className="bg-[#1A1A1A] text-white p-4 flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-3">
                        <FileText size={20} className="text-[var(--color-accent)]" />
                        <div>
                            <h2 className="font-mono font-bold text-sm tracking-wider uppercase">
                                Bill #{shortId}
                            </h2>
                            <p className="text-[10px] text-[#A3A39E] font-mono">
                                เวลาทำรายการ: {orderPlacedStr} น.
                            </p>
                        </div>
                    </div>
                    <button onClick={onClose} className="p-2 hover:bg-white/10 rounded-full transition-colors cursor-pointer">
                        <X size={20} />
                    </button>
                </div>
                
                {/* Content */}
                <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-5">

                    {/* Table Transfer High-Contrast Banner Strip */}
                    {transfer.isMergedSource && (
                        <div className="bg-[var(--color-paper)] border-2 border-[var(--brand-plum)] text-[var(--brand-plum)] rounded-xl p-3.5 text-xs font-mono font-bold flex flex-col gap-1.5 shadow-xs">
                            <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 bg-[var(--brand-plum)] text-white text-[9px] rounded-xs font-black uppercase tracking-wider">
                                    MERGED TABLE
                                </span>
                                <span>โอนรายการทั้งหมดไปที่ <strong>{transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}</strong> แล้ว</span>
                            </div>
                            {transfer.originalTotal > 0 && (
                                <div className="text-[11px] text-[var(--brand-plum)] pl-1">
                                    ยอดเงินเดิมก่อนรวมบิล: ฿{transfer.originalTotal.toLocaleString()}
                                </div>
                            )}
                        </div>
                    )}

                    {transfer.isMergedTarget && (
                        <div className="bg-[oklch(95%_0.02_140)] border border-[oklch(80%_0.05_140)] text-[oklch(30%_0.08_140)] rounded-xl p-3 text-xs font-mono font-bold flex items-center gap-2 shadow-xs">
                            <span className="px-2 py-0.5 bg-[oklch(45%_0.08_140)] text-white text-[9px] rounded-xs font-black uppercase tracking-wider">
                                COMBINED BILL
                            </span>
                            <span>บิลนี้รวมรายการอาหารมาจาก <strong>{transfer.mergedFromTableDisplay || `โต๊ะ ${transfer.mergedFromTables.join(', ')}`}</strong></span>
                        </div>
                    )}
                    
                    {/* Timestamp Details & Order Type */}
                    <div className="bg-white border border-[#D1D1CD] rounded-xl p-3.5 flex flex-col gap-2.5 shadow-sm font-mono text-xs">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-bold text-[#767673] uppercase tracking-wider">ประเภทบริการ / SERVICE</span>
                            <span className="text-xs font-bold text-[var(--color-accent)] bg-amber-50 px-2 py-0.5 rounded border border-amber-200 flex items-center gap-1.5 flex-wrap">
                                <span>{isPickup ? 'รับกลับบ้าน (PICKUP)' : `โต๊ะ ${tableName}`}</span>
                                {transfer.isMergedSource && (
                                    <span className="px-1.5 py-0.2 bg-[var(--color-paper-2)] text-[var(--brand-plum)] border border-[var(--brand-plum)] text-[10px] rounded-xs font-mono font-bold">
                                        โต๊ะรวม ➔ {transfer.targetTableDisplay || `โต๊ะ ${transfer.mergedToTable}`}
                                    </span>
                                )}
                                {transfer.isMergedTarget && (
                                    <span className="px-1.5 py-0.2 bg-[oklch(92%_0.02_140)] text-[oklch(30%_0.08_140)] border border-[oklch(82%_0.04_140)] text-[10px] rounded-xs font-mono font-bold">
                                        โต๊ะรวม (+{transfer.mergedFromTableDisplay || transfer.mergedFromTables.join(', ')})
                                    </span>
                                )}
                                {transfer.isMoved && (
                                    <span className="px-1.5 py-0.2 bg-[oklch(92%_0.02_220)] text-[oklch(30%_0.10_220)] border border-[oklch(82%_0.02_220)] text-[10px] rounded-xs font-mono font-bold">
                                        ย้ายจาก โต๊ะ {transfer.movedFromTable}
                                    </span>
                                )}
                            </span>
                        </div>

                        <div className="bg-[#F5F5F2] border border-[#ECECE9] rounded-lg p-2.5 flex flex-col gap-1.5">
                            <div className="flex justify-between items-center text-[11px] text-[#767673]">
                                <span>เวลาทำรายการ (Order Time):</span>
                                <span className="font-bold text-[#1A1A1A]">{orderPlacedStr} น.</span>
                            </div>
                            {isPickup ? (
                                <div className="flex justify-between items-center text-[11px] text-amber-950 font-bold border-t border-[#D1D1CD] pt-1.5">
                                    <span>วันเวลามารับ (Pickup Time):</span>
                                    <span className="bg-amber-100/90 text-amber-900 px-2 py-0.5 rounded border border-amber-300">
                                        {bookingTimeStr} น.
                                    </span>
                                </div>
                            ) : (
                                <div className="flex justify-between items-center text-[11px] text-[#1A1A1A] font-bold border-t border-[#D1D1CD] pt-1.5">
                                    <span>วันเวลาที่จองโต๊ะ (Reserved For):</span>
                                    <span className="bg-[var(--color-paper-2)] px-2 py-0.5 rounded border border-[var(--color-rule)]">
                                        {bookingTimeStr} น.
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Member / Guest Info */}
                    <div className="bg-white border border-[#D1D1CD] rounded-xl p-3.5 flex flex-col gap-2 shadow-sm">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono font-bold text-[#767673] uppercase tracking-wider">Customer / ข้อมูลลูกค้า</span>
                        </div>

                        {profileObj ? (
                            <div className="flex flex-col gap-1.5 pt-1 border-t border-[#ECECE9]">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-1.5">
                                        <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold uppercase bg-emerald-600 text-white">
                                            สมาชิก MEMBER
                                        </span>
                                        <span className="font-bold text-[#1A1A1A] text-sm">
                                            {profileObj.display_name || profileObj.nickname || 'สมาชิก'}
                                        </span>
                                    </div>
                                    {profileObj.phone_number && (
                                        <span className="font-mono text-xs text-[#767673]">
                                            {profileObj.phone_number}
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 mt-0.5">
                                    {profileObj.current_tier && (
                                        <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold bg-[#1A1A1A] text-white">
                                            {profileObj.current_tier}
                                        </span>
                                    )}
                                    {Number(booking.xhaus_earned || 0) > 0 && (
                                        <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold border bg-emerald-50 text-emerald-700 border-emerald-200">
                                            สะสม +{Number(booking.xhaus_earned).toFixed(2)} xhaus
                                        </span>
                                    )}
                                    {Number(booking.xhaus_redeemed || 0) > 0 && (
                                        <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold border bg-amber-50 text-amber-700 border-amber-200">
                                            ตัดแต้ม -{Number(booking.xhaus_redeemed).toFixed(2)} xhaus {Number(booking.xhaus_discount || 0) > 0 && `(-฿${Number(booking.xhaus_discount).toLocaleString()})`}
                                        </span>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-center justify-between pt-1 border-t border-[#ECECE9]">
                                <div className="flex items-center gap-1.5">
                                    <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold uppercase bg-gray-200 text-gray-700 border border-gray-300">
                                        ทั่วไป NON-MEMBER
                                    </span>
                                    <span className="font-bold text-[#1A1A1A] text-xs">
                                        {booking.pickup_contact_name || booking.customer_name || 'ลูกค้าทั่วไป (Walk-in)'}
                                    </span>
                                </div>
                                <span className="text-[10px] font-mono text-[#767673] italic">ไม่ได้ผูกสมาชิก</span>
                            </div>
                        )}
                    </div>

                    {/* Order Items */}
                    <div className="bg-white border border-[#D1D1CD] rounded-xl p-3.5 flex flex-col gap-3 shadow-sm">
                        <div className="flex justify-between items-center text-[10px] font-mono font-bold text-[#767673] uppercase tracking-wider border-b border-[#ECECE9] pb-2">
                            <span>Order Items / รายการที่สั่ง</span>
                            <span>{Array.isArray(booking.order_items) ? booking.order_items.length : 0} รายการ</span>
                        </div>
                        <div className="flex flex-col gap-2.5 divide-y divide-[#ECECE9]">
                            {Array.isArray(booking.order_items) && booking.order_items.map((item, idx) => {
                                if (!item) return null;
                                const menuItemObj = Array.isArray(item.menu_items) ? item.menu_items[0] : item.menu_items;
                                const itemName = item.item_name || item.name || menuItemObj?.name || 'รายการสินค้า';
                                const itemPrice = Number(item.price_at_time || item.price || menuItemObj?.price || 0);
                                const rawOpts = item.selected_options;
                                let opts = [];
                                if (Array.isArray(rawOpts)) {
                                    opts = rawOpts;
                                } else if (typeof rawOpts === 'string') {
                                    try {
                                        const parsed = JSON.parse(rawOpts);
                                        opts = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? Object.values(parsed) : [rawOpts]);
                                    } catch {
                                        opts = rawOpts ? [rawOpts] : [];
                                    }
                                } else if (rawOpts && typeof rawOpts === 'object') {
                                    opts = Object.values(rawOpts);
                                }

                                return (
                                    <div key={idx} className="flex justify-between items-start text-xs pt-1.5 first:pt-0">
                                        <div className="flex flex-col gap-0.5">
                                            <div className="flex items-center gap-2">
                                                <span className="font-mono font-bold text-[#1A1A1A] bg-neutral-100 px-1.5 py-0.5 rounded text-[10px]">
                                                    {item.quantity || 1}x
                                                </span>
                                                <span className="font-bold text-[#1A1A1A]">{itemName}</span>
                                            </div>
                                            {opts.length > 0 && (
                                                <div className="pl-6 text-[10px] font-mono text-zinc-500">
                                                    {opts.map((opt, oIdx) => {
                                                        let optText = '';
                                                        if (typeof opt === 'string' || typeof opt === 'number') {
                                                            optText = String(opt);
                                                        } else if (opt && typeof opt === 'object') {
                                                            optText = opt.name || opt.label || opt.choice_name || opt.value || '';
                                                        }
                                                        if (!optText || optText === '{}' || optText === '[]') return null;
                                                        return <span key={oIdx} className="block">• {optText}</span>;
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                        <span className="font-mono font-bold text-[#1A1A1A]">
                                            ฿{(itemPrice * (item.quantity || 1)).toLocaleString()}
                                        </span>
                                    </div>
                                );
                            })}
                            {(!Array.isArray(booking.order_items) || booking.order_items.length === 0) && (
                                <div className="text-xs text-[#767673] italic">ไม่มีรายการสั่งซื้อย่อย</div>
                            )}
                        </div>
                    </div>

                    {/* Payment Summary */}
                    {(() => {
                        const breakdown = getBookingPaymentBreakdown(booking);
                        const splitRounds = getBookingSplitRounds(booking);
                        const effectiveNetTotal = Math.max(
                            Number(booking.total_amount) || 0,
                            (breakdown.cash || 0) + (breakdown.qr || 0) + (breakdown.credit || 0)
                        );
                        const bStatus = (booking.status || '').toLowerCase();
                        const isPaid = bStatus === 'completed' || bStatus === 'paid' || bStatus === 'success';
                        const methodDisplay = getBookingPaymentMethod(booking);

                        return (
                            <div className="bg-[#F5F5F2] border border-[#D1D1CD] rounded-xl p-4 flex flex-col gap-2 shadow-sm">
                                <div className="flex justify-between items-center text-xs text-[#767673]">
                                    <span>Subtotal</span>
                                    <span className="font-mono">฿{(effectiveNetTotal + (Number(booking.discount_amount) || 0) + (Number(booking.xhaus_discount) || 0)).toLocaleString()}</span>
                                </div>
                                
                                {Number(booking.xhaus_discount || 0) > 0 && (
                                    <div className="flex justify-between items-center text-xs text-amber-600">
                                        <span>xHaus Discount</span>
                                        <span className="font-mono">-฿{Number(booking.xhaus_discount).toLocaleString()}</span>
                                    </div>
                                )}
                                
                                {Number(booking.discount_amount || 0) > 0 && (
                                    <div className="flex justify-between items-center text-xs text-emerald-600">
                                        <span>Other Discounts</span>
                                        <span className="font-mono">-฿{Number(booking.discount_amount).toLocaleString()}</span>
                                    </div>
                                )}

                                <div className="border-t border-[#D1D1CD] my-1"></div>
                                
                                <div className="flex justify-between items-center">
                                    <span className="font-bold text-[#1A1A1A] text-sm">Net Total</span>
                                    <span className="font-mono font-black text-[#ff0000] text-lg">
                                        ฿{effectiveNetTotal.toLocaleString()}
                                    </span>
                                </div>

                                {!isPaid ? (
                                    <div className="flex justify-between items-center mt-2">
                                        <span className="text-[10px] font-mono font-bold text-[#767673] uppercase">สถานะชำระเงิน</span>
                                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border bg-amber-50 text-amber-800 border-amber-200">
                                            {bStatus === 'seated' ? 'กำลังทาน (ยังไม่ชำระ)' : 'ยังไม่ชำระเงิน'}
                                        </span>
                                    </div>
                                ) : (
                                    <>
                                        <div className="flex justify-between items-center mt-2">
                                            <span className="text-[10px] font-mono font-bold text-[#767673] uppercase">Pay Method</span>
                                            <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${breakdown.isSplit ? 'bg-purple-50 text-purple-900 border-purple-200' : 'bg-white text-[#1A1A1A] border-[#D1D1CD]'}`}>
                                                {methodDisplay}
                                            </span>
                                        </div>

                                        {/* Split Payment Breakdown Box */}
                                        {(breakdown.isSplit || splitRounds.length > 0) && (
                                            <div className="bg-white border border-[#D1D1CD] rounded-lg p-2.5 mt-2 space-y-1.5 font-mono text-xs">
                                                <div className="text-[9px] font-bold uppercase tracking-wider text-[#767673] border-b border-[#ECECE9] pb-1">
                                                    สรุปยอดแยกตามช่องทางชำระ (Split Breakdown)
                                                </div>
                                                {breakdown.cash > 0 && (
                                                    <div className="flex justify-between text-[#1A1A1A]">
                                                        <span className="text-[#767673]">เงินสด (Cash):</span>
                                                        <span className="font-bold text-emerald-700">฿{breakdown.cash.toLocaleString()}</span>
                                                    </div>
                                                )}
                                                {breakdown.qr > 0 && (
                                                    <div className="flex justify-between text-[#1A1A1A]">
                                                        <span className="text-[#767673]">สแกนจ่าย (QR Transfer):</span>
                                                        <span className="font-bold text-blue-700">฿{breakdown.qr.toLocaleString()}</span>
                                                    </div>
                                                )}
                                                {breakdown.credit > 0 && (
                                                    <div className="flex justify-between text-[#1A1A1A]">
                                                        <span className="text-[#767673]">บัตรเครดิต (Credit Card):</span>
                                                        <span className="font-bold text-amber-700">฿{breakdown.credit.toLocaleString()}</span>
                                                    </div>
                                                )}
                                                {splitRounds.length > 0 && (
                                                    <div className="border-t border-dashed border-[#ECECE9] pt-1.5 mt-1 space-y-1">
                                                        <div className="text-[9px] font-bold uppercase tracking-wider text-[#767673]">
                                                            ประวัติการแบ่งจ่าย ({splitRounds.length} รอบ)
                                                        </div>
                                                        {splitRounds.map((r, idx) => {
                                                            const mLabel = (r.method || '').toLowerCase() === 'cash' ? 'เงินสด' : (r.method || '').toLowerCase() === 'credit' ? 'บัตรเครดิต' : 'QR';
                                                            const tStr = r.paidAt ? new Date(r.paidAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
                                                            return (
                                                                <div key={idx} className="flex justify-between items-center text-[11px] text-[#555552]">
                                                                    <span>รอบที่ {r.round || idx + 1} · {mLabel}{tStr ? ` (${tStr} น.)` : ''}</span>
                                                                    <span className="font-bold text-[#1A1A1A]">฿{Number(r.amount || 0).toLocaleString()}</span>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {methodDisplay === 'CASH' && (() => {
                                            const cashDetails = extractCashDetails(booking, effectiveNetTotal);
                                            if (cashDetails && cashDetails.received !== null && cashDetails.received > 0) {
                                                return (
                                                    <div className="bg-white border border-[#D1D1CD] rounded-lg p-2.5 mt-2 space-y-1 font-mono text-xs">
                                                        <div className="flex justify-between text-[#767673]">
                                                            <span>รับเงินสดมา (Cash Received):</span>
                                                            <span className="font-bold text-[#1A1A1A]">฿{Math.ceil(cashDetails.received).toLocaleString()}</span>
                                                        </div>
                                                        <div className="flex justify-between font-black text-emerald-700 border-t border-dashed border-[#ECECE9] pt-1">
                                                            <span>เงินทอน (Change Due):</span>
                                                            <span>฿{Math.ceil(cashDetails.change || 0).toLocaleString()}</span>
                                                        </div>
                                                    </div>
                                                );
                                            }
                                            return null;
                                        })()}
                                    </>
                                )}
                            </div>
                        );
                    })()}
                    
                    {transfer.cleanRemark ? (
                        <div className="text-[10px] text-[#767673] italic bg-white border border-[#ECECE9] p-2 rounded-lg">
                            * Remark: {transfer.cleanRemark}
                        </div>
                    ) : null}
                </div>
                
                {/* Footer */}
                <div className="p-4 bg-white border-t border-[#D1D1CD] shrink-0 flex items-center gap-2">
                    {isLinemanBooking(booking) ? (
                        /* LINE MAN: stock-only bill, never a receipt or tax invoice */
                        <p className="flex-1 text-base leading-[1.6] text-[var(--color-plum)]">LINE MAN · {LINEMAN_NOTE_TH}</p>
                    ) : existingInvoice ? (
                        <div className="flex-1 flex items-center gap-2">
                            <button 
                                type="button"
                                onClick={() => setPrintInvoiceData(existingInvoice)}
                                className="flex-1 cursor-pointer bg-emerald-700 hover:bg-emerald-600 text-white py-2.5 rounded-lg font-mono font-bold text-xs transition-colors flex items-center justify-center gap-1.5 shadow-md"
                                title="เปิดดู/พิมพ์ใบเสร็จหรือใบกำกับภาษีที่ออกแล้ว"
                            >
                                <Receipt size={14} />
                                <span>ดูใบเสร็จ ({existingInvoice.invoice_number})</span>
                            </button>
                            <button 
                                type="button"
                                onClick={() => setShowTaxModal(true)}
                                className="px-3 cursor-pointer bg-amber-600 hover:bg-amber-500 text-white py-2.5 rounded-lg font-mono font-bold text-xs transition-colors flex items-center justify-center gap-1 shadow-md"
                                title="แก้ไขใบเสร็จนี้ (รวมรายการ / แก้ไขชื่อ / ยอดเงิน)"
                            >
                                <Edit3 size={13} />
                                <span>แก้ไข</span>
                            </button>
                        </div>
                    ) : (
                        <button 
                            type="button"
                            onClick={() => setShowTaxModal(true)}
                            className="flex-1 cursor-pointer bg-[var(--brand-plum)] hover:bg-[var(--brand-plum)] text-white py-2.5 rounded-lg font-mono font-bold text-xs transition-colors flex items-center justify-center gap-1.5 shadow-md"
                        >
                            <Receipt size={15} />
                            <span>ออกใบเสร็จ / ใบกำกับภาษี</span>
                        </button>
                    )}
                    
                    <button 
                        type="button"
                        onClick={onClose}
                        className="w-24 cursor-pointer bg-[#1A1A1A] hover:bg-black text-white py-2.5 rounded-lg font-mono font-bold text-xs transition-colors"
                    >
                        CLOSE
                    </button>
                </div>
            </div>

            <Suspense fallback={null}>
            {/* Modal: Issue / Edit Tax Invoice from this bill */}
            {showTaxModal && (
                <TaxInvoiceModal
                    booking={booking}
                    existingInvoice={existingInvoice}
                    companySettings={companySettings}
                    onClose={() => setShowTaxModal(false)}
                    onSaveSuccess={(savedInvoice, printImmediately) => {
                        setShowTaxModal(false);
                        setExistingInvoice(savedInvoice);
                        if (printImmediately) {
                            setPrintInvoiceData(savedInvoice);
                        }
                    }}
                />
            )}

            {/* Modal: Print A4 View */}
            {printInvoiceData && (
                <TaxInvoicePrintView
                    invoice={printInvoiceData}
                    companySettings={companySettings}
                    onClose={() => setPrintInvoiceData(null)}
                    onEdit={(inv) => {
                        setPrintInvoiceData(null);
                        setExistingInvoice(inv);
                        setShowTaxModal(true);
                    }}
                />
            )}
            </Suspense>
        </div>
    );
}

export default function POSBillDetailsModal({ booking, onClose }) {
    return (
        <ModalErrorBoundary onClose={onClose}>
            <POSBillDetailsContent booking={booking} onClose={onClose} />
        </ModalErrorBoundary>
    );
}
