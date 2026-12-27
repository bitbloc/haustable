import React, { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Plus, Minus } from 'lucide-react'
import { cleanMenuDescription } from '../../utils/menuDescription'

// Using Lucide 'Plus' instead of custom SVG for better consistency if possible, 
// but sticking to the custom one to preserve exact look if preferred. 
// The user used a custom one, let's include it here locally.

const PlusIcon = ({ size }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
)
// The custom PlusIcon component is no longer needed as Lucide's Plus and Minus are used directly.

const MenuCard = ({ item, mode, onAdd, onRemove, qty, t, sideDishes, sideDishEnabled }) => {
    const hasOptions = item.menu_item_options && item.menu_item_options.length > 0
    const description = cleanMenuDescription(item.description)
    const [ripples, setRipples] = useState([])

    const createRipple = (e) => {
        const button = e.currentTarget.getBoundingClientRect()
        // Improve ripple positioning to be centered or click-relative? 
        // User asked for "spread out", centered on button/click is standard.
        // Let's make it emanate from the center of the button for a "scent" effect.
        const size = Math.max(button.width, button.height)
        const x = e.clientX - button.left - size / 2
        const y = e.clientY - button.top - size / 2
        
        // Actually, for "scent spreading out", maybe center of the button is best?
        // Let's stick to click position for interactivity, or center for "aura".
        // "Ripple effect" usually implies click feedback.
        
        const newRipple = {
            x,
            y,
            size,
            id: Date.now()
        }
        
        setRipples((prev) => [...prev, newRipple])
        
        // Clean up ripple after animation
        setTimeout(() => {
            setRipples((prev) => prev.filter((r) => r.id !== newRipple.id))
        }, 1000)

        // Trigger the actual action
        onAdd(item)
    }

    return (
        <div className={`group bg-paper rounded-rams p-3 border border-[var(--color-rule)] transition-all relative overflow-hidden ${mode === 'list' ? 'flex gap-4' : ''}`}>

            {/* Image & Side Dish "Bento" Block */}
            <div className={`flex flex-col gap-1.5 ${mode === 'list' ? 'w-24 shrink-0' : 'mb-3'}`}>
                {/* Main Steak Image */}
                <div className={`bg-canvas rounded-rams overflow-hidden relative ${mode === 'list' ? 'aspect-square' : 'aspect-[4/3]'}`}>
                    {item.image_url ? (
                        <img src={item.image_url} alt={item.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" loading="lazy" />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center text-subInk">
                            <span className="text-sm">ไม่มีรูป</span>
                        </div>
                    )}

                    {mode !== 'list' && qty > 0 && (
                        <div className="absolute top-2 right-2 bg-ink text-paper border border-[var(--color-rule)] px-2 py-0.5 rounded-none flex items-center justify-center text-xs font-mono font-bold z-10">
                            x{qty}
                        </div>
                    )}
                    
                     {/* Clickable Overlay for Main Image */}
                    <div className="absolute inset-0 cursor-pointer" onClick={(e) => onAdd(item)}></div>

                    {item.is_recommended && (
                        <div className="absolute top-2 left-2 bg-plum text-cream border border-plum text-sm font-bold px-2 py-0.5 rounded-none z-10 leading-normal">
                            {t ? t('recommendedShort') : 'แนะนำ'}
                        </div>
                    )}
                </div>

                {/* Side Dishes Row (Bento Style) */}
                {sideDishEnabled && sideDishes && sideDishes.length > 0 && (
                    <div className="grid grid-cols-4 gap-1.5 px-0.5">
                        {sideDishes.map((sd) => (
                            <div key={sd.id} className="aspect-square rounded-rams overflow-visible relative group/sd cursor-help">
                                {/* Thumbnail */}
                                <div className="w-full h-full rounded-rams bg-canvas overflow-hidden border border-[var(--color-rule)] transition-transform hover:scale-105 relative z-10">
                                     <img src={sd.url} alt={sd.name} className="w-full h-full object-cover" loading="lazy" />
                                </div>
                                
                                {/* Tooltip (Popping UP) */}
                                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-max max-w-[120px] pointer-events-none opacity-0 group-hover/sd:opacity-100 transition-all duration-300 transform translate-y-2 group-hover/sd:translate-y-0 text-center z-50">
                                    <div className="bg-ink backdrop-blur-md text-paper text-[10px] font-mono font-bold px-2 py-1.5 rounded-none border border-[var(--color-rule)] whitespace-nowrap uppercase">
                                        {sd.name}
                                        {/* Arrow */}
                                        <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-[1px] border-4 border-transparent border-t-ink"></div>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Content */}
            <div className="flex-1 min-w-0 flex flex-col justify-between">
                <div>
                    <div className="flex justify-between items-start min-w-0">
                        {/* leading-normal: truncate is overflow:hidden, tighter leading clips Thai tone marks */}
                        <h3 className="flex-1 min-w-0 font-bold text-ink truncate leading-normal">{item.name}</h3>
                    </div>
                    {description && <p className="text-sm text-subInk line-clamp-2 leading-relaxed mt-1">{description}</p>}
                </div>

                <div className="flex flex-wrap items-end justify-between gap-2 mt-2">
                    <span className="font-mono font-bold text-lg text-ink">{item.price}.-</span>

                    {hasOptions ? (
                        <div className="relative overflow-visible"> 
                           {/* Ripples Container (Absolute to button/container) */}
                           {ripples.map((ripple) => (
                                <motion.span
                                    key={ripple.id}
                                    initial={{ transform: "scale(0)", opacity: 0.5 }}
                                    animate={{ transform: "scale(4)", opacity: 0 }}
                                    transition={{ duration: 0.8, ease: "easeOut" }}
                                    style={{
                                        position: 'absolute',
                                        top: 0, 
                                        left: 0,
                                        width: '100%',
                                        height: '100%',
                                        borderRadius: '9999px',
                                        backgroundColor: 'rgba(0,0,0, 0.1)', // Light spreading color
                                        pointerEvents: 'none',
                                        zIndex: 0
                                    }}
                                />
                            ))}

                            <button
                                onClick={createRipple}
                                className="relative overflow-hidden bg-ink text-paper h-12 min-w-12 justify-center pl-3 pr-3 rounded-none border border-[var(--color-rule)] text-sm font-mono font-bold active:scale-95 transition-all duration-300 flex items-center gap-0 group-hover:pr-4 hover:bg-paper hover:text-ink hover:border-ink z-10 uppercase"
                                style={{ maxWidth: '100%' }}
                            >
                                <Plus size={16} className="shrink-0" />
                                <span className="max-w-0 opacity-0 group-hover:max-w-[100px] group-hover:opacity-100 group-hover:ml-1 transition-all duration-300 whitespace-nowrap overflow-hidden">
                                    เลือกอร่อย
                                </span>
                            </button>
                        </div>
                    ) : (
                        qty === 0 ? (
                            <button onClick={() => onAdd(item)} aria-label="เพิ่ม" className="bg-canvas text-ink border border-[var(--color-rule)] w-12 h-12 rounded-none flex items-center justify-center hover:bg-paper hover:border-ink transition-colors active:scale-90">
                                <Plus size={16} />
                            </button>
                        ) : (
                            <div className="flex items-center gap-1 bg-ink text-paper rounded-none border border-ink">
                                <button onClick={(e) => { e.stopPropagation(); onRemove(item); }} aria-label="ลด" className="w-12 h-12 flex items-center justify-center active:scale-90"><Minus size={14} /></button>
                                <span className="font-bold font-mono text-base min-w-4 text-center">{qty}</span>
                                <button onClick={(e) => { e.stopPropagation(); onAdd(item); }} aria-label="เพิ่ม" className="w-12 h-12 flex items-center justify-center active:scale-90"><Plus size={14} /></button>
                            </div>
                        )
                    )}
                </div>
            </div>
        </div>
    )
}

export default React.memo(MenuCard)
