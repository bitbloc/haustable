import React, { useState, useEffect, useRef } from 'react';
import { 
    X, 
    Camera, 
    Check, 
    Loader2, 
    Key, 
    ZoomIn, 
    RotateCcw,
    RotateCw,
    Sparkles,
    ShieldCheck,
    FileText,
    AlertTriangle,
    Upload
} from 'lucide-react';
import { supabase } from '../../../lib/supabaseClient';
import { EXPENSE_CATEGORIES, VENDOR_PRESETS } from '../../../utils/expenseConstants';
import { 
    scanReceiptWithGemini, 
    rotateImageBase64,
    saveGeminiApiKey, 
    GEMINI_SUPPORTED_MODELS, 
    getGeminiPreferredModel, 
    saveGeminiPreferredModel 
} from '../../../utils/geminiOcrHelper';
import { 
    parseReceiptUrls, 
    joinReceiptUrls, 
    compressImageFile,
    uploadReceiptToStorage,
    isPdfFile,
    readFileAsDataUrl,
    pdfFileToPageImages,
    MAX_PDF_BYTES,
    MAX_PDF_PAGES
} from '../../../utils/receiptImageHelper';
import { checkDuplicateExpense } from '../../../utils/duplicateDetector';
import { toBangkokDateKey } from '../../../utils/thaiTaxHelper';
import { saveLocalCopy, readLocalCopy } from '../../../utils/localCopy';
import { toast } from 'sonner';

export default function ExpenseModal({ 
    existingExpense = null, 
    onClose, 
    onSaveSuccess 
}) {
    const [expenseDate, setExpenseDate] = useState(
        existingExpense?.expense_date || toBangkokDateKey(new Date())
    );
    const [category, setCategory] = useState(existingExpense?.category || 'raw_material');
    const [title, setTitle] = useState(existingExpense?.title || 'ซื้อวัตถุดิบ Makro');
    const [vendorName, setVendorName] = useState(existingExpense?.vendor_name || 'Siam Makro');
    const [vendorTaxId, setVendorTaxId] = useState(existingExpense?.vendor_tax_id || '');
    const [docType, setDocType] = useState(existingExpense?.doc_type || 'tax_invoice');
    const [amount, setAmount] = useState(existingExpense?.amount ? String(existingExpense.amount) : '');
    const [vatIncluded, setVatIncluded] = useState(existingExpense?.vat_included ?? true);
    const [paymentMethod, setPaymentMethod] = useState(existingExpense?.payment_method || 'TRANSFER');
    const [receiptImage, setReceiptImage] = useState(existingExpense?.receipt_image_url || null);
    const [notes, setNotes] = useState(existingExpense?.notes || '');
    const [saving, setSaving] = useState(false);

    // AI OCR States
    const [isAiScanning, setIsAiScanning] = useState(false);
    const [aiScannedSuccess, setAiScannedSuccess] = useState(false);
    const [aiConfidence, setAiConfidence] = useState(null);
    const [showApiKeyModal, setShowApiKeyModal] = useState(false);
    const [apiKeyInput, setApiKeyInput] = useState('');
    const [geminiModel, setGeminiModel] = useState('gemini-4-argon');
    const [autoScanEnabled, setAutoScanEnabled] = useState(true);
    const [imagePreviewZoom, setImagePreviewZoom] = useState(false);
    const [zoomPageIndex, setZoomPageIndex] = useState(0);
    const [compareImage, setCompareImage] = useState(null);
    const [conversionNotice, setConversionNotice] = useState(null);
    const [existingExpensesList, setExistingExpensesList] = useState(() => {
        try {
            const local = localStorage.getItem('onhaus_store_expenses');
            return local ? JSON.parse(local) : [];
        } catch {
            return [];
        }
    });

    const fileInputRef = useRef(null);
    const cameraInputRef = useRef(null);

    // Rotate Image (90 degrees clockwise) and auto re-scan
    const handleRotateImage = async (degrees = 90) => {
        if (!receiptImage) return;
        try {
            const imagesList = parseReceiptUrls(receiptImage);
            if (imagesList.length === 0) return;
            
            toast.info(`กำลังหมุนภาพ ${degrees}°...`);
            const rotatedList = await Promise.all(
                imagesList.map(img => rotateImageBase64(img, degrees))
            );
            const newCombined = joinReceiptUrls(rotatedList);
            setReceiptImage(newCombined);
            toast.success(`หมุนภาพเรียบร้อย กำลังสแกน OCR ใหม่...`);
            
            // Auto re-scan rotated image
            handleAiScan(rotatedList);
        } catch (err) {
            console.error('Rotate image error:', err);
            toast.error('ไม่สามารถหมุนภาพได้: ' + err.message);
        }
    };

    // Initial preferred model & fresh expenses load
    useEffect(() => {
        let isMounted = true;
        getGeminiPreferredModel().then(m => {
            if (isMounted && m) setGeminiModel(m);
        });

        // Load fresh expenses from Supabase to ensure real-time duplicate detection
        supabase.from('store_expenses').select('*').then(({ data }) => {
            if (isMounted && data) {
                setExistingExpensesList(data);
            }
        });

        return () => { isMounted = false; };
    }, []);

    // Duplicate Detection Calculation
    const duplicateCheckResult = React.useMemo(() => {
        return checkDuplicateExpense({
            id: existingExpense?.id,
            amount,
            expense_date: expenseDate,
            vendor_name: vendorName,
            title,
            notes
        }, existingExpensesList);
    }, [existingExpense, amount, expenseDate, vendorName, title, notes, existingExpensesList]);

    // Keyboard Shortcuts (Escape to close, Ctrl+Enter to save)
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (imagePreviewZoom) {
                    setImagePreviewZoom(false);
                } else if (showApiKeyModal) {
                    setShowApiKeyModal(false);
                } else {
                    onClose();
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [imagePreviewZoom, showApiKeyModal, onClose]);

    // Handle Category change & autofill smart defaults
    const handleSelectCategory = (catId) => {
        setCategory(catId);
        const matched = EXPENSE_CATEGORIES.find(c => c.id === catId);
        if (matched && !existingExpense) {
            setTitle(matched.shortLabel || matched.label);
            if (matched.defaultVendor) setVendorName(matched.defaultVendor);
            if (matched.defaultDoc) setDocType(matched.defaultDoc);
        }
    };

    // AI Scan Function
    const handleAiScan = async (imageToScan = receiptImage) => {
        if (!imageToScan) {
            toast.warning('กรุณาถ่ายรูปหรืออัปโหลดใบเสร็จก่อนเริ่มสแกน');
            return;
        }

        const imagesParam = parseReceiptUrls(imageToScan);
        if (imagesParam.length === 0) {
            toast.warning('ไม่พบรูปภาพใบเสร็จ');
            return;
        }

        setIsAiScanning(true);
        setAiScannedSuccess(false);

        try {
            const data = await scanReceiptWithGemini(imagesParam, geminiModel);
            
            // Auto-fill all fields
            if (data.title) setTitle(data.title);
            if (data.amount && !isNaN(Number(data.amount))) setAmount(String(data.amount));
            if (data.expense_date) setExpenseDate(data.expense_date);
            if (data.category) setCategory(data.category);
            if (data.vendor_name) setVendorName(data.vendor_name);
            if (data.vendor_tax_id) setVendorTaxId(data.vendor_tax_id);
            if (data.doc_type) setDocType(data.doc_type);
            if (typeof data.vat_included === 'boolean') setVatIncluded(data.vat_included);
            if (data.payment_method) setPaymentMethod(data.payment_method);
            if (data.notes) setNotes(data.notes);
            if (data.confidence) setAiConfidence(Math.round(data.confidence * 100));

            if (data.conversion) {
                setConversionNotice(data.conversion);
                toast.success(`AI: แปลงค่าเงิน ${data.conversion.currency} เป็นบาทสำเร็จ: ฿${Number(data.amount || 0).toLocaleString()} (เรท ~${data.conversion.rate})`);
            } else {
                setConversionNotice(null);
                toast.success(`AI อ่านบิลสำเร็จ: ${data.vendor_name || 'บิล'} ฿${Number(data.amount || 0).toLocaleString()}`);
            }

            setAiScannedSuccess(true);
        } catch (err) {
            if (err.message === 'MISSING_API_KEY') {
                setShowApiKeyModal(true);
            } else {
                toast.error('AI Scan Error: ' + err.message);
            }
        } finally {
            setIsAiScanning(false);
        }
    };

    // Save API Key and Retry Scan
    const handleSaveApiKeyAndScan = async () => {
        if (!apiKeyInput.trim()) {
            toast.error('กรุณาระบุ Gemini API Key');
            return;
        }
        try {
            await saveGeminiApiKey(apiKeyInput.trim());
        } catch (err) {
            toast.error('บันทึก Gemini API Key ไม่สำเร็จ: ' + (err.message || err));
            return;
        }
        setApiKeyInput('');
        toast.success('บันทึก Gemini API Key เรียบร้อย');
        setShowApiKeyModal(false);
        if (receiptImage) {
            handleAiScan(receiptImage);
        }
    };

    // Handle Image Upload / Compression (Supports Multiple Images / Multi-Page)
    const handleImageUpload = async (e) => {
        const files = Array.from(e.target.files || []);
        if (files.length === 0) return;

        const tooBig = files.find(f => isPdfFile(f) && f.size > MAX_PDF_BYTES);
        if (tooBig) {
            toast.error(`ไฟล์ PDF ใหญ่เกิน ${MAX_PDF_BYTES / 1024 / 1024} MB: ${tooBig.name}`);
            if (e.target) e.target.value = '';
            return;
        }

        try {
            // 1. Photos are compressed; PDF pages are rendered to JPEGs, so they are stored and
            //    shown like photos. The AI reads the original PDF (text layer) instead of its pages.
            const compressedResults = [];
            const ocrSources = [];
            let pdfPagesCut = false;
            for (const file of files) {
                if (isPdfFile(file)) {
                    const { pages, totalPages } = await pdfFileToPageImages(file, 1800, 0.90);
                    if (totalPages > MAX_PDF_PAGES) pdfPagesCut = true;
                    compressedResults.push(...pages);
                    ocrSources.push(await readFileAsDataUrl(file, 'application/pdf'));
                } else {
                    const r = await compressImageFile(file, 1800, 0.90);
                    compressedResults.push(r);
                    ocrSources.push(r.base64);
                }
            }

            const base64List = compressedResults.map(r => r.base64);
            const initialCombined = joinReceiptUrls(base64List);
            setReceiptImage(initialCombined);
            setZoomPageIndex(0);
            toast.success(`แนบเอกสาร ${base64List.length} แผ่นเรียบร้อย`);
            if (pdfPagesCut) {
                toast.info(`PDF ยาวเกิน ${MAX_PDF_PAGES} หน้า เก็บไว้เฉพาะ ${MAX_PDF_PAGES} หน้าแรก`);
            }

            // 2. Auto Trigger AI Scan if enabled
            if (autoScanEnabled && !existingExpense) {
                handleAiScan(ocrSources);
            }

            // 3. Concurrently upload to Supabase Storage in background for persistent public URLs
            Promise.all(compressedResults.map(r => uploadReceiptToStorage(r.blob))).then(uploadedUrls => {
                const validUrls = uploadedUrls.filter(Boolean);
                if (validUrls.length === compressedResults.length) {
                    setReceiptImage(joinReceiptUrls(validUrls));
                }
            }).catch(err => {
                console.warn('Storage background upload non-fatal:', err);
            });
        } catch (err) {
            console.error('Image upload error:', err);
            toast.error('เกิดข้อผิดพลาดในการโหลดรูปภาพ: ' + err.message);
        }
    };

    // Save Expense
    const handleSave = async () => {
        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            toast.error('กรุณาระบุจำนวนเงินที่ถูกต้อง');
            return;
        }
        if (!title.trim()) {
            toast.error('กรุณาระบุชื่อรายการค่าใช้จ่าย');
            return;
        }

        // Duplicate Warning Confirmation
        if (duplicateCheckResult?.isDuplicate && duplicateCheckResult.confidence === 'HIGH') {
            const proceed = window.confirm(`ระบบตรวจพบบิลซ้ำที่เคยบันทึกไว้แล้ว:\n\n${duplicateCheckResult.reason}\n\nคุณแน่ใจหรือไม่ว่าต้องการบันทึกรายการนี้ซ้ำอีกครั้ง?`);
            if (!proceed) return;
        }

        setSaving(true);
        try {
            let vatVal = 0;
            // Input VAT exists only on a full tax invoice; a cash bill or slip has none to claim
            if (vatIncluded && docType === 'tax_invoice') {
                vatVal = parseFloat(((numAmount * 7) / 107).toFixed(2));
            }

            const payload = {
                expense_date: expenseDate,
                title: title.trim(),
                category,
                vendor_name: vendorName.trim() || 'ไม่ระบุ',
                vendor_tax_id: vendorTaxId.replace(/\D/g, ''),
                doc_type: docType,
                amount: numAmount,
                vat_included: vatIncluded,
                vat_amount: vatVal,
                receipt_image_url: receiptImage,
                payment_method: paymentMethod,
                notes: notes.trim()
            };

            // 1. Save to the database. If it fails, say so: an expense kept only in this
            // browser never reaches the ledger, the tax reports or the other devices.
            let savedRecord;
            const isUpdate = existingExpense?.id && !String(existingExpense.id).startsWith('local_');
            const { data, error } = isUpdate
                ? await supabase.from('store_expenses').update(payload).eq('id', existingExpense.id).select().single()
                : await supabase.from('store_expenses').insert([payload]).select().single();
            if (error || !data) throw new Error(error?.message || 'บันทึกลงฐานข้อมูลไม่สำเร็จ');
            savedRecord = data;

            // 2. LocalStorage Sync
            const localList = readLocalCopy('onhaus_store_expenses', []);
            const existingIdx = localList.findIndex(e => e.id === savedRecord.id);
            if (existingIdx >= 0) {
                localList[existingIdx] = savedRecord;
            } else {
                localList.unshift(savedRecord);
            }
            saveLocalCopy('onhaus_store_expenses', localList);

            toast.success(`บันทึกค่าใช้จ่าย ฿${numAmount.toLocaleString()} เรียบร้อย`);
            if (onSaveSuccess) onSaveSuccess(savedRecord);
        } catch (err) {
            toast.error('เกิดข้อผิดพลาดในการบันทึก: ' + err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/75 backdrop-blur-xs p-2 sm:p-4 md:p-6 overflow-y-auto font-sans">
            <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-none shadow-2xl w-full max-w-5xl max-h-[95vh] flex flex-col overflow-hidden text-[var(--color-ink)]">
                
                {/* 1. Structural Brutalist Header */}
                <div className="bg-[var(--color-ink)] text-[var(--color-paper)] px-4 py-3 sm:px-6 flex items-center justify-between border-b border-[var(--color-rule)] shrink-0">
                    <div className="flex items-center gap-3">
                        <div className="tabular-nums text-xs font-bold px-2 py-0.5 bg-[var(--color-accent)] text-[var(--color-paper)]">
                            ค่าใช้จ่าย
                        </div>
                        <div>
                            <div className="flex items-center gap-2">
                                <h2 className="tabular-nums font-bold text-sm  ">
                                    {existingExpense ? 'แก้ไขค่าใช้จ่าย' : 'บันทึกค่าใช้จ่ายและใบเสร็จ'}
                                </h2>
                                <span className="tabular-nums text-xs text-[var(--color-muted)]">
                                    // {isAiScanning ? 'กำลังอ่านใบเสร็จ…' : aiScannedSuccess ? `ความมั่นใจ ${aiConfidence}%` : 'พร้อม'}
                                </span>
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setShowApiKeyModal(true)}
                            className="tabular-nums text-xs font-bold px-2.5 py-1 text-[var(--color-paper)]/80 hover:text-[var(--color-paper)] border border-white/20 hover:border-white/40 transition-colors"
                        >
                            ตั้งค่า AI
                        </button>
                        <button 
                            onClick={onClose} 
                            className="p-1 text-[var(--color-paper)]/70 hover:text-[var(--color-paper)] transition-colors cursor-pointer"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                {/* 2. Split Workspace: Optical Chamber (Left) + Structured Ledger (Right) */}
                <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[var(--color-rule)]">
                    
                    {/* LEFT CHAMBER: Optical Scanner & Receipt Preview (5 Columns) */}
                    <div className="lg:col-span-5 p-4 sm:p-5 bg-[var(--color-paper-2)] flex flex-col justify-between space-y-4">
                        <div className="space-y-3">
                            {/* Viewport Header */}
                            <div className="flex items-center justify-between tabular-nums text-xs pb-1 border-b border-[var(--color-rule)]">
                                <span className="font-bold text-[var(--color-neutral)] flex items-center gap-1.5">
                                    <Camera size={12} />
                                    รูปใบเสร็จ
                                </span>
                                <div className="flex items-center gap-2">
                                    {receiptImage && (
                                        <button
                                            type="button"
                                            onClick={() => handleRotateImage(90)}
                                            title="หมุนภาพ 90 องศาตามเข็มนาฬิกา (สำหรับบิลแนวนอน)"
                                            className="px-2 py-0.5 border border-[var(--color-rule)] hover:border-[var(--color-ink)] bg-[var(--color-paper)] text-[var(--color-ink)] tabular-nums text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors "
                                        >
                                            <RotateCw size={11} className="text-[var(--color-accent)]" />
                                            <span>หมุน 90°</span>
                                        </button>
                                    )}
                                    <label className="flex items-center gap-1 cursor-pointer text-[var(--color-neutral)] hover:text-[var(--color-ink)]">
                                        <input
                                            type="checkbox"
                                            checked={autoScanEnabled}
                                            onChange={(e) => setAutoScanEnabled(e.target.checked)}
                                            className="accent-[var(--color-accent)] w-3 h-3"
                                        />
                                        <span>อ่านอัตโนมัติ</span>
                                    </label>
                                </div>
                            </div>

                            {/* Scanning Viewport */}
                            {receiptImage ? (() => {
                                const parsedUrls = parseReceiptUrls(receiptImage);
                                const primaryUrl = parsedUrls[0];
                                return (
                                    <div className="relative border border-[var(--color-rule)] bg-black/5 aspect-[4/5] w-full flex items-center justify-center overflow-hidden group">
                                        <img 
                                            src={primaryUrl} 
                                            alt="Receipt Attachment" 
                                            className="w-full h-full object-contain cursor-zoom-in"
                                            onClick={() => {
                                                setZoomPageIndex(0);
                                                setImagePreviewZoom(true);
                                            }}
                                        />

                                        {parsedUrls.length > 1 && (
                                            <div className="absolute top-2 left-2 bg-black/80 text-[var(--color-paper)] tabular-nums text-[11px] font-bold px-2 py-0.5 border border-white/20">
                                                ชุด {parsedUrls.length} แผ่น
                                            </div>
                                        )}

                                        {/* Optical Scanning Sweep Animation */}
                                        {isAiScanning && (
                                            <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[var(--color-accent)]/30 to-transparent border-y-2 border-[var(--color-accent)] pointer-events-none flex items-center justify-center">
                                                <div className="bg-black/80 text-[var(--color-paper)] tabular-nums text-xs font-bold px-3 py-1 tracking-widest flex items-center gap-2 shadow-2xl">
                                                    <Loader2 size={13} className="animate-spin text-[var(--color-accent)]" />
                                                    <span>กำลังอ่านด้วย AI…</span>
                                                </div>
                                            </div>
                                        )}

                                        {/* Overlay Actions */}
                                        {!isAiScanning && (
                                            <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-1 p-1 bg-black/80 backdrop-blur-xs shadow-lg">
                                                <div className="flex items-center gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setZoomPageIndex(0);
                                                            setImagePreviewZoom(true);
                                                        }}
                                                        className="px-2 py-1 text-xs tabular-nums font-bold text-[var(--color-paper)] hover:text-[var(--color-accent)] flex items-center gap-1 transition-colors cursor-pointer"
                                                    >
                                                        <ZoomIn size={12} />
                                                        <span>ขยาย</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRotateImage(90)}
                                                        title="หมุนภาพ 90 องศา (สำหรับบิลแนวนอน)"
                                                        className="px-2 py-1 text-xs tabular-nums font-bold text-amber-300 hover:text-amber-100 flex items-center gap-1 transition-colors cursor-pointer"
                                                    >
                                                        <RotateCw size={11} />
                                                        <span>หมุน 90°</span>
                                                    </button>
                                                </div>
                                                <div className="flex items-center gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleAiScan()}
                                                        className="px-2.5 py-1 text-xs tabular-nums font-bold bg-[var(--color-accent)] text-[var(--color-paper)] hover:bg-[var(--color-accent-dark)] flex items-center gap-1 transition-colors cursor-pointer"
                                                    >
                                                        <Sparkles size={11} />
                                                        <span>อ่านใหม่</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => fileInputRef.current?.click()}
                                                        className="px-2 py-1 text-xs tabular-nums font-bold text-[var(--color-neutral)] hover:text-[var(--color-paper)] border border-white/20 transition-colors cursor-pointer"
                                                    >
                                                        เปลี่ยนรูป
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })() : (
                                <div className="border-2 border-dashed border-[var(--color-rule)] hover:border-[var(--color-ink)] transition-colors aspect-[4/5] w-full flex flex-col items-center justify-center gap-3 bg-[var(--color-paper)] p-5 text-center">
                                    <div className="w-12 h-12 border border-[var(--color-rule)] flex items-center justify-center text-[var(--color-neutral)]">
                                        <Camera size={22} />
                                    </div>
                                    <div>
                                        <span className="tabular-nums text-xs font-bold text-[var(--color-ink)] block ">
                                            ถ่ายรูปหรือวางไฟล์ใบเสร็จ
                                        </span>
                                        <span className="tabular-nums text-xs text-[var(--color-muted)] mt-1 block">
                                            Makro น้ำมัน ค่าน้ำค่าไฟ หรือสลิป (แนวตั้งหรือแนวนอนก็ได้)
                                        </span>
                                    </div>

                                    {/* Action Buttons */}
                                    <div className="flex flex-wrap items-center justify-center gap-2 pt-2 w-full max-w-xs">
                                        <button
                                            type="button"
                                            onClick={() => cameraInputRef.current?.click()}
                                            className="flex-1 min-w-[110px] px-3 py-2 bg-[var(--color-ink)] hover:bg-[var(--color-ink)] text-[var(--color-paper)] tabular-nums text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all "
                                        >
                                            <Camera size={13} />
                                            <span>ถ่ายรูป</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => fileInputRef.current?.click()}
                                            className="flex-1 min-w-[110px] px-3 py-2 bg-[var(--color-paper)] border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-[var(--color-ink)] tabular-nums text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all "
                                        >
                                            <Upload size={13} />
                                            <span>เลือกไฟล์</span>
                                        </button>
                                    </div>

                                    <div className="tabular-nums text-xs text-[var(--color-accent)] font-bold border-t border-[var(--color-rule)] pt-2 mt-1">
                                        AI แยกหมวดและหมุนรูปให้อัตโนมัติ
                                    </div>
                                </div>
                            )}

                            {/* Standard File Inputs (Gallery & Native Camera) */}
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/*,application/pdf"
                                multiple
                                onChange={handleImageUpload}
                                className="hidden"
                            />
                            <input
                                ref={cameraInputRef}
                                type="file"
                                accept="image/*"
                                capture="environment"
                                onChange={handleImageUpload}
                                className="hidden"
                            />
                        </div>

                        {/* Telemetry / Readout Strip */}
                        <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-rule)] tabular-nums text-xs space-y-1.5">
                            <div className="flex justify-between text-[var(--color-neutral)]">
                                <span>อ้างอิงกฎหมาย:</span>
                                <span className="font-bold text-[var(--color-ink)]">ม.86/4 และ ม.105</span>
                            </div>
                            <div className="flex justify-between text-[var(--color-neutral)]">
                                <span>บีบอัดรูป:</span>
                                <span className="font-bold text-[var(--color-ink)]">JPG</span>
                            </div>
                            {aiScannedSuccess && (
                                <div className="flex justify-between text-[var(--color-emerald)] font-bold pt-1 border-t border-[var(--color-rule)]">
                                    <span>AI แยกหมวด:</span>
                                    <span>อ่านสำเร็จ</span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* RIGHT CHAMBER: Structured Input Ledger (7 Columns) */}
                    <div className="lg:col-span-7 p-4 sm:p-6 bg-[var(--color-paper)] space-y-5">
                        
                        {/* Section Tag */}
                        <div className="flex items-center justify-between border-b border-[var(--color-rule)] pb-2">
                            <span className="tabular-nums text-xs font-bold text-[var(--color-neutral)]">
                                รายละเอียดค่าใช้จ่าย
                            </span>
                            {docType === 'tax_invoice' && (
                                <span className="tabular-nums text-[11px] font-bold px-1.5 py-0.5 bg-[var(--color-ink)] text-[var(--color-paper)]">
                                    ใบกำกับภาษีเต็มรูป (เกรด A)
                                </span>
                            )}
                        </div>

                        {/* Amount & Date Hero Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                            <div className="sm:col-span-7 border border-[var(--color-rule)] p-3 bg-[var(--color-paper-2)]">
                                <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                    จำนวนเงิน (บาท) *
                                </label>
                                <div className="relative flex items-center">
                                    <span className="tabular-nums font-black text-xl text-[var(--color-ink)] mr-2 select-none">฿</span>
                                    <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        value={amount}
                                        onChange={(e) => setAmount(e.target.value)}
                                        placeholder="0.00"
                                        autoFocus
                                        className="w-full bg-transparent border-none tabular-nums font-black text-2xl text-[var(--color-ink)] focus:outline-none placeholder:text-[var(--color-neutral)]"
                                    />
                                </div>
                                {conversionNotice && (
                                    <div className="mt-2 pt-1.5 border-t border-[var(--color-rule)] flex items-center justify-between text-xs tabular-nums text-[var(--color-accent)]">
                                        <span>แปลงสกุลเงินอัตโนมัติ:</span>
                                        <span className="font-bold">
                                            {conversionNotice.symbol}{conversionNotice.originalAmount} {conversionNotice.currency} @ ~{conversionNotice.rate} ฿/{conversionNotice.currency}
                                        </span>
                                    </div>
                                )}
                            </div>

                            <div className="sm:col-span-5 border border-[var(--color-rule)] p-3 bg-[var(--color-paper-2)]">
                                <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                    วันที่จ่าย *
                                </label>
                                <input
                                    type="date"
                                    value={expenseDate}
                                    onChange={(e) => setExpenseDate(e.target.value)}
                                    className="w-full bg-transparent border-none tabular-nums font-bold text-xs text-[var(--color-ink)] focus:outline-none pt-1"
                                />
                            </div>
                        </div>

                        {/* Category Selector Grid (Neo-Brutalist Cells) */}
                        <div>
                            <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-2">
                                หมวดค่าใช้จ่าย *
                            </label>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 tabular-nums text-xs">
                                {EXPENSE_CATEGORIES.map((cat, idx) => {
                                    const isSelected = category === cat.id;
                                    return (
                                        <button
                                            key={cat.id}
                                            type="button"
                                            onClick={() => handleSelectCategory(cat.id)}
                                            className={`p-2 text-left border transition-all cursor-pointer flex flex-col justify-between min-h-[46px] ${
                                                isSelected
                                                    ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)] font-bold'
                                                    : 'bg-[var(--color-paper)] text-[var(--color-ink)] border-[var(--color-rule)] hover:bg-[var(--color-paper-2)]'
                                            }`}
                                        >
                                            <span className="text-xs opacity-60">[{String(idx + 1).padStart(2, '0')}]</span>
                                            <span className="truncate">{cat.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Title & Vendor Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                            <div className="sm:col-span-2">
                                <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                    รายการ / คำอธิบาย *
                                </label>
                                <input
                                    type="text"
                                    value={title}
                                    onChange={(e) => setTitle(e.target.value)}
                                    placeholder="เช่น ซื้อเนื้อสัตว์ นม ผักสด Makro สาขาศรีนครินทร์"
                                    className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-xs font-medium focus:border-[var(--color-ink)] focus:outline-none"
                                />
                            </div>

                            {/* Vendor Name & Quick Presets */}
                            <div>
                                <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                    ร้านค้า / ผู้รับเงิน
                                </label>
                                <input
                                    type="text"
                                    value={vendorName}
                                    onChange={(e) => setVendorName(e.target.value)}
                                    placeholder="เช่น Siam Makro, Lotus, ปตท."
                                    className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-xs font-medium focus:border-[var(--color-ink)] focus:outline-none"
                                />
                                <div className="flex flex-wrap gap-1 mt-1.5">
                                    {VENDOR_PRESETS.slice(0, 5).map((v, i) => (
                                        <button
                                            key={i}
                                            type="button"
                                            onClick={() => setVendorName(v)}
                                            className="px-1.5 py-0.5 border border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-neutral)] tabular-nums text-[11px] hover:text-[var(--color-ink)] cursor-pointer"
                                        >
                                            +{v}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Proof Grade & Vendor Tax ID */}
                            <div className="space-y-1.5">
                                <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block">
                                    ประเภทหลักฐานและเลขผู้เสียภาษี
                                </label>
                                <select
                                    value={docType}
                                    onChange={(e) => setDocType(e.target.value)}
                                    className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-xs tabular-nums font-medium focus:border-[var(--color-ink)] focus:outline-none"
                                >
                                    <option value="tax_invoice">เกรด A: ใบกำกับภาษีเต็มรูป</option>
                                    <option value="cash_bill">เกรด B: บิลเงินสด + สลิป</option>
                                    <option value="receipt_voucher">เกรด C: ใบสำคัญรับเงิน</option>
                                    <option value="slip_only">สลิปโอนเงินอย่างเดียว</option>
                                </select>
                                <input
                                    type="text"
                                    maxLength={17}
                                    value={vendorTaxId}
                                    onChange={(e) => setVendorTaxId(e.target.value)}
                                    placeholder="เลขผู้เสียภาษี 13 หลัก เช่น 0105531044471"
                                    className="w-full px-3 py-1.5 bg-[var(--color-paper-2)] border border-[var(--color-rule)] tabular-nums text-xs focus:border-[var(--color-ink)] focus:outline-none"
                                />
                            </div>
                        </div>

                        {/* Payment Method & VAT Toggle */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1 border-t border-[var(--color-rule)]">
                            <div>
                                <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                    วิธีจ่ายเงิน
                                </label>
                                <select
                                    value={paymentMethod}
                                    onChange={(e) => setPaymentMethod(e.target.value)}
                                    className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] tabular-nums text-xs focus:border-[var(--color-ink)] focus:outline-none"
                                >
                                    <option value="TRANSFER">โอนเงิน</option>
                                    <option value="CASH">เงินสด</option>
                                    <option value="CREDIT">บัตรเครดิต</option>
                                </select>
                            </div>

                            <div className="flex items-center pt-4">
                                <label className="flex items-center gap-2 text-xs tabular-nums text-[var(--color-ink)] cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        checked={vatIncluded}
                                        onChange={(e) => setVatIncluded(e.target.checked)}
                                        className="accent-[var(--color-accent)] w-4 h-4"
                                    />
                                    <span>ยอดนี้รวม VAT 7% แล้ว</span>
                                </label>
                            </div>
                        </div>

                        {/* Notes */}
                        <div>
                            <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                รายการในบิล / หมายเหตุ
                            </label>
                            <input
                                type="text"
                                value={notes}
                                onChange={(e) => setNotes(e.target.value)}
                                placeholder="เช่น หมูสามชั้น 2kg, นมสด Meiji 5L, ผักสลัด"
                                className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-xs tabular-nums focus:border-[var(--color-ink)] focus:outline-none"
                            />
                        </div>

                        {/* DUPLICATE DETECTION WARNING BANNER */}
                        {duplicateCheckResult?.isDuplicate && (
                            <div className="p-3.5 bg-amber-500/10 border-2 border-amber-500/40 text-amber-950 tabular-nums text-xs space-y-2 animate-in fade-in">
                                <div className="flex items-center justify-between font-bold text-xs text-amber-900 border-b border-amber-500/20 pb-1.5">
                                    <span className="flex items-center gap-1.5">
                                        <AlertTriangle size={15} className="text-amber-600" />
                                        ตรวจพบบิลซ้ำที่เคยบันทึกไว้แล้ว
                                    </span>
                                    <span className="px-1.5 py-0.5 bg-amber-600 text-[var(--color-paper)] text-[11px] font-bold">
                                        {duplicateCheckResult.confidence} CONFIDENCE
                                    </span>
                                </div>
                                <p className="text-[13px] leading-relaxed text-amber-900">
                                    {duplicateCheckResult.reason}
                                </p>
                                <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                                    {duplicateCheckResult.matchedRecord?.receipt_image_url && (
                                        <button
                                            type="button"
                                            onClick={() => setCompareImage(duplicateCheckResult.matchedRecord.receipt_image_url)}
                                            className="px-2 py-1 bg-amber-200/80 hover:bg-amber-300 text-amber-900 font-bold underline cursor-pointer border border-amber-400"
                                        >
                                            &rarr; กดดูรูปบิลเดิมเทียบกับรูปใหม่
                                        </button>
                                    )}
                                    <span className="text-amber-800 text-xs">
                                        * หากเป็นบิลคนละใบสามารถกดยืนยันบันทึกต่อไปได้
                                    </span>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* 3. Brutalist Action Bar (Footer) */}
                <div className="p-3 sm:px-6 bg-[var(--color-paper-2)] border-t border-[var(--color-rule)] flex items-center justify-between shrink-0 tabular-nums text-xs">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2 border border-[var(--color-rule)] hover:border-[var(--color-ink)] text-[var(--color-neutral)] hover:text-[var(--color-ink)] font-bold transition-colors cursor-pointer text-xs"
                    >
                        ยกเลิก
                    </button>

                    <button
                        type="button"
                        disabled={saving || isAiScanning}
                        onClick={handleSave}
                        className="px-6 py-2 bg-[var(--color-ink)] hover:bg-[var(--color-ink)] text-[var(--color-paper)] font-bold transition-all cursor-pointer shadow-md disabled:opacity-50 flex items-center gap-2 text-xs"
                    >
                        <span>{saving ? 'กำลังบันทึก…' : 'บันทึกค่าใช้จ่าย'}</span>
                    </button>
                </div>
            </div>

            {/* FULL RECEIPT ZOOM INSPECTION MODAL */}
            {imagePreviewZoom && receiptImage && (() => {
                const zoomUrls = parseReceiptUrls(receiptImage);
                return (
                    <div 
                        className="fixed inset-0 z-[220] flex items-center justify-center bg-black/90 p-4 font-sans"
                        onClick={() => setImagePreviewZoom(false)}
                    >
                        <div 
                            className="relative max-w-4xl w-full max-h-[92vh] flex flex-col border border-white/20 bg-[var(--color-ink)] overflow-hidden shadow-2xl"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="p-3 bg-[var(--color-ink)] text-[var(--color-paper)] flex justify-between items-center tabular-nums text-xs border-b border-zinc-800 gap-3">
                                <div className="flex items-center gap-3">
                                    <span className="font-bold">RECEIPT OPTICAL INSPECTION // {vendorName}</span>
                                    {zoomUrls.length > 1 && (
                                        <span className="bg-[var(--color-ink)] text-emerald-400 px-2 py-0.5 text-[11px] font-bold border border-zinc-700">
                                            PAGE {zoomPageIndex + 1} OF {zoomUrls.length}
                                        </span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => handleRotateImage(90)}
                                        className="px-2.5 py-1 bg-[var(--color-ink)] hover:bg-zinc-700 text-amber-300 tabular-nums text-xs font-bold flex items-center gap-1.5 border border-zinc-600 transition-colors cursor-pointer"
                                    >
                                        <RotateCw size={13} />
                                        <span>หมุน 90° (ROTATE)</span>
                                    </button>
                                    <button 
                                        onClick={() => setImagePreviewZoom(false)} 
                                        className="text-[var(--color-neutral)] hover:text-[var(--color-paper)] p-1 cursor-pointer"
                                    >
                                        <X size={18} />
                                    </button>
                                </div>
                            </div>
                            <div className="flex-1 overflow-auto p-4 flex items-center justify-center bg-[var(--color-ink)] relative min-h-[400px]">
                                <img 
                                    src={zoomUrls[zoomPageIndex] || zoomUrls[0]} 
                                    alt={`Zoomed Receipt Page ${zoomPageIndex + 1}`} 
                                    className="max-w-full max-h-[75vh] object-contain shadow-md" 
                                />

                                {zoomUrls.length > 1 && zoomPageIndex > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => setZoomPageIndex(prev => Math.max(0, prev - 1))}
                                        className="absolute left-4 top-1/2 -translate-y-1/2 bg-black/80 hover:bg-[var(--color-ink)] text-[var(--color-paper)] px-3 py-2 border border-white/20 tabular-nums text-xs cursor-pointer shadow-lg"
                                    >
                                        ◀ PREV
                                    </button>
                                )}

                                {zoomUrls.length > 1 && zoomPageIndex < zoomUrls.length - 1 && (
                                    <button
                                        type="button"
                                        onClick={() => setZoomPageIndex(prev => Math.min(zoomUrls.length - 1, prev + 1))}
                                        className="absolute right-4 top-1/2 -translate-y-1/2 bg-black/80 hover:bg-[var(--color-ink)] text-[var(--color-paper)] px-3 py-2 border border-white/20 tabular-nums text-xs cursor-pointer shadow-lg"
                                    >
                                        NEXT ▶
                                    </button>
                                )}
                            </div>

                            {/* Thumbnail Navigation */}
                            {zoomUrls.length > 1 && (
                                <div className="p-2 bg-[var(--color-ink)] border-t border-zinc-800 flex items-center justify-center gap-2 overflow-x-auto">
                                    {zoomUrls.map((url, idx) => (
                                        <button
                                            key={idx}
                                            type="button"
                                            onClick={() => setZoomPageIndex(idx)}
                                            className={`w-12 h-12 border transition-all cursor-pointer overflow-hidden p-0.5 ${
                                                zoomPageIndex === idx
                                                    ? 'border-emerald-400 ring-2 ring-emerald-500/50 scale-105'
                                                    : 'border-zinc-700 opacity-60 hover:opacity-100'
                                            }`}
                                        >
                                            <img src={url} alt={`Thumbnail ${idx + 1}`} className="w-full h-full object-cover" />
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                );
            })()}

            {/* DUPLICATE SIDE-BY-SIDE COMPARISON MODAL */}
            {compareImage && (() => {
                const compUrls = parseReceiptUrls(compareImage);
                const currentUrls = parseReceiptUrls(receiptImage);
                return (
                    <div 
                        className="fixed inset-0 z-[230] flex items-center justify-center bg-black/95 p-4 font-sans text-xs"
                        onClick={() => setCompareImage(null)}
                    >
                        <div 
                            className="relative w-full max-w-5xl max-h-[92vh] flex flex-col border border-zinc-700 bg-[var(--color-ink)] text-[var(--color-paper)] overflow-hidden shadow-2xl"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="p-3.5 bg-[var(--color-ink)] flex justify-between items-center tabular-nums text-xs border-b border-zinc-800">
                                <span className="font-bold flex items-center gap-2 text-amber-400">
                                    <AlertTriangle size={15} />
                                    เปรียบเทียบบิลเดิมกับบิลใหม่
                                </span>
                                <button onClick={() => setCompareImage(null)} className="text-[var(--color-paper)] hover:text-red-400 p-1 cursor-pointer">
                                    <X size={18} />
                                </button>
                            </div>

                            <div className="flex-1 overflow-auto p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                                {/* Left: Previous Saved Receipt */}
                                <div className="border border-zinc-800 bg-[var(--color-ink)] p-3 flex flex-col items-center">
                                    <span className="tabular-nums text-xs text-[var(--color-neutral)] font-bold mb-2">
                                        [1] บิลเดิมที่เคยบันทึกไว้ในระบบ
                                    </span>
                                    <div className="flex-1 flex items-center justify-center w-full min-h-[300px]">
                                        <img src={compUrls[0]} alt="Old Receipt" className="max-w-full max-h-[60vh] object-contain" />
                                    </div>
                                </div>

                                {/* Right: Current Candidate Receipt */}
                                <div className="border border-zinc-800 bg-[var(--color-ink)] p-3 flex flex-col items-center">
                                    <span className="tabular-nums text-xs text-amber-400 font-bold mb-2">
                                        [2] บิลใหม่ที่กำลังสแกน / กรอกอยู่
                                    </span>
                                    <div className="flex-1 flex items-center justify-center w-full min-h-[300px]">
                                        {currentUrls[0] ? (
                                            <img src={currentUrls[0]} alt="New Receipt" className="max-w-full max-h-[60vh] object-contain" />
                                        ) : (
                                            <span className="text-[var(--color-muted)] tabular-nums text-xs">ไม่มีรูปภาพบิลใหม่</span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            <div className="p-3 bg-[var(--color-ink)] border-t border-zinc-800 flex justify-between items-center tabular-nums">
                                <span className="text-[var(--color-neutral)] text-xs">
                                    หากเป็นคนละใบเสร็จ ให้กดปิดหน้าต่างนี้แล้วกด &quot;บันทึกค่าใช้จ่าย&quot; ได้ตามปกติ
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setCompareImage(null)}
                                    className="px-4 py-1.5 bg-amber-500 hover:bg-amber-600 text-[var(--color-ink)] font-bold text-xs cursor-pointer"
                                >
                                    เข้าใจแล้ว / ปิดหน้าต่าง
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* GEMINI API KEY SETUP MODAL */}
            {showApiKeyModal && (
                <div className="fixed inset-0 z-[210] flex items-center justify-center bg-black/85 p-4 font-sans text-xs">
                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] w-full max-w-md p-6 space-y-4 shadow-2xl">
                        <div className="border-b border-[var(--color-rule)] pb-3">
                            <div className="tabular-nums text-xs font-bold text-[var(--color-accent)] ">
                                ตั้งค่า AI อ่านใบเสร็จ
                            </div>
                            <h3 className="tabular-nums font-bold text-sm text-[var(--color-ink)] mt-0.5">
                                Gemini API Key
                            </h3>
                        </div>

                        <p className="text-[12px] text-[var(--color-neutral)] leading-relaxed">
                            ระบบสแกนบิลใช้ Google Gemini Vision AI ซึ่งเปิดให้ใช้งานฟรี 
                            คุณสามารถรับ API Key ได้ทันทีจาก Google AI Studio:
                        </p>

                        <div className="p-3 bg-[var(--color-paper-2)] border border-[var(--color-rule)] tabular-nums text-xs">
                            <a
                                href="https://aistudio.google.com/app/apikey"
                                target="_blank"
                                rel="noreferrer"
                                className="text-[var(--color-accent)] font-bold underline block"
                            >
                                &rarr; ขอ API Key ฟรีที่ aistudio.google.com
                            </a>
                        </div>

                        <div>
                            <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                วาง API Key:
                            </label>
                            <input
                                type="password"
                                value={apiKeyInput}
                                onChange={(e) => setApiKeyInput(e.target.value)}
                                placeholder="AIzaSy..."
                                className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] tabular-nums text-xs focus:border-[var(--color-ink)] focus:outline-none"
                                autoFocus
                            />
                        </div>

                        <div>
                            <label className="tabular-nums text-xs font-bold text-[var(--color-neutral)] block mb-1">
                                รุ่น AI:
                            </label>
                            <select
                                value={geminiModel}
                                onChange={(e) => {
                                    setGeminiModel(e.target.value);
                                    saveGeminiPreferredModel(e.target.value);
                                }}
                                className="w-full px-3 py-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] tabular-nums text-xs focus:border-[var(--color-ink)] focus:outline-none"
                            >
                                {GEMINI_SUPPORTED_MODELS.map(m => (
                                    <option key={m.id} value={m.id}>{m.label}</option>
                                ))}
                            </select>
                            <span className="tabular-nums text-xs text-[var(--color-muted)] mt-1 block">
                                * หากโมเดลที่เลือกไม่พร้อมใช้งาน ระบบจะสลับไปยังโมเดลสำรองให้อัตโนมัติ (Fallback Cascade)
                            </span>
                        </div>

                        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--color-rule)]">
                            <button
                                type="button"
                                onClick={() => setShowApiKeyModal(false)}
                                className="px-4 py-2 border border-[var(--color-rule)] text-[var(--color-neutral)] tabular-nums font-bold text-xs hover:text-[var(--color-ink)] cursor-pointer"
                            >
                                ยกเลิก
                            </button>
                            <button
                                type="button"
                                onClick={handleSaveApiKeyAndScan}
                                className="px-5 py-2 bg-[var(--color-ink)] text-[var(--color-paper)] tabular-nums font-bold text-xs cursor-pointer"
                            >
                                SAVE &amp; SCAN
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
