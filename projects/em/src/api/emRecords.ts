// src/api/emRecords.ts — Estate Management fee records ("mfo" in New EM's API) through the web gateway, as the
// logged-in user. Read-only: the listing cases check the screen against the same filters sent here.
import { type APIRequestContext } from '@playwright/test';

export interface EmRecord {
  id: number;
  status: 'DRAFT' | 'APPROVED' | string;
  estate_id: number;
  estate_unit: string;
  estate_name: string;
  monthly_fee: string;
  no_of_months: number;
  period_from: string;
  period_to: string;
  amount: string;
  /** Debit note code, e.g. 'DN-202611-00004'; null while the record is a draft. */
  invoice_code: string | null;
  invoice_id: number | null;
  /** 'YYYY-MM-DD': the "Date" column and the date the Record month filter uses. */
  created_business_date: string;
}

export interface EmRecordQuery {
  /** Zone or building id (the list sends the building when one is chosen, else the zone). */
  areaId?: number;
  status?: 'DRAFT' | 'APPROVED';
  /** 'YYYY-MM': the Record month filter. */
  month?: string;
  search?: string;
}

/** The records the EM list would show for these filters (all pages), newest first, and the total. */
export async function getEmRecords(request: APIRequestContext, q: EmRecordQuery = {}): Promise<{ items: EmRecord[]; total: number }> {
  const params = new URLSearchParams();
  if (q.areaId !== undefined) params.set('area_id', String(q.areaId));
  if (q.status) params.set('status', q.status);
  if (q.search) params.set('search', q.search);
  if (q.month) {
    const [y, m] = q.month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    params.set('created_from', `${q.month}-01`);
    params.set('created_to', `${q.month}-${String(last).padStart(2, '0')}`);
  }
  params.set('sort', 'created_at');
  params.set('direction', 'desc');
  params.set('limit', '200');
  params.set('offset', '0');
  const res = await request.get(`/api/gw/mfo?${params}`);
  if (!res.ok()) throw new Error(`GET mfo?${params} → ${res.status()} ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  return { items: body.items as EmRecord[], total: Number(body.total ?? body.items.length) };
}

/** The area (building, or zone for apartments without a building) an apartment belongs to. */
export async function getEstateAreaId(request: APIRequestContext, estateId: number): Promise<number> {
  const res = await request.get(`/api/gw/estates/${estateId}`);
  if (!res.ok()) throw new Error(`GET estates/${estateId} → ${res.status()} ${(await res.text()).slice(0, 300)}`);
  return Number((await res.json()).area_id);
}

/** One EM record by id (GET /api/gw/mfo/:id): its status says whether it is still a draft. */
export async function getEmRecord(request: APIRequestContext, id: number): Promise<EmRecord> {
  const res = await request.get(`/api/gw/mfo/${id}`);
  if (!res.ok()) throw new Error(`GET mfo/${id} → ${res.status()} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as EmRecord;
}
