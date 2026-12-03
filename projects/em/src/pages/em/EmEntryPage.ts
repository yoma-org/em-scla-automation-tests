// src/pages/em/EmEntryPage.ts — "Edit EM Entry" (/mfo/records/:id/edit), the page a draft EM record opens on from
// the list (its "Edit EM record #<id>" link). Only drafts have it: an approved record has a debit note instead.
//   Form "Edit EM record": Apartment · Monthly Fee (MMK) · No. of Month · From (DD-MM-YYYY) · To · Remark · Submit · Cancel.
import { type Locator, type Page } from '@playwright/test';

export class EmEntryPage {
  readonly heading: Locator;
  readonly form: Locator;
  readonly apartment: Locator;
  readonly monthlyFee: Locator;
  readonly months: Locator;
  readonly from: Locator;
  readonly to: Locator;

  constructor(private readonly page: Page) {
    const main = page.getByRole('main');
    this.heading = main.getByRole('heading', { name: 'Edit EM Entry', level: 1 });
    this.form = main.getByRole('form', { name: 'Edit EM record' });
    this.apartment = this.form.getByRole('textbox', { name: 'Apartment' });
    this.monthlyFee = this.form.getByRole('textbox', { name: 'Monthly Fee' });
    this.months = this.form.getByRole('spinbutton', { name: 'No. of Month' });
    this.from = this.form.getByRole('textbox', { name: 'From' });
    this.to = this.form.getByRole('textbox', { name: 'To' });
  }

  async loaded(): Promise<void> {
    await this.heading.waitFor();
    await this.form.waitFor();
  }
}
