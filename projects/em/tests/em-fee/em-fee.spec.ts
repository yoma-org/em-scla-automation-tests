// Estate Management Fee · listing, filters and PDF (docs/test-cases/features/07-estate-management-fee.md)
// These cases only read: they create, approve or import nothing, so no total shared by the environment changes.
// The records they look at are found through the API first (an approved EM debit note in an active building, a
// building with drafts), and the screen is checked against the API answer for the same filters.
import { test, expect } from '@fixtures';
import { type APIRequestContext } from '@playwright/test';
import { testCase } from '@helpers/testCase';
import { evidence } from '@helpers/evidence';
import { getAreas, type Area } from '@api/areas';
import { getEmRecords, getEstateAreaId, type EmRecord } from '@api/emRecords';
import { type EmRecordsPage } from '@pages/em/EmRecordsPage';
import { InvoiceDetailPage } from '@pages/invoices/InvoiceDetailPage';

interface Scope { zone: Area; building: Area }

/** '2026-11-20' → '20/11/2026' (the list's date format). */
const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('/');
/** '2026-11' → '11/2026'. */
const mmyyyy = (month: string) => month.split('-').reverse().join('/');

/** The active building (and its zone) an apartment is in; null when it has no active building. */
async function scopeOf(request: APIRequestContext, areas: Area[], estateId: number): Promise<Scope | null> {
  const areaId = await getEstateAreaId(request, estateId);
  const building = areas.find(a => a.id === areaId && a.type === 'BUILDING' && a.status === 'ACTIVE');
  const zone = building && areas.find(a => a.id === building.parent_id && a.status === 'ACTIVE');
  return building && zone ? { zone, building } : null;
}

/** The newest approved EM debit note of an active building, with its zone, building and record month. */
async function approvedRecord(request: APIRequestContext): Promise<{ record: EmRecord; month: string } & Scope> {
  const areas = await getAreas(request);
  for (const record of (await getEmRecords(request, { status: 'APPROVED' })).items) {
    if (!record.invoice_code) continue;
    const scope = await scopeOf(request, areas, record.estate_id);
    if (scope) return { record, month: record.created_business_date.slice(0, 7), ...scope };
  }
  test.skip(true, 'No approved EM debit note in an active building on this environment');
  throw new Error('unreachable');
}

/** Picks zone, building and (optionally) month, as a user does, and checks the "Showing …" line. */
async function filterTo(list: EmRecordsPage, { zone, building }: Scope, month?: string) {
  await list.goto();
  await list.selectZone(zone.name);
  await list.selectBuilding(building.name);
  if (month) await list.setMonth(month);
  await expect(list.zone).toContainText(zone.name);
  await expect(list.building).toContainText(building.name);
  await expect(list.scope).toContainText(zone.name);
  await expect(list.scope).toContainText(building.name);
  if (month) await expect(list.scope).toContainText(mmyyyy(month));
}

test.describe('EM · listing & filters', () => {
  // A first visit to the list can stay on "Loading EM records" for over 15 s on the test env.
  test.describe.configure({ timeout: 90_000 });

  test('EMF-009 Filter EM list - draft only',
    testCase({ id: 'EMF-009', source: 'TC_EM_009', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      const areas = await getAreas(page.request);
      let scope: Scope | null = null;
      for (const draft of (await getEmRecords(page.request, { status: 'DRAFT' })).items) {
        scope = await scopeOf(page.request, areas, draft.estate_id);
        if (scope) break;
      }
      test.skip(!scope, 'No EM draft in an active building on this environment');
      const expected = await getEmRecords(page.request, { areaId: scope!.building.id, status: 'DRAFT' });

      await test.step('1. Click "EM" from left menu (zone and building of a building with drafts)', async () => {
        await filterTo(list, scope!);
      });

      await test.step('2. Click "Draft only" check box', async () => {
        await list.setDraftOnly(true);
        await expect(list.draftOnly).toBeChecked();
        await list.showAllRows();
      });

      await test.step('Expected: the draft EM records that are not approved are listed', async () => {
        const rows = await list.readRows();
        expect(rows.length, `rows = drafts of ${scope!.building.name} (API)`).toBe(Math.min(expected.total, 100));
        // In Draft Only the Debit Note column holds the Approve button instead of a DN code.
        for (const row of rows) expect(row.debitNote, `${row.apartment}: no debit note yet`).not.toMatch(/\bDN-/);
        expect(rows.map(r => r.apartment).sort(), 'the draft apartments (API)').toEqual(expected.items.slice(0, 100).map(d => d.estate_name).sort());
        for (const row of await list.rows.all()) await expect(list.approveButton(row), 'each draft can be approved').toBeVisible();
        await evidence(page, 'EMF-009_draft-only');
      });
    });

  test('EMF-012 Filter EM list by zone and building',
    testCase({ id: 'EMF-012', source: 'TC_EM_012', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      const { record, month, ...scope } = await approvedRecord(page.request);
      const expected = await getEmRecords(page.request, { areaId: scope.building.id, status: 'APPROVED', month });

      await test.step(`1-2. EM › select Zone "${scope.zone.name}" and Building "${scope.building.name}" (month ${mmyyyy(month)})`, async () => {
        await filterTo(list, scope, month);
        await list.showAllRows();
      });

      await test.step('Expected: the EM records of that building are listed', async () => {
        const rows = await list.readRows();
        expect(rows.map(r => r.debitNote).sort(), `debit notes of ${scope.building.name} in ${mmyyyy(month)} (API)`)
          .toEqual(expected.items.map(r => `${r.invoice_code}`).sort());
        expect(rows.map(r => r.debitNote), 'our record is listed').toContain(record.invoice_code);
        for (const r of expected.items) {
          expect(await getEstateAreaId(page.request, r.estate_id), `${r.estate_name} is in ${scope.building.name}`).toBe(scope.building.id);
        }
        await evidence(page, 'EMF-012_zone-building');
      });
    });

  test('EMF-014 Search EM by keyword',
    testCase({ id: 'EMF-014', source: 'TC_EM_014', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      const { record, month, ...scope } = await approvedRecord(page.request);
      const keyword = record.invoice_code!;

      await test.step('1. Click "EM" from left menu (zone, building and month of an approved EM)', async () => {
        await filterTo(list, scope, month);
      });

      await test.step(`2. Enter the keyword "${keyword}"`, async () => {
        await list.searchFor(keyword);
      });

      await test.step('Expected: the approved EM records matching the keyword are listed', async () => {
        const rows = await list.readRows();
        expect(rows.length, 'at least the searched record').toBeGreaterThan(0);
        for (const row of rows) expect(Object.values(row).join(' | '), 'row matches the keyword').toContain(keyword);
        expect(rows.map(r => r.debitNote), 'every row is approved (has a debit note)').not.toContain('');
        expect(rows.map(r => r.apartment), 'the searched record').toContain(record.estate_name);
        await evidence(page, 'EMF-014_keyword-search');
      });
    });

  test('EMF-015 Filter EM by month and year',
    testCase({ id: 'EMF-015', source: 'TC_EM_015', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      const { record, month, ...scope } = await approvedRecord(page.request);
      const expected = await getEmRecords(page.request, { areaId: scope.building.id, status: 'APPROVED', month });

      await test.step('1. Click "EM" from left menu (zone and building of an approved EM)', async () => {
        await filterTo(list, scope);
      });

      await test.step(`2. Select the month and year ${mmyyyy(month)}`, async () => {
        await list.setMonth(month);
        await expect(list.recordMonth).toHaveValue(mmyyyy(month));
        await list.showAllRows();
      });

      await test.step('Expected: the approved EM records of that month and year are listed', async () => {
        const rows = await list.readRows();
        expect(rows.length, `approved EM of ${mmyyyy(month)} (API)`).toBe(expected.total);
        for (const row of rows) expect(row.date, 'dated in the chosen month').toMatch(new RegExp(`^\\d{2}/${mmyyyy(month).replace('/', '\\/')}$`));
        expect(rows.map(r => r.debitNote), 'every row is approved (has a debit note)').not.toContain('');
        expect(rows.find(r => r.debitNote === record.invoice_code)?.date, `${record.invoice_code} listed with its date`)
          .toBe(ddmmyyyy(record.created_business_date));
        await evidence(page, 'EMF-015_month-year');
      });
    });
});

test.describe('EM · PDF', () => {
  // Waiting for a PDF (made on request on the test env) can take most of the default 30 s.
  test.describe.configure({ timeout: 90_000 });

  // As on Old EM, the DN number opens the debit note's Detail page; its PDF is shown from the PDF menu there.
  test('EMF-010 View approved EM debit note PDF from listing',
    testCase({ id: 'EMF-010', source: 'TC_EM_010', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      const { record, month, ...scope } = await approvedRecord(page.request);
      const code = record.invoice_code!;
      const detail = new InvoiceDetailPage(page);
      test.info().annotations.push({ type: 'flow', description: 'DN number → debit note Detail → PDF › View PDF (as on Old EM)' });

      await test.step('1. Click "EM" from left menu (zone, building and month of an approved EM)', async () => {
        await filterTo(list, scope, month);
        await expect(list.debitNoteLink(code)).toBeVisible();
      });

      await test.step(`2. Click DN number ${code}`, async () => {
        await list.debitNoteLink(code).click();
        await expect(page).toHaveURL(new RegExp(`/receivables/invoices/${record.invoice_id}$`));
        await detail.heading.waitFor();
        await expect(detail.code, 'Detail of the clicked debit note').toHaveText(`#${code}`);
        await expect(detail.lines.first(), 'EM line').toContainText('Estate Management Fees');
        await evidence(page, 'EMF-010_dn-detail');
      });

      await test.step('Expected: the EM invoice PDF of the clicked EM is shown (PDF › View PDF)', async () => {
        const pdf = page.context().waitForEvent('response', {
          predicate: r => /application\/pdf/i.test(r.headers()['content-type'] ?? ''), timeout: 60_000
        }).catch(() => null);
        const popup = page.waitForEvent('popup', { timeout: 15_000 }).catch(() => null);
        await (await detail.pdfMenuItem('View PDF')).click();
        const [response, tab] = await Promise.all([pdf, popup]);
        test.info().annotations.push({ type: 'observed', description: `View PDF: tab ${tab ? 'opened' : 'none'}; PDF ${response ? decodeURIComponent(response.url().split('?')[0]) : 'none'}` });
        expect(response, 'a PDF is served').not.toBeNull();
        expect(response!.status(), 'PDF response status').toBe(200);
        const disposition = (await response!.headerValue('content-disposition')) ?? '';
        expect(`${decodeURIComponent(response!.url().split('?')[0])} ${decodeURIComponent(disposition)}`, 'PDF of this debit note').toContain(`${code}.pdf`);
        if (tab) await tab.screenshot({ timeout: 15_000 }).then(body => test.info().attach('EMF-010_view-pdf', { body, contentType: 'image/png' }), () => {});
      });
    });

  test('EMF-011 View all approved EM PDFs via bulk PDF',
    testCase({ id: 'EMF-011', source: 'TC_EM_011', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      const { month, ...scope } = await approvedRecord(page.request);
      const expected = await getEmRecords(page.request, { areaId: scope.building.id, status: 'APPROVED', month });
      test.info().annotations.push({ type: 'not checked', description: `PDF content (${expected.items.map(r => r.invoice_code).join(', ')}): no PDF text parser in the repo` });

      await test.step('1. Click "EM" from left menu (zone, building and month with approved EM)', async () => {
        await filterTo(list, scope, month);
      });

      await test.step('2-3. Click "PDF" › "View PDF"  ·  Expected: the PDF of all approved EM is shown', async () => {
        const pdf = page.context().waitForEvent('response', {
          predicate: r => /application\/pdf/i.test(r.headers()['content-type'] ?? ''), timeout: 60_000
        }).catch(() => null);
        const popup = page.waitForEvent('popup', { timeout: 15_000 }).catch(() => null);
        await (await list.viewPdfItem()).click();
        const [response, tab] = await Promise.all([pdf, popup]);
        test.info().annotations.push({ type: 'observed', description: `View PDF: tab ${tab ? 'opened' : 'none'}; PDF ${response ? decodeURIComponent(response.url().split('?')[0]) : 'none'}` });
        expect(response, 'a PDF is served').not.toBeNull();
        expect(response!.status(), 'PDF response status').toBe(200);
        expect(decodeURIComponent(response!.url().split('?')[0]), `bulk EM PDF of ${scope.building.name}, ${mmyyyy(month)}`)
          .toContain(`BULK_EM_INVOICE_PDF/${scope.building.id}/${month}.pdf`);
        if (tab) await tab.screenshot({ timeout: 15_000 }).then(body => test.info().attach('EMF-011_view-pdf', { body, contentType: 'image/png' }), () => {});
      });
    });
});
