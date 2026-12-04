// src/pages/payments/MakePaymentPage.ts — Receivables › Make Payment (/receivables/payments/make-payment?estate_id=…),
// opened from Apartment › Invoices › [Make Payment] or Contact › Unpaid Invoices › [Make Payment].
// Form "Make payment": Invoice Currency Type · Location · Pay in $ · Payment Method · Received In · Received Amount (MMK) ·
// Remark; table "Open invoices" (one row per open invoice: amount box + [Pay <code> in full]); Credit To Wallet; [Confirm].
// After Confirm the page shows "Payment posted — RV-…", one "Invoice #<id> — <status>" line per invoice paid, and
// "Wallet credit: <amount>" (or "Paid from the wallet: <amount>" for a WP).
import { expect, type Locator, type Page } from '@playwright/test';

export class MakePaymentPage {
  static readonly URL = /\/receivables\/payments\/make-payment\?estate_id=\d+/;

  readonly heading: Locator;
  readonly form: Locator;
  readonly currency: Locator;
  readonly location: Locator;
  readonly paymentMethod: Locator;
  readonly receivedIn: Locator;
  readonly receivedAmount: Locator;
  readonly remark: Locator;
  readonly openInvoices: Locator;
  readonly creditToWallet: Locator;
  readonly confirmButton: Locator;
  /** "Payment posted — RV-…" once Confirm went through. */
  readonly posted: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', { name: 'Make Payment', level: 1 });
    this.form = page.getByRole('form', { name: 'Make payment' });
    this.currency = this.form.getByRole('combobox', { name: 'Invoice Currency Type', exact: true });
    this.location = this.form.getByRole('combobox', { name: 'Location', exact: true });
    this.paymentMethod = this.form.getByRole('combobox', { name: 'Payment Method', exact: true });
    this.receivedIn = this.form.getByRole('combobox', { name: 'Received In', exact: true });
    this.receivedAmount = this.form.getByRole('textbox', { name: /^Received Amount/ });
    this.remark = this.form.getByRole('textbox', { name: 'Remark', exact: true });
    this.openInvoices = this.form.getByRole('table', { name: 'Open invoices' });
    this.creditToWallet = this.form.getByRole('textbox', { name: 'Credit To Wallet', exact: true });
    this.confirmButton = page.getByRole('button', { name: 'Confirm', exact: true });
    this.posted = page.getByText(/^Payment posted/);
  }

  async loaded(): Promise<void> {
    await expect(this.page).toHaveURL(MakePaymentPage.URL);
    await this.heading.waitFor();
    await this.confirmButton.waitFor();
    // The open invoices load after the form ("Loading open invoices").
    await expect(this.form.getByRole('status', { name: 'Loading open invoices' })).toHaveCount(0, { timeout: 30_000 });
  }

  /** Amount box of one open invoice row, e.g. invoiceAmount('INV-202612-00003'). */
  invoiceAmount(code: string): Locator {
    return this.openInvoices.getByRole('textbox', { name: `${code} amount`, exact: true });
  }

  payInFull(code: string): Locator {
    return this.openInvoices.getByRole('button', { name: `Pay ${code} in full`, exact: true });
  }

  /**
   * Opens a combobox and picks the first of `wanted` it lists (the case's test data). The case is blocked when the
   * environment lists none of them: it throws instead of picking another option, so the run never passes on data
   * the case did not ask for. Returns the chosen option's text.
   */
  async choose(combobox: Locator, wanted: (string | RegExp)[]): Promise<string> {
    await combobox.click();
    const listbox = this.page.getByRole('listbox');
    const options = listbox.getByRole('option');
    await expect(options.first()).toBeVisible({ timeout: 30_000 });
    const names = (await options.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
    const index = names.findIndex(n => wanted.some(p => (typeof p === 'string' ? n === p : p.test(n))));
    if (index < 0) {
      await this.page.keyboard.press('Escape');
      throw new Error(`BLOCKED: test data ${wanted.map(String).join(' / ')} is not on this environment (the list shows ${names.join(', ')})`);
    }
    await options.nth(index).click();
    await expect(listbox).toBeHidden();
    return names[index];
  }

  /**
   * The posted receipt, whitespace collapsed: "Payment posted — RV-… Invoice #<id> — PAID Wallet credit: 0.00 Ks"
   * ("Paid from the wallet: 10,000.00 Ks" in place of "Wallet credit: …" for a WP).
   */
  async postedText(): Promise<string> {
    return (await this.posted.locator('xpath=..').innerText()).replace(/\s+/g, ' ').trim();
  }

  /** Voucher from the posted message: "RV-…" (cash, bank, cheque…) or "WP-…" (paid from the wallet). */
  async voucherCode(): Promise<string> {
    const text = (await this.posted.innerText()).replace(/\s+/g, ' ');
    const code = /\b(?:RV|WP)-[\w-]+/.exec(text)?.[0];
    if (!code) throw new Error(`no RV / WP code in "${text}"`);
    return code;
  }
}
