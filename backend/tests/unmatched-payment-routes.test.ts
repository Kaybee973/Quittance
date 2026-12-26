import { Keypair } from '@stellar/stellar-sdk';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sellerAuthorization } from './seller-session-fixture';

const SELLER = Keypair.random().publicKey();
const PAYER = Keypair.random().publicKey();
const getTransaction = vi.fn();

vi.mock('../src/services/stellar.service', () => ({
  default: { getTransaction: (hash: string) => getTransaction(hash) },
}));

const { default: app } = await import('../src/server-mvp');
const { default: storage } = await import('../src/storage/memory-storage');

beforeEach(() => {
  storage.clear();
  getTransaction.mockReset();
});

function seedLatePayment() {
  const invoice = storage.createInvoice({
    sellerPublicKey: SELLER,
    amount: 1,
    assetCode: 'XLM',
    memo: `LATE-${randomUUID()}`,
    expiresAt: new Date(Date.now() - 60_000),
  });
  storage.updateInvoice(invoice.id, { status: 'EXPIRED' });
  const entry = storage.recordUnmatchedPayment({
    sellerPublicKey: SELLER,
    txHash: 'a'.repeat(64),
    ledger: 123,
    payerPublicKey: PAYER,
    assetCode: 'XLM',
    amount: '1',
    memo: invoice.memo,
    invoiceId: invoice.id,
    reason: 'late',
  });
  return { invoice, entry };
}

describe('unmatched payment action routes', () => {
  it('applies an open late payment to its expired invoice', async () => {
    const { invoice, entry } = seedLatePayment();
    const response = await request(app)
      .post(`/api/unmatched-payments/${entry.id}/apply`)
      .set('Authorization', sellerAuthorization(SELLER));

    expect(response.status).toBe(200);
    expect(response.body.data.unmatchedPayment.status).toBe('applied');
    expect(response.body.data.invoice).toMatchObject({ id: invoice.id, status: 'PAID' });
  });

  it('verifies and records a refund for an open unmatched payment', async () => {
    const entry = storage.recordUnmatchedPayment({
      sellerPublicKey: SELLER,
      txHash: 'c'.repeat(64),
      ledger: 124,
      payerPublicKey: PAYER,
      assetCode: 'XLM',
      amount: '1',
      memo: 'UNMATCHED-REFUND',
      reason: 'unknown-memo',
    });
    const refundTxHash = 'd'.repeat(64);
    getTransaction.mockResolvedValue({
      transaction: { successful: true },
      operations: [{
        type: 'payment',
        source_account: SELLER,
        to: PAYER,
        amount: '1.0000000',
        asset_type: 'native',
      }],
    });

    const response = await request(app)
      .post(`/api/unmatched-payments/${entry.id}/resolve`)
      .set('Authorization', sellerAuthorization(SELLER))
      .send({ action: 'refund', refundTxHash });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ status: 'refunded', refundTxHash });
    expect(getTransaction).toHaveBeenCalledWith(refundTxHash);
  });
});
