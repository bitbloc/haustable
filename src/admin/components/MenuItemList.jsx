/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · macrostructure: Workbench · theme: Atelier (Thai Modern OKLCH) */
import React, { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AdminFilterChips, AdminSearch, AdminToolbar } from '../../components/admin/AdminKit'
import { supabase } from '../../lib/supabaseClient'
import { fetchMenuMaterialCost } from '../../utils/menuCost'
import { Plus, Edit2, Trash2, X, Image as ImageIcon, GripVertical, Search, Copy, LayoutGrid, List } from 'lucide-react'
import { DndContext, closestCorners, MouseSensor, TouchSensor, useSensor, useSensors, DragOverlay } from '@dnd-kit/core'
import { arrayMove, SortableContext, rectSortingStrategy, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { toast } from 'sonner'
import { logStaffActivity } from '../../utils/auditLogger'
import { toHHMM, hasSaleWindow, saleWindowLabel, isOutsideSaleWindow, saleWindowFromName, saleWindowError } from '../../utils/menuSaleWindow'

// --- Reusable Rams Confirmation Dialog ---
function ConfirmModal({ isOpen, title, message, confirmText = 'ยืนยัน', cancelText = 'ยกเลิก', isDanger = false, onConfirm, onCancel }) {
    if (!isOpen) return null
    return createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-[10000] flex items-center justify-center p-4">
            <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] max-w-sm w-full p-5 rounded-sm shadow-xl font-sans">
                <h3 className="tabular-nums text-sm font-bold tracking-tight text-[var(--color-ink)]">{title}</h3>
                <p className="text-[13px] text-[var(--color-muted)] font-sans mt-2 whitespace-pre-line leading-relaxed">{message}</p>
                <div className="flex gap-2 mt-5">
                    <button
                        type="button"
                        onClick={onCancel}
                        className="admin-btn h-9 flex-1"
                    >
                        {cancelText}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        className={`flex-1 px-3 py-2 text-xs tabular-nums font-bold rounded-sm transition-colors duration-150 cursor-pointer text-[var(--color-paper)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] ${
                            isDanger
                                ? 'bg-red-700 hover:bg-red-800'
                                : 'bg-[var(--color-ink)] hover:bg-[var(--color-ink)]'
                        }`}
                    >
                        {confirmText}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    )
}

// Tooltip of the quick stock toggle. With a sale window, a manual change lasts until the next opening or closing time.
function stockToggleTitle(item) {
    const isOn = item.is_available !== false
    if (!hasSaleWindow(item)) return isOn ? 'คลิกเพื่อตั้งเป็นของหมด' : 'คลิกเพื่อเปิดขาย'
    const win = saleWindowLabel(item)
    if (isOn) return `เปิดขายตามเวลา ${win} · คลิกเพื่อตั้งเป็นของหมดจนถึงรอบเปิดถัดไป`
    return isOutsideSaleWindow(item)
        ? `นอกเวลาขาย ${win} · ระบบเปิดให้เองเมื่อถึงเวลา คลิกเพื่อเปิดขายเองจนถึงเวลาปิดรอบถัดไป`
        : `ของหมด · ระบบเปิดให้ใหม่รอบถัดไป (${win})`
}

// --- Sortable Item Card Component (Grid Mode) ---
const SortableMenuItem = React.memo(function SortableMenuItem({ 
    item, 
    handleEdit, 
    handleDelete, 
    handleDuplicate,
    handleToggleStock,
    handleTogglePickup, 
    handleToggleRecommended,
    isOverlay = false 
}) {
    const isRecommended = item.is_recommended
    const isOutOfStock = item.is_available === false
    const isOffHours = isOutsideSaleWindow(item)

    const {
        attributes,
        listeners,
        setNodeRef,
        setActivatorNodeRef, 
        transform,
        transition,
        isDragging
    } = useSortable({ 
        id: item.id,
        disabled: false, 
        data: { 
            category_id: item.category_id, 
            category: item.category,
            is_recommended: isRecommended
        }
    })

    const style = {
        transform: CSS.Transform.toString(transform),
        transition, 
        zIndex: isDragging ? 50 : "auto",
        opacity: isDragging ? 0.3 : 1
    }

    // Overlay Render (Dragging Preview)
    if (isOverlay) {
        return (
            <div className="bg-[var(--color-paper)] border-2 border-[var(--brand-plum)] rounded-sm p-3 flex gap-3 shadow-2xl cursor-grabbing select-none z-50 scale-105 w-[320px] md:w-[340px]">
                <div className="w-16 h-16 bg-[var(--color-paper-2)] rounded-sm overflow-hidden shrink-0 border border-[var(--color-rule)]">
                    {item.image_url ? (
                        <img src={item.image_url} alt={item.name} className="w-full h-full object-cover" />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center text-[var(--color-neutral)]"><ImageIcon size={18} /></div>
                    )}
                </div>
                <div className="flex-1 min-w-0 flex flex-col justify-center">
                    <h4 className="font-bold truncate text-sm text-[var(--color-ink)]">{item.name}</h4>
                    <div className="text-[var(--brand-plum)] font-bold text-sm mt-0.5 tabular-nums">฿{item.price}</div>
                </div>
            </div>
        )
    }

    return (
        <div 
            ref={setNodeRef} 
            style={style} 
            className={`bg-[var(--color-paper)] border rounded-lg p-3 flex flex-col gap-3 relative select-none group transition-colors duration-150 cursor-pointer ${
                isOutOfStock 
                    ? 'border-[var(--color-paper-3)] bg-[var(--color-paper-2)]/70 opacity-75' 
                    : 'border-[var(--color-paper-3)] hover:border-[oklch(70%_0.012_348.33)]'
            }`}
            onClick={() => {
                if (!isDragging) handleEdit(item)
            }}
        >
            {/* Left Image & Details */}
            <div className="flex-1 min-w-0 flex gap-3 pointer-events-none">
                {/* Image */}
                <div className="w-16 h-16 sm:w-20 sm:h-20 bg-[var(--color-paper-2)] rounded-sm overflow-hidden shrink-0 relative border border-[var(--color-rule)]">
                    {item.image_url ? (
                        <img src={item.image_url} alt={item.name} className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center text-[var(--color-neutral)]">
                            <ImageIcon size={20} />
                        </div>
                    )}
                    {isOutOfStock && (
                        <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                            <span className={`text-[11px] tabular-nums font-bold text-[var(--color-paper)] px-1 py-0.5 rounded-xs ${isOffHours ? 'bg-[var(--color-ink)]' : 'bg-red-700'}`}>
                                {isOffHours ? 'นอกเวลา' : 'หมด'}
                            </span>
                        </div>
                    )}
                </div>
                
                {/* Text details */}
                <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                    <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <h4 className="font-semibold line-clamp-2 text-sm leading-5 text-[var(--color-ink)]" title={item.name}>
                                {item.name}
                            </h4>
                        </div>
                        <div className="font-semibold text-[var(--color-ink)] text-sm mt-1 tabular-nums">
                            ฿{item.price}
                        </div>
                        <div className="text-xs text-[var(--color-neutral)] line-clamp-1 mt-0.5 font-sans" title={item.description}>
                            {item.description || 'ไม่มีคำอธิบาย'}
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                        <span className="text-[11px] tabular-nums text-[var(--color-muted)] bg-[var(--color-paper-2)] border border-[var(--color-rule)] px-1.5 py-0.5 rounded-xs">
                            {item.menu_categories?.name || item.category || 'ทั่วไป'}
                        </span>
                        {hasSaleWindow(item) && (
                            <span className="text-[11px] tabular-nums text-[var(--brand-plum)] bg-[var(--color-paper)] border border-[var(--brand-plum)] px-1.5 py-0.5 rounded-xs whitespace-nowrap">
                                ตามเวลา {saleWindowLabel(item)}
                            </span>
                        )}
                        {item.remaining_stock !== null && item.remaining_stock !== undefined && (
                            <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-xs border tabular-nums ${
                                item.remaining_stock <= 0
                                    ? 'bg-red-50 text-red-700 border-red-300'
                                    : item.remaining_stock <= 5
                                        ? 'bg-amber-50 text-amber-900 border-amber-300'
                                        : 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)]'
                            }`}>
                                สต็อก: {item.remaining_stock}
                            </span>
                        )}
                        {item.is_drink_stamp_eligible && (
                            <span className="text-[11px] tabular-nums font-bold bg-amber-50 text-amber-900 border border-amber-300 px-1.5 py-0.5 rounded-xs">
                                10 ฟรี 1
                            </span>
                        )}
                    </div>
                </div>
            </div>

            {/* Right Action Column */}
            <div className="flex flex-row-reverse items-center justify-between gap-2 pt-2.5 border-t border-[var(--color-paper-2)]">
                {/* Top Action Icons */}
                <div 
                    className="flex items-center gap-1"
                    onPointerDown={(e) => e.stopPropagation()} 
                    onClick={(e) => e.stopPropagation()}
                >
                    <button 
                        onClick={(e) => {
                            e.stopPropagation()
                            handleDuplicate(item)
                        }} 
                        className="p-1.5 text-[var(--color-neutral)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                        title="คัดลอกเมนูนี้"
                    >
                        <Copy size={14} />
                    </button>
                    <button 
                        onClick={(e) => {
                            e.stopPropagation()
                            handleEdit(item)
                        }} 
                        className="p-1.5 text-[var(--color-neutral)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                        title="แก้ไขเมนู"
                    >
                        <Edit2 size={14} />
                    </button>
                    <button 
                        onClick={(e) => {
                            e.stopPropagation()
                            handleDelete(item.id, item.name)
                        }} 
                        className="p-1.5 text-[var(--color-neutral)] hover:text-red-700 hover:bg-red-50 rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                        title="ลบเมนู"
                    >
                        <Trash2 size={14} />
                    </button>

                    {/* Drag Handle */}
                    <div 
                        ref={setActivatorNodeRef}
                        {...attributes}
                        {...listeners}
                        className="p-1.5 text-[var(--color-neutral)] hover:text-[var(--color-ink)] cursor-grab active:cursor-grabbing hover:bg-[var(--color-paper-2)] rounded-sm transition-colors duration-150 flex items-center justify-center touch-none"
                        style={{ width: '28px', height: '28px', touchAction: 'none' }}
                        title="ลากเพื่อเรียงลำดับ"
                    >
                        <GripVertical size={15} />
                    </div>
                </div>

                {/* Bottom Quick Toggles */}
                <div 
                    className="flex items-center gap-1.5"
                    onPointerDown={(e) => e.stopPropagation()} 
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Quick Recommended Toggle (Silent Update) */}
                    <button
                        onClick={(e) => handleToggleRecommended(e, item)}
                        aria-pressed={isRecommended === true}
                        className={`px-2 py-1 rounded-xs text-xs font-bold border transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] ${
                            isRecommended
                                ? 'bg-[var(--brand-plum)] text-[var(--color-paper)] border-[var(--brand-plum)] hover:bg-[var(--brand-plum)]'
                                : 'bg-[var(--color-paper)] text-[var(--color-muted)] border-[var(--color-rule)] hover:text-[var(--color-ink)] hover:border-[var(--brand-plum)]'
                        }`}
                        title={isRecommended ? 'คลิกเพื่อนำออกจากเมนูแนะนำ' : 'คลิกเพื่อเพิ่มเป็นเมนูแนะนำ'}
                    >
                        {isRecommended ? 'แนะนำอยู่' : 'แนะนำ'}
                    </button>

                    {/* Quick Stock Toggle (Silent Update) */}
                    <button
                        onClick={(e) => handleToggleStock(e, item)}
                        className={`px-2 py-1 rounded-xs text-xs tabular-nums font-bold border transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] ${
                            item.is_available !== false 
                                ? 'bg-[oklch(95%_0.03_150)] text-[oklch(32%_0.08_150)] border-[oklch(85%_0.05_150)] hover:bg-[oklch(92%_0.04_150)]' 
                                : isOffHours
                                    ? 'bg-[var(--color-paper-2)] text-[var(--color-muted)] border-[var(--color-rule)] hover:bg-[var(--color-paper-3)]'
                                    : 'bg-[oklch(95%_0.03_25)] text-[oklch(42%_0.14_25)] border-[oklch(85%_0.06_25)] hover:bg-[oklch(92%_0.04_25)]'
                        }`}
                        title={stockToggleTitle(item)}
                    >
                        {item.is_available !== false ? 'มีของ' : isOffHours ? 'ปิดอยู่' : 'หมด'}
                    </button>

                    {/* Quick Pickup Toggle (Silent Update) */}
                    <button
                        onClick={(e) => handleTogglePickup(e, item)}
                        className={`px-2 py-1 rounded-xs text-xs tabular-nums font-bold border transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] ${
                            item.is_pickup_available !== false 
                                ? 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)] hover:bg-[var(--color-paper-3)]' 
                                : 'bg-[var(--color-paper-2)] text-[var(--color-neutral)] border-[var(--color-rule)]'
                        }`}
                        title="สิทธิ์สั่ง Pick-up ล่วงหน้า"
                    >
                        {item.is_pickup_available !== false ? 'Pick-up' : 'No-Pick'}
                    </button>
                </div>
            </div>
        </div>
    )
})

// --- Sortable Table Row Component (Dense Tabular Mode) ---
const SortableMenuTableRow = React.memo(function SortableMenuTableRow({
    item,
    handleEdit,
    handleDelete,
    handleDuplicate,
    handleToggleStock,
    handleTogglePickup,
    handleToggleRecommended
}) {
    const isOutOfStock = item.is_available === false
    const isOffHours = isOutsideSaleWindow(item)
    const {
        attributes,
        listeners,
        setNodeRef,
        setActivatorNodeRef,
        transform,
        transition,
        isDragging
    } = useSortable({ id: item.id })

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.3 : 1
    }

    return (
        <tr
            ref={setNodeRef}
            style={style}
            onClick={() => handleEdit(item)}
            className={`border-b border-[var(--color-rule)] text-xs tabular-nums hover:bg-[var(--color-paper-2)] transition-colors duration-150 cursor-pointer ${
                isOutOfStock ? 'bg-[var(--color-paper)]/60 text-[var(--color-neutral)]' : 'bg-[var(--color-paper)] text-[var(--color-ink)]'
            }`}
        >
            {/* Drag Handle */}
            <td className="py-2 px-3 w-8 text-center" onClick={e => e.stopPropagation()}>
                <div
                    ref={setActivatorNodeRef}
                    {...attributes}
                    {...listeners}
                    className="p-1 text-[var(--color-neutral)] hover:text-[var(--color-ink)] cursor-grab active:cursor-grabbing hover:bg-[var(--color-paper-2)] rounded-xs inline-flex items-center justify-center touch-none"
                    title="ลากเพื่อเรียงลำดับ"
                >
                    <GripVertical size={14} />
                </div>
            </td>

            {/* Thumbnail */}
            <td className="py-2 px-3 w-12">
                <div className="w-10 h-10 bg-[var(--color-paper-2)] rounded-xs overflow-hidden border border-[var(--color-rule)] flex items-center justify-center shrink-0">
                    {item.image_url ? (
                        <img src={item.image_url} alt="" className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                        <ImageIcon size={14} className="text-[var(--color-neutral)]" />
                    )}
                </div>
            </td>

            {/* Name & Category */}
            <td className="py-2 px-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-bold font-sans text-sm text-[var(--color-ink)] leading-normal">{item.name}</span>
                    {item.is_drink_stamp_eligible && (
                        <span className="text-[11px] tabular-nums font-bold bg-amber-50 text-amber-900 border border-amber-300 px-1 py-0.2 rounded-xs">
                            10 FREE 1
                        </span>
                    )}
                    {hasSaleWindow(item) && (
                        <span className="text-[11px] tabular-nums text-[var(--brand-plum)] border border-[var(--brand-plum)] px-1 py-0.2 rounded-xs whitespace-nowrap">
                            ตามเวลา {saleWindowLabel(item)}
                        </span>
                    )}
                </div>
                <div className="text-xs text-[var(--color-neutral)] font-sans truncate max-w-xs">
                    {item.menu_categories?.name || item.category || 'ทั่วไป'} {item.description && `• ${item.description}`}
                </div>
            </td>

            {/* Price */}
            <td className="py-2 px-3 text-right font-bold text-sm text-[var(--brand-plum)] tabular-nums">
                ฿{item.price}
            </td>

            {/* Stock Count */}
            <td className="py-2 px-3 text-center">
                {item.remaining_stock !== null && item.remaining_stock !== undefined ? (
                    <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-xs border tabular-nums ${
                        item.remaining_stock <= 0
                            ? 'bg-red-50 text-red-700 border-red-300'
                            : item.remaining_stock <= 5
                                ? 'bg-amber-50 text-amber-900 border-amber-300'
                                : 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)]'
                    }`}>
                        {item.remaining_stock}
                    </span>
                ) : (
                    <span className="text-xs text-[var(--color-neutral)]">ไม่จำกัด</span>
                )}
            </td>

            {/* Quick Recommended Toggle */}
            <td className="py-2 px-3 text-center" onClick={e => e.stopPropagation()}>
                <button
                    onClick={(e) => handleToggleRecommended(e, item)}
                    aria-pressed={item.is_recommended === true}
                    className={`px-2 py-1 rounded-xs text-xs font-bold font-sans border transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                        item.is_recommended
                            ? 'bg-[var(--brand-plum)] text-[var(--color-paper)] border-[var(--brand-plum)]'
                            : 'bg-[var(--color-paper)] text-[var(--color-muted)] border-[var(--color-rule)] hover:text-[var(--color-ink)]'
                    }`}
                    title={item.is_recommended ? 'นำออกจากเมนูแนะนำ' : 'เพิ่มเป็นเมนูแนะนำ'}
                >
                    {item.is_recommended ? 'แนะนำอยู่' : 'แนะนำ'}
                </button>
            </td>

            {/* Quick In Stock Toggle */}
            <td className="py-2 px-3 text-center" onClick={e => e.stopPropagation()}>
                <button
                    onClick={(e) => handleToggleStock(e, item)}
                    className={`px-2 py-1 rounded-xs text-xs font-bold border transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                        item.is_available !== false
                            ? 'bg-green-50 text-green-800 border-green-300 hover:bg-green-100'
                            : isOffHours
                                ? 'bg-[var(--color-paper-2)] text-[var(--color-muted)] border-[var(--color-rule)] hover:bg-[var(--color-paper-3)]'
                                : 'bg-red-50 text-red-700 border-red-300 hover:bg-red-100'
                    }`}
                    title={stockToggleTitle(item)}
                >
                    {item.is_available !== false ? 'มีของ' : isOffHours ? 'ปิดอยู่' : 'หมด'}
                </button>
            </td>

            {/* Quick Pickup Toggle */}
            <td className="py-2 px-3 text-center" onClick={e => e.stopPropagation()}>
                <button
                    onClick={(e) => handleTogglePickup(e, item)}
                    className={`px-2 py-1 rounded-xs text-xs font-bold border transition-colors duration-150 cursor-pointer ${
                        item.is_pickup_available !== false
                            ? 'bg-[var(--color-paper-2)] text-[var(--color-ink)] border-[var(--color-rule)]'
                            : 'bg-[var(--color-paper-2)] text-[var(--color-neutral)] border-[var(--color-rule)]'
                    }`}
                >
                    {item.is_pickup_available !== false ? 'Pick-up' : 'No-Pick'}
                </button>
            </td>

            {/* Row Actions */}
            <td className="py-2 px-3 text-right" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-end gap-1">
                    <button
                        onClick={() => handleDuplicate(item)}
                        className="p-1.5 text-[var(--color-neutral)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] rounded-xs transition-colors duration-150 cursor-pointer"
                        title="คัดลอก"
                    >
                        <Copy size={13} />
                    </button>
                    <button
                        onClick={() => handleEdit(item)}
                        className="p-1.5 text-[var(--color-neutral)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] rounded-xs transition-colors duration-150 cursor-pointer"
                        title="แก้ไข"
                    >
                        <Edit2 size={13} />
                    </button>
                    <button
                        onClick={() => handleDelete(item.id, item.name)}
                        className="p-1.5 text-[var(--color-neutral)] hover:text-red-700 hover:bg-red-50 rounded-xs transition-colors duration-150 cursor-pointer"
                        title="ลบ"
                    >
                        <Trash2 size={13} />
                    </button>
                </div>
            </td>
        </tr>
    )
})

// --- Main MenuItemList Component ---
export default function MenuItemList() {
    const [menuItems, setMenuItems] = useState([])
    const [categories, setCategories] = useState([])
    const [optionGroups, setOptionGroups] = useState([])

    const [loading, setLoading] = useState(true)
    const [isSavingOrder, setIsSavingOrder] = useState(false)
    // The ref blocks a second tap before React re-renders; the state drives the button.
    const savingRef = useRef(false)
    const [isSaving, setIsSaving] = useState(false)
    const [viewMode, setViewMode] = useState(() => localStorage.getItem('menu_admin_view_mode') || 'grid')
    const [isModalOpen, setIsModalOpen] = useState(false)
    const [editingItem, setEditingItem] = useState(null)
    const [imageFile, setImageFile] = useState(null)
    const [previewUrl, setPreviewUrl] = useState(null)
    const [imageRemoved, setImageRemoved] = useState(false)

    // Reusable custom confirm modal state
    const [confirmModal, setConfirmModal] = useState({
        isOpen: false,
        title: '',
        message: '',
        confirmText: 'ยืนยัน',
        isDanger: false,
        onConfirm: () => {}
    })

    // Form Data
    const [formData, setFormData] = useState({
        name: '',
        price: '',
        category_id: '',
        description: '',
        is_available: true,
        is_recommended: false,
        is_pickup_available: true,
        is_drink_stamp_eligible: false,
        remaining_stock: '',
        sale_window_enabled: false,
        sale_from: '',
        sale_until: '',
        material_cost: 0 
    })

    const [selectedOptionGroups, setSelectedOptionGroups] = useState([])
    const [isOptionPickerOpen, setIsOptionPickerOpen] = useState(false)
    const [optionPickerSearch, setOptionPickerSearch] = useState('')

    // Filters and Search State
    const [searchQuery, setSearchQuery] = useState('')
    const [selectedCategoryTab, setSelectedCategoryTab] = useState('all')
    const [statusFilter, setStatusFilter] = useState('all')

    const [activeDragItem, setActiveDragItem] = useState(null) 

    // Sensors for Dnd-Kit
    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } })
    )

    useEffect(() => {
        fetchData(true)

        let debounceTimer = null
        const debouncedFetch = () => {
            if (debounceTimer) clearTimeout(debounceTimer)
            debounceTimer = setTimeout(() => {
                if (!isModalOpen && !isSavingOrder) {
                    fetchData(false)
                }
            }, 400)
        }

        const channel = supabase
            .channel('admin-menu-item-list-realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_items' }, debouncedFetch)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_categories' }, debouncedFetch)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'option_groups' }, debouncedFetch)
            .subscribe()

        return () => {
            if (debounceTimer) clearTimeout(debounceTimer)
            supabase.removeChannel(channel)
        }
    }, [isModalOpen, isSavingOrder])

    const toggleViewMode = (mode) => {
        setViewMode(mode)
        localStorage.setItem('menu_admin_view_mode', mode)
    }

    const fetchData = async (showLoadingState = false) => {
        if (showLoadingState) setLoading(true)
        try {
            const [menuRes, catRes, optRes] = await Promise.all([
                supabase
                    .from('menu_items')
                    .select(`*, menu_categories (id, name, display_order, is_drink_stamp_eligible)`)
                    .order('sort_order', { ascending: true }),
                supabase.from('menu_categories').select('*').order('display_order', { ascending: true }),
                supabase.from('option_groups').select('*, option_choices(*)').order('name')
            ])

            if (menuRes.error) throw menuRes.error
            if (catRes.error) throw catRes.error
            if (optRes.error) throw optRes.error

            setMenuItems(menuRes.data || [])
            setCategories(catRes.data || [])
            setOptionGroups(optRes.data || [])
        } catch (err) {
            console.error('Fetch data error:', err)
            if (showLoadingState) toast.error('ไม่สามารถโหลดข้อมูลเมนูได้')
        } finally {
            if (showLoadingState) setLoading(false)
        }
    }

    // Filtered Menu Items
    const filteredMenuItems = useMemo(() => {
        return menuItems.filter(item => {
            if (selectedCategoryTab === 'recommended') {
                if (!item.is_recommended) return false
            } else if (selectedCategoryTab !== 'all') {
                if (item.category_id !== selectedCategoryTab && item.category !== selectedCategoryTab) return false
            }

            if (statusFilter === 'in_stock' && item.is_available === false) return false
            if (statusFilter === 'out_of_stock' && item.is_available !== false) return false
            if (statusFilter === 'pickup' && item.is_pickup_available === false) return false
            if (statusFilter === 'stamp' && !item.is_drink_stamp_eligible) return false

            if (searchQuery.trim()) {
                const query = searchQuery.toLowerCase().trim()
                const nameMatch = (item.name || '').toLowerCase().includes(query)
                const descMatch = (item.description || '').toLowerCase().includes(query)
                const catMatch = (item.menu_categories?.name || item.category || '').toLowerCase().includes(query)
                if (!nameMatch && !descMatch && !catMatch) return false
            }

            return true
        })
    }, [menuItems, selectedCategoryTab, statusFilter, searchQuery])

    // --- Create / Edit Handlers ---
    const handleCreate = () => {
        setEditingItem(null)
        setSelectedOptionGroups([])
        setImageFile(null)
        setPreviewUrl(null)
        setImageRemoved(false)
        setIsOptionPickerOpen(false)
        
        const defaultCat = categories[0]
        setFormData({
            name: '',
            price: '',
            category_id: defaultCat?.id || '',
            description: '',
            is_available: true,
            is_recommended: false,
            is_pickup_available: true,
            is_drink_stamp_eligible: defaultCat?.is_drink_stamp_eligible === true,
            remaining_stock: '',
            sale_window_enabled: false,
            sale_from: '',
            sale_until: '',
            material_cost: 0
        })
        setIsModalOpen(true)
    }

    const handleEdit = async (item) => {
        setEditingItem(item)
        setImageFile(null)
        setPreviewUrl(item.image_url || null)
        setImageRemoved(false)
        setIsOptionPickerOpen(false)

        setFormData({
            name: item.name || '',
            price: item.price !== undefined ? item.price : '',
            category_id: item.category_id || categories.find(c => c.name === item.category)?.id || '',
            description: item.description || '',
            is_available: item.is_available !== false,
            is_recommended: item.is_recommended === true,
            is_pickup_available: item.is_pickup_available !== false,
            is_drink_stamp_eligible: item.is_drink_stamp_eligible === true,
            remaining_stock: item.remaining_stock !== null && item.remaining_stock !== undefined ? String(item.remaining_stock) : '',
            sale_window_enabled: hasSaleWindow(item),
            sale_from: toHHMM(item.sale_from),
            sale_until: toHHMM(item.sale_until),
            material_cost: 0
        })

        // Material cost from the recipe: same figure as the Menu Cost page (bases at today's
        // prices, takeaway-only packaging left out of the dine-in cost)
        try {
            const { cost: calculatedMatCost } = await fetchMenuMaterialCost(supabase, item.id)
            setFormData(prev => ({ ...prev, material_cost: calculatedMatCost }))
        } catch (err) {
            console.warn('Cost fetch error:', err)
        }

        // Fetch Linked Option Groups
        try {
            const { data: options } = await supabase
                .from('menu_item_options')
                .select('option_group_id, display_order')
                .eq('menu_item_id', item.id)
                .order('display_order')

            const linkedGroups = options?.map(o => o.option_group_id) || []
            setSelectedOptionGroups(linkedGroups)
        } catch (err) {
            console.error('Fetch linked options error:', err)
        }

        setIsModalOpen(true)
    }

    const handleCategoryChangeInForm = (catId) => {
        const cat = categories.find(c => c.id === catId)
        setFormData(prev => ({
            ...prev,
            category_id: catId,
            is_drink_stamp_eligible: cat ? cat.is_drink_stamp_eligible === true : prev.is_drink_stamp_eligible
        }))
    }

    // --- Silent Cache Purge for /link Landing Engine ---
    const notifyMenuChange = () => {
        try {
            localStorage.setItem('menu_last_modified', String(Date.now()))
            localStorage.removeItem('cache_ads_items')
            localStorage.removeItem('cache_ads_settings')
            localStorage.removeItem('cache_ads_cats')
            fetch('/api/link?purge=1&t=' + Date.now(), { cache: 'no-store' }).catch(() => {})
        } catch (e) {}
    }

    // --- Fast Inline Toggles (Silent Success) ---
    const handleToggleStock = async (e, item) => {
        if (e && e.stopPropagation) e.stopPropagation()
        const newValue = item.is_available === false

        setMenuItems(prev => prev.map(i => i.id === item.id ? { ...i, is_available: newValue } : i))

        try {
            const { data: updatedRows, error } = await supabase
                .from('menu_items')
                .update({ is_available: newValue })
                .eq('id', item.id)
                .select('id')

            if (error) throw error
            if (!updatedRows || updatedRows.length === 0) {
                throw new Error('ไม่มีสิทธิ์ในการเปลี่ยนสถานะเมนู (สิทธิ์ไม่เพียงพอในระบบ RLS)')
            }
            logStaffActivity('admin', 'menu_toggle_stock', {
                reason: `เปลี่ยนสถานะเมนู: ${item.name} (${newValue ? 'เปิดขาย' : 'ปิดการขาย / หมด'})`,
                metadata: { item_id: item.id, name: item.name, is_available: newValue }
            });
            notifyMenuChange();
        } catch (err) {
            console.error('Toggle stock error:', err)
            setMenuItems(prev => prev.map(i => i.id === item.id ? { ...i, is_available: !newValue } : i))
            toast.error(err.message || 'อัปเดตสถานะไม่สำเร็จ')
        }
    }

    const handleTogglePickup = async (e, item) => {
        if (e && e.stopPropagation) e.stopPropagation()
        const newValue = item.is_pickup_available === false

        setMenuItems(prev => prev.map(i => i.id === item.id ? { ...i, is_pickup_available: newValue } : i))

        try {
            const { data: updatedRows, error } = await supabase
                .from('menu_items')
                .update({ is_pickup_available: newValue })
                .eq('id', item.id)
                .select('id')

            if (error) throw error
            if (!updatedRows || updatedRows.length === 0) {
                throw new Error('ไม่มีสิทธิ์ในการเปลี่ยนสถานะ Pick-up (สิทธิ์ไม่เพียงพอในระบบ RLS)')
            }
            logStaffActivity('admin', 'menu_toggle_pickup', {
                reason: `เปลี่ยนสถานะรับกลับบ้าน (Pick-up): ${item.name} (${newValue ? 'เปิดรับ' : 'ปิดรับ'})`,
                metadata: { item_id: item.id, name: item.name, is_pickup_available: newValue }
            });
            notifyMenuChange();
        } catch (err) {
            console.error('Toggle pickup error:', err)
            setMenuItems(prev => prev.map(i => i.id === item.id ? { ...i, is_pickup_available: !newValue } : i))
            toast.error(err.message || 'อัปเดต Pick-up ไม่สำเร็จ')
        }
    }

    // Recommended = the customer table page's showcase row. It shows the first 6 in-stock recommended items in sort order.
    const RECOMMENDED_SLOTS = 6
    const recommendedItems = useMemo(() => menuItems.filter(i => i.is_recommended === true), [menuItems])
    const recommendedShownIds = useMemo(() => new Set(
        recommendedItems.filter(i => i.is_available !== false).slice(0, RECOMMENDED_SLOTS).map(i => i.id)
    ), [recommendedItems])

    // The sale-window columns exist only after 20261204100000_menu_sale_window.sql is applied.
    // Until then the control stays hidden and a save never names them.
    const saleWindowReady = menuItems.length > 0 && 'sale_from' in menuItems[0]

    const handleToggleRecommended = async (e, item) => {
        if (e && e.stopPropagation) e.stopPropagation()
        const newValue = item.is_recommended !== true

        setMenuItems(prev => prev.map(i => i.id === item.id ? { ...i, is_recommended: newValue } : i))

        try {
            const { data: updatedRows, error } = await supabase
                .from('menu_items')
                .update({ is_recommended: newValue })
                .eq('id', item.id)
                .select('id')

            if (error) throw error
            if (!updatedRows || updatedRows.length === 0) {
                throw new Error('ไม่มีสิทธิ์ในการเปลี่ยนเมนูแนะนำ (สิทธิ์ไม่เพียงพอในระบบ RLS)')
            }
            logStaffActivity('admin', 'menu_toggle_recommended', {
                reason: `${newValue ? 'เพิ่ม' : 'นำออกจาก'}เมนูแนะนำ: ${item.name}`,
                metadata: { item_id: item.id, name: item.name, is_recommended: newValue }
            });
            notifyMenuChange();
            const inStockCount = recommendedItems.filter(i => i.is_available !== false).length
            if (newValue && item.is_available !== false && inStockCount >= RECOMMENDED_SLOTS) {
                toast(`หน้าสั่งอาหารแสดงเมนูแนะนำ ${RECOMMENDED_SLOTS} รายการแรก จัดลำดับได้ที่แผงเมนูแนะนำ`)
            }
        } catch (err) {
            console.error('Toggle recommended error:', err)
            setMenuItems(prev => prev.map(i => i.id === item.id ? { ...i, is_recommended: !newValue } : i))
            toast.error(err.message || 'อัปเดตเมนูแนะนำไม่สำเร็จ')
        }
    }

    // Move a recommended item one step up/down among recommended items (swaps place in the global sort order)
    const handleMoveRecommended = (item, direction) => {
        const pos = recommendedItems.findIndex(i => i.id === item.id)
        const neighbor = recommendedItems[pos + direction]
        if (pos === -1 || !neighbor) return
        const from = menuItems.findIndex(i => i.id === item.id)
        const to = menuItems.findIndex(i => i.id === neighbor.id)
        if (from === -1 || to === -1) return
        const reordered = arrayMove(menuItems, from, to)
        setMenuItems(reordered)
        persistOrder(reordered)
    }

    const handleDuplicate = (item) => {
        setConfirmModal({
            isOpen: true,
            title: 'ยืนยันการคัดลอกเมนู',
            message: `คุณต้องการคัดลอกเมนู "${item.name}" เพื่อสร้างเป็นเมนูใหม่ใช่หรือไม่?`,
            confirmText: 'คัดลอกเมนู',
            isDanger: false,
            onConfirm: async () => {
                setConfirmModal(prev => ({ ...prev, isOpen: false }))
                try {
                    const newName = `${item.name} (คัดลอก)`
                    const maxSort = menuItems.length > 0 ? Math.max(...menuItems.map(i => i.sort_order || 0)) : 0

                    const selectedCat = categories.find(c => c.id === item.category_id)
                    const selectedCatName = selectedCat ? selectedCat.name : (item.category || 'Uncategorized')

                    const payload = {
                        name: newName,
                        price: item.price,
                        category_id: item.category_id || null,
                        category: selectedCatName,
                        description: item.description || '',
                        is_available: item.is_available !== false,
                        is_recommended: item.is_recommended === true,
                        is_pickup_available: item.is_pickup_available !== false,
                        is_drink_stamp_eligible: item.is_drink_stamp_eligible === true,
                        image_url: item.image_url || '',
                        sort_order: maxSort + 1
                    }

                    const { data: newInserted, error: insertError } = await supabase
                        .from('menu_items')
                        .insert(payload)
                        .select(`*, menu_categories (id, name, display_order, is_drink_stamp_eligible)`)
                        .single()

                    if (insertError) throw insertError

                    if (newInserted && newInserted.id) {
                        const { data: options } = await supabase
                            .from('menu_item_options')
                            .select('option_group_id, display_order')
                            .eq('menu_item_id', item.id)

                        if (options && options.length > 0) {
                            const links = options.map(opt => ({
                                menu_item_id: newInserted.id,
                                option_group_id: opt.option_group_id,
                                display_order: opt.display_order
                            }))
                            await supabase.from('menu_item_options').insert(links)
                        }
                    }

                    setMenuItems(prev => [...prev, newInserted])
                    toast.success(`คัดลอกเมนู "${newName}" เรียบร้อย`)
                } catch (err) {
                    console.error('Duplicate error:', err)
                    toast.error('คัดลอกเมนูไม่สำเร็จ: ' + err.message)
                }
            }
        })
    }

    const handleDelete = (id, name) => {
        setConfirmModal({
            isOpen: true,
            title: 'ยืนยันการลบเมนู',
            message: `คุณต้องการลบเมนู "${name}" ใช่หรือไม่?\nการลบจะไม่สามารถกู้คืนได้`,
            confirmText: 'ลบเมนู',
            isDanger: true,
            onConfirm: async () => {
                setConfirmModal(prev => ({ ...prev, isOpen: false }))
                try {
                    const { data: deletedRows, error } = await supabase
                        .from('menu_items')
                        .delete()
                        .eq('id', id)
                        .select('id')

                    if (error) {
                        if (error.code === '23503') {
                            setConfirmModal({
                                isOpen: true,
                                title: 'เมนูมีประวัติการสั่งซื้อ',
                                message: 'เมนูนี้มีประวัติการสั่งซื้อในระบบ ไม่สามารถลบออกจากฐานข้อมูลได้\nระบบจะทำการย้ายไปหมวดหมู่ "Archived" และซ่อนเมนูนี้แทน ยืนยันหรือไม่?',
                                confirmText: 'ย้ายไป Archived',
                                isDanger: true,
                                onConfirm: async () => {
                                    setConfirmModal(prev => ({ ...prev, isOpen: false }))
                                    const { data: archivedRows, error: archiveError } = await supabase.from('menu_items').update({
                                        category: 'Archived',
                                        category_id: null,
                                        is_available: false,
                                        is_pickup_available: false,
                                        is_recommended: false
                                    }).eq('id', id).select('id')

                                    if (archiveError) throw archiveError
                                    if (!archivedRows || archivedRows.length === 0) {
                                        throw new Error('ไม่สามารถย้ายเมนูได้: ไม่มีสิทธิ์ในการแก้ไขเมนู (Permission Denied)')
                                    }
                                    logStaffActivity('admin', 'menu_archive', {
                                        reason: `ย้ายเมนูเข้า Archived (ซ่อน): ${name}`,
                                        metadata: { item_id: id, name }
                                    });
                                    notifyMenuChange();
                                    setMenuItems(prev => prev.filter(i => i.id !== id))
                                    setIsModalOpen(false)
                                    toast.success('ย้ายเมนูไปที่ Archived เรียบร้อย')
                                }
                            })
                            return
                        }
                        throw error
                    }

                    if (!deletedRows || deletedRows.length === 0) {
                        throw new Error('ไม่สามารถลบเมนูได้: ไม่มีสิทธิ์ในการลบ (Permission Denied)')
                    }
                    
                    logStaffActivity('admin', 'menu_delete', {
                        reason: `ลบเมนูอาหาร: ${name}`,
                        metadata: { item_id: id, name }
                    });
                    notifyMenuChange();
                    setMenuItems(prev => prev.filter(i => i.id !== id))
                    setIsModalOpen(false)
                    toast.success('ลบเมนูเรียบร้อย')
                } catch (err) {
                    console.error('Delete error:', err)
                    toast.error('ไม่สามารถลบเมนูได้: ' + err.message)
                }
            }
        })
    }

    // --- Image Resize Helper ---
    const resizeImage = (file) => {
        return new Promise((resolve) => {
            const reader = new FileReader()
            reader.readAsDataURL(file)
            reader.onload = (event) => {
                const img = new Image()
                img.src = event.target.result
                img.onload = () => {
                    const canvas = document.createElement('canvas')
                    const MAX_WIDTH = 800
                    const MAX_HEIGHT = 800
                    let width = img.width
                    let height = img.height

                    if (width > height) {
                        if (width > MAX_WIDTH) { height *= MAX_WIDTH / width; width = MAX_WIDTH; }
                    } else {
                        if (height > MAX_HEIGHT) { width *= MAX_HEIGHT / height; height = MAX_HEIGHT; }
                    }

                    canvas.width = width
                    canvas.height = height
                    const ctx = canvas.getContext('2d')
                    ctx.drawImage(img, 0, 0, width, height)

                    let type = 'image/webp'
                    let ext = '.webp'
                    try {
                        const testData = canvas.toDataURL('image/webp')
                        if (!testData.startsWith('data:image/webp')) {
                            type = 'image/jpeg'
                            ext = '.jpg'
                        }
                    } catch (err) {
                        type = 'image/jpeg'
                        ext = '.jpg'
                    }

                    canvas.toBlob((blob) => {
                        resolve(new File([blob], file.name.replace(/\.[^/.]+$/, ext), { type, lastModified: Date.now() }))
                    }, type, 0.8)
                }
            }
        })
    }

    const handleImageChange = async (e) => {
        const file = e.target.files[0]
        if (file) {
            try {
                const resizedFile = await resizeImage(file)
                setImageFile(resizedFile)
                setPreviewUrl(URL.createObjectURL(resizedFile))
                setImageRemoved(false)
            } catch (err) {
                setImageFile(file)
                setPreviewUrl(URL.createObjectURL(file))
            }
        }
    }

    const handleRemoveImage = (e) => {
        e.stopPropagation()
        setImageFile(null)
        setPreviewUrl(null)
        setImageRemoved(true)
    }

    // --- Save Menu Item Handler ---
    const handleSubmit = async (e) => {
        if (e && e.preventDefault) e.preventDefault()
        const trimmedName = (formData.name || '').trim()
        if (!trimmedName) {
            toast.error('กรุณาระบุชื่อเมนู')
            return
        }

        const priceNum = parseFloat(formData.price)
        if (isNaN(priceNum) || priceNum < 0) {
            toast.error('กรุณาระบุราคาที่ถูกต้อง')
            return
        }

        const useSaleWindow = saleWindowReady && formData.sale_window_enabled
        if (useSaleWindow) {
            const windowError = saleWindowError(formData.sale_from, formData.sale_until)
            if (windowError) {
                toast.error(windowError)
                return
            }
        }

        // One save at a time: a repeated tap used to run delete-then-insert on
        // menu_item_options twice (409 duplicate key) and could create the menu twice.
        if (savingRef.current) return
        savingRef.current = true
        setIsSaving(true)

        try {
            let imageUrl = previewUrl

            if (imageFile) {
                const fileExt = imageFile.name.split('.').pop()
                const fileName = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${fileExt}`
                const filePath = `menu-items/${fileName}`

                const { error: uploadError } = await supabase.storage
                    .from('public-assets')
                    .upload(filePath, imageFile, { upsert: true, cacheControl: '15552000' })

                if (uploadError) throw uploadError

                const { data: publicUrlData } = supabase.storage
                    .from('public-assets')
                    .getPublicUrl(filePath)

                imageUrl = publicUrlData.publicUrl
            } else if (imageRemoved) {
                imageUrl = ''
            }

            const selectedCat = categories.find(c => c.id === formData.category_id)
            const selectedCatName = selectedCat ? selectedCat.name : 'Uncategorized'

            const stockVal = formData.remaining_stock !== '' && formData.remaining_stock !== null && formData.remaining_stock !== undefined
                ? parseInt(formData.remaining_stock, 10)
                : null

            const payload = {
                name: trimmedName,
                price: priceNum,
                category_id: formData.category_id || null,
                category: selectedCatName,
                description: formData.description || '',
                is_available: formData.is_available,
                is_recommended: formData.is_recommended,
                is_pickup_available: formData.is_pickup_available,
                is_drink_stamp_eligible: formData.is_drink_stamp_eligible,
                remaining_stock: stockVal,
                stock_quantity: stockVal,
                image_url: imageUrl || ''
            }
            // With a window, the database sets is_available from the clock as soon as the times change.
            if (saleWindowReady) {
                payload.sale_from = useSaleWindow ? formData.sale_from : null
                payload.sale_until = useSaleWindow ? formData.sale_until : null
            }

            let savedItemId = editingItem?.id

            if (editingItem) {
                const { data: updatedRows, error } = await supabase
                    .from('menu_items')
                    .update(payload)
                    .eq('id', savedItemId)
                    .select('id')

                if (error) throw error
                if (!updatedRows || updatedRows.length === 0) {
                    throw new Error('ไม่สามารถบันทึกได้: สิทธิ์ของคุณไม่เพียงพอในการแก้ไขเมนู (Permission Denied ในระบบ RLS)')
                }
                logStaffActivity('admin', 'menu_update', {
                    amount: priceNum,
                    reason: `แก้ไขเมนู: ${trimmedName} (฿${priceNum})`,
                    metadata: {
                        item_id: savedItemId,
                        name: trimmedName,
                        price: priceNum,
                        category: selectedCatName,
                        is_available: formData.is_available,
                        is_recommended: formData.is_recommended
                    }
                });
            } else {
                const maxSort = menuItems.length > 0 ? Math.max(...menuItems.map(i => i.sort_order || 0)) : 0
                payload.sort_order = maxSort + 1

                const { data: inserted, error } = await supabase.from('menu_items').insert(payload).select().single()
                if (error) throw error
                savedItemId = inserted.id

                logStaffActivity('admin', 'menu_create', {
                    amount: priceNum,
                    reason: `สร้างเมนูใหม่: ${trimmedName} (฿${priceNum})`,
                    metadata: {
                        item_id: savedItemId,
                        name: trimmedName,
                        price: priceNum,
                        category: selectedCatName
                    }
                });
            }

            // Sync Option Groups
            if (savedItemId) {
                await supabase.from('menu_item_options').delete().eq('menu_item_id', savedItemId)

                if (selectedOptionGroups.length > 0) {
                    const links = selectedOptionGroups.map((groupId, idx) => ({
                        menu_item_id: savedItemId,
                        option_group_id: groupId,
                        display_order: idx
                    }))
                    const { error: linkError } = await supabase.from('menu_item_options').insert(links)
                    if (linkError) throw linkError
                }
            }

            notifyMenuChange();
            toast.success(editingItem ? 'อัปเดตเมนูสำเร็จ' : 'สร้างเมนูใหม่สำเร็จ')
            setIsModalOpen(false)
            fetchData()
        } catch (err) {
            console.error('Save menu item error:', err)
            toast.error('บันทึกไม่สำเร็จ: ' + err.message)
        } finally {
            savingRef.current = false
            setIsSaving(false)
        }
    }

    // --- Drag & Drop Reordering ---
    const handleDragStart = (event) => {
        const { active } = event
        const item = menuItems.find(i => i.id === active.id)
        setActiveDragItem(item || null)
    }

    const handleDragEnd = async (event) => {
        const { active, over } = event
        setActiveDragItem(null)

        if (!over || active.id === over.id) return

        const oldIndex = menuItems.findIndex(i => i.id === active.id)
        const newIndex = menuItems.findIndex(i => i.id === over.id)

        if (oldIndex === -1 || newIndex === -1) return

        const reordered = arrayMove(menuItems, oldIndex, newIndex)
        setMenuItems(reordered)
        persistOrder(reordered)
    }

    const persistOrder = async (reordered) => {
        setIsSavingOrder(true)
        try {
            const updates = reordered.map((item, idx) => ({
                id: item.id,
                name: item.name,
                price: item.price,
                sort_order: idx + 1
            }))

            const { data: upsertedRows, error } = await supabase
                .from('menu_items')
                .upsert(updates, { onConflict: 'id' })
                .select('id')

            if (error) throw error
            if (!upsertedRows || upsertedRows.length === 0) {
                throw new Error('ไม่สามารถบันทึกลำดับได้: ไม่มีสิทธิ์ในการแก้ไขเมนู (Permission Denied)')
            }
            notifyMenuChange();
            // Silent success - header indicator already shows status
        } catch (err) {
            console.error('Reorder error:', err)
            toast.error('บันทึกลำดับไม่สำเร็จ')
        } finally {
            setIsSavingOrder(false)
        }
    }

    // Option Picker Filter
    const filteredOptionGroups = useMemo(() => {
        if (!optionPickerSearch.trim()) return optionGroups
        const q = optionPickerSearch.toLowerCase().trim()
        return optionGroups.filter(og => og.name.toLowerCase().includes(q))
    }, [optionGroups, optionPickerSearch])

    // Price Margin Calculation for Modal
    const modalPrice = parseFloat(formData.price) || 0
    const modalCost = formData.material_cost || 0
    const modalProfit = modalPrice - modalCost
    const modalMargin = modalPrice > 0 ? ((modalProfit / modalPrice) * 100).toFixed(1) : 0

    return (
        <div className="text-[var(--color-ink)] pb-12 animate-fade-in font-sans">
            {/* Count, view switch and the main action. The tab above already names this view. */}
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <p className="text-[13px] text-[var(--color-muted)] tabular-nums">
                    แสดง {filteredMenuItems.length} จาก {menuItems.length} เมนู
                    {isSavingOrder && <span className="ml-2 text-[var(--brand-plum)]">กำลังบันทึกลำดับ...</span>}
                </p>
                <div className="flex items-center gap-2">
                    <AdminFilterChips
                        label="มุมมองรายการเมนู"
                        layoutId="menu-view-mode"
                        options={[{ key: 'grid', label: 'การ์ด' }, { key: 'table', label: 'ตาราง' }]}
                        value={viewMode}
                        onChange={toggleViewMode}
                    />
                    <button 
                        onClick={handleCreate} 
                        className="admin-btn is-primary h-9"
                    >
                        <Plus size={15} /> สร้างเมนูใหม่
                    </button>
                </div>
            </div>

            {/* Search, stock status and category */}
            <AdminToolbar className="mb-5">
                <div className="p-3 flex flex-col lg:flex-row gap-3 lg:items-center">
                    <AdminSearch
                        className="w-full lg:w-auto lg:flex-1"
                        value={searchQuery}
                        onChange={setSearchQuery}
                        placeholder="ค้นหาชื่อเมนู คำอธิบาย หรือหมวดหมู่"
                    />
                    <AdminFilterChips
                        label="สถานะเมนู"
                        layoutId="menu-status-chip"
                        options={[
                            { key: 'all', label: 'ทั้งหมด' },
                            { key: 'in_stock', label: 'มีของ' },
                            { key: 'out_of_stock', label: 'ของหมด' },
                            { key: 'pickup', label: 'Pick-up' },
                            { key: 'stamp', label: '10 ฟรี 1' }
                        ]}
                        value={statusFilter}
                        onChange={setStatusFilter}
                    />
                </div>
                <div className="p-3">
                    <AdminFilterChips
                        label="หมวดหมู่"
                        layoutId="menu-category-chip"
                        options={[
                            { key: 'all', label: 'ทุกหมวด', count: menuItems.length },
                            { key: 'recommended', label: 'เมนูแนะนำ', count: recommendedItems.length },
                            ...categories.map(cat => ({
                                key: cat.id,
                                label: cat.name,
                                count: menuItems.filter(i => i.category_id === cat.id || i.category === cat.name).length
                            }))
                        ]}
                        value={selectedCategoryTab}
                        onChange={setSelectedCategoryTab}
                    />
                </div>
            </AdminToolbar>

            {/* Recommended Panel: what the customer table page shows in its showcase row, in that order */}
            {!loading && (
                <section className="bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-sm mb-5 " aria-labelledby="rec-panel-title">
                    <div className="px-3 py-2.5 flex items-center justify-between gap-3 border-b border-[var(--color-rule)]">
                        <div className="min-w-0">
                            <h3 id="rec-panel-title" className="text-sm font-bold text-[var(--color-ink)] leading-normal">
                                เมนูแนะนำ
                                <span className="ml-2 text-xs font-normal text-[var(--color-neutral)] tabular-nums">
                                    แสดง {recommendedShownIds.size} / {RECOMMENDED_SLOTS} ช่อง
                                </span>
                            </h3>
                            <p className="text-[13px] text-[var(--color-neutral)] leading-normal">
                                หน้าสั่งอาหารที่โต๊ะแสดง {RECOMMENDED_SLOTS} รายการแรกที่มีของ เรียงตามลำดับนี้
                            </p>
                        </div>
                        {recommendedItems.length > 0 && selectedCategoryTab !== 'recommended' && (
                            <button
                                type="button"
                                onClick={() => setSelectedCategoryTab('recommended')}
                                className="shrink-0 text-xs font-bold text-[var(--brand-plum)] hover:underline underline-offset-2 cursor-pointer whitespace-nowrap"
                            >
                                กรองเฉพาะเมนูแนะนำ
                            </button>
                        )}
                    </div>

                    {recommendedItems.length === 0 ? (
                        <p className="px-3 py-4 text-[13px] text-[var(--color-neutral)] leading-normal">
                            ยังไม่มีเมนูแนะนำ กดปุ่ม "แนะนำ" ที่การ์ดเมนูด้านล่างเพื่อเพิ่ม
                        </p>
                    ) : (
                        <ol>
                            {recommendedItems.map((item, index) => {
                                const isShown = recommendedShownIds.has(item.id)
                                const isOut = item.is_available === false
                                return (
                                    <li
                                        key={item.id}
                                        className={`px-3 py-2 flex items-center gap-3 border-b last:border-b-0 border-[var(--color-paper-3)] ${isShown ? '' : 'bg-[var(--color-paper)]'}`}
                                    >
                                        <span className="w-5 shrink-0 text-xs text-[var(--color-neutral)] tabular-nums text-right">{index + 1}</span>
                                        <div className={`w-10 h-10 shrink-0 bg-[var(--color-paper-2)] rounded-xs overflow-hidden border border-[var(--color-rule)] flex items-center justify-center ${isShown ? '' : 'opacity-60'}`}>
                                            {item.image_url ? (
                                                <img src={item.image_url} alt="" className="w-full h-full object-cover" loading="lazy" />
                                            ) : (
                                                <ImageIcon size={14} className="text-[var(--color-neutral)]" />
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className={`text-sm font-bold truncate leading-normal ${isShown ? 'text-[var(--color-ink)]' : 'text-[var(--color-neutral)]'}`}>
                                                {item.name}
                                            </div>
                                            <div className="flex flex-wrap gap-x-2 text-xs leading-normal text-[var(--color-neutral)]">
                                                <span className=" tabular-nums">฿{item.price}</span>
                                                {isOutsideSaleWindow(item) ? (
                                                    <>
                                                        <span className="whitespace-nowrap">นอกเวลาขาย</span>
                                                        <span className="whitespace-nowrap tabular-nums">{saleWindowLabel(item)}</span>
                                                    </>
                                                ) : isOut ? (
                                                    <span className="text-red-700">ของหมด · ไม่แสดง</span>
                                                ) : !isShown ? (
                                                    <span>เกิน {RECOMMENDED_SLOTS} ช่อง · ไม่แสดง</span>
                                                ) : null}
                                            </div>
                                        </div>
                                        <div className="flex items-stretch shrink-0 border border-[var(--color-rule)] rounded-xs divide-x divide-[var(--color-rule)] overflow-hidden">
                                            <button
                                                type="button"
                                                onClick={() => handleMoveRecommended(item, -1)}
                                                disabled={index === 0 || isSavingOrder}
                                                className="w-9 h-9 flex items-center justify-center text-sm text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] disabled:text-[oklch(80%_0.01_348.33)] disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
                                                aria-label={`เลื่อน ${item.name} ขึ้น`}
                                            >
                                                ↑
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleMoveRecommended(item, 1)}
                                                disabled={index === recommendedItems.length - 1 || isSavingOrder}
                                                className="w-9 h-9 flex items-center justify-center text-sm text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] disabled:text-[oklch(80%_0.01_348.33)] disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
                                                aria-label={`เลื่อน ${item.name} ลง`}
                                            >
                                                ↓
                                            </button>
                                            <button
                                                type="button"
                                                onClick={(e) => handleToggleRecommended(e, item)}
                                                className="w-9 h-9 flex items-center justify-center text-[var(--color-neutral)] hover:text-red-700 hover:bg-red-50 cursor-pointer"
                                                aria-label={`นำ ${item.name} ออกจากเมนูแนะนำ`}
                                                title="นำออกจากเมนูแนะนำ"
                                            >
                                                <X size={14} />
                                            </button>
                                        </div>
                                    </li>
                                )
                            })}
                        </ol>
                    )}
                </section>
            )}

            {/* Menu Items Rendering (Grid vs Tabular Mode) */}
            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {[1, 2, 3, 4, 5, 6].map(i => (
                        <div key={i} className="h-28 bg-[var(--color-paper-2)] rounded-sm border border-[var(--color-rule)]" />
                    ))}
                </div>
            ) : filteredMenuItems.length === 0 ? (
                <div className="text-center py-16 border border-dashed border-[var(--color-rule)] rounded-sm bg-[var(--color-paper)] text-[var(--color-neutral)] tabular-nums text-xs">
                    ไม่พบเมนูที่ตรงกับเงื่อนไขการค้นหา
                </div>
            ) : viewMode === 'table' ? (
                /* Dense Tabular List View */
                <DndContext
                    sensors={sensors}
                    collisionDetection={closestCorners}
                    onDragStart={handleDragStart}
                    onDragEnd={handleDragEnd}
                >
                    <div className="border border-[var(--color-rule)] bg-[var(--color-paper)] rounded-sm overflow-x-auto ">
                        <table className="w-full border-collapse tabular-nums text-[13px] text-left min-w-[700px]">
                            <thead>
                                <tr className="border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-muted)] text-xs">
                                    <th className="py-2.5 px-3 w-8 text-center">#</th>
                                    <th className="py-2.5 px-3 w-12 text-center">รูป</th>
                                    <th className="py-2.5 px-3 font-bold">ชื่อเมนู / หมวดหมู่</th>
                                    <th className="py-2.5 px-3 text-right">ราคา</th>
                                    <th className="py-2.5 px-3 text-center">สต็อก</th>
                                    <th className="py-2.5 px-3 text-center">แนะนำ</th>
                                    <th className="py-2.5 px-3 text-center">สถานะขาย</th>
                                    <th className="py-2.5 px-3 text-center">PICK-UP</th>
                                    <th className="py-2.5 px-3 text-right">จัดการ</th>
                                </tr>
                            </thead>
                            <SortableContext items={filteredMenuItems.map(i => i.id)} strategy={verticalListSortingStrategy}>
                                <tbody>
                                    {filteredMenuItems.map(item => (
                                        <SortableMenuTableRow
                                            key={item.id}
                                            item={item}
                                            handleEdit={handleEdit}
                                            handleDelete={handleDelete}
                                            handleDuplicate={handleDuplicate}
                                            handleToggleStock={handleToggleStock}
                                            handleTogglePickup={handleTogglePickup}
                                            handleToggleRecommended={handleToggleRecommended}
                                        />
                                    ))}
                                </tbody>
                            </SortableContext>
                        </table>
                    </div>
                </DndContext>
            ) : (
                /* Standard Card Grid View */
                <DndContext
                    sensors={sensors}
                    collisionDetection={closestCorners}
                    onDragStart={handleDragStart}
                    onDragEnd={handleDragEnd}
                >
                    <SortableContext items={filteredMenuItems.map(i => i.id)} strategy={rectSortingStrategy}>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                            {filteredMenuItems.map(item => (
                                <SortableMenuItem
                                    key={item.id}
                                    item={item}
                                    handleEdit={handleEdit}
                                    handleDelete={handleDelete}
                                    handleDuplicate={handleDuplicate}
                                    handleToggleStock={handleToggleStock}
                                    handleTogglePickup={handleTogglePickup}
                                    handleToggleRecommended={handleToggleRecommended}
                                />
                            ))}
                        </div>
                    </SortableContext>

                    <DragOverlay dropAnimation={null}>
                        {activeDragItem && <SortableMenuItem item={activeDragItem} isOverlay={true} />}
                    </DragOverlay>
                </DndContext>
            )}

            {/* Create / Edit Planar Modal */}
            {isModalOpen && createPortal(
                <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-[9999] flex items-center justify-center p-4">
                    <div className="bg-[var(--color-paper)] w-full max-w-xl rounded-sm border border-[var(--color-rule)] shadow-2xl overflow-hidden flex flex-col max-h-[92vh] font-sans">
                        {/* Modal Header */}
                        <div className="p-4 border-b border-[var(--color-rule)] flex items-center justify-between bg-[var(--color-paper)] z-10">
                            <div>
                                <h3 className="tabular-nums text-base font-bold tracking-tight text-[var(--color-ink)]">
                                    {editingItem ? 'แก้ไขเมนู' : 'สร้างเมนูใหม่'}
                                </h3>
                                <p className="text-[13px] text-[var(--color-neutral)] tabular-nums mt-0.5">
                                    {editingItem ? `รหัสเมนู #${editingItem.id}` : 'กรอกรายละเอียดและบันทึกเข้าแค็ตตาล็อก'}
                                </p>
                            </div>
                            <button 
                                onClick={() => setIsModalOpen(false)}
                                className="p-1.5 text-[var(--color-neutral)] hover:text-[var(--color-ink)] hover:bg-[var(--color-paper-2)] rounded-xs cursor-pointer transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Modal Body: Planar Form Sections */}
                        <div className="p-5 overflow-y-auto flex-1 space-y-4 bg-[var(--color-paper)]">
                            {/* Section 1: Image Upload */}
                            <div className="pb-4 border-b border-[var(--color-rule)]">
                                <label className="block text-xs tabular-nums font-bold text-[var(--color-muted)] mb-2">
                                    รูปภาพเมนู (Menu Image)
                                </label>
                                <div className="flex items-center gap-4">
                                    <div className="w-20 h-20 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-xs overflow-hidden relative group shrink-0">
                                        {previewUrl ? (
                                            <>
                                                <img src={previewUrl} alt="Preview" className="w-full h-full object-cover" />
                                                <button
                                                    type="button"
                                                    onClick={handleRemoveImage}
                                                    className="absolute top-1 right-1 bg-black/70 text-[var(--color-paper)] p-1 rounded-xs opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                                                    title="ลบรูปภาพ"
                                                >
                                                    <X size={12} />
                                                </button>
                                            </>
                                        ) : (
                                            <div className="w-full h-full flex flex-col items-center justify-center text-[var(--color-neutral)] gap-1">
                                                <ImageIcon size={20} />
                                                <span className="text-xs tabular-nums">ไม่มีรูป</span>
                                            </div>
                                        )}
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="inline-block bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] px-3 py-1.5 rounded-xs tabular-nums font-bold text-xs cursor-pointer hover:bg-[var(--color-paper-3)] transition-colors duration-150 ">
                                            <span>เลือกรูปภาพ</span>
                                            <input type="file" accept="image/*" onChange={handleImageChange} className="hidden" />
                                        </label>
                                        <p className="text-[13px] text-[var(--color-neutral)] tabular-nums leading-tight">
                                            รองรับ JPG, PNG, WEBP (ระบบจะปรับขนาดและบีบอัดอัตโนมัติ)
                                        </p>
                                    </div>
                                </div>
                            </div>

                            {/* Section 2: Name & Category Inputs */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-[var(--color-rule)]">
                                <div>
                                    <label className="block text-xs tabular-nums font-bold text-[var(--color-muted)] mb-1">
                                        ชื่อเมนู *
                                    </label>
                                    <input
                                        type="text"
                                        value={formData.name}
                                        onChange={e => setFormData({ ...formData, name: e.target.value })}
                                        placeholder="เช่น Iced Americano, Matcha Latte"
                                        className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs p-2.5 text-sm text-[var(--color-ink)] focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] transition-colors duration-150"
                                        required
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs tabular-nums font-bold text-[var(--color-muted)] mb-1">
                                        หมวดหมู่ *
                                    </label>
                                    <select
                                        value={formData.category_id}
                                        onChange={e => handleCategoryChangeInForm(e.target.value)}
                                        className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs p-2.5 text-sm text-[var(--color-ink)] focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] transition-colors duration-150 cursor-pointer"
                                        required
                                    >
                                        {categories.map(c => (
                                            <option key={c.id} value={c.id}>{c.name}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {/* Section 3: Pricing, Stock & Food Cost Breakdown */}
                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pb-4 border-b border-[var(--color-rule)]">
                                <div>
                                    <label className="block text-xs tabular-nums font-bold text-[var(--color-muted)] mb-1">
                                        ราคาขาย (บาท) *
                                    </label>
                                    <input
                                        type="number"
                                        step="any"
                                        value={formData.price}
                                        onChange={e => setFormData({ ...formData, price: e.target.value })}
                                        placeholder="0.00"
                                        className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs p-2 text-sm text-[var(--color-ink)] text-right focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] transition-colors duration-150 tabular-nums"
                                        required
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs tabular-nums font-bold text-[var(--color-muted)] mb-1">
                                        สต็อกคงเหลือ (ชิ้น)
                                    </label>
                                    <input
                                        type="number"
                                        step="1"
                                        min="0"
                                        value={formData.remaining_stock}
                                        onChange={e => setFormData({ ...formData, remaining_stock: e.target.value })}
                                        placeholder="ไม่จำกัด"
                                        className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs p-2 text-sm text-[var(--brand-plum)] text-right focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] transition-colors duration-150 tabular-nums"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs tabular-nums font-bold text-[var(--color-neutral)] mb-1">
                                        ต้นทุน (Recipe Cost)
                                    </label>
                                    <div className="p-2 bg-[var(--color-paper-2)] border border-[var(--color-rule)] rounded-xs text-xs font-bold text-right text-[var(--color-muted)] tabular-nums">
                                        ฿{modalCost.toFixed(2)}
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-xs tabular-nums font-bold text-[var(--color-neutral)] mb-1">
                                        GP Margin (%)
                                    </label>
                                    <div className={`p-2 border rounded-xs text-xs font-bold text-right tabular-nums ${
                                        modalMargin >= 65 ? 'bg-green-50 text-green-800 border-green-200' : 'bg-amber-50 text-amber-800 border-amber-200'
                                    }`}>
                                        {modalMargin}% (฿{modalProfit.toFixed(1)})
                                    </div>
                                </div>
                            </div>

                            {/* Section 4: Description */}
                            <div className="pb-4 border-b border-[var(--color-rule)]">
                                <label className="block text-xs tabular-nums font-bold text-[var(--color-muted)] mb-1">
                                    คำอธิบายเมนู (Description)
                                </label>
                                <textarea
                                    value={formData.description}
                                    onChange={e => setFormData({ ...formData, description: e.target.value })}
                                    rows={2}
                                    placeholder="เช่น เมล็ด House Blend คั่วกลาง โน้ตช็อกโกแลตและคาราเมล"
                                    className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs p-2.5 text-sm text-[var(--color-ink)] focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)] transition-colors duration-150"
                                />
                            </div>

                            {/* Section 5: Planar Operational Toggles */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pb-4 border-b border-[var(--color-rule)]">
                                <label className="flex items-center gap-2.5 p-2.5 bg-[var(--color-paper)] rounded-xs border border-[var(--color-rule)] cursor-pointer hover:bg-[var(--color-paper-2)] transition-colors duration-150">
                                    <input 
                                        type="checkbox"
                                        checked={formData.is_available}
                                        onChange={e => setFormData({ ...formData, is_available: e.target.checked })}
                                        className="w-4 h-4 accent-[var(--brand-plum)]"
                                    />
                                    <div>
                                        <div className="text-xs tabular-nums font-bold text-[var(--color-ink)]">มีสินค้า (In Stock)</div>
                                        <div className="text-xs text-[var(--color-neutral)] tabular-nums">
                                            {saleWindowReady && formData.sale_window_enabled ? 'ระบบสลับให้เองตามเวลาด้านล่าง' : 'เปิดให้สั่งซื้อได้'}
                                        </div>
                                    </div>
                                </label>

                                <label className="flex items-center gap-2.5 p-2.5 bg-[var(--color-paper)] rounded-xs border border-[var(--color-rule)] cursor-pointer hover:bg-[var(--color-paper-2)] transition-colors duration-150">
                                    <input 
                                        type="checkbox"
                                        checked={formData.is_recommended}
                                        onChange={e => setFormData({ ...formData, is_recommended: e.target.checked })}
                                        className="w-4 h-4 accent-[var(--brand-plum)]"
                                    />
                                    <div>
                                        <div className="text-xs tabular-nums font-bold text-[var(--color-ink)]">เมนูแนะนำ (Recommended)</div>
                                        <div className="text-xs text-[var(--color-neutral)] tabular-nums">แสดงแถบไฮไลต์ REC</div>
                                    </div>
                                </label>

                                <label className="flex items-center gap-2.5 p-2.5 bg-[var(--color-paper)] rounded-xs border border-[var(--color-rule)] cursor-pointer hover:bg-[var(--color-paper-2)] transition-colors duration-150">
                                    <input 
                                        type="checkbox"
                                        checked={formData.is_pickup_available}
                                        onChange={e => setFormData({ ...formData, is_pickup_available: e.target.checked })}
                                        className="w-4 h-4 accent-[var(--brand-plum)]"
                                    />
                                    <div>
                                        <div className="text-xs tabular-nums font-bold text-[var(--color-ink)]">รับ Pick-up หน้าร้าน</div>
                                        <div className="text-xs text-[var(--color-neutral)] tabular-nums">สั่งล่วงหน้าผ่านเว็บ</div>
                                    </div>
                                </label>

                                <label className="flex items-center gap-2.5 p-2.5 bg-[var(--color-paper)] rounded-xs border border-[var(--color-rule)] cursor-pointer hover:bg-[var(--color-paper-2)] transition-colors duration-150">
                                    <input 
                                        type="checkbox"
                                        checked={formData.is_drink_stamp_eligible}
                                        onChange={e => setFormData({ ...formData, is_drink_stamp_eligible: e.target.checked })}
                                        className="w-4 h-4 accent-[var(--brand-plum)]"
                                    />
                                    <div>
                                        <div className="text-xs tabular-nums font-bold text-[var(--color-ink)]">สะสมแก้ว 10 ฟรี 1</div>
                                        <div className="text-xs text-[var(--color-neutral)] tabular-nums">สิทธิ์ Drink Stamp</div>
                                    </div>
                                </label>

                                {/* Daily sale window: the database opens and closes the item by the clock */}
                                {saleWindowReady && (
                                    <div className="sm:col-span-2 bg-[var(--color-paper)] rounded-xs border border-[var(--color-rule)]">
                                        <label className="flex items-center gap-2.5 p-2.5 cursor-pointer hover:bg-[var(--color-paper-2)] transition-colors duration-150">
                                            <input
                                                type="checkbox"
                                                checked={formData.sale_window_enabled}
                                                onChange={e => {
                                                    const enabled = e.target.checked
                                                    const fromName = enabled && !formData.sale_from && !formData.sale_until
                                                        ? saleWindowFromName(formData.name)
                                                        : null
                                                    setFormData({
                                                        ...formData,
                                                        sale_window_enabled: enabled,
                                                        ...(fromName ? { sale_from: fromName.from, sale_until: fromName.until } : {})
                                                    })
                                                }}
                                                className="w-4 h-4 accent-[var(--brand-plum)]"
                                            />
                                            <div>
                                                <div className="text-xs tabular-nums font-bold text-[var(--color-ink)]">เปิดขายตามเวลา (อัตโนมัติ)</div>
                                                <div className="text-xs text-[var(--color-neutral)] tabular-nums">ระบบเปิดและปิดเมนูนี้เองทุกวัน ไม่ต้องกดเอง</div>
                                            </div>
                                        </label>

                                        {formData.sale_window_enabled && (
                                            <div className="p-2.5 border-t border-[var(--color-rule)]">
                                                <div className="flex flex-wrap items-end gap-3">
                                                    <label className="block">
                                                        <span className="block text-xs font-bold text-[var(--color-muted)] mb-1">เปิดขาย</span>
                                                        <input
                                                            type="time"
                                                            step={300}
                                                            value={formData.sale_from}
                                                            onChange={e => setFormData({ ...formData, sale_from: e.target.value })}
                                                            className="h-10 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs px-2.5 text-sm tabular-nums text-[var(--color-ink)] focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                                                        />
                                                    </label>
                                                    <label className="block">
                                                        <span className="block text-xs font-bold text-[var(--color-muted)] mb-1">ปิดขาย</span>
                                                        <input
                                                            type="time"
                                                            step={300}
                                                            value={formData.sale_until}
                                                            onChange={e => setFormData({ ...formData, sale_until: e.target.value })}
                                                            className="h-10 bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs px-2.5 text-sm tabular-nums text-[var(--color-ink)] focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                                                        />
                                                    </label>
                                                </div>
                                                <p className="mt-2 text-xs leading-normal text-[var(--color-neutral)]">
                                                    ทุกวัน ตามเวลาไทย ระบบสลับให้ภายใน 5 นาที นอกช่วงนี้เมนูไม่แสดงให้ลูกค้าและ POS
                                                </p>
                                                <p className="mt-1 text-xs leading-normal text-[var(--color-neutral)]">
                                                    ของหมดก่อนเวลา กด "หมด" เองได้ ระบบจะเปิดให้ใหม่ในรอบถัดไป
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* Section 6: Option Groups Linking */}
                            <div className="space-y-2">
                                <div className="flex justify-between items-center">
                                    <div>
                                        <label className="text-xs tabular-nums font-bold text-[var(--color-muted)] block">
                                            กลุ่มตัวเลือกเสริม (Option Groups)
                                        </label>
                                        <span className="text-xs text-[var(--color-neutral)] tabular-nums">
                                            เลือกกลุ่มตัวเลือกที่เมนูนี้รองรับ เช่น ความหวาน, นม, ท็อปปิ้ง
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setIsOptionPickerOpen(!isOptionPickerOpen)}
                                        className="text-xs tabular-nums font-bold text-[var(--brand-plum)] border border-[var(--brand-plum)] px-2.5 py-1 rounded-xs hover:bg-[var(--brand-plum)] hover:text-[var(--color-paper)] transition-colors duration-150 cursor-pointer flex items-center gap-1 focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                                    >
                                        <Plus size={13} /> {isOptionPickerOpen ? 'ปิดหน้าต่างเลือก' : 'เลือกกลุ่มตัวเลือก'}
                                    </button>
                                </div>

                                {isOptionPickerOpen && (
                                    <div className="bg-[var(--color-paper)] border border-[var(--color-rule)] p-3 rounded-xs space-y-2 ">
                                        <input
                                            type="text"
                                            placeholder="ค้นหากลุ่มตัวเลือก..."
                                            value={optionPickerSearch}
                                            onChange={e => setOptionPickerSearch(e.target.value)}
                                            className="w-full bg-[var(--color-paper)] border border-[var(--color-rule)] rounded-xs px-2.5 py-1.5 text-sm focus:border-[var(--brand-plum)] focus-visible:outline-2 focus-visible:outline-[var(--brand-plum)]"
                                        />

                                        <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
                                            {filteredOptionGroups.map(og => {
                                                const isChecked = selectedOptionGroups.includes(og.id)
                                                return (
                                                    <label 
                                                        key={og.id} 
                                                        className={`flex items-center justify-between p-2 rounded-xs border text-xs cursor-pointer transition-colors duration-150 ${
                                                            isChecked ? 'bg-[var(--color-paper-2)] border-[var(--brand-plum)] font-bold' : 'bg-[var(--color-paper)] border-[var(--color-rule)] hover:bg-[var(--color-paper)]'
                                                        }`}
                                                    >
                                                        <div className="flex items-center gap-2">
                                                            <input
                                                                type="checkbox"
                                                                checked={isChecked}
                                                                onChange={() => {
                                                                    setSelectedOptionGroups(prev => 
                                                                        isChecked ? prev.filter(id => id !== og.id) : [...prev, og.id]
                                                                    )
                                                                }}
                                                                className="w-3.5 h-3.5 accent-[var(--brand-plum)]"
                                                            />
                                                            <span>{og.name}</span>
                                                        </div>
                                                        <span className="text-xs text-[var(--color-neutral)] tabular-nums">
                                                            {(og.option_choices || []).length} choices
                                                        </span>
                                                    </label>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )}

                                {/* Selected Groups Chips */}
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                    {selectedOptionGroups.map(groupId => {
                                        const group = optionGroups.find(g => g.id === groupId)
                                        if (!group) return null
                                        return (
                                            <span 
                                                key={groupId}
                                                className="bg-[var(--color-paper-2)] border border-[var(--color-rule)] text-[var(--color-ink)] px-2.5 py-1 rounded-xs text-xs tabular-nums font-bold flex items-center gap-1.5 "
                                            >
                                                <span>{group.name}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedOptionGroups(prev => prev.filter(id => id !== groupId))}
                                                    className="text-[var(--color-neutral)] hover:text-red-700 cursor-pointer"
                                                >
                                                    <X size={12} />
                                                </button>
                                            </span>
                                        )
                                    })}
                                    {selectedOptionGroups.length === 0 && (
                                        <span className="text-xs tabular-nums text-[var(--color-neutral)]">
                                            ยังไม่ได้เชื่อมโยงกลุ่มตัวเลือกเสริม
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Modal Footer */}
                        <div className="p-4 border-t border-[var(--color-rule)] bg-[var(--color-paper)] flex gap-2">
                            <button 
                                type="button"
                                onClick={() => setIsModalOpen(false)}
                                className="admin-btn h-9 flex-1"
                            >
                                ยกเลิก
                            </button>
                            <button 
                                type="button"
                                onClick={handleSubmit} 
                                disabled={isSaving}
                                aria-busy={isSaving}
                                className="admin-btn is-primary h-9 flex-1"
                            >
                                {isSaving ? 'กำลังบันทึก...' : 'บันทึกเมนู'}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Custom Confirm Dialog Modal */}
            <ConfirmModal
                isOpen={confirmModal.isOpen}
                title={confirmModal.title}
                message={confirmModal.message}
                confirmText={confirmModal.confirmText}
                isDanger={confirmModal.isDanger}
                onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
            />
        </div>
    )
}
