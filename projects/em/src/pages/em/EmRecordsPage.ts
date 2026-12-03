// src/pages/em/EmRecordsPage.ts — "Manage EM" (/mfo/records), the Estate Management fee list of New EM.
//   Filters: Keyword Search · Zone · Building (comboboxes with a "Suggestions" list) · Draft Only · Record month
//     (MM/YYYY, default the current month). They are kept in the URL: ?month=YYYY-MM&status=DRAFT&search=…
//     Draft Only lists every draft of the area, whatever the month.
//   Actions: New EM Draft · Import · PDF (menu: "View PDF", the approved EM debit notes of the area and month).
//   Columns: [Select EM record #<id> (drafts only)] · Date · Apartment · Monthly Fee · No. of Months · From · To ·
//     Amount · Debit Note (link "Invoice DN-…" to the debit note) · Manage
//     (drafts: Approve · "Edit EM record #<id>" · "Cancel draft EM record #<id>").
import { type Locator, type Page } from '@playwright/test';
import { Routes } from '@constants/Routes';

/** One row of the list, by column name. */
export interface EmRow {
  date: string;
  apartment: string;
  monthlyFee: string;
  months: string;
  from: string;
  to: string;
  amount: string;
  debitNote: string;
}

const COLUMNS: Record<string, keyof EmRow> = {
  'Date': 'date', 'Apartment': 'apartment', 'Monthly Fee': 'monthlyFee', 'No. of Months': 'months',
  'From': 'from', 'To': 'to', 'Amount': 'amount', 'Debit Note': 'debitNote'
};

export class EmRecordsPage {
  readonly heading: Locator;
  readonly search: Locator;
  readonly zone: Locator;
  readonly building: Locator;
  readonly draftOnly: Locator;
  readonly recordMonth: Locator;
  readonly pdfButton: Locator;
  readonly bulkApprove: Locator;
  /** "Showing <zone> <building> · MM/YYYY" above the table. */
  readonly scope: Locator;
  readonly table: Locator;
  readonly rows: Locator;
  /** "Showing 1 to 2 of 2 entries" under the table (absent when nothing is found). */
  readonly status: Locator;
  readonly emptyRow: Locator;
  readonly rowsPerPage: Locator;
  readonly loading: Locator;

  constructor(private readonly page: Page) {
    const main = page.getByRole('main');
    this.heading = main.getByRole('heading', { name: 'Manage EM', level: 1 });
    this.search = main.getByRole('searchbox', { name: 'Keyword Search' });
    this.zone = main.getByRole('combobox', { name: 'Zone' });
    this.building = main.getByRole('combobox', { name: 'Building' });
    this.draftOnly = main.getByRole('checkbox', { name: 'Draft Only' });
    this.recordMonth = main.getByRole('textbox', { name: 'Record month' });
    this.pdfButton = main.getByRole('button', { name: 'PDF', exact: true });
    this.bulkApprove = main.getByRole('button', { name: /bulk approve/i });
    // Its text is "Showing<zone><building> · MM/YYYY" (no space before the bold names), so no \b after Showing.
    this.scope = main.getByRole('paragraph').filter({ hasText: /^Showing/ });
    this.table = main.getByRole('region', { name: 'EM records' }).getByRole('table');
    this.rows = this.table.getByRole('rowgroup').nth(1).getByRole('row').filter({ hasNotText: 'No EM found.' });
    this.emptyRow = this.table.getByRole('row', { name: 'No EM found.' });
    this.status = main.getByRole('status').filter({ hasText: /^Showing \d/ });
    this.rowsPerPage = main.getByRole('combobox', { name: 'Rows per page' });
    this.loading = main.getByRole('status', { name: 'Loading EM records' });
  }

  async goto(query = ''): Promise<void> {
    await this.page.goto(Routes.emRecords + query);
    await this.heading.waitFor();
    await this.settled();
  }

  /**
   * Waits until the list shows rows or "No EM found.". While loading New EM shows a "Loading EM records" status
   * instead of the table, which on the test env can last over 15 s on a first visit.
   */
  async settled(): Promise<void> {
    await this.loading.waitFor({ state: 'hidden', timeout: 45_000 });
    await this.rows.first().or(this.emptyRow).waitFor({ timeout: 45_000 });
  }

  /**
   * Runs a filter change and waits for the list request it sends (GET /api/gw/mfo?…) and the new rows. Reading
   * the table on networkidle alone can catch it mid-refresh (empty), so wait for the answer itself.
   */
  private async reload(action: () => Promise<void>): Promise<void> {
    const answer = this.page.waitForResponse(r => /\/api\/gw\/mfo\?/.test(r.url()) && r.request().method() === 'GET', { timeout: 20_000 });
    await action();
    await answer;
    await this.settled();
  }

  /** Picks an option of the Zone or Building combobox ("Suggestions" list); nothing to do if it is already chosen. */
  private async choose(box: Locator, option: string): Promise<void> {
    if ((await box.innerText()).trim() === option) return;
    await this.reload(async () => {
      await box.click();
      await this.page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option', { name: option, exact: true }).click();
    });
  }

  async selectZone(zone: string): Promise<void> {
    await this.choose(this.zone, zone);
  }

  async selectBuilding(building: string): Promise<void> {
    await this.choose(this.building, building);
  }

  /** Options listed by a combobox (closes it again). */
  async options(box: Locator): Promise<string[]> {
    await box.click();
    const names = await this.page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option').allInnerTexts();
    await this.page.keyboard.press('Escape');
    return names.map(n => n.trim());
  }

  /** Types MM/YYYY into Record month; `month` is 'YYYY-MM'. */
  async setMonth(month: string): Promise<void> {
    const [y, m] = month.split('-');
    if ((await this.recordMonth.inputValue()) === `${m}/${y}`) return;
    await this.reload(async () => {
      await this.recordMonth.fill(`${m}/${y}`);
      await this.recordMonth.press('Tab');
    });
  }

  async setDraftOnly(on: boolean): Promise<void> {
    if ((await this.draftOnly.getAttribute('aria-checked')) === String(on)) return;
    await this.reload(() => this.draftOnly.click());
  }

  async searchFor(keyword: string): Promise<void> {
    await this.reload(() => this.search.fill(keyword));
    await this.page.waitForURL(url => url.searchParams.get('search') === keyword);
  }

  /** Shows up to 100 rows on one page, so a filtered list can be read whole. */
  async showAllRows(): Promise<void> {
    if (!(await this.rowsPerPage.isVisible()) || (await this.rowsPerPage.inputValue()) === '100') return;
    await this.reload(async () => { await this.rowsPerPage.selectOption('100'); });
  }

  /** Every row on the page, by column (header names are read from the table, so the Select column is skipped). */
  async readRows(): Promise<EmRow[]> {
    const headers = (await this.table.getByRole('columnheader').allInnerTexts()).map(h => h.trim());
    const out: EmRow[] = [];
    for (const row of await this.rows.all()) {
      const cells = (await row.getByRole('cell').allInnerTexts()).map(c => c.trim());
      const offset = cells.length - headers.length;
      const rec = {} as EmRow;
      headers.forEach((h, i) => { if (COLUMNS[h]) rec[COLUMNS[h]] = cells[i + offset] ?? ''; });
      out.push(rec);
    }
    return out;
  }

  /** Row's draft actions (present only for drafts). */
  approveButton(row: Locator): Locator {
    return row.getByRole('button', { name: 'Approve', exact: true });
  }

  /** Row's "Edit EM record #<id>" link, which opens the draft (drafts only). */
  editLink(row: Locator): Locator {
    return row.getByRole('link', { name: /^Edit EM record #\d+$/ });
  }

  /** Record id of a draft row, read from its Edit link (/mfo/records/<id>/edit). */
  async recordId(row: Locator): Promise<number> {
    const href = (await this.editLink(row).getAttribute('href')) ?? '';
    const id = /\/mfo\/records\/(\d+)\/edit/.exec(href)?.[1];
    if (!id) throw new Error(`No record id in the Edit link "${href}"`);
    return Number(id);
  }

  /** The "Invoice DN-…" link of the row of a debit note. */
  debitNoteLink(code: string): Locator {
    return this.table.getByRole('link', { name: `Invoice ${code}`, exact: true });
  }

  /** Opens the PDF menu and returns its "View PDF" item. */
  async viewPdfItem(): Promise<Locator> {
    await this.pdfButton.click();
    return this.page.getByRole('menu', { name: 'PDF' }).getByRole('menuitem', { name: 'View PDF' });
  }
}
