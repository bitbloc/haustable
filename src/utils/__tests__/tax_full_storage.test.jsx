import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A receipt issued on an iPhone whose storage for this site was full reached the database but was
// never shown: writing the local copy threw right after the insert. The database here accepts
// everything; only the browser's storage is full.
const db = vi.hoisted(() => ({ invoices: [], inserts: [], rpcs: [], settings: [] }));

vi.mock('../../lib/supabaseClient', () => {
    const from = (table) => {
        const state = {};
        const answer = () => {
            if (state.insert) {
                const row = { id: `new-${db.inserts.length + 1}`, ...state.insert[0], ...(table === 'tax_invoices' ? { invoice_number: 'REC-209901-0002' } : {}) };
                db.inserts.push({ table, row });
                if (table === 'tax_invoices') db.invoices = [row, ...db.invoices];
                return { data: state.single ? row : [row], error: null };
            }
            if (state.single) return { data: null, error: null };
            if (table === 'tax_invoices') return { data: state.dupeCheck ? [] : db.invoices, error: null };
            if (table === 'app_settings') return { data: db.settings, error: null };
            return { data: [], error: null };
        };
        const chain = new Proxy({}, {
            get: (_, prop) => {
                if (prop === 'then') return (resolve, reject) => Promise.resolve(answer()).then(resolve, reject);
                return (...args) => {
                    if (prop === 'insert') state.insert = args[0];
                    if (prop === 'neq') state.dupeCheck = true;
                    if (prop === 'single' || prop === 'maybeSingle') state.single = true;
                    return chain;
                };
            },
        });
        return chain;
    };
    const channel = { on: () => channel, subscribe: () => channel };
    return {
        supabase: {
            from,
            rpc: async (name, args) => {
                db.rpcs.push({ name, args });
                return { data: { ...args.p_new, id: 'reissued', invoice_number: 'REC-209901-0003' }, error: null };
            },
            channel: () => channel,
            removeChannel: () => {},
            storage: { from: () => ({ upload: async () => ({ data: null, error: null }) }) },
            auth: { getSession: async () => ({ data: { session: null } }), getUser: async () => ({ data: { user: null } }) },
        },
    };
});

vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), {
        success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(), dismiss: vi.fn(),
    }),
}));

import { toast } from 'sonner';
import TaxInvoiceModal from '../../components/admin/tax/TaxInvoiceModal';
import ExpenseModal from '../../components/admin/tax/ExpenseModal';
import AdminTaxHub from '../../components/admin/tax/AdminTaxHub';
import { saveLocalCopy, readLocalCopy } from '../localCopy';

const COMPANY = { tax_company_name: 'Test shop', tax_id: '1234567890121', tax_address: 'Test address' };
const OLD = { id: 'old-1', invoice_number: 'REC-209901-0001', doc_type: 'receipt', customer_name: 'Old buyer', customer_type: 'company', status: 'issued', total_amount: 100, items: [{ name: 'Food', quantity: 1, price: 100 }], issued_at: '2099-01-01T05:00:00Z', created_at: '2099-01-01T05:00:00Z' };
const BOOKING = { id: 'booking-1', booking_time: '2099-01-02T05:00:00Z', total_amount: 100, pickup_contact_name: 'New buyer', order_items: [{ item_name: 'Food', quantity: 1, price_at_time: 100 }] };

let root = null;
let host = null;
const mount = async (element) => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root.render(element); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};
const button = (text) => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
const click = async (el) => {
    await act(async () => { el.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};
const type = async (el, value) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const fillStorage = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
});

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    db.invoices = [OLD];
    db.inserts = [];
    db.rpcs = [];
    db.settings = Object.entries(COMPANY).map(([key, value]) => ({ key, value }));
    localStorage.clear();
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
    vi.restoreAllMocks();
    if (root) await act(async () => { root.unmount(); });
    root = null;
    document.body.innerHTML = '';
});

describe('tax screens on a device whose storage is full', () => {
    it('hands the issued receipt back so it is shown, and reports no error', async () => {
        fillStorage();
        const onSaveSuccess = vi.fn();
        await mount(<TaxInvoiceModal booking={BOOKING} companySettings={COMPANY} onClose={() => {}} onSaveSuccess={onSaveSuccess} />);
        await click(button('บันทึกเอกสาร'));

        expect(db.inserts.filter(i => i.table === 'tax_invoices')).toHaveLength(1);
        expect(onSaveSuccess).toHaveBeenCalledTimes(1);
        expect(onSaveSuccess.mock.calls[0][0].invoice_number).toBe('REC-209901-0002');
        expect(toast.error).not.toHaveBeenCalled();
        // The step after the local copy runs too
        expect(db.inserts.some(i => i.table === 'tax_customer_profiles')).toBe(true);
    });

    it('lists what the database has, not the old copy left in the browser', async () => {
        localStorage.setItem('onhaus_tax_invoices', JSON.stringify([OLD]));
        localStorage.setItem('onhaus_tax_invoice_period_v2', 'all');
        db.invoices = [{ ...OLD, id: 'new-1', invoice_number: 'REC-209901-0002' }, OLD];
        fillStorage();
        await mount(<AdminTaxHub />);

        expect(host.textContent).toContain('REC-209901-0002');
        expect(host.textContent).toContain('REC-209901-0001');
    });

    it('frees the space the old bills copy took', async () => {
        localStorage.setItem('onhaus_tax_bookings_cache', '[]');
        await mount(<AdminTaxHub />);
        expect(localStorage.getItem('onhaus_tax_bookings_cache')).toBeNull();
    });

    it('closes the expense form after one save, so nobody saves it twice', async () => {
        fillStorage();
        const onSaveSuccess = vi.fn();
        await mount(<ExpenseModal existingExpense={{ id: 'local_1', title: 'Rice', amount: 50, expense_date: '2099-01-02', category: 'raw_material', vendor_name: 'Shop', doc_type: 'cash_bill' }} onClose={() => {}} onSaveSuccess={onSaveSuccess} />);
        await click([...document.querySelectorAll('button')].filter(b => /บันทึก/.test(b.textContent)).pop());

        expect(db.inserts.filter(i => i.table === 'store_expenses')).toHaveLength(1);
        expect(onSaveSuccess).toHaveBeenCalledTimes(1);
        expect(toast.error).not.toHaveBeenCalled();
    });

    it('the copy helper never throws', () => {
        expect(saveLocalCopy('k', { a: 1 })).toBe(true);
        expect(readLocalCopy('k')).toEqual({ a: 1 });
        localStorage.setItem('broken', '{');
        expect(readLocalCopy('broken', [])).toEqual([]);
        fillStorage();
        expect(saveLocalCopy('k', { a: 2 })).toBe(false);
    });
});

describe('correcting an issued receipt', () => {
    it('points at the empty reason field, then reissues once it is filled', async () => {
        const onSaveSuccess = vi.fn();
        await mount(<TaxInvoiceModal existingInvoice={OLD} companySettings={COMPANY} onClose={() => {}} onSaveSuccess={onSaveSuccess} />);
        await click(button('ยกเลิกใบเดิมและออกใบใหม่'));

        const field = document.getElementById('reissue-reason');
        expect(document.activeElement).toBe(field);
        expect(field.getAttribute('aria-invalid')).toBe('true');
        expect(document.querySelector('[role="alert"]')).not.toBeNull();
        expect(db.rpcs).toHaveLength(0);

        await type(field, 'แก้ชื่อผู้ซื้อ');
        expect(document.querySelector('[role="alert"]')).toBeNull();
        await click(button('ยกเลิกใบเดิมและออกใบใหม่'));

        expect(db.rpcs.map(r => r.name)).toEqual(['reissue_tax_invoice']);
        expect(db.rpcs[0].args.p_reason).toContain('แก้ชื่อผู้ซื้อ');
        expect(onSaveSuccess).toHaveBeenCalledTimes(1);
    });
});
