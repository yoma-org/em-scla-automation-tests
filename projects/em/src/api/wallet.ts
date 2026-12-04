// src/api/wallet.ts — apartment wallet through the web gateway, as the logged-in user.
// Used for test setup (a wallet balance to pay from) and to read the balance back as an API check.
// A RECHARGE posts at once (no approval) and returns its RV voucher, as New EM's Wallet › Recharge form does.
import { type APIRequestContext } from '@playwright/test';
import { type Apartment } from '@api/estates';

async function json(res: Awaited<ReturnType<APIRequestContext['get']>>, what: string) {
  if (!res.ok()) throw new Error(`${what} → ${res.status()} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

interface AccountName { id: number; name: string; kind: string; currency_code: string; estate_id: number | null }

/** First MMK cash / bank account that can receive money (not a control account), for setup documents. */
export async function receivingAccount(request: APIRequestContext, currency = 'MMK'): Promise<AccountName> {
  const body = await json(await request.get('/api/gw/accounts/names'), 'GET accounts/names');
  const found = (body.items as AccountName[]).find(a => a.currency_code === currency && a.estate_id === null && !/CONTROL|FX|EQUITY|CLEARING|EXPENSE|INCOME/i.test(a.kind));
  if (!found) throw new Error(`no ${currency} cash / bank account on this environment`);
  return found;
}

async function firstLocation(request: APIRequestContext): Promise<number> {
  const body = await json(await request.get('/api/gw/locations'), 'GET locations');
  const found = (body.items as { id: number; status: string }[]).find(l => l.status === 'ACTIVE');
  if (!found) throw new Error('no active location on this environment');
  return found.id;
}

/** Recharges the apartment's MMK wallet by `amount` in cash. Returns the RV voucher code. */
export async function rechargeWallet(request: APIRequestContext, apartment: Apartment, amount: string): Promise<string> {
  const [account, location] = await Promise.all([receivingAccount(request), firstLocation(request)]);
  const op = await json(await request.post('/api/gw/wallet-operations', {
    data: { operation_type: 'RECHARGE', estate_id: apartment.id, amount, currency_code: 'MMK', deposit_in: account.id, location_id: location, payment_method: 'CASH' }
  }), 'POST wallet-operations RECHARGE');
  if (op.status !== 'POSTED') throw new Error(`wallet recharge is ${op.status}, expected POSTED`);
  return op.voucher_code;
}

/** The apartment's MMK wallet balance as the API sends it, e.g. "990000.0000". */
export async function walletBalance(request: APIRequestContext, apartment: Apartment): Promise<string> {
  const body = await json(await request.get(`/api/gw/wallet-operations/balance?estate_id=${apartment.id}`), 'GET wallet balance');
  return body.balance;
}
