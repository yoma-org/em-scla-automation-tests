// Estate Management Fee · listing, filters and PDF (docs/test-cases/features/07-estate-management-fee.md)
// These cases only read: they create, approve or import nothing, so no total shared by the environment changes.
// The records they look at are found through the API first (an approved EM debit note in an active building, a
// building with drafts), and the screen is checked against the API answer for the same filters.
import { test, expect } from '@fixtures';
import { type APIRequestContext } from '@playwright/test';
import { testCase } from '@helpers/testCase';
import { evidence } from '@helpers/evidence';
import { pdfText } from '@helpers/pdf';
import { getAreas, type Area } from '@api/areas';
import { getEmRecord, getEmRecords, getEstateAreaId, type EmRecord } from '@api/emRecords';
import { type EmRecordsPage } from '@pages/em/EmRecordsPage';
import { InvoiceDetailPage } from '@pages/invoices/InvoiceDetailPage';
import { EmEntryPage } from '@pages/em/EmEntryPage';

interface Scope { zone: Area; building: Area }

/** '2026-11-20' → '20/11/2026' (the list's date format). */
const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('/');
/** '2026-11' → '11/2026'. */
const mmyyyy = (month: string) => month.split('-').reverse().join('/');
/** '1,200.00Ks' / '1200' → 1200. */
const amount = (text: string) => Number(text.replace(/[^\d.]/g, ''));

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

/** The newest approved EM debit note of each active building (newest building first), with zone and month. */
async function approvedPerBuilding(request: APIRequestContext): Promise<Array<{ record: EmRecord; month: string } & Scope>> {
  const areas = await getAreas(request);
  const out: Array<{ record: EmRecord; month: string } & Scope> = [];
  for (const record of (await getEmRecords(request, { status: 'APPROVED' })).items) {
    if (!record.invoice_code) continue;
    const scope = await scopeOf(request, areas, record.estate_id);
    if (scope && !out.some(o => o.building.id === scope.building.id)) out.push({ record, month: record.created_business_date.slice(0, 7), ...scope });
  }
  return out;
}

/**
 * Picks zone, building and (optionally) month, as a user does, and checks the "Showing …" line. `fresh: false`
 * changes the filters of the list already open instead of opening it again.
 */
async function filterTo(list: EmRecordsPage, { zone, building }: Scope, month?: string, fresh = true) {
  if (fresh) await list.goto();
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

      // Neither New EM nor Old EM shows a status label: a draft is the record that opens on its Edit page (an
      // approved one has a debit note instead), and the record's own status (GET /mfo/:id) says DRAFT.
      await test.step('Expected: the first listed EM record is a draft (not approved) when opened', async () => {
        const [row] = await list.readRows();
        const id = await list.recordId(list.rows.first());
        const record = await getEmRecord(page.request, id);
        expect(record.status, `${row.apartment} (EM record #${id}): status`).toBe('DRAFT');
        expect(record.invoice_code, `${row.apartment} (EM record #${id}): no debit note`).toBeNull();

        const entry = new EmEntryPage(page);
        await list.editLink(list.rows.first()).click();
        await expect(page, `${row.apartment} opens on its Edit page`).toHaveURL(new RegExp(`/mfo/records/${id}/edit$`));
        await entry.loaded();
        await expect(entry.apartment).toHaveValue(row.apartment);
        await expect(entry.months).toHaveValue(row.months);
        await expect(entry.from).toHaveValue(row.from.replaceAll('/', '-'));
        await expect(entry.to).toHaveValue(row.to.replaceAll('/', '-'));
        await expect(entry.monthlyFee).not.toHaveValue('');
        expect(amount(await entry.monthlyFee.inputValue()), `${row.apartment}: monthly fee`).toBe(amount(row.monthlyFee));
        await evidence(page, 'EMF-009_draft-opened');
      });
    });

  test('EMF-012 Filter EM list by zone and building',
    testCase({ id: 'EMF-012', source: 'TC_EM_012', priority: 'P2' }),
    async ({ page, emRecordsPage: list }) => {
      // Two buildings (in different zones when there are) with approved EM: the list is filtered to one, then the
      // zone and building are changed to the other, and each time it must show that building's records only.
      const all = await approvedPerBuilding(page.request);
      test.skip(all.length === 0, 'No approved EM debit note in an active building on this environment');
      const first = all[0];
      const second = all.find(o => o.zone.id !== first.zone.id) ?? all[1];
      if (!second) test.info().annotations.push({ type: 'not checked', description: 'Changing zone and building: only one active building has approved EM on this environment' });

      for (const [i, { record, month, ...scope }] of [first, second].filter(Boolean).entries()) {
        const expected = await getEmRecords(page.request, { areaId: scope.building.id, status: 'APPROVED', month });
        const others = i === 0 ? [] : (await getEmRecords(page.request, { areaId: first.building.id, status: 'APPROVED', month }))
          .items.map(r => r.invoice_code);

        await test.step(`${i === 0 ? '1-2. EM › select' : 'Change to'} Zone "${scope.zone.name}" and Building "${scope.building.name}" (month ${mmyyyy(month)})`, async () => {
          await filterTo(list, scope, month, i === 0);
          await list.showAllRows();
        });

        await test.step(`Expected: the EM records of ${scope.building.name} are listed`, async () => {
          const rows = await list.readRows();
          expect(rows.map(r => r.debitNote).sort(), `debit notes of ${scope.building.name} in ${mmyyyy(month)} (API)`)
            .toEqual(expected.items.map(r => `${r.invoice_code}`).sort());
          expect(rows.map(r => r.debitNote), 'our record is listed').toContain(record.invoice_code);
          for (const code of others) expect(rows.map(r => r.debitNote), `${code} of ${first.building.name} is gone`).not.toContain(code);
          for (const r of expected.items) {
            expect(await getEstateAreaId(page.request, r.estate_id), `${r.estate_name} is in ${scope.building.name}`).toBe(scope.building.id);
          }
          await evidence(page, `EMF-012_${i === 0 ? 'zone-building' : 'changed-zone-building'}`);
        });
      }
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

      let pdf: Buffer | undefined;

      await test.step('1. Click "EM" from left menu (zone, building and month with approved EM)', async () => {
        await filterTo(list, scope, month);
      });

      await test.step('2-3. Click "PDF" › "View PDF"  ·  Expected: the PDF of all approved EM is shown', async () => {
        const pdfResponse = page.context().waitForEvent('response', {
          predicate: r => /application\/pdf/i.test(r.headers()['content-type'] ?? ''), timeout: 60_000
        }).catch(() => null);
        const popup = page.waitForEvent('popup', { timeout: 15_000 }).catch(() => null);
        await (await list.viewPdfItem()).click();
        const [response, tab] = await Promise.all([pdfResponse, popup]);
        test.info().annotations.push({ type: 'observed', description: `View PDF: tab ${tab ? 'opened' : 'none'}; PDF ${response ? decodeURIComponent(response.url().split('?')[0]) : 'none'}` });
        expect(response, 'a PDF is served').not.toBeNull();
        expect(response!.status(), 'PDF response status').toBe(200);
        expect(decodeURIComponent(response!.url().split('?')[0]), `bulk EM PDF of ${scope.building.name}, ${mmyyyy(month)}`)
          .toContain(`BULK_EM_INVOICE_PDF/${scope.building.id}/${month}.pdf`);
        if (tab) await tab.screenshot({ timeout: 15_000 }).then(body => test.info().attach('EMF-011_view-pdf', { body, contentType: 'image/png' }), () => {});
        // Shown in a new tab, the response has no body to read: fetch the same (signed) URL again.
        pdf = await response!.body().catch(() => undefined);
        if (!pdf?.length) pdf = await (await page.request.get(response!.url())).body();
        await test.info().attach('EMF-011_bulk.pdf', { body: pdf, contentType: 'application/pdf' });
      });

      // Each approved EM debit note is printed in the debit note (invoice) layout, as one PDF opened from the list
      // shows it (EMF-010): "Debit Note No. : #DN-…" with its apartment and amount.
      await test.step(`Expected: every approved EM of ${scope.building.name}, ${mmyyyy(month)} is in the PDF as its debit note`, async () => {
        test.fail(true, 'Bulk View PDF lists the EM records (MFO #id) instead of their debit notes in the invoice layout');
        const text = await pdfText(pdf!);
        for (const r of expected.items) {
          expect(text, `${r.invoice_code} (${r.estate_name}) in the invoice layout`).toContain(`Debit Note No. : #${r.invoice_code}`);
        }
      });
    });
});
