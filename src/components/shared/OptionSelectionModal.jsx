import { Fragment, useState, useEffect, useRef } from 'react'
import { X, Plus, Minus } from 'lucide-react'
import { motion } from 'framer-motion'
import { toast } from 'sonner'
import { supabase } from '../../lib/supabaseClient'
import { defaultChoiceId, followUpKey, followUpsFor, loadFollowUpIndex, peekFollowUpIndex } from '../../utils/optionFollowUps'

// Default copy matches what POS and booking have always shown; customer pages pass `labels`
const DEFAULT_LABELS = {
    specialNote: 'Special Note',
    optional: 'OPTIONAL',
    notePlaceholder: 'E.g. Less spicy, no cilantro',
    quantity: 'Quantity',
    addToOrder: 'ADD TO ORDER',
    required: '*REQ',
    pickOne: 'SEL 1',
    pickMax: 'MAX {n}',
    soldOut: 'หมด',
    toastMax: 'เลือกได้สูงสุด {n} รายการ',
    toastRequired: 'กรุณาเลือกตัวเลือกสำหรับ "{group}"',
    toastError: 'เกิดข้อผิดพลาดในการเลือกตัวเลือก',
}

const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (match, name) => (vars[name] ?? match))

const showSource = (row, field) => row?.[field]

// sheetMotion ({ open, close }) lets a page bring its own sheet timing; without it the POS-fast default stays
export default function OptionSelectionModal({ item, onClose, onConfirm, labels, localize = showSource, sheetMotion }) {
    const L = labels ? { ...DEFAULT_LABELS, ...labels } : DEFAULT_LABELS
    // Mono uppercase suits the English POS labels; translated (Thai) labels read better in the text face
    const labelFace = labels ? '' : 'font-mono uppercase'
    const [quantity, setQuantity] = useState(1)
    const [selectedOptions, setSelectedOptions] = useState({})
    const [itemNote, setItemNote] = useState('')
    const confirmingRef = useRef(false)
    // Which choices ask a second question (a set's drink asks that drink's sweetness level).
    // Starts from what is already known, then refreshes; empty = the sheet as it always was.
    const [followUpIndex, setFollowUpIndex] = useState(peekFollowUpIndex)

    useEffect(() => {
        let alive = true
        loadFollowUpIndex(supabase).then(index => { if (alive) setFollowUpIndex(index) })
        return () => { alive = false }
    }, [])

    // Preselect single-choice options on load: the menu's own default, else the group's, else the first on sale
    useEffect(() => {
        confirmingRef.current = false;
        if (!item || !item.menu_item_options) return;
        const defaults = {};
        item.menu_item_options.forEach(rel => {
            const group = rel?.option_groups;
            if (group && group.is_required && group.selection_type === 'single') {
                const choiceId = defaultChoiceId(group, item.option_defaults?.[group.id]);
                if (choiceId) defaults[group.id] = [choiceId];
            }
        });
        setSelectedOptions(defaults);
    }, [item]);

    // A follow-up group that was never touched shows its default (the drink's own, when it has one)
    const followUpSelections = (choiceId, followUp) => {
        const picked = selectedOptions[followUpKey(choiceId, followUp.group.id)]
        if (picked) return picked
        const group = followUp.group
        if (!group.is_required || group.selection_type !== 'single') return []
        const choiceIdDefault = defaultChoiceId(group, followUp.defaultChoiceId)
        return choiceIdDefault ? [choiceIdDefault] : []
    }

    // Every group on screen with what is selected in it: the item's own groups, each followed
    // by the groups its selected choices ask for. `parent` is the choice that asked.
    const visibleGroups = () => {
        const list = []
        const rels = [...(item.menu_item_options || [])].sort((a, b) => (a.display_order || 0) - (b.display_order || 0))
        for (const rel of rels) {
            const group = rel?.option_groups
            if (!group) continue
            const selections = selectedOptions[group.id] || []
            list.push({ key: group.id, group, selections, parent: null })
            const chosen = [...(group.option_choices || [])]
                .filter(c => selections.includes(c.id))
                .sort((a, b) => (a.display_order || 0) - (b.display_order || 0))
            for (const choice of chosen) {
                for (const followUp of followUpsFor(followUpIndex, item, choice.id)) {
                    list.push({
                        key: followUpKey(choice.id, followUp.group.id),
                        group: followUp.group,
                        selections: followUpSelections(choice.id, followUp),
                        parent: choice,
                    })
                }
            }
        }
        return list
    }

    // Calculate Total Price
    const calculateTotal = () => {
        let optionsTotal = 0
        for (const { group, selections } of visibleGroups()) {
            for (const choice of group.option_choices || []) {
                if (selections.includes(choice.id)) optionsTotal += Number(choice.price_modifier || 0)
            }
        }
        return ((item.price || 0) + optionsTotal) * quantity
    }

    const currentTotal = calculateTotal()

    // `key` and `currentSelections` differ from the group's own only for a follow-up group
    const handleOptionToggle = (group, choiceId, key = group.id, currentSelections = selectedOptions[key] || []) => {

        if (group.selection_type === 'single') {
            // Check if already selected - if so, deselect it unless it is required
            if (currentSelections.includes(choiceId)) {
                if (!group.is_required) {
                    setSelectedOptions(prev => ({
                        ...prev,
                        [key]: []
                    }))
                }
            } else {
                setSelectedOptions(prev => ({
                    ...prev,
                    [key]: [choiceId]
                }))
            }
        } else {
            // Multiple
            if (currentSelections.includes(choiceId)) {
                setSelectedOptions(prev => ({
                    ...prev,
                    [key]: currentSelections.filter(id => id !== choiceId)
                }))
            } else {
                // Check max selection
                if (group.max_selection > 0 && currentSelections.length >= group.max_selection) {
                    toast.error(fill(L.toastMax, { n: group.max_selection }))
                    return
                }
                setSelectedOptions(prev => ({
                    ...prev,
                    [key]: [...currentSelections, choiceId]
                }))
            }
        }
    }

    const validateSelections = () => {
        for (const { group, selections } of visibleGroups()) {
            if (group.is_required && selections.length < (group.min_selection || 1)) {
                toast.error(fill(L.toastRequired, { group: localize(group, 'name') }))
                return false
            }
        }
        return true
    }

    const handleConfirm = () => {
        if (confirmingRef.current) return;
        if (validateSelections()) {
            confirmingRef.current = true;
            try {
                // Prepare options summary for cart and slips
                // A follow-up choice (the sweetness of a set's drink) is an ordinary entry right
                // after the choice that asked for it; parent_choice_id says which one that was.
                const optionsSummary = []
                const chosenIds = {}
                for (const { key, group, selections, parent } of visibleGroups()) {
                    chosenIds[key] = selections
                    group.option_choices?.forEach(choice => {
                        if (selections.includes(choice.id)) {
                            optionsSummary.push({
                                group_id: group.id,
                                group_name: group.name,
                                choice_id: choice.id,
                                name: choice.name,
                                price: Number(choice.price_modifier || 0),
                                ...(parent ? { parent_choice_id: parent.id } : {})
                            })
                        }
                    })
                }

                if (itemNote.trim()) {
                    optionsSummary.push({
                        group_name: 'หมายเหตุ',
                        name: itemNote.trim(),
                        price: 0
                    })
                }

                const unitPrice = calculateTotal() / quantity;

                onConfirm({
                    ...item,
                    quantity: quantity,
                    qty: quantity,
                    price: unitPrice,
                    selected_options: optionsSummary,
                    selectedOptions: chosenIds, // Raw IDs for logic (what is on screen, defaults included)
                    optionsSummary: optionsSummary, // readable text for UI
                    item_note: itemNote.trim(),
                    itemNote: itemNote.trim(),
                    totalPricePerUnit: unitPrice
                });
            } catch (err) {
                console.error("Option modal confirm error:", err);
                toast.error(L.toastError);
            } finally {
                setTimeout(() => {
                    confirmingRef.current = false;
                }, 200);
            }
        }
    }

    return (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center pointer-events-none">
            {/* Backdrop - Removed blur for performance */}
            <motion.div
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="absolute inset-0 bg-[var(--color-ink)]/40 pointer-events-auto"
                onClick={onClose}
            />

            {/* Modal Card - Dieter Rams tabular layout */}
            <motion.div
                initial={{ y: '100%' }}
                animate={{ y: 0, transition: sheetMotion?.open }}
                exit={{ y: '100%', transition: sheetMotion?.close }}
                transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                className="w-full max-w-md bg-[var(--color-paper)] border-t sm:border border-[var(--color-rule)] sm:rounded-sm z-10 pointer-events-auto flex flex-col max-h-[90vh] shadow-xl will-change-transform"
            >
                {/* Header (Text only, no heavy image gradient) */}
                <div className="flex items-start justify-between p-4 border-b border-[var(--color-rule)] bg-[var(--color-paper)] shrink-0">
                    <div className="pr-4">
                        <h3 className="text-xl font-bold text-[var(--color-ink)] leading-tight">{localize(item, 'name')}</h3>
                        {localize(item, 'description') && <p className="text-[var(--color-neutral)] text-sm mt-1">{localize(item, 'description')}</p>}
                    </div>
                    <button onClick={onClose} className="shrink-0 p-2 text-[var(--color-neutral)] hover:text-[var(--color-ink)] active:bg-[var(--color-paper-2)] border border-[var(--color-rule)] touch-manipulation">
                        <X size={20} />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto bg-[var(--color-paper-2)]">
                    {item.menu_item_options?.sort((a, b) => a.display_order - b.display_order).map(rel => {
                        const group = rel.option_groups
                        const currentSelections = selectedOptions[group.id] || []

                        // Second question of a selected choice (the sweetness of a set's drink): opens
                        // right under that choice, tinted, so it reads as part of it.
                        const renderFollowUps = (choice, isLast) => followUpsFor(followUpIndex, item, choice.id).map(followUp => {
                            const sub = followUp.group
                            const subKey = followUpKey(choice.id, sub.id)
                            const subSelections = followUpSelections(choice.id, followUp)
                            const isSingle = sub.selection_type === 'single'
                            return (
                                <div key={subKey} className={`${isLast ? 'border-t' : 'border-b'} border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 pt-3 pb-4`}>
                                    <div className="flex justify-between items-baseline gap-3 mb-2">
                                        <h5 className="text-base leading-normal text-[var(--color-ink)]">
                                            <span className="font-bold">{localize(sub, 'name')}</span>
                                            <span className="text-[var(--color-muted)]"> · {localize(choice, 'name')}</span>
                                        </h5>
                                        <div className={`text-xs text-[var(--color-neutral)] whitespace-nowrap ${labels ? '' : 'font-mono'}`}>
                                            {sub.is_required && <span className="text-[var(--color-accent)] font-bold mr-1">{L.required}</span>}
                                            {isSingle ? L.pickOne : fill(L.pickMax, { n: sub.max_selection })}
                                        </div>
                                    </div>
                                    <div
                                        role={isSingle ? 'radiogroup' : 'group'}
                                        aria-label={`${localize(sub, 'name')} · ${localize(choice, 'name')}`}
                                        className="grid grid-cols-2 gap-px bg-[var(--color-rule)] border border-[var(--color-rule)]"
                                    >
                                        {[...(sub.option_choices || [])].sort((a, b) => a.display_order - b.display_order).map(subChoice => {
                                            const isSoldOut = subChoice.is_available === false
                                            const isSelected = subSelections.includes(subChoice.id)
                                            return (
                                                <button
                                                    key={subChoice.id}
                                                    type="button"
                                                    role={isSingle ? 'radio' : 'checkbox'}
                                                    aria-checked={isSelected}
                                                    disabled={isSoldOut}
                                                    onClick={() => handleOptionToggle(sub, subChoice.id, subKey, subSelections)}
                                                    className={`min-h-12 px-3 py-2 flex items-center gap-2 text-left bg-[var(--color-paper)] select-none touch-manipulation focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand-plum)] ${
                                                        isSoldOut ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:bg-[var(--color-paper-2)]'
                                                    }`}
                                                >
                                                    <span aria-hidden="true" className={`w-5 h-5 flex items-center justify-center shrink-0 ${isSingle ? 'rounded-full' : 'rounded-sm'} border ${isSelected ? 'border-[var(--color-ink)]' : 'border-[var(--color-rule)]'}`}>
                                                        {isSelected && <span className={`w-2.5 h-2.5 bg-[var(--color-ink)] ${isSingle ? 'rounded-full' : 'rounded-sm'}`} />}
                                                    </span>
                                                    <span className={`text-base leading-normal text-[var(--color-ink)] ${isSelected ? 'font-bold' : ''}`}>
                                                        {localize(subChoice, 'name')}
                                                        {isSoldOut && <span className="font-normal text-[var(--color-muted)]"> ({L.soldOut})</span>}
                                                    </span>
                                                    {Number(subChoice.price_modifier) > 0 && (
                                                        <span className="ml-auto font-mono text-sm text-[var(--color-neutral)]">+{Number(subChoice.price_modifier)}</span>
                                                    )}
                                                </button>
                                            )
                                        })}
                                    </div>
                                </div>
                            )
                        })

                        return (
                            <div key={group.id} className="mb-2 bg-[var(--color-paper)] border-b border-[var(--color-rule)]">
                                <div className="flex justify-between items-baseline p-4 border-b border-[var(--color-rule)] bg-[var(--color-paper)]">
                                    <h4 className="font-bold text-base text-[var(--color-ink)]">{localize(group, 'name')}</h4>
                                    <div className={`text-xs text-[var(--color-neutral)] whitespace-nowrap ${labels ? '' : 'font-mono'}`}>
                                        {group.is_required && <span className="text-[var(--color-accent)] font-bold mr-1">{L.required}</span>}
                                        {group.selection_type === 'single' ? L.pickOne : fill(L.pickMax, { n: group.max_selection })}
                                    </div>
                                </div>

                                <div className="flex flex-col">
                                    {group.option_choices?.sort((a, b) => a.display_order - b.display_order).map((choice, index) => {
                                        const isSoldOut = choice.is_available === false;
                                        const isSelected = currentSelections.includes(choice.id)
                                        const isLast = index === group.option_choices.length - 1;
                                        return (
                                            <Fragment key={choice.id}>
                                            <div
                                                onClick={() => {
                                                    if (!isSoldOut) handleOptionToggle(group, choice.id);
                                                }}
                                                className={`flex justify-between items-center p-4 select-none touch-manipulation ${
                                                    isSoldOut 
                                                        ? 'opacity-40 cursor-not-allowed bg-gray-50' 
                                                        : 'cursor-pointer active:bg-[var(--color-paper-2)]'
                                                } ${!isLast ? 'border-b border-[var(--color-rule)]' : ''}`}
                                            >
                                                <div className="flex items-center gap-3">
                                                    <div className={`w-5 h-5 flex items-center justify-center shrink-0 ${group.selection_type === 'single' ? 'rounded-full' : 'rounded-sm'} border ${isSelected ? 'border-[var(--color-ink)]' : 'border-[var(--color-rule)]'}`}>
                                                        {isSelected && <div className={`w-2.5 h-2.5 bg-[var(--color-ink)] ${group.selection_type === 'single' ? 'rounded-full' : 'rounded-sm'}`} />}
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <span className={`text-base ${isSelected ? 'font-bold text-[var(--color-ink)]' : 'text-[var(--color-ink)]'}`}>{localize(choice, 'name')}</span>
                                                        {isSoldOut && (
                                                            <span className="text-[10px] font-mono font-bold text-red-600 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded-sm">
                                                                {L.soldOut}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                {Number(choice.price_modifier) > 0 && (
                                                    <span className={`font-mono text-sm ${isSelected ? 'font-bold text-[var(--color-ink)]' : 'text-[var(--color-neutral)]'}`}>
                                                        +{Number(choice.price_modifier)}
                                                    </span>
                                                )}
                                            </div>
                                            {isSelected && renderFollowUps(choice, isLast)}
                                            </Fragment>
                                        )
                                    })}
                                </div>

                            </div>
                        )
                    })}

                    {/* Special Note */}
                    <div className="bg-[var(--color-paper)] border-b border-[var(--color-rule)] mb-8">
                        <label className="flex items-center justify-between p-4 border-b border-[var(--color-rule)]">
                            <span className="font-bold text-base text-[var(--color-ink)]">{L.specialNote}</span>
                            <span className={`text-xs text-[var(--color-neutral)] ${labels ? '' : 'font-mono'}`}>{L.optional}</span>
                        </label>
                        <div className="p-4">
                            <input
                                type="text"
                                placeholder={L.notePlaceholder}
                                value={itemNote}
                                onChange={(e) => setItemNote(e.target.value)}
                                className="w-full bg-[var(--color-paper-2)] border border-[var(--color-rule)] px-4 py-3 text-base text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-ink)] touch-manipulation"
                            />
                        </div>
                    </div>
                </div>

                {/* Footer Controls */}
                <div className="p-4 border-t border-[var(--color-rule)] bg-[var(--color-paper)] safe-area-bottom shrink-0 touch-manipulation select-none flex flex-col gap-4">
                    <div className="flex items-center justify-between">
                        <span className={`font-bold text-[var(--color-neutral)] text-sm ${labelFace}`}>{L.quantity}</span>
                        <div className="flex items-center border border-[var(--color-rule)] bg-[var(--color-paper)]">
                            <button onClick={() => setQuantity(Math.max(1, quantity - 1))} className="w-12 h-12 flex items-center justify-center text-[var(--color-ink)] disabled:opacity-30 active:bg-[var(--color-paper-2)] touch-manipulation" disabled={quantity <= 1}><Minus size={18} /></button>
                            <span className="font-mono font-bold w-10 text-center text-lg text-[var(--color-ink)]">{quantity}</span>
                            <button onClick={() => setQuantity(quantity + 1)} className="w-12 h-12 flex items-center justify-center text-[var(--color-ink)] active:bg-[var(--color-paper-2)] touch-manipulation border-l border-[var(--color-rule)]"><Plus size={18} /></button>
                        </div>
                    </div>

                    <button
                        onClick={handleConfirm}
                        className="w-full bg-[var(--color-ink)] hover:bg-[var(--color-ink)]/90 text-[var(--color-paper)] py-4 font-bold flex justify-between px-6 text-base cursor-pointer touch-manipulation active:scale-[0.99] transition-transform"
                    >
                        <span>{L.addToOrder}</span>
                        <span className="font-mono">{currentTotal}.-</span>
                    </button>
                </div>
            </motion.div>
        </div>
    )
}
