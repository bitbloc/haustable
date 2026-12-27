/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Workbench · theme: Atelier (Thai Modern OKLCH) */
import React, { useState, useEffect, useRef } from 'react';
import { 
    X, 
    Check, 
    AlertCircle, 
    Plus, 
    Trash2, 
    Building2, 
    User, 
    Printer, 
    Save, 
    Search, 
    Calculator,
    CheckCircle2,
    Receipt,
    Link2,
    Unlink,
    Sparkles,
    RotateCcw
} from 'lucide-react';
import { supabase } from '../../../lib/supabaseClient';
import { saveTaxCustomerProfile, taxCustomerKey } from '../../../utils/taxCustomerDirectory';
import { 
    thaiBahtText, 
    validateThaiTaxId, 
    formatTaxId, 
    formatBranch, 
    calculateDocumentTotals 
} from '../../../utils/thaiTaxHelper';
import { getShortBookingId } from '../../../utils/printerHelper';
import { saveLocalCopy, readLocalCopy } from '../../../utils/localCopy';
import ReceiptPickerModal from './ReceiptPickerModal';
import { toast } from 'sonner';

export default function TaxInvoiceModal({ 
    booking = null, 
    existingInvoice = null, 
    companySettings = {}, 
    onClose, 
    onSaveSuccess,
    onSuccess,
    onInvoiceSaved
}) {
    // Internal company settings fallback if empty prop passed
    const [localCompanySettings, setLocalCompanySettings] = useState(companySettings || {});

    useEffect(() => {
        if (companySettings && Object.keys(companySettings).length > 0) {
            setLocalCompanySettings(companySettings);
        } else {
            try {
                const stored = localStorage.getItem('onhaus_tax_settings');
                if (stored) {
                    setLocalCompanySettings(JSON.parse(stored));
                }
            } catch (e) {}

            supabase
                .from('app_settings')
                .select('key, value')
                .or('key.like.tax_%,key.eq.receipt_shop_logo_url,key.eq.shop_logo_url')
                .not('key', 'eq', 'tax_signature_image')
                .then(({ data }) => {
                    if (data && data.length > 0) {
                        const map = data.reduce((acc, item) => ({ ...acc, [item.key]: item.value }), {});
                        setLocalCompanySettings(prev => ({ ...prev, ...map }));
                    }
                })
                .catch(() => {});
        }
    }, [companySettings]);

    const activeCompanySettings = Object.keys(localCompanySettings).length > 0 ? localCompanySettings : companySettings;
    const isCompanyVatRegistered = activeCompanySettings?.tax_is_vat_registered === 'true' || activeCompanySettings?.tax_is_vat_registered === true;
    
    // Helper: Convert ISO timestamp or Date to local YYYY-MM-DD
    const toLocalDateInput = (rawDate) => {
        const d = rawDate ? new Date(rawDate) : new Date();
        if (Number.isNaN(d.getTime())) {
            const now = new Date();
            return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        }
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };

    // Receipt Linking State
    const [linkedBooking, setLinkedBooking] = useState(booking);
    const [showReceiptPicker, setShowReceiptPicker] = useState(false);

    // Document Date (defaults to customer's booking_time / order date)
    const [issuedDate, setIssuedDate] = useState(() =>
        toLocalDateInput(booking?.booking_time || existingInvoice?.issued_at || booking?.created_at)
    );

    // Form State
    const [docType, setDocType] = useState(
        existingInvoice?.doc_type || 
        (isCompanyVatRegistered ? 'tax_invoice' : 'receipt')
    );
    const [customerType, setCustomerType] = useState(existingInvoice?.customer_type || 'company'); // 'company' | 'individual'
    const [customerName, setCustomerName] = useState(existingInvoice?.customer_name || booking?.pickup_contact_name || booking?.guest_name || booking?.profiles?.display_name || '');
    const [customerTaxId, setCustomerTaxId] = useState(existingInvoice?.customer_tax_id || '');
    const [customerBranchType, setCustomerBranchType] = useState(existingInvoice?.customer_branch_type || 'head_office');
    const [customerBranchCode, setCustomerBranchCode] = useState(existingInvoice?.customer_branch_code || '00000');
    const [customerAddress, setCustomerAddress] = useState(existingInvoice?.customer_address || booking?.shipping_address || '');
    const [customerPhone, setCustomerPhone] = useState(existingInvoice?.customer_phone || booking?.pickup_contact_phone || booking?.phone_number || booking?.profiles?.phone_number || '');
    const [customerEmail, setCustomerEmail] = useState(existingInvoice?.customer_email || '');
    const [saveCustomerToDirectory, setSaveCustomerToDirectory] = useState(true);

    const mapBookingOrderItems = (b) => {
        if (b?.order_items && Array.isArray(b.order_items) && b.order_items.length > 0) {
            return b.order_items.map(item => {
                const menuItem = Array.isArray(item.menu_items) ? item.menu_items[0] : item.menu_items;
                return {
                    name: item.item_name || menuItem?.name || 'รายการสินค้า',
                    quantity: Number(item.quantity || 1),
                    price: Number(item.price_at_time !== undefined && item.price_at_time !== null ? item.price_at_time : (item.price || menuItem?.price || 0)),
                    selected_options: typeof item.selected_options === 'string' ? item.selected_options : ''
                };
            });
        }
        return [
            { name: 'อาหารและเครื่องดื่ม', quantity: 1, price: Number(b?.total_amount || 0), selected_options: '' }
        ];
    };

    const detectBookingPaymentMethod = (b) => {
        if (!b) return 'CASH';
        const remark = (b.staff_remark || '').toLowerCase();
        if (remark.includes('credit') || remark.includes('บัตรเครดิต')) return 'CREDIT';
        if (b.payment_slip_url || remark.includes('qr') || remark.includes('transfer') || remark.includes('โอน') || remark.includes('promptpay')) return 'QR';
        return 'CASH';
    };

    // Items List
    const [items, setItems] = useState(() => {
        if (existingInvoice?.items && Array.isArray(existingInvoice.items) && existingInvoice.items.length > 0) {
            return existingInvoice.items;
        }
        if (booking) {
            return mapBookingOrderItems(booking);
        }
        return [
            { name: 'อาหารและเครื่องดื่ม', quantity: 1, price: 0, selected_options: '' }
        ];
    });

    // Backup detailed items for 1-click restore
    const detailedBackupRef = React.useRef(null);

    // Sync state when existingInvoice prop changes
    useEffect(() => {
        if (existingInvoice) {
            if (existingInvoice.doc_type) setDocType(existingInvoice.doc_type);
            if (existingInvoice.customer_type) setCustomerType(existingInvoice.customer_type);
            if (existingInvoice.customer_name) setCustomerName(existingInvoice.customer_name);
            if (existingInvoice.customer_tax_id !== undefined) setCustomerTaxId(existingInvoice.customer_tax_id || '');
            if (existingInvoice.customer_branch_type) setCustomerBranchType(existingInvoice.customer_branch_type);
            if (existingInvoice.customer_branch_code) setCustomerBranchCode(existingInvoice.customer_branch_code);
            if (existingInvoice.customer_address !== undefined) setCustomerAddress(existingInvoice.customer_address || '');
            if (existingInvoice.customer_phone !== undefined) setCustomerPhone(existingInvoice.customer_phone || '');
            if (existingInvoice.customer_email !== undefined) setCustomerEmail(existingInvoice.customer_email || '');
            if (Array.isArray(existingInvoice.items) && existingInvoice.items.length > 0) {
                setItems(existingInvoice.items);
            }
            if (existingInvoice.issued_at) {
                setIssuedDate(toLocalDateInput(existingInvoice.issued_at));
            }
            if (existingInvoice.discount_amount !== undefined) {
                setDiscountAmount(Number(existingInvoice.discount_amount || 0));
            }
            if (existingInvoice.wht_rate !== undefined) {
                setWhtRate(Number(existingInvoice.wht_rate || 0));
            }
            if (existingInvoice.payment_method) {
                setPaymentMethod(existingInvoice.payment_method);
            }
            if (existingInvoice.notes !== undefined) {
                setNotes(existingInvoice.notes || '');
            }
        }
    }, [existingInvoice]);

    // 1-Click: Consolidate all items to single line (e.g. อาหารและเครื่องดื่ม ฿XXX)
    const handleConsolidateToOneItem = (customLabel = 'อาหารและเครื่องดื่ม') => {
        if (items.length > 1) {
            detailedBackupRef.current = items;
        }
        
        const currentSum = items.reduce((acc, item) => {
            const p = parseFloat(item.price || item.price_at_time || 0);
            const q = parseFloat(item.quantity || 1);
            return acc + (p * q);
        }, 0);

        const activeB = linkedBooking || booking;
        const targetTotal = currentSum > 0 
            ? currentSum 
            : Number(activeB?.total_amount || existingInvoice?.total_amount || existingInvoice?.subtotal || 0);

        setItems([
            {
                name: customLabel,
                quantity: 1,
                price: targetTotal,
                selected_options: ''
            }
        ]);
        toast.success(`รวมเป็น 1 รายการ: "${customLabel}" ยอด ฿${targetTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
    };

    // 1-Click: Restore detailed line items from POS bill or backup
    const handleRestoreDetailedItems = () => {
        if (detailedBackupRef.current && detailedBackupRef.current.length > 1) {
            setItems(detailedBackupRef.current);
            toast.info(`คืนค่ารายการแจกแจง (${detailedBackupRef.current.length} รายการ) เรียบร้อย`);
            return;
        }

        const activeB = linkedBooking || booking;
        if (activeB?.order_items && Array.isArray(activeB.order_items) && activeB.order_items.length > 0) {
            const mapped = mapBookingOrderItems(activeB);
            setItems(mapped);
            toast.info(`คืนค่ารายการแจกแจงจากบิล POS (${mapped.length} รายการ) เรียบร้อย`);
            return;
        }

        toast.warning('ไม่พบข้อมูลรายการแยกย่อยของบิลนี้');
    };

    const [discountAmount, setDiscountAmount] = useState(
        existingInvoice?.discount_amount || 
        (Number(booking?.discount_amount || 0) + Number(booking?.xhaus_discount || 0))
    );
    const [whtRate, setWhtRate] = useState(existingInvoice?.wht_rate || 0); // 0, 1, 2, 3, 5
    const [paymentMethod, setPaymentMethod] = useState(
        existingInvoice?.payment_method || 
        (booking ? detectBookingPaymentMethod(booking) : 'CASH')
    );
    const [notes, setNotes] = useState(existingInvoice?.notes || '');
    // An issued document is never edited in place: saving it cancels it and issues a new number
    const isReissue = Boolean(existingInvoice?.id && existingInvoice?.status !== 'cancelled' && !String(existingInvoice.id).startsWith('local_'));
    const [reissueReason, setReissueReason] = useState('');
    const [reasonMissing, setReasonMissing] = useState(false);
    const reasonInputRef = useRef(null);
    const [saving, setSaving] = useState(false);

    // Handler when user selects a receipt from picker
    const handleSelectReceipt = (selectedBooking) => {
        setLinkedBooking(selectedBooking);
        if (selectedBooking?.booking_time || selectedBooking?.created_at) {
            setIssuedDate(toLocalDateInput(selectedBooking.booking_time || selectedBooking.created_at));
        }
        const mappedItems = mapBookingOrderItems(selectedBooking);
        setItems(mappedItems);
        setDiscountAmount(Number(selectedBooking?.discount_amount || 0) + Number(selectedBooking?.xhaus_discount || 0));
        setPaymentMethod(detectBookingPaymentMethod(selectedBooking));

        // Auto-fill customer info if available
        const bName = selectedBooking?.pickup_contact_name || selectedBooking?.guest_name || selectedBooking?.profiles?.display_name || '';
        const bPhone = selectedBooking?.pickup_contact_phone || selectedBooking?.phone_number || selectedBooking?.profiles?.phone_number || '';
        const bAddress = selectedBooking?.shipping_address || '';

        if (bName && (!customerName || customerName === '')) setCustomerName(bName);
        if (bPhone && (!customerPhone || customerPhone === '')) setCustomerPhone(bPhone);
        if (bAddress && (!customerAddress || customerAddress === '')) setCustomerAddress(bAddress);

        const shortId = getShortBookingId(selectedBooking);
        const tableName = selectedBooking?.tables_layout?.table_name || (selectedBooking?.booking_type === 'pickup' ? 'PICKUP' : 'WALK-IN');
        if (!notes) {
            setNotes(`บิล POS #${shortId} (โต๊ะ ${tableName})`);
        }

        setShowReceiptPicker(false);
        toast.success(`ดึงข้อมูลจากบิล #${shortId} (${mappedItems.length} รายการ) สำเร็จ!`);
    };

    const handleUnlinkReceipt = () => {
        setLinkedBooking(null);
        toast.info('ยกเลิกการเชื่อมโยงบิล POS แล้ว (รายการสินค้ายังคงอยู่)');
    };

    // Saved Customer Directory autocomplete
    const [savedProfiles, setSavedProfiles] = useState([]);
    const [searchCustomerQuery, setSearchCustomerQuery] = useState('');
    const [showProfileDropdown, setShowProfileDropdown] = useState(false);

    useEffect(() => {
        fetchSavedProfiles();
    }, []);

    const fetchSavedProfiles = async () => {
        try {
            const { data, error } = await supabase
                .from('tax_customer_profiles')
                .select('*')
                .order('created_at', { ascending: false });

            if (!error && data) {
                setSavedProfiles(data);
            } else {
                // Fallback to localStorage
                const local = localStorage.getItem('onhaus_tax_customer_profiles');
                if (local) setSavedProfiles(JSON.parse(local));
            }
        } catch {
            const local = localStorage.getItem('onhaus_tax_customer_profiles');
            if (local) setSavedProfiles(JSON.parse(local));
        }
    };

    const handleSelectSavedProfile = (profile) => {
        setCustomerType(profile.customer_type || 'company');
        setCustomerName(profile.company_name || '');
        setCustomerTaxId(profile.tax_id || '');
        setCustomerBranchType(profile.branch_type || 'head_office');
        setCustomerBranchCode(profile.branch_code || '00000');
        setCustomerAddress(profile.address || '');
        setCustomerPhone(profile.phone || '');
        setCustomerEmail(profile.email || '');
        setShowProfileDropdown(false);
        toast.info(`เลือกข้อมูล: ${profile.company_name}`);
    };

    // Calculate dynamic totals
    const isDocVat = docType === 'tax_invoice';
    const totals = calculateDocumentTotals({
        items,
        discountAmount,
        isVatRegistered: isDocVat,
        vatModel: companySettings?.tax_vat_model || 'inclusive',
        vatRate: Number(companySettings?.tax_vat_rate || 7),
        whtRate
    });

    const isTaxIdValid = validateThaiTaxId(customerTaxId);
    const bahtWords = thaiBahtText(totals.totalAmount);

    // Item actions
    const handleAddItem = () => {
        setItems([...items, { name: '', quantity: 1, price: 0, selected_options: '' }]);
    };

    const handleUpdateItem = (index, field, value) => {
        const updated = [...items];
        updated[index] = { ...updated[index], [field]: value };
        setItems(updated);
    };

    const handleRemoveItem = (index) => {
        if (items.length <= 1) {
            toast.error('ต้องมีรายการสินค้าอย่างน้อย 1 รายการ');
            return;
        }
        setItems(items.filter((_, i) => i !== index));
    };

    // Submit / Save
    const handleSaveInvoice = async (printImmediately = false) => {
        if (!customerName.trim()) {
            toast.error('กรุณากรอกชื่อผู้ซื้อ / ชื่อบริษัท');
            return;
        }
        if (customerTaxId && customerTaxId.replace(/\D/g, '').length !== 13) {
            toast.warning('เลขประจำตัวผู้เสียภาษีควรมี 13 หลัก');
        }
        // Only require registered address if it's a Full Tax Invoice for a Company/Juristic Person
        const isFullTaxInvoiceForCompany = docType === 'tax_invoice' && customerType === 'company';
        if (isFullTaxInvoiceForCompany && !customerAddress.trim()) {
            toast.error('กรุณากรอกที่อยู่จดทะเบียนผู้ซื้อ สำหรับใบกำกับภาษีเต็มรูป');
            return;
        }
        // Not a failure, just a field left to fill: point at it instead of reporting an error
        if (isReissue && !reissueReason.trim()) {
            setReasonMissing(true);
            reasonInputRef.current?.focus();
            return;
        }

        setSaving(true);
        try {
            // Resolve issued_at timestamp matching customer order date (or selected document date)
            const activeBookingRef = linkedBooking || booking;
            const bookingOrderTimestamp = activeBookingRef?.booking_time || activeBookingRef?.created_at;
            let resolvedIssuedAt = new Date().toISOString();

            if (issuedDate) {
                if (bookingOrderTimestamp && toLocalDateInput(bookingOrderTimestamp) === issuedDate) {
                    resolvedIssuedAt = new Date(bookingOrderTimestamp).toISOString();
                } else if (existingInvoice?.issued_at && toLocalDateInput(existingInvoice.issued_at) === issuedDate) {
                    resolvedIssuedAt = existingInvoice.issued_at;
                } else {
                    resolvedIssuedAt = new Date(`${issuedDate}T12:00:00+07:00`).toISOString();
                }
            } else if (bookingOrderTimestamp) {
                resolvedIssuedAt = new Date(bookingOrderTimestamp).toISOString();
            } else if (existingInvoice?.issued_at) {
                resolvedIssuedAt = existingInvoice.issued_at;
            }

            if (docType === 'tax_invoice' && !isCompanyVatRegistered && !existingInvoice?.id) {
                throw new Error('ร้านยังไม่ได้จด VAT จึงออกใบกำกับภาษีไม่ได้ ให้ออกเป็นใบเสร็จรับเงินแทน');
            }

            // A cancelled document stays cancelled; corrections are a new document with a new number
            if (existingInvoice?.status === 'cancelled') {
                throw new Error(`เอกสาร ${existingInvoice.invoice_number} ถูกยกเลิกแล้ว แก้ไขหรือเปิดใช้ใหม่ไม่ได้ กรุณาออกเอกสารใบใหม่`);
            }

            // The seller block is a legal requirement on the document: never print a made-up one
            let seller = activeCompanySettings || {};
            if (!seller.tax_company_name || !seller.tax_id || !seller.tax_address) {
                // Settings may not have arrived yet (e.g. POS with an empty cache): read them once now
                const { data: rows } = await supabase
                    .from('app_settings')
                    .select('key, value')
                    .in('key', ['tax_company_name', 'tax_id', 'tax_address', 'tax_branch_code', 'tax_phone']);
                seller = { ...seller, ...(rows || []).reduce((acc, r) => ({ ...acc, [r.key]: r.value }), {}) };
            }
            const issuerName = (seller.tax_company_name || '').trim();
            const issuerTaxId = String(seller.tax_id || '').replace(/\D/g, '');
            const issuerAddress = (seller.tax_address || '').trim();
            if (!issuerName || issuerTaxId.length !== 13 || !issuerAddress) {
                throw new Error('ข้อมูลผู้ขายไม่ครบ (ชื่อ เลขผู้เสียภาษี 13 หลัก หรือที่อยู่) กรุณาตั้งค่าที่แท็บ Tax config ก่อนออกเอกสาร');
            }

            // One active document per bill: issuing twice for the same bill is how the duplicates happened
            const targetBookingId = linkedBooking?.id || booking?.id || existingInvoice?.booking_id || null;
            if (targetBookingId) {
                const { data: dupes, error: dupErr } = await supabase
                    .from('tax_invoices')
                    .select('id, invoice_number')
                    .eq('booking_id', targetBookingId)
                    .neq('status', 'cancelled');
                if (dupErr) throw new Error('ตรวจสอบเอกสารซ้ำไม่สำเร็จ: ' + dupErr.message);
                // The document being corrected is cancelled in the same step, so it does not count
                const other = (dupes || []).find(d => d.id !== existingInvoice?.id);
                if (other) {
                    throw new Error(`บิลนี้มีเอกสาร ${other.invoice_number} อยู่แล้ว ยกเลิกใบเดิมก่อนถ้าต้องการออกใหม่`);
                }
            }

            // The database assigns the real running number on insert (tax_invoices_before_insert).
            // This placeholder only matters if that migration has not been applied yet.
            const prefix = isDocVat
                ? (activeCompanySettings?.tax_invoice_prefix || 'INV')
                : (activeCompanySettings?.tax_receipt_prefix || 'REC');
            const ymSource = issuedDate || toLocalDateInput(resolvedIssuedAt);
            const ym = ymSource.slice(0, 7).replace('-', '');
            const newNumber = () => `${prefix}-${ym}-${Math.floor(Math.random() * 9000) + 1000}`;
            let invoiceNumber = newNumber();

            const invoicePayload = {
                invoice_number: invoiceNumber,
                booking_id: targetBookingId,
                doc_type: docType,
                customer_type: customerType,
                customer_name: customerName.trim(),
                customer_tax_id: customerTaxId.replace(/\D/g, ''),
                customer_branch_type: customerBranchType,
                customer_branch_code: customerBranchType === 'head_office' ? '00000' : customerBranchCode,
                customer_address: customerAddress.trim(),
                customer_phone: customerPhone.trim(),
                customer_email: customerEmail.trim(),
                subtotal: totals.subtotal,
                discount_amount: totals.discountAmount,
                pre_vat_amount: totals.preVatAmount,
                vat_rate: totals.vatRate,
                vat_amount: totals.vatAmount,
                total_amount: totals.totalAmount,
                wht_rate: totals.whtRate,
                wht_amount: totals.whtAmount,
                net_payable: totals.netPayable,
                payment_method: paymentMethod,
                items,
                issuer_name: issuerName,
                issuer_tax_id: issuerTaxId,
                issuer_branch: seller.tax_branch_code || '00000',
                issuer_address: issuerAddress,
                issuer_phone: seller.tax_phone || '',
                status: 'issued',
                cancellation_reason: null,
                cancelled_at: null,
                notes: notes.trim(),
                issued_at: resolvedIssuedAt
            };

            // 1. Write to the database. A legal document that exists only in one browser's
            // localStorage is not issued, so any failure stops here and says so.
            let savedRecord;
            if (isReissue) {
                // Cancel the old document and issue the corrected one in a single transaction
                const { data, error } = await supabase.rpc('reissue_tax_invoice', {
                    p_old_id: existingInvoice.id,
                    p_reason: `แก้ไขและออกใบใหม่: ${reissueReason.trim()}`,
                    p_new: invoicePayload
                });
                if (error) throw new Error(error.message);
                savedRecord = Array.isArray(data) ? data[0] : data;
                if (!savedRecord) throw new Error('ออกใบใหม่ไม่สำเร็จ');
            } else {
                for (let attempt = 0; attempt < 5 && !savedRecord; attempt++) {
                    const { data, error } = await supabase
                        .from('tax_invoices')
                        .insert([{ ...invoicePayload, invoice_number: invoiceNumber }])
                        .select()
                        .single();
                    if (!error && data) { savedRecord = data; break; }
                    // 23505 = placeholder number already taken (only before the numbering migration)
                    if (error?.code === '23505') { invoiceNumber = newNumber(); continue; }
                    throw new Error(error?.message || 'บันทึกไม่สำเร็จ');
                }
                if (!savedRecord) throw new Error('สร้างเลขที่เอกสารไม่ซ้ำไม่สำเร็จ ลองใหม่อีกครั้ง');
            }
            invoiceNumber = savedRecord.invoice_number;

            // 2. The document is issued from here on: nothing below may stop it from being shown
            const localInvoices = readLocalCopy('onhaus_tax_invoices', []);
            const existingIdx = localInvoices.findIndex(inv => inv.invoice_number === invoiceNumber);
            if (existingIdx >= 0) {
                localInvoices[existingIdx] = savedRecord;
            } else {
                localInvoices.unshift(savedRecord);
            }
            saveLocalCopy('onhaus_tax_invoices', localInvoices);

            // 3. Save customer profile to Directory if opted
            if (saveCustomerToDirectory && customerName.trim()) {
                const customerProfilePayload = {
                    customer_type: customerType,
                    company_name: customerName.trim(),
                    tax_id: customerTaxId.replace(/\D/g, ''),
                    branch_type: customerBranchType,
                    branch_code: customerBranchType === 'head_office' ? '00000' : customerBranchCode,
                    address: customerAddress.trim(),
                    phone: customerPhone.trim(),
                    email: customerEmail.trim()
                };

                // The document is already issued; a directory hiccup must not fail it, only warn
                let savedProfile = customerProfilePayload;
                try {
                    const { record } = await saveTaxCustomerProfile(customerProfilePayload);
                    savedProfile = record || customerProfilePayload;
                } catch (profileErr) {
                    console.warn('Tax customer directory save failed:', profileErr);
                    toast.warning('ออกเอกสารแล้ว แต่บันทึกรายชื่อลูกค้าไม่สำเร็จ');
                }

                const key = taxCustomerKey(savedProfile);
                const localProfiles = readLocalCopy('onhaus_tax_customer_profiles', [])
                    .filter(p => taxCustomerKey(p) !== key);
                localProfiles.unshift(savedProfile);
                saveLocalCopy('onhaus_tax_customer_profiles', localProfiles);
            }

            toast.success(`ออกเอกสาร ${invoiceNumber} เรียบร้อยแล้ว!`);
            if (onSaveSuccess) onSaveSuccess(savedRecord, printImmediately);
            if (onSuccess) onSuccess(savedRecord, printImmediately);
            if (onInvoiceSaved) onInvoiceSaved(savedRecord, printImmediately);
        } catch (err) {
            console.error('Error saving tax invoice:', err);
            toast.error('เกิดข้อผิดพลาดในการบันทึกเอกสาร: ' + err.message);
        } finally {
            setSaving(false);
        }
    };

    const filteredSavedProfiles = savedProfiles.filter(p => 
        (p.company_name || '').toLowerCase().includes(searchCustomerQuery.toLowerCase()) ||
        (p.tax_id || '').includes(searchCustomerQuery)
    );

    return (
        <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/75 backdrop-blur-xs p-2 sm:p-4 md:p-6 overflow-y-auto font-sans">
            <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-none shadow-2xl w-full max-w-4xl max-h-[95vh] flex flex-col overflow-hidden text-[var(--color-ink)]">
                
                {/* Header */}
                <div className="bg-[var(--color-ink)] text-[var(--color-paper)] px-4 py-3 sm:px-6 flex items-center justify-between border-b border-[var(--color-rule)] shrink-0 font-mono">
                    <div className="flex items-center gap-3">
                        <div className="text-xs font-bold px-2 py-0.5 bg-[var(--color-accent)] text-white">
                            เอกสาร
                        </div>
                        <div>
                            <h2 className="font-bold text-sm sm:text-base tracking-wider uppercase">
                                {existingInvoice ? 'แก้ไขเอกสาร (ออกใบใหม่แทน)' : 'ออกใบเสร็จ / ใบกำกับภาษี'}
                            </h2>
                            <p className="text-[10px] text-[var(--color-paper)]/70">
                                {isCompanyVatRegistered 
                                    ? 'จดทะเบียน VAT 7% · ใบกำกับภาษีตาม ม.86/4' 
                                    : 'ไม่ได้จด VAT · ใบเสร็จรับเงินตาม ม.105'}
                            </p>
                        </div>
                    </div>
                    <button onClick={onClose} className="p-1 text-[var(--color-paper)]/70 hover:text-white transition-colors cursor-pointer">
                        <X size={18} />
                    </button>
                </div>

                {/* Body Content */}
                <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 text-xs bg-[var(--color-paper)]">
                    
                    {/* Document Type & Date Selector Banner */}
                    <div className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 font-mono">
                        <div>
                            <span className="text-[9px] font-bold text-[var(--color-neutral)] uppercase tracking-wider block">
                                ประเภทเอกสาร
                            </span>
                            <span className="font-bold text-xs text-[var(--color-ink)] mt-0.5 block">
                                {docType === 'tax_invoice' ? 'ใบเสร็จรับเงิน / ใบกำกับภาษีเต็มรูป' : 'ใบเสร็จรับเงิน'}
                            </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <div className="flex items-center gap-1.5 bg-[var(--color-paper)] border border-[var(--color-rule)] px-2.5 py-1">
                                <span className="text-[10px] font-bold text-[var(--color-neutral)] uppercase">วันที่เอกสาร:</span>
                                <input
                                    type="date"
                                    value={issuedDate}
                                    onChange={(e) => setIssuedDate(e.target.value)}
                                    className="text-xs font-mono font-bold text-[var(--color-ink)] focus:outline-none bg-transparent cursor-pointer"
                                />
                            </div>
                            <button
                                type="button"
                                onClick={() => setDocType('receipt')}
                                className={`px-3 py-1.5 font-bold text-xs transition-all cursor-pointer border ${docType === 'receipt' ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]' : 'bg-[var(--color-paper)] text-[var(--color-neutral)] border-[var(--color-rule)] hover:text-[var(--color-ink)]'}`}
                            >
                                ใบเสร็จรับเงิน
                            </button>
                            {/* Only a VAT-registered seller may issue a tax invoice (ม.86/13) */}
                            {(isCompanyVatRegistered || docType === 'tax_invoice') && <button
                                type="button"
                                onClick={() => setDocType('tax_invoice')}
                                className={`px-3 py-1.5 font-bold text-xs transition-all cursor-pointer border ${docType === 'tax_invoice' ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]' : 'bg-[var(--color-paper)] text-[var(--color-neutral)] border-[var(--color-rule)] hover:text-[var(--color-ink)]'}`}
                            >
                                ใบกำกับภาษี (VAT 7%)
                            </button>}
                        </div>
                    </div>

                    {/* Receipt Linking Section (Dieter Rams Brutalist Container) */}
                    {linkedBooking ? (
                        <div className="bg-[var(--color-paper-2)] border-2 border-[var(--color-ink)] p-3.5 sm:p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 font-mono">
                            <div className="flex items-center gap-3">
                                <div className="p-2 bg-[var(--color-ink)] text-[var(--color-paper)] shrink-0">
                                    <Receipt size={18} />
                                </div>
                                <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-xs text-[var(--color-ink)] uppercase tracking-wide">
                                            เชื่อมโยงกับบิล POS #{getShortBookingId(linkedBooking)}
                                        </span>
                                        <span className="px-1.5 py-0.5 bg-[var(--color-accent)] text-white text-[10px] font-bold">
                                            โต๊ะ {linkedBooking.tables_layout?.table_name || (linkedBooking.booking_type === 'pickup' ? 'กลับบ้าน' : 'หน้าร้าน')}
                                        </span>
                                    </div>
                                    <p className="text-[11px] text-[var(--color-neutral)] mt-0.5">
                                        นำเข้ารายการสินค้า {items.length} รายการ • ยอดสุทธิ ฿{Number(linkedBooking.total_amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setShowReceiptPicker(true)}
                                    className="px-3 py-1.5 bg-[var(--color-paper)] hover:bg-white text-[var(--color-ink)] border border-[var(--color-rule)] font-bold text-xs transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                                >
                                    <Receipt size={13} />
                                    <span>เปลี่ยนบิล</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={handleUnlinkReceipt}
                                    className="px-3 py-1.5 bg-transparent hover:bg-red-50 text-red-600 border border-red-200 font-bold text-xs transition-colors cursor-pointer flex items-center gap-1"
                                    title="ยกเลิกการเชื่อมโยงแต่คงข้อมูลรายการไว้"
                                >
                                    <Unlink size={13} />
                                    <span>ยกเลิกเชื่อมโยง</span>
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="bg-amber-50/60 border border-amber-300 p-3 sm:p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 font-mono">
                            <div className="flex items-center gap-2.5">
                                <div className="p-1.5 bg-amber-200/80 text-amber-900 shrink-0">
                                    <Receipt size={16} />
                                </div>
                                <div>
                                    <span className="font-bold text-xs text-amber-950 block">
                                        ดึงข้อมูลจากบิล / ใบเสร็จ POS (ไม่ต้องกรอกเอง)
                                    </span>
                                    <span className="text-[11px] text-amber-800 block">
                                        เลือกจากบิลที่คิดเงินแล้ว เพื่อนำเข้ารายการสินค้า ยอดเงิน ส่วนลด และข้อมูลลูกค้าเข้าสู่หน้านี้ทันที
                                    </span>
                                </div>
                            </div>

                            <button
                                type="button"
                                onClick={() => setShowReceiptPicker(true)}
                                className="px-3.5 py-2 bg-[var(--color-ink)] hover:bg-black text-[var(--color-paper)] font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 shadow-xs"
                            >
                                <Receipt size={13} />
                                <span>เลือกจากใบเสร็จ</span>
                            </button>
                        </div>
                    )}

                    {/* Customer Info Section */}
                    <div className="bg-white border border-[#D1D1CD] rounded-xl p-4 sm:p-5 space-y-4 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3">
                            <div className="flex items-center gap-2">
                                <Building2 size={16} className="text-[var(--brand-plum)]" />
                                <span className="font-mono font-bold text-xs uppercase tracking-wider text-zinc-800">
                                    ข้อมูลผู้ซื้อ / ผู้รับบริการ
                                </span>
                            </div>

                            {/* Saved Profile & Receipt Quick Pickers */}
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowReceiptPicker(true)}
                                    className="px-3 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 rounded font-mono text-[11px] font-bold flex items-center gap-1.5 border border-amber-300 transition-colors cursor-pointer"
                                >
                                    <Receipt size={12} />
                                    <span>เลือกจากบิล POS</span>
                                </button>

                                <div className="relative">
                                    <button
                                        type="button"
                                        onClick={() => setShowProfileDropdown(!showProfileDropdown)}
                                        className="px-3 py-1 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded font-mono text-[11px] font-bold flex items-center gap-1.5 border border-zinc-300 transition-colors cursor-pointer"
                                    >
                                        <Search size={12} />
                                        <span>ดึงข้อมูลลูกค้าประจำ ({savedProfiles.length})</span>
                                    </button>

                                    {showProfileDropdown && (
                                        <div className="absolute right-0 top-full mt-1.5 w-80 bg-white border border-zinc-400 rounded-xl shadow-2xl p-2 z-50">
                                            <input
                                                type="text"
                                                placeholder="ค้นหาชื่อบริษัท / เลขประจำตัว..."
                                                value={searchCustomerQuery}
                                                onChange={(e) => setSearchCustomerQuery(e.target.value)}
                                                className="w-full px-2.5 py-1.5 border border-zinc-300 rounded text-xs mb-2 font-mono"
                                                autoFocus
                                            />
                                            <div className="max-h-48 overflow-y-auto divide-y divide-zinc-100">
                                                {filteredSavedProfiles.map((p, idx) => (
                                                    <button
                                                        key={idx}
                                                        type="button"
                                                        onClick={() => handleSelectSavedProfile(p)}
                                                        className="w-full text-left p-2 hover:bg-zinc-100 rounded text-xs transition-colors block cursor-pointer"
                                                    >
                                                        <div className="font-bold text-zinc-900">{p.company_name}</div>
                                                        <div className="font-mono text-[10px] text-zinc-500">
                                                            Tax ID: {formatTaxId(p.tax_id)} • {formatBranch(p.branch_type, p.branch_code)}
                                                        </div>
                                                    </button>
                                                ))}
                                                {filteredSavedProfiles.length === 0 && (
                                                    <div className="p-3 text-center text-zinc-400 text-[11px]">
                                                        ไม่พบบริษัทที่บันทึกไว้
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Customer Type Radio */}
                        <div className="flex gap-4">
                            <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                    type="radio"
                                    name="customerType"
                                    checked={customerType === 'company'}
                                    onChange={() => setCustomerType('company')}
                                    className="accent-[var(--brand-plum)]"
                                />
                                <span className="font-bold text-zinc-800">นิติบุคคล (บริษัท / หจก. / องค์กร)</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                    type="radio"
                                    name="customerType"
                                    checked={customerType === 'individual'}
                                    onChange={() => setCustomerType('individual')}
                                    className="accent-[var(--brand-plum)]"
                                />
                                <span className="font-bold text-zinc-800">บุคคลธรรมดา</span>
                            </label>
                        </div>

                        {/* Form Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            {/* Company / Customer Name */}
                            <div className="sm:col-span-2">
                                <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase block mb-1">
                                    ชื่อผู้ซื้อ / ชื่อบริษัทที่จดทะเบียน *
                                </label>
                                <input
                                    type="text"
                                    value={customerName}
                                    onChange={(e) => setCustomerName(e.target.value)}
                                    placeholder="เช่น บริษัท เอสซีจี จำกัด (มหาชน)"
                                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg text-xs font-semibold focus:border-zinc-900 focus:outline-none bg-white"
                                />
                            </div>

                            {/* Tax ID 13 Digits */}
                            <div>
                                <div className="flex justify-between items-center mb-1">
                                    <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase">
                                        เลขประจำตัวผู้เสียภาษี 13 หลัก
                                    </label>
                                    {customerTaxId && (
                                        <span className={`font-mono text-[9px] font-bold flex items-center gap-1 ${isTaxIdValid ? 'text-emerald-600' : 'text-amber-600'}`}>
                                            {isTaxIdValid ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                                            {isTaxIdValid ? 'เลขถูกต้อง (Mod 11 Pass)' : 'ตรวจรูปแบบ 13 หลัก'}
                                        </span>
                                    )}
                                </div>
                                <input
                                    type="text"
                                    value={customerTaxId}
                                    onChange={(e) => setCustomerTaxId(e.target.value)}
                                    placeholder="01055xxxxxxxx หรือ 13 หลัก"
                                    maxLength={17}
                                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono text-xs focus:border-zinc-900 focus:outline-none bg-white"
                                />
                            </div>

                            {/* Branch Selection */}
                            <div className="flex gap-2 items-end">
                                <div className="flex-1">
                                    <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase block mb-1">
                                        สถานประกอบการ
                                    </label>
                                    <select
                                        value={customerBranchType}
                                        onChange={(e) => setCustomerBranchType(e.target.value)}
                                        className="w-full px-3 py-2 border border-zinc-300 rounded-lg text-xs font-medium focus:border-zinc-900 focus:outline-none bg-white"
                                    >
                                        <option value="head_office">สำนักงานใหญ่</option>
                                        <option value="branch">สาขา</option>
                                    </select>
                                </div>
                                {customerBranchType === 'branch' && (
                                    <div className="w-28">
                                        <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase block mb-1">
                                            รหัสสาขา 5 หลัก
                                        </label>
                                        <input
                                            type="text"
                                            value={customerBranchCode}
                                            onChange={(e) => setCustomerBranchCode(e.target.value)}
                                            placeholder="00001"
                                            maxLength={5}
                                            className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono text-xs text-center focus:border-zinc-900 focus:outline-none bg-white"
                                        />
                                    </div>
                                )}
                            </div>

                            {/* Registered Address */}
                            <div className="sm:col-span-2">
                                <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase block mb-1">
                                    ที่อยู่จดทะเบียน / ที่อยู่ผู้ซื้อ {docType === 'tax_invoice' && customerType === 'company' ? '*' : '(ระบุหรือไม่ก็ได้)'}
                                </label>
                                <textarea
                                    value={customerAddress}
                                    onChange={(e) => setCustomerAddress(e.target.value)}
                                    placeholder="เลขที่ อาคาร ซอย ถนน แขวง/ตำบล เขต/อำเภอ จังหวัด รหัสไปรษณีย์"
                                    rows={2}
                                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg text-xs leading-relaxed focus:border-zinc-900 focus:outline-none bg-white"
                                />
                            </div>

                            {/* Phone & Email */}
                            <div>
                                <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase block mb-1">
                                    เบอร์โทรศัพท์
                                </label>
                                <input
                                    type="text"
                                    value={customerPhone}
                                    onChange={(e) => setCustomerPhone(e.target.value)}
                                    placeholder="08X-XXX-XXXX"
                                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono text-xs focus:border-zinc-900 focus:outline-none bg-white"
                                />
                            </div>
                            <div>
                                <label className="font-mono font-bold text-[10px] text-zinc-500 uppercase block mb-1">
                                    อีเมลสำหรับส่ง e-Tax / ใบเสร็จ
                                </label>
                                <input
                                    type="email"
                                    value={customerEmail}
                                    onChange={(e) => setCustomerEmail(e.target.value)}
                                    placeholder="accounting@company.com"
                                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono text-xs focus:border-zinc-900 focus:outline-none bg-white"
                                />
                            </div>
                        </div>

                        {/* Save to Directory checkbox */}
                        <label className="flex items-center gap-2 text-[11px] text-zinc-700 pt-1 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={saveCustomerToDirectory}
                                onChange={(e) => setSaveCustomerToDirectory(e.target.checked)}
                                className="accent-[var(--brand-plum)]"
                            />
                            <span>บันทึกข้อมูลลูกค้านี้ไว้ในสมุดรายชื่อสำหรับออกบิลครั้งถัดไป</span>
                        </label>
                    </div>

                    {/* Order Items Table Editor */}
                    <div className="bg-white border border-[#D1D1CD] rounded-xl p-4 sm:p-5 space-y-3 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-2.5">
                            <div>
                                <span className="font-mono font-bold text-xs uppercase tracking-wider text-zinc-800 block">
                                    รายการสินค้าและบริการ
                                </span>
                                <span className="text-[10px] text-zinc-500 font-mono">
                                    {items.length === 1 
                                        ? `• สรุปยอดรวม 1 รายการ (฿${(Number(items[0]?.quantity || 1) * Number(items[0]?.price || 0)).toLocaleString('en-US', { minimumFractionDigits: 2 })})` 
                                        : `• แจกแจงตามบิล ${items.length} รายการ`}
                                </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                                {/* Quick 1-Click: Consolidate to 1 item for Company Expense */}
                                <button
                                    type="button"
                                    onClick={() => handleConsolidateToOneItem('อาหารและเครื่องดื่ม')}
                                    className={`px-2.5 py-1 rounded font-mono text-[11px] font-bold flex items-center gap-1 border transition-colors cursor-pointer ${
                                        items.length === 1 && items[0]?.name?.includes('อาหาร')
                                            ? 'bg-emerald-800 text-white border-emerald-900 shadow-xs'
                                            : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-emerald-300'
                                    }`}
                                    title="รวมทุกรายการเป็น 1 รายการ 'อาหารและเครื่องดื่ม' สำหรับเบิกบริษัท"
                                >
                                    <Sparkles size={12} className={items.length === 1 && items[0]?.name?.includes('อาหาร') ? 'text-emerald-200' : 'text-emerald-700'} />
                                    <span>รวมเป็น 1 รายการ (อาหารและเครื่องดื่ม)</span>
                                </button>

                                {/* Quick 1-Click: Restore detailed breakdown */}
                                <button
                                    type="button"
                                    onClick={handleRestoreDetailedItems}
                                    className={`px-2.5 py-1 rounded font-mono text-[11px] font-bold flex items-center gap-1 border transition-colors cursor-pointer ${
                                        items.length > 1
                                            ? 'bg-zinc-800 text-white border-zinc-900 shadow-xs'
                                            : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border-zinc-300'
                                    }`}
                                    title="แจกแจงแยกรายการอาหาร/เครื่องดื่มตามบิล POS"
                                >
                                    <RotateCcw size={11} />
                                    <span>แยกรายการตามบิล</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setShowReceiptPicker(true)}
                                    className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 rounded font-mono text-[11px] font-bold flex items-center gap-1 border border-amber-300 transition-colors cursor-pointer"
                                    title="เลือกดึงรายการจากบิล POS อื่น"
                                >
                                    <Receipt size={12} />
                                    <span>ดึงจากบิล POS</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={handleAddItem}
                                    className="px-2.5 py-1 bg-zinc-100 hover:bg-zinc-200 text-zinc-900 rounded font-mono text-[11px] font-bold flex items-center gap-1 border border-zinc-300 transition-colors cursor-pointer"
                                >
                                    <Plus size={13} />
                                    <span>เพิ่มแถว</span>
                                </button>
                            </div>
                        </div>

                        {/* Quick Preset Wording Chips (Only shown when 1 item is active) */}
                        {items.length === 1 && (
                            <div className="flex flex-wrap items-center gap-1.5 bg-emerald-50/60 border border-emerald-200 p-2 rounded-lg text-[10px] font-mono">
                                <span className="text-emerald-900 font-bold uppercase">ข้อความด่วนสำหรับ 1 รายการ:</span>
                                {[
                                    'อาหารและเครื่องดื่ม',
                                    'ค่าอาหารและเครื่องดื่ม',
                                    'อาหารและเครื่องดื่ม',
                                    'ค่าบริการอาหารและเครื่องดื่ม'
                                ].map((preset) => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => handleUpdateItem(0, 'name', preset)}
                                        className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                                            items[0]?.name === preset
                                                ? 'bg-emerald-800 text-white border-emerald-900 font-bold'
                                                : 'bg-white hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                                        }`}
                                    >
                                        {preset}
                                    </button>
                                ))}
                            </div>
                        )}

                        <div className="space-y-2">
                            {items.map((item, idx) => (
                                <div key={idx} className="flex items-center gap-2 bg-zinc-50 p-2 rounded-lg border border-zinc-200">
                                    <span className="font-mono font-bold text-[10px] text-zinc-400 w-5 text-center">
                                        {idx + 1}
                                    </span>
                                    <div className="flex-1">
                                        <input
                                            type="text"
                                            value={item.name}
                                            onChange={(e) => handleUpdateItem(idx, 'name', e.target.value)}
                                            placeholder="ชื่อสินค้า / รายการอาหาร"
                                            className="w-full px-2.5 py-1.5 border border-zinc-300 rounded text-xs font-semibold focus:border-zinc-900 focus:outline-none bg-white"
                                        />
                                    </div>
                                    <div className="w-16">
                                        <input
                                            type="number"
                                            min="1"
                                            value={item.quantity}
                                            onChange={(e) => handleUpdateItem(idx, 'quantity', e.target.value)}
                                            placeholder="จำนวน"
                                            className="w-full px-2 py-1.5 border border-zinc-300 rounded text-xs font-mono text-center focus:border-zinc-900 focus:outline-none bg-white"
                                        />
                                    </div>
                                    <div className="w-24">
                                        <input
                                            type="number"
                                            min="0"
                                            step="any"
                                            value={item.price}
                                            onChange={(e) => handleUpdateItem(idx, 'price', e.target.value)}
                                            placeholder="ราคา/หน่วย"
                                            className="w-full px-2.5 py-1.5 border border-zinc-300 rounded text-xs font-mono text-right focus:border-zinc-900 focus:outline-none bg-white"
                                        />
                                    </div>
                                    <div className="w-24 text-right font-mono font-bold text-xs text-zinc-900 pr-1">
                                        ฿{(Number(item.quantity || 1) * Number(item.price || 0)).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleRemoveItem(idx)}
                                        className="p-1 text-zinc-400 hover:text-red-600 transition-colors cursor-pointer"
                                        title="ลบรายการ"
                                    >
                                        <Trash2 size={15} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Calculations & WHT Section */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {/* Adjustments & WHT */}
                        <div className="bg-white border border-[#D1D1CD] rounded-xl p-4 space-y-3 shadow-sm">
                            <span className="font-mono font-bold text-xs uppercase tracking-wider text-zinc-800 block border-b border-zinc-200 pb-2">
                                ส่วนลด & ภาษีหัก ณ ที่จ่าย
                            </span>

                            <div className="flex justify-between items-center">
                                <label className="font-mono text-xs text-zinc-600">หักส่วนลด:</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={discountAmount}
                                    onChange={(e) => setDiscountAmount(Number(e.target.value) || 0)}
                                    className="w-28 px-2.5 py-1 border border-zinc-300 rounded text-xs font-mono text-right focus:border-zinc-900 focus:outline-none"
                                />
                            </div>

                            <div className="flex justify-between items-center">
                                <div>
                                    <label className="font-mono text-xs text-zinc-600 block">ภาษีหัก ณ ที่จ่าย:</label>
                                    <span className="text-[10px] text-zinc-400 font-mono">(กรณีนิติบุคคลหัก ณ ที่จ่าย)</span>
                                </div>
                                <select
                                    value={whtRate}
                                    onChange={(e) => setWhtRate(Number(e.target.value) || 0)}
                                    className="w-28 px-2 py-1 border border-zinc-300 rounded text-xs font-mono text-right focus:border-zinc-900 focus:outline-none bg-white"
                                >
                                    <option value="0">0% (ไม่หัก)</option>
                                    <option value="1">1% (ขนส่ง)</option>
                                    <option value="2">2% (โฆษณา)</option>
                                    <option value="3">3% (บริการ)</option>
                                    <option value="5">5% (ค่าเช่า)</option>
                                </select>
                            </div>

                            <div className="flex justify-between items-center">
                                <label className="font-mono text-xs text-zinc-600">ช่องทางชำระเงิน:</label>
                                <select
                                    value={paymentMethod}
                                    onChange={(e) => setPaymentMethod(e.target.value)}
                                    className="w-36 px-2 py-1 border border-zinc-300 rounded text-xs font-mono focus:border-zinc-900 focus:outline-none bg-white"
                                >
                                    <option value="CASH">เงินสด</option>
                                    <option value="QR">โอนเงิน QR Transfer</option>
                                    <option value="CREDIT">บัตรเครดิต</option>
                                </select>
                            </div>

                            <div>
                                <label className="font-mono text-[10px] text-zinc-500 uppercase block mb-1">
                                    หมายเหตุท้ายเอกสาร:
                                </label>
                                <input
                                    type="text"
                                    value={notes}
                                    onChange={(e) => setNotes(e.target.value)}
                                    placeholder="เช่น งานเลี้ยงสังสรรค์บริษัท / โต๊ะ T-04"
                                    className="w-full px-2.5 py-1 border border-zinc-300 rounded text-xs focus:border-zinc-900 focus:outline-none"
                                />
                            </div>
                        </div>

                        {/* Live Summary Box */}
                        <div className="bg-[#1A1A1A] text-white rounded-xl p-4 sm:p-5 flex flex-col justify-between shadow-sm font-mono">
                            <div className="space-y-2 border-b border-zinc-700 pb-3 text-xs">
                                <div className="flex justify-between text-zinc-400">
                                    <span>ยอดรวมสินค้า:</span>
                                    <span>฿{totals.subtotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                                </div>
                                {totals.discountAmount > 0 && (
                                    <div className="flex justify-between text-amber-400">
                                        <span>ส่วนลด:</span>
                                        <span>-฿{totals.discountAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                )}
                                {isDocVat && (
                                    <>
                                        <div className="flex justify-between text-zinc-400">
                                            <span>มูลค่าก่อนภาษี:</span>
                                            <span>฿{totals.preVatAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                                        </div>
                                        <div className="flex justify-between text-emerald-400 font-bold">
                                            <span>ภาษีมูลค่าเพิ่ม 7% (VAT):</span>
                                            <span>฿{totals.vatAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                                        </div>
                                    </>
                                )}
                                <div className="flex justify-between text-sm font-bold text-white pt-1">
                                    <span>ยอดรวมทั้งสิ้น:</span>
                                    <span className="text-emerald-400 font-black">
                                        ฿{totals.totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                    </span>
                                </div>
                                {totals.whtAmount > 0 && (
                                    <div className="flex justify-between text-xs text-amber-300">
                                        <span>หัก ณ ที่จ่าย {totals.whtRate}%:</span>
                                        <span>-฿{totals.whtAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                                    </div>
                                )}
                            </div>

                            <div className="mt-3">
                                <span className="text-[9px] text-zinc-400 block uppercase">
                                    จำนวนเงินตัวอักษร:
                                </span>
                                <div className="text-xs text-amber-200 font-bold mt-0.5 leading-snug">
                                    ({bahtWords})
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Correcting an issued document = cancel it and issue a new number, with a reason */}
                {isReissue && (
                    <div className="px-4 py-3 bg-white border-t border-[#D1D1CD] shrink-0">
                        <label htmlFor="reissue-reason" className="block text-xs font-bold text-[var(--color-ink)] mb-1">
                            เหตุผลที่แก้ไข (ใบเดิม {existingInvoice.invoice_number} จะถูกยกเลิก และออกเลขใหม่แทน)
                        </label>
                        <input
                            id="reissue-reason"
                            ref={reasonInputRef}
                            type="text"
                            value={reissueReason}
                            onChange={(e) => { setReissueReason(e.target.value); setReasonMissing(false); }}
                            placeholder="เช่น แก้ชื่อบริษัทผู้ซื้อ / แก้ที่อยู่"
                            aria-invalid={reasonMissing}
                            aria-describedby={reasonMissing ? 'reissue-reason-error' : undefined}
                            className={`w-full border bg-[var(--color-paper)] px-3 py-2 text-base text-[var(--color-ink)] focus:outline-none ${reasonMissing ? 'border-[var(--error-red)]' : 'border-[var(--color-rule)] focus:border-[var(--color-ink)]'}`}
                        />
                        {reasonMissing && (
                            <p id="reissue-reason-error" role="alert" className="mt-1 text-sm leading-normal text-[var(--error-red)]">
                                พิมพ์เหตุผลสั้น ๆ ในช่องนี้ก่อน แล้วกดบันทึกอีกครั้ง
                            </p>
                        )}
                    </div>
                )}

                {/* Footer Toolbar */}
                <div className="p-4 bg-white border-t border-[#D1D1CD] flex flex-wrap items-center justify-between gap-3 shrink-0">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2.5 border border-zinc-300 hover:bg-zinc-100 text-zinc-700 rounded-lg font-mono font-bold text-xs transition-colors cursor-pointer"
                    >
                        ยกเลิก
                    </button>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleSaveInvoice(true)}
                            className="px-4 py-2.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg font-mono font-bold text-xs transition-colors flex items-center gap-1.5 cursor-pointer shadow-md disabled:opacity-50"
                        >
                            <Printer size={15} />
                            <span>บันทึกและพิมพ์เอกสาร</span>
                        </button>

                        <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleSaveInvoice(false)}
                            className="px-5 py-2.5 bg-[#1A1A1A] hover:bg-black text-white rounded-lg font-mono font-bold text-xs transition-colors flex items-center gap-1.5 cursor-pointer shadow-md disabled:opacity-50"
                        >
                            <Save size={15} />
                            <span>{saving ? 'กำลังบันทึก...' : (isReissue ? 'ยกเลิกใบเดิมและออกใบใหม่' : 'บันทึกเอกสาร')}</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* Sub-modal: Select from POS Receipts */}
            {showReceiptPicker && (
                <ReceiptPickerModal
                    currentSelectedId={linkedBooking?.id}
                    onSelectReceipt={handleSelectReceipt}
                    onClose={() => setShowReceiptPicker(false)}
                />
            )}
        </div>
    );
}
