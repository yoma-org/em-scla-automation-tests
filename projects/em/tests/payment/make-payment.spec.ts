// Make Payment (docs/test-cases/features/10-make-payment.md). Each test pays an invoice of its own new apartment
// with a new owner (both created through the API), so the apartment / contact check areas belong to the test alone.
// Precondition "invoices for apartments must be created" is set up through the API (an approved 10,000 MMK invoice,
// no tax): the cases check the payment, not the invoice form (INV-* cover that). A wallet to pay from is recharged
// through the API too.
// Shared totals (Dashboard AR, AR total) are read before and after the payment under the same lock the invoice tests
// use, so the payment is the only document of this run between the two reads.
//
// Test data the environment must have: Location "MO - A5" and Received In "CB Bank" (cases). When it does not list
// them, the case is blocked (fails at step 3 with "BLOCKED: …"): it never passes on another location or account.
// Amounts are whole numbers on purpose: 2-decimal invoice totals hit BUG-01 (EM-93, rounding), which these cases
// do not test.
import { test, expect } from '@fixtures';
import { type Page } from '@playwright/test';
import { testCase } from '@helpers/testCase';
import { evidence } from '@helpers/evidence';
import { withLock } from '@helpers/lock';
import { amountOrNull, subtractAmount } from '@helpers/money';
import { createApartmentWithOwner, type Apartment } from '@api/estates';
import { createApprovedInvoice, getInvoice, type Invoice } from '@api/invoices';
import { rechargeWallet, walletBalance } from '@api/wallet';
import { AREAS, compareCheckAreas, readCheckAreas, SHARED_AREAS, type AreaKey, type Snapshot } from '@helpers/checkAreas';
import { filterTypeFor } from '@pages/invoices/InvoiceListPages';
import { MakePaymentPage } from '@pages/payments/MakePaymentPage';
import { ApartmentWalletTab } from '@pages/apartments/ApartmentWalletTab';
import { Routes } from '@constants/Routes';

/** Test data shared by the cases. The invoice is 10,000 MMK in every case. */
const CASE = {
  invoice: '10000',
  location: ['MO - A5'],
  receivedIn: [/^CB Bank\b(?!.*USD)/]
};

/** Areas a payment case reads: every invoice-case area except the Inv/DN drafts and the pending-approval counter. */
const PAYMENT_AREAS: AreaKey[] = (Object.keys(AREAS) as AreaKey[]).filter(k => !['draftList', 'pendingInvDn'].includes(k));

/**
 * Check areas around a payment on the test's own apartment: everything before, the payment, and the shared totals
 * after run under one lock; the apartment's own areas are read after it, outside the lock.
 */
async function checkAreasAroundPayment<T>(page: Page, apartment: Apartment, action: () => Promise<T>)
  : Promise<{ before: Snapshot; after: Snapshot; changed: AreaKey[]; result: T }> {
  const filterType = filterTypeFor(new Date());
  const shared = PAYMENT_AREAS.filter(k => SHARED_AREAS.includes(k));
  const own = PAYMENT_AREAS.filter(k => !SHARED_AREAS.includes(k));
  const { result: locked, waitedMs } = await withLock('em-shared-totals', async () => {
    const before = await test.step('Check areas: before (locked)', () => readCheckAreas(page, apartment, filterType, 'before', PAYMENT_AREAS));
    const result = await action();
    const afterShared = await test.step('Check areas: after (shared totals, locked)', () => readCheckAreas(page, apartment, filterType, 'after', shared));
    return { before, result, afterShared };
  });
  if (waitedMs >= 1_000) test.info().annotations.push({ type: 'lock', description: `waited ${Math.round(waitedMs / 1000)} s for another test's shared-totals window` });
  const afterOwn = await test.step('Check areas: after', () => readCheckAreas(page, apartment, filterType, 'after', own));
  const after = { ...locked.afterShared, ...afterOwn } as Snapshot;
  return { before: locked.before, after, changed: await compareCheckAreas(locked.before, after), result: locked.result };
}

/**
 * The MMK amount in an area's text, or null. The Dashboard card lists one block per currency, in no fixed order
 * ("… ¥ ¥ 0.00 JPY … Ks 4,813,925.13 Ks MMK Current … $ $ 250.00 USD …"): its MMK block is "Ks <amount> Ks MMK".
 * Other areas show MMK only ("Accounts Receivable 1,370,949.99 Ks"): their first amount.
 */
function firstAmount(text: string | undefined): string | null {
  const mmk = /Ks\s*(-?[\d,]+\.\d{2})\s*Ks\s*MMK\b/.exec(text ?? '');
  if (mmk) return amountOrNull(mmk[1]);
  for (const m of (text ?? '').matchAll(/-?\(?[\d,]+\.\d{2}\)?(?:\s*Ks)?/g)) {
    const v = amountOrNull(m[0]);
    if (v !== null) return v;
  }
  return null;
}

/** "990000.00" → a pattern for "990,000.00" as the screens print it. */
function moneyPattern(amount: string): string {
  const [whole, cents = '00'] = amount.split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}\\.${cents}`;
}

/**
 * A row of the invoice register or the Report – Invoices list: "<code> … Total · Paid · Due" (both list them in this
 * order, with or without the "Ks" mark).
 */
function totalsRow(code: string, total: string, paid: string, due: string): RegExp {
  return new RegExp(`${code}.*${[total, paid, due].map(moneyPattern).join('(?: Ks)? ')}`);
}

/** Dashboard AR and the AR total go down by exactly `paid` ("10000.00"). */
function expectSharedArDrop(before: Snapshot, after: Snapshot, changed: AreaKey[], paid: string): void {
  for (const k of ['dashboardAr', 'arTotal'] as const) {
    const [b, a] = [firstAmount(before[k]), firstAmount(after[k])];
    if (b === null || a === null) expect.soft(changed, `${AREAS[k]} changes`).toContain(k);
    else expect.soft(subtractAmount(b, a), `${AREAS[k]} goes down by the payment (before ${b}, after ${a})`).toBe(paid);
  }
}

/**
 * Setup: own apartment with a new owner and an approved 10,000 MMK invoice (API). The invoice adds to the shared AR
 * totals, so it is created under the shared-totals lock: never inside another test's before / after window.
 */
async function setup(page: Page, label: string): Promise<{ apartment: Apartment; invoice: Invoice }> {
  return test.step('Setup: own apartment with a new owner and an approved 10,000 MMK invoice (API)', async () => {
    const apartment = await createApartmentWithOwner(page.request, test.info(), new Date(Date.now() - 30 * 864e5));
    const { result: invoice } = await withLock('em-shared-totals', () => createApprovedInvoice(page.request, apartment, { amount: CASE.invoice }));
    test.info().annotations.push({ type: 'data', description: `${label}: ${apartment.name} (estate ${apartment.id}), owner contact ${apartment.owner.id}, invoice ${invoice.code} (#${invoice.id}) ${invoice.grand_total} MMK` });
    return { apartment, invoice };
  });
}

/**
 * From the Dashboard: a left-menu entry, then its register's Keyword Search for `name`, then the row's profile icon
 * ("Open apartment …" / "Open contact …") that links to `href`.
 */
async function openFromLeftMenu(page: Page, menu: 'Apartments' | 'Contacts', listUrl: RegExp, name: string, href: string): Promise<void> {
  await page.goto(Routes.dashboard);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: menu, exact: true }).click();
  await expect(page).toHaveURL(listUrl);
  await page.getByRole('searchbox', { name: 'Keyword Search' }).fill(name);
  await page.getByRole('link', { name: /^Open (apartment|contact) / }).and(page.locator(`[href="${href}"]`)).click();
  await expect(page).toHaveURL(new RegExp(`${href}(\\?|$)`));
}

/** Steps 1-2 from Apartment › Invoices › [Make Payment]. */
async function openFromApartment(page: Page, form: MakePaymentPage, apartment: Apartment): Promise<void> {
  await test.step('1. Click "Apartment" from left menu and click manage button of the apartment', async () => {
    await openFromLeftMenu(page, 'Apartments', /\/estates$/, apartment.name, Routes.apartment(apartment.id));
    await expect(page.getByRole('tablist', { name: 'Apartment sections' })).toBeVisible();
  });
  await test.step('2. Click "Invoice" tab and click "Make Payment" button', async () => {
    await page.getByRole('tab', { name: /^Invoices/ }).click();
    await page.getByRole('tabpanel', { name: /^Invoices/ }).getByRole('link', { name: 'Make Payment', exact: true }).click();
    await form.loaded();
  });
}

/** Steps 1-2 from Contact › Unpaid Invoices › [Make Payment] (a menu with one link per apartment of the contact). */
async function openFromContact(page: Page, form: MakePaymentPage, apartment: Apartment): Promise<void> {
  await test.step('1. Click "Contacts" from left menu and open the owner contact', async () => {
    await openFromLeftMenu(page, 'Contacts', /\/estates\/contacts$/, apartment.owner.name, Routes.contact(apartment.owner.id));
    await expect(page.getByRole('tab', { name: /^Unpaid Invoices/ })).toBeVisible();
  });
  await test.step('2. Click "Unpaid Invoice" tab and click "Make Payment" button', async () => {
    await page.getByRole('tab', { name: /^Unpaid Invoices/ }).click();
    await page.getByRole('tabpanel').getByRole('button', { name: 'Make Payment', exact: true }).click();
    await page.locator(`a[href="${Routes.makePayment(apartment.id)}"]`).click();
    await form.loaded();
  });
}

interface PayOptions {
  /** Payment Method; Cash is the form's default. Wallet hides Received In. */
  method: 'Cash' | 'Wallet';
  /** Received Amount typed by the user; none for Wallet (the invoice line is ticked instead). */
  received?: string;
  /** What the invoice line must take after the form spreads the amount, e.g. "1000.00". */
  line: string;
  /** What Credit To Wallet must show (overpayment), e.g. "990000.00". */
  credit?: string;
  /** The invoice's status in the posted message: PAID / PARTIALLY_PAID. */
  status: Invoice['status'];
  tag: string;
}

/** Steps 3-5 on the open Make Payment form. Returns the posted voucher (RV-… or WP-…). */
async function paySteps(page: Page, form: MakePaymentPage, invoice: Invoice, o: PayOptions): Promise<string> {
  const code = invoice.code!;
  await test.step(`3. Select Currency, Location, Payment Method${o.method === 'Wallet' ? '' : ' and Received In account'}`, async () => {
    await expect.soft(form.currency, 'Invoice Currency Type').toHaveText(/^MMK\b/);
    // choose() blocks the case when the environment lacks the case's location or account.
    const location = await form.choose(form.location, CASE.location);
    if (o.method === 'Cash') await expect(form.paymentMethod, 'Payment Method (Cash is the default)').toHaveText('Cash');
    else await form.choose(form.paymentMethod, [o.method]);
    let account = '—';
    if (o.method === 'Wallet') await expect.soft(form.receivedIn, 'Received In is hidden when paying from the wallet').toHaveCount(0);
    else account = await form.choose(form.receivedIn, CASE.receivedIn);
    test.info().annotations.push({ type: 'data', description: `Location "${location}", Payment Method "${o.method}", Received In "${account}"` });
  });

  await test.step(o.received ? `4. Enter received amount ${o.received} MMK` : `4. Select invoice ${code} to pay`, async () => {
    if (o.received) {
      await form.receivedAmount.fill(o.received);
      // Tab out as a user does: leaving the box spreads the amount over the open invoices (and any excess to Credit
      // To Wallet). A programmatic blur does not, and Confirm would then only spread ("The Received Amount changed, so
      // the invoice lines … were filled again. Check them, then press Confirm.").
      await form.receivedAmount.press('Tab');
    } else {
      // The tick toggles: a second press empties a line that already takes the whole due.
      if ((await form.payInFull(code).getAttribute('aria-pressed')) !== 'true') await form.payInFull(code).click();
    }
    await expect.poll(async () => amountOrNull(await form.invoiceAmount(code).inputValue()), `Pay amount of ${code}`).toBe(o.line);
    if (o.credit) await expect.poll(async () => amountOrNull(await form.creditToWallet.inputValue()), 'Credit To Wallet').toBe(o.credit);
    await evidence(page, `${o.tag}_step4-filled`);
  });

  return test.step('5. Click "Confirm" button', async () => {
    await form.confirmButton.click();
    await expect(form.posted, '"Payment posted — <voucher>"').toBeVisible({ timeout: 30_000 });
    const voucher = await form.voucherCode();
    const message = await form.postedText();
    test.info().annotations.push({ type: 'data', description: `posted: ${message}` });
    expect.soft(voucher, 'voucher kind').toMatch(o.method === 'Wallet' ? /^WP-/ : /^RV-/);
    expect.soft(message, `posted message: invoice ${code} is ${o.status}`).toMatch(new RegExp(`Invoice #${invoice.id} — ${o.status}\\b`));
    // A WP states what left the wallet; a receipt states what it credited to the wallet (0.00 when nothing was over).
    if (o.method === 'Wallet') expect.soft(message, 'posted message: paid from the wallet').toMatch(new RegExp(`Paid from the wallet: ${moneyPattern(o.line)}`));
    else expect.soft(message, 'posted message: wallet credit').toMatch(new RegExp(`Wallet credit: ${moneyPattern(o.credit ?? '0.00')}`));
    await evidence(page, `${o.tag}_step5-posted`);
    return voucher;
  });
}

async function expectInvoice(page: Page, invoice: Invoice, status: Invoice['status'], paid: string, due: string): Promise<void> {
  await test.step(`Invoice ${status}, paid ${paid}, due ${due} (API)`, async () => {
    const now = await getInvoice(page.request, invoice.id);
    expect.soft(now.status, 'invoice status').toBe(status);
    expect.soft(amountOrNull(now.paid_amount), 'invoice paid amount').toBe(paid);
    expect.soft(amountOrNull(now.due_amount), 'invoice due amount').toBe(due);
  });
}

/**
 * The voucher's rows in Cash Received › Recent Receipts: exactly one row per amount (a receipt is a row per
 * allocation, EM-101 / EM-102), and for a WP the "Paid from wallet · no cash" mark with "Wallet" as the account (EM-134).
 */
async function expectInRecentReceipts(page: Page, voucher: string, amounts: string[], tag: string): Promise<void> {
  const wp = voucher.startsWith('WP-');
  await test.step(`${voucher} is listed in Cash Received › Recent Receipts: ${amounts.length} row(s), ${amounts.join(' + ')}`, async () => {
    await page.goto('/accounts/inflows');
    const rows = page.getByRole('row').filter({ hasText: new RegExp(`\\b${voucher}\\b`) });
    await expect.soft(rows.first(), `${voucher} in Recent Receipts`).toBeVisible({ timeout: 30_000 });
    await expect.soft(rows, `${voucher}: one row per allocation, no extra rows`).toHaveCount(amounts.length);
    for (const amount of amounts)
      await expect.soft(rows.filter({ hasText: new RegExp(`(^|[^\\d,])${moneyPattern(amount)}`) }), `${voucher}: a row of ${amount}`).toHaveCount(1);
    if (wp) {
      await expect.soft(rows.first(), `${voucher}: marked "Paid from wallet · no cash"`).toContainText('Paid from wallet · no cash');
      await expect.soft(rows.first(), `${voucher}: Received In is the wallet`).toContainText('Wallet');
    }
    await evidence(page, `${tag}_recent-receipts`);
  });
}

async function expectWallet(page: Page, apartment: Apartment, balance: string, voucher: string, tag: string): Promise<void> {
  await test.step(`Apartment wallet: balance ${balance}, ${voucher} listed`, async () => {
    expect.soft(amountOrNull(await walletBalance(page.request, apartment)), 'wallet balance (API)').toBe(balance);
    // The tab prints "MMK Wallet Current Balance: …" only while the wallet holds money, so it is not waited for:
    // the voucher's row and its running Balance are what the case asks for.
    const tab = new ApartmentWalletTab(page);
    await page.goto(Routes.apartmentWallet(apartment.id));
    await tab.transactions.waitFor();
    const row = tab.transactions.getByRole('row').filter({ hasText: voucher }).first();
    await expect.soft(row, `${voucher} in the Wallet tab`).toBeVisible();
    if (await row.isVisible()) expect.soft(amountOrNull((await tab.cell(row, 'Balance').innerText()).trim()), `Wallet tab balance after ${voucher}`).toBe(balance);
    if (await tab.currentBalance.isVisible()) expect.soft(await tab.currentBalanceAmount(), 'Wallet tab current balance').toBe(balance);
    else test.info().annotations.push({ type: 'observed', description: `Wallet tab shows no "Wallet Current Balance" line at balance ${balance}` });
    await evidence(page, `${tag}_wallet`);
  });
}

test.describe('Make Payment', () => {
  test.describe.configure({ timeout: 480_000 });

  // PAY-001 data variants (case table): base = TC_MPM_001 from Apartment › Invoices; TC_MPM_002 from Contact › Unpaid
  // Invoices. One test per row, each on its own new apartment; only the base row is smoke.
  const PAY_001_VARIANTS = [
    { label: 'base', source: 'TC_MPM_001', entry: 'Apartment', smoke: true },
    { label: 'Entry=Contact > Unpaid Invoice tab', source: 'TC_MPM_002', entry: 'Contact', smoke: false }
  ] as const;
  for (const { label, source, entry, smoke } of PAY_001_VARIANTS)
  test(`PAY-001 [${label}] Make full payment for apartment invoice and verify SOA, RV, invoice status and AR`,
    testCase({ id: 'PAY-001', source, priority: 'P1', smoke, critical: true }),
    async ({ page }) => {
      const tag = `PAY-001_${entry.toLowerCase()}`;
      const { apartment, invoice } = await setup(page, entry);
      const form = new MakePaymentPage(page);
      const { before, after, changed, result: rv } = await checkAreasAroundPayment(page, apartment, async () => {
        await (entry === 'Apartment' ? openFromApartment : openFromContact)(page, form, apartment);
        return paySteps(page, form, invoice, { method: 'Cash', received: CASE.invoice, line: '10000.00', status: 'PAID', tag });
      });

      await expectInvoice(page, invoice, 'PAID', '10000.00', '0.00');
      await expectInRecentReceipts(page, rv, ['10000.00'], tag);
      await test.step('Expected 1 and 3: SOA, invoice and AR check areas', async () => {
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: a payment line is added`).toMatch(new RegExp(`Payment Received ${rv}\\b`));
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: nothing due after a full payment`).toMatch(/Balance Due:\s*0\.00/);
        expect.soft(after.apartmentInvoices, `${AREAS.apartmentInvoices}: invoice is Paid`).toMatch(new RegExp(`${invoice.code}.*\\bPaid\\b`));
        // The register has no Status column: Total · Paid · Due.
        expect.soft(after.invoiceList, `${AREAS.invoiceList}: Total 10,000 · Paid 10,000 · Due 0`).toMatch(totalsRow(invoice.code!, '10000.00', '10000.00', '0.00'));
        expect.soft(after.report, `${AREAS.report}: Total 10,000 · Paid 10,000 · Due 0`).toMatch(totalsRow(invoice.code!, '10000.00', '10000.00', '0.00'));
        expect.soft(after.arList, `${AREAS.arList}: the apartment owes nothing`).toBe('0 rows');
        expect.soft(after.apartmentSummary, `${AREAS.apartmentSummary}: AR 0`).toMatch(/^Accounts Receivable 0\.00 Ks/);
        expect.soft(after.contactSummary, `${AREAS.contactSummary}: AR 0`).toMatch(/^Accounts Receivable 0\.00 Ks/);
        expect.soft(after.contactUnpaid, AREAS.contactUnpaid).toBe('Unpaid Invoices (0) | 0 rows');
        expectSharedArDrop(before, after, changed, '10000.00');
      });
    });

  // 1,000 of the 10,000 invoice.
  test('PAY-003 Make partial payment; invoice becomes Partial Paid and due/AR reduce',
    testCase({ id: 'PAY-003', source: 'TC_MPM_004', priority: 'P1', smoke: true, critical: true }),
    async ({ page }) => {
      const tag = 'PAY-003';
      const { apartment, invoice } = await setup(page, 'Apartment');
      const form = new MakePaymentPage(page);
      const { before, after, changed, result: rv } = await checkAreasAroundPayment(page, apartment, async () => {
        await openFromApartment(page, form, apartment);
        return paySteps(page, form, invoice, { method: 'Cash', received: '1000', line: '1000.00', status: 'PARTIALLY_PAID', tag });
      });

      await expectInvoice(page, invoice, 'PARTIALLY_PAID', '1000.00', '9000.00');
      await expectInRecentReceipts(page, rv, ['1000.00'], tag);
      await test.step('Expected 1, 3 and 4: SOA, invoice status Partial Paid, due and AR reduced by 1,000', async () => {
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: a payment line is added`).toMatch(new RegExp(`Payment Received ${rv}\\b`));
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: 9,000 still due`).toMatch(/Balance Due:\s*9,000\.00/);
        expect.soft(after.apartmentInvoices, `${AREAS.apartmentInvoices}: invoice is partially paid, 9,000 due`).toMatch(new RegExp(`${invoice.code}.*9,000\\.00 Ks.*\\bPartial`, 'i'));
        expect.soft(after.invoiceList, `${AREAS.invoiceList}: Total 10,000 · Paid 1,000 · Due 9,000`).toMatch(totalsRow(invoice.code!, '10000.00', '1000.00', '9000.00'));
        expect.soft(after.report, `${AREAS.report}: Total 10,000 · Paid 1,000 · Due 9,000`).toMatch(totalsRow(invoice.code!, '10000.00', '1000.00', '9000.00'));
        expect.soft(after.arList, `${AREAS.arList}: the apartment still owes 9,000`).toMatch(/^1 row\(s\): .*9,000\.00 Ks/);
        expect.soft(after.arList, `${AREAS.arList}: Status "Partially paid"`).toMatch(new RegExp(`${invoice.code}.*\\bPartially paid\\b`));
        expect.soft(after.apartmentSummary, `${AREAS.apartmentSummary}: AR 9,000`).toMatch(/^Accounts Receivable 9,000\.00 Ks/);
        expect.soft(after.contactSummary, `${AREAS.contactSummary}: AR 9,000`).toMatch(/^Accounts Receivable 9,000\.00 Ks/);
        expect.soft(after.contactUnpaid, `${AREAS.contactUnpaid}: the invoice is still unpaid`).toMatch(/^Unpaid Invoices \(1\) \| 1 row\(s\):/);
        expect.soft(after.contactUnpaid, `${AREAS.contactUnpaid}: 9,000 due, Status "Partially paid"`).toMatch(new RegExp(`${invoice.code}.*9,000\\.00.*\\bPartially paid\\b`));
        expectSharedArDrop(before, after, changed, '1000.00');
      });
    });

  // The wallet is recharged with exactly the invoice amount before the payment (setup, outside the measured window),
  // so paying the whole invoice from it stays within the balance (BUG-19 / EM-104 is about paying more than it holds).
  test('PAY-005 Pay invoice from wallet balance (WP created, wallet and AR updated)',
    testCase({ id: 'PAY-005', source: 'TC_MPM_006', priority: 'P1', smoke: true, critical: true }),
    async ({ page }) => {
      const tag = 'PAY-005';
      const { apartment, invoice } = await setup(page, 'Apartment');
      const recharge = await test.step('Setup: recharge the apartment wallet with 10,000 MMK in cash (API)', async () => {
        // Adds to the shared cash totals: under the shared-totals lock, like the invoice.
        const { result: rv } = await withLock('em-shared-totals', () => rechargeWallet(page.request, apartment, CASE.invoice));
        test.info().annotations.push({ type: 'data', description: `wallet recharged 10,000 MMK (${rv})` });
        return rv;
      });
      const form = new MakePaymentPage(page);
      const { before, after, changed, result: wp } = await checkAreasAroundPayment(page, apartment, async () => {
        await openFromApartment(page, form, apartment);
        return paySteps(page, form, invoice, { method: 'Wallet', line: '10000.00', status: 'PAID', tag });
      });

      await test.step('Expected 3: a WP voucher is created', async () => {
        expect.soft(wp, 'voucher of a wallet payment').toMatch(/^WP-/);
        test.info().annotations.push({ type: 'data', description: `wallet payment posted ${wp}; the cash came in with the recharge ${recharge} (setup)` });
      });
      // Expected 2: a payment from the wallet receives no cash, so no new RV; Cash Received lists the WP itself,
      // marked "Paid from wallet · no cash" (EM-134 / R349).
      await expectInRecentReceipts(page, wp, ['10000.00'], tag);
      await expectInvoice(page, invoice, 'PAID', '10000.00', '0.00');
      await expectWallet(page, apartment, '0.00', wp, tag);
      await test.step('Expected 1 and 4: SOA, invoice status and AR', async () => {
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: nothing due after the payment`).toMatch(/Balance Due:\s*0\.00/);
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: a payment line is added`).not.toBe(before.apartmentSoa);
        expect.soft(after.apartmentInvoices, `${AREAS.apartmentInvoices}: invoice is Paid`).toMatch(new RegExp(`${invoice.code}.*\\bPaid\\b`));
        expect.soft(after.invoiceList, `${AREAS.invoiceList}: Total 10,000 · Paid 10,000 · Due 0`).toMatch(totalsRow(invoice.code!, '10000.00', '10000.00', '0.00'));
        expect.soft(after.report, `${AREAS.report}: Total 10,000 · Paid 10,000 · Due 0`).toMatch(totalsRow(invoice.code!, '10000.00', '10000.00', '0.00'));
        expect.soft(after.arList, `${AREAS.arList}: the apartment owes nothing`).toBe('0 rows');
        expect.soft(after.apartmentSummary, `${AREAS.apartmentSummary}: AR 0`).toMatch(/^Accounts Receivable 0\.00 Ks/);
        expect.soft(after.contactSummary, `${AREAS.contactSummary}: AR 0`).toMatch(/^Accounts Receivable 0\.00 Ks/);
        expect.soft(after.contactUnpaid, AREAS.contactUnpaid).toBe('Unpaid Invoices (0) | 0 rows');
        expectSharedArDrop(before, after, changed, '10000.00');
      });
    });

  // Received 1,000,000 MMK for the 10,000 invoice: the form puts 10,000 on the invoice and 990,000 in Credit To Wallet.
  // USD variant (TC_MPM_009): not automated yet. Listed as fixme so the run reports it as skipped and the
  // traceability check (every catalog variant has a test) passes; replace the body when the USD flow is automated.
  test('PAY-007 [Pay in=USD (invoice MMK)] Overpay invoice and credit overflow amount to wallet',
    testCase({ id: 'PAY-007', source: 'TC_MPM_009', priority: 'P1', critical: true }),
    async () => {
      test.fixme(true, 'TC_MPM_009 (Pay in USD) is not automated yet');
    });

  test('PAY-007 [base] Overpay invoice and credit overflow amount to wallet',
    testCase({ id: 'PAY-007', source: 'TC_MPM_008', priority: 'P1', critical: true }),
    async ({ page }) => {
      const tag = 'PAY-007';
      const { apartment, invoice } = await setup(page, 'Apartment');
      const form = new MakePaymentPage(page);
      const { before, after, changed, result: rv } = await checkAreasAroundPayment(page, apartment, async () => {
        await openFromApartment(page, form, apartment);
        return paySteps(page, form, invoice, { method: 'Cash', received: '1000000', line: '10000.00', credit: '990000.00', status: 'PAID', tag });
      });

      await expectInvoice(page, invoice, 'PAID', '10000.00', '0.00');
      // One receipt, a row per allocation: 10,000 to the invoice and 990,000 to the wallet.
      await expectInRecentReceipts(page, rv, ['10000.00', '990000.00'], tag);
      await expectWallet(page, apartment, '990000.00', rv, tag);
      await test.step('Expected 1 and 3: SOA, invoice status and AR', async () => {
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: a payment line is added`).toMatch(new RegExp(`Payment Received ${rv}\\b`));
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: nothing due after the payment`).toMatch(/Balance Due:\s*0\.00/);
        // EM-101 / R341: the SOA shows what the payment PAID. The 990,000 sent on to the wallet is no row: one
        // "Payment Received" line, no residue / wallet recharge line, no 1,000,000 or 990,000 figure.
        expect.soft(after.apartmentSoa.match(/Payment Received/g) ?? [], `${AREAS.apartmentSoa}: one payment line, no extra rows`).toHaveLength(1);
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: no wallet residue line`).not.toMatch(/Wallet recharge|OVERPAYMENT_RESIDUE|Deposit add/i);
        expect.soft(after.apartmentSoa, `${AREAS.apartmentSoa}: the overpayment is not on the statement`).not.toMatch(/(^|[^\d,])(1,000,000|990,000)\.00/);
        expect.soft(after.apartmentInvoices, `${AREAS.apartmentInvoices}: invoice is Paid`).toMatch(new RegExp(`${invoice.code}.*\\bPaid\\b`));
        expect.soft(after.invoiceList, `${AREAS.invoiceList}: Total 10,000 · Paid 10,000 · Due 0`).toMatch(totalsRow(invoice.code!, '10000.00', '10000.00', '0.00'));
        expect.soft(after.report, `${AREAS.report}: Total 10,000 · Paid 10,000 · Due 0`).toMatch(totalsRow(invoice.code!, '10000.00', '10000.00', '0.00'));
        expect.soft(after.arList, `${AREAS.arList}: the apartment owes nothing`).toBe('0 rows');
        expect.soft(after.apartmentSummary, `${AREAS.apartmentSummary}: AR 0`).toMatch(/^Accounts Receivable 0\.00 Ks/);
        expect.soft(after.contactSummary, `${AREAS.contactSummary}: AR 0`).toMatch(/^Accounts Receivable 0\.00 Ks/);
        expect.soft(after.contactUnpaid, AREAS.contactUnpaid).toBe('Unpaid Invoices (0) | 0 rows');
        // Only the invoice's 10,000 leaves AR; the 990,000 goes to the wallet.
        expectSharedArDrop(before, after, changed, '10000.00');
      });
    });
});
