// src/api/invoices.ts — invoices through the web gateway, as the logged-in user.
// Used for test setup: a case whose precondition is "invoices for the apartment must be created" gets an approved
// invoice through the API, so only the steps the case checks go through the UI. Bodies are the ones New EM's own
// Add Invoice form and Approve button send (`POST /invoices`, `POST /invoices/:id/approve` with an empty object).
import { type APIRequestContext } from '@playwright/test';
import { getCategories } from '@api/categories';
import { isoDate, type Apartment } from '@api/estates';

export interface PaymentTerm { id: number; name: string; net_days: number; status: string }

/** The fields of an invoice the payment cases read back (amounts as the API sends them, e.g. "10000.0000"). */
export interface Invoice {
  id: number;
  code: string | null;
  status: 'DRAFT' | 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
  currency_code: string;
  grand_total: string;
  paid_amount: string;
  due_amount: string;
}

async function json(res: Awaited<ReturnType<APIRequestContext['get']>>, what: string) {
  if (!res.ok()) throw new Error(`${what} → ${res.status()} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export async function getPaymentTerms(request: APIRequestContext): Promise<PaymentTerm[]> {
  const body = await json(await request.get('/api/gw/payment-terms'), 'GET payment-terms');
  return (body.items ?? body) as PaymentTerm[];
}

export async function getInvoice(request: APIRequestContext, id: number): Promise<Invoice> {
  return json(await request.get(`/api/gw/invoices/${id}`), `GET invoices/${id}`);
}

/**
 * Category for setup invoices: the first of `preferred` the environment has (the test env names it
 * "Maintenance Service"), else its first active income category.
 */
async function incomeCategory(request: APIRequestContext, preferred = ['Maintenance Service']) {
  const active = (await getCategories(request, 'INCOME')).filter(c => c.status === 'ACTIVE');
  const found = preferred.map(n => active.find(c => c.name === n)).find(Boolean) ?? active[0];
  if (!found) throw new Error('no active income category on this environment');
  return found;
}

/**
 * Approved MMK invoice for `apartment`: one line `amount` × 1, no tax, no discount, dated `date`, payment term
 * "+7 days" (or the first active term). The logged-in user approves its own draft (the admin role may self-approve).
 */
export async function createApprovedInvoice(request: APIRequestContext, apartment: Apartment,
  opts: { amount: string; date?: Date; description?: string }): Promise<Invoice> {
  const terms = (await getPaymentTerms(request)).filter(t => t.status === 'ACTIVE');
  const term = terms.find(t => t.net_days === 7) ?? terms[0];
  if (!term) throw new Error('no active payment term on this environment');
  const category = await incomeCategory(request);
  const draft = await json(await request.post('/api/gw/invoices', {
    data: {
      type: 'INVOICE', estate_id: apartment.id, currency_code: 'MMK', invoice_date: isoDate(opts.date ?? new Date()),
      category_id: category.id, payment_term_id: term.id, grand_total: null,
      items: [{ description: opts.description ?? 'Maintenance fees', quantity: '1', unit_price: opts.amount, tax_type: 'NO_TAX', discount_type: null }]
    }
  }), 'POST invoices');
  const approved = await json(await request.post(`/api/gw/invoices/${draft.id}/approve`, { data: {} }), `POST invoices/${draft.id}/approve`);
  if (approved.status !== 'UNPAID') throw new Error(`invoice ${draft.id} is ${approved.status} after approve, expected UNPAID (a second approver may be required)`);
  return approved as Invoice;
}
