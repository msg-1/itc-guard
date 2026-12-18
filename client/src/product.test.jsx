// ITC Guard screens against a fake API: dashboard, uploads, results, review, suppliers.
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './auth.jsx';
import { setAccessToken } from './api.js';

const me = { id: 'u1', name: 'Asha', email: 'asha@firm.in', role: 'user', plan: 'free', emailVerified: true };
const summary = {
  counts: { MATCHED: 8, MATCHED_MINOR: 3, VALUE_MISMATCH: 1, TAX_HEAD_MISMATCH: 1, PROBABLE: 1, GSTIN_MISMATCH: 1, OTHER_PERIOD: 1, MISSING_IN_2B: 4, MISSING_IN_BOOKS: 2, DUPLICATE_IN_BOOKS: 1, UNREGISTERED: 1 },
  totalBooksDocs: 22, total2bDocs: 17, itcAsPerBooks: 227325.5, itcAsPer2b: 173575.1, claimableItc: 160185.1, itcAtRisk: 50040, reversalRequired: 2160, needsAction: 13, matchRate: 50, deadlineAlerts: 2,
};
const item = {
  id: 'i1', status: 'MISSING_IN_2B', supplierGstin: '07AABCD6666F1ZM', supplierName: 'Delhi Logistics', docType: 'INV',
  book: { docNo: 'DL/55', docDate: '2026-10-06', supplierGstin: '07AABCD6666F1ZM', taxable: 70000, igst: 12600, cgst: 0, sgst: 0, tax: 12600 }, gst: null,
  itcAtRisk: 12600, reversalRequired: 0, claimableItc: 0, imsAction: null, reasons: ['This supplier has not reported any document to you this period.'],
  flags: [{ code: 'DEADLINE_NEAR', message: 'Only 12 days left to claim this ITC.' }], review: { state: 'OPEN', note: '' },
};
const vendor = { gstin: '07AABCD6666F1ZM', name: 'Delhi Logistics', gstinValid: true, reportedThisPeriod: false, documents: 2, matched: 0, issues: 2, itcAtRisk: 16740, toChase: [{ docNo: 'DL/55' }, { docNo: 'DL/61' }], followup: { state: 'TO_CONTACT', note: '' } };
const run = { id: 'r1', clientId: 'c1', period: '2026-10', asOf: '2026-12-18', options: { tolerance: 10 }, summary, vendors: [vendor] };
const client = { id: 'c1', name: 'Sharma Textiles', gstin: '36AAJCS4321K1ZD', tolerance: 10, isSample: false };

let routes; let calls;
const json = (status, body) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

beforeEach(() => {
  calls = [];
  routes = { 'POST /api/auth/refresh': () => json(200, { accessToken: 'at', user: me }) };
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    const [path, qs] = url.split('?');
    const key = `${opts.method || 'GET'} ${path}`;
    calls.push({ key, qs: new URLSearchParams(qs || ''), body: opts.body instanceof FormData ? opts.body : opts.body ? JSON.parse(opts.body) : undefined });
    return (routes[key] || (() => json(404, { error: `no route ${key}` })))(opts);
  }));
  setAccessToken(null);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderAt = (path) => render(
  <React.StrictMode><MemoryRouter initialEntries={[path]}><AuthProvider><App /></AuthProvider></MemoryRouter></React.StrictMode>
);

describe('clients dashboard', () => {
  test('shows each client\'s money at risk and blocks adding beyond the free limit', async () => {
    routes['GET /api/clients'] = () => json(200, {
      limit: 2,
      clients: [
        { ...client, latestRun: { id: 'r1', period: '2026-10', summary } },
        { ...client, id: 'c2', name: 'Rao Foods', gstin: '29AAACZ1234Q1Z1', latestRun: null },
      ],
    });
    renderAt('/dashboard');
    expect(await screen.findByText('Sharma Textiles')).toBeTruthy();
    expect(screen.getByText('₹50,040')).toBeTruthy();
    expect(screen.getByText(/No reconciliation yet/)).toBeTruthy();
    expect(screen.getByText(/ITC at risk across clients: ₹50,040/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add client' }).disabled).toBe(true);
    expect(screen.getByText(/free plan includes 2 clients/)).toBeTruthy();
  });

  test('adding a client shows server validation errors', async () => {
    routes['GET /api/clients'] = () => json(200, { limit: 2, clients: [] });
    routes['POST /api/clients'] = () => json(400, { error: 'gstin: GSTIN is invalid (checksum digit is wrong (likely a typo))', code: 'VALIDATION' });
    renderAt('/dashboard');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add client' }));
    await user.type(screen.getByLabelText('Business name'), 'Typo Co');
    await user.type(screen.getByLabelText('GSTIN'), '36AAJCS4321K1ZX');
    await user.click(screen.getByRole('button', { name: 'Add client' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/checksum/);
    expect(calls.find((c) => c.key === 'POST /api/clients').body).toEqual({ name: 'Typo Co', gstin: '36AAJCS4321K1ZX' });
  });
});

describe('client page', () => {
  test('uploads the register for the selected month and enables reconcile once both files are in', async () => {
    let hasBooks = false;
    routes['GET /api/clients/c1'] = () => json(200, { client });
    routes['GET /api/clients/c1/periods'] = () => json(200, {
      periods: [{ period: '2026-10', twoB: { docCount: 17, filename: 'GSTR2B.json' }, books: hasBooks ? { docCount: 22, filename: 'pr.xlsx', errorCount: 1, errors: [{ row: 6, message: 'Invoice date "99-99-2026" is not a valid date' }], warnings: [] } : null, latestRun: null }],
    });
    routes['POST /api/clients/c1/uploads/books'] = () => { hasBooks = true; return json(201, { upload: {} }); };
    routes['POST /api/clients/c1/periods/2026-10/reconcile'] = () => json(201, { run });
    routes['GET /api/runs/r1'] = () => json(200, { run, client, history: [] });
    routes['GET /api/runs/r1/items'] = () => json(200, { items: [item], total: 1, page: 1, pages: 1 });
    renderAt('/clients/c1');
    expect(await screen.findByText('✓ 17 documents')).toBeTruthy();
    const reconcile = screen.getByRole('button', { name: 'Reconcile Oct 2026' });
    expect(reconcile.disabled).toBe(true);

    const file = new File(['x'], 'pr.xlsx');
    fireEvent.change(screen.getByTestId('file-books'), { target: { files: [file] } });
    expect(await screen.findByText('✓ 22 documents')).toBeTruthy();
    const form = calls.find((c) => c.key === 'POST /api/clients/c1/uploads/books').body;
    expect(form.get('period')).toBe('2026-10');
    expect(form.get('file').name).toBe('pr.xlsx');
    expect(screen.getByText('1 rows skipped (fix and re-upload)')).toBeTruthy();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Reconcile Oct 2026' }));
    expect(await screen.findByText(/GSTR-2B reconciliation · Oct 2026/)).toBeTruthy();
  });

  test('a rejected 2B file shows why', async () => {
    routes['GET /api/clients/c1'] = () => json(200, { client });
    routes['GET /api/clients/c1/periods'] = () => json(200, { periods: [] });
    routes['POST /api/clients/c1/uploads/2b'] = () => json(400, { error: 'This GSTR-2B belongs to GSTIN 27AAPFU0939F1ZV, not Sharma Textiles (36AAJCS4321K1ZD).', code: 'WRONG_CLIENT' });
    renderAt('/clients/c1');
    fireEvent.change(await screen.findByTestId('file-2b'), { target: { files: [new File(['{}'], '2b.json')] } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/belongs to GSTIN/);
  });
});

describe('reconciliation results', () => {
  beforeEach(() => {
    routes['GET /api/runs/r1'] = () => json(200, { run, client, history: [] });
    routes['GET /api/runs/r1/items'] = () => json(200, { items: [item], total: 1, page: 1, pages: 1 });
  });

  test('shows the money, defaults to "needs action" and filters by status', async () => {
    renderAt('/runs/r1');
    expect(await screen.findByText('₹50,040')).toBeTruthy();
    expect(screen.getByText('₹1,60,185.10')).toBeTruthy();
    expect(screen.getByText(/2 document\(s\) have deadline alerts/)).toBeTruthy();
    await screen.findByText('DL/55');
    const first = calls.find((c) => c.key === 'GET /api/runs/r1/items');
    expect(first.qs.get('status').split(',')).toContain('MISSING_IN_2B');
    expect(first.qs.get('status').split(',')).not.toContain('MATCHED');
    await userEvent.setup().click(screen.getByRole('tab', { name: /Value mismatch/ }));
    await waitFor(() => expect(calls.filter((c) => c.key === 'GET /api/runs/r1/items').at(-1).qs.get('status')).toBe('VALUE_MISMATCH'));
  });

  test('expanding a row explains it and saves the review', async () => {
    routes['PATCH /api/runs/r1/items/i1'] = () => json(200, { item: { ...item, review: { state: 'RESOLVED', note: 'Called supplier' } } });
    renderAt('/runs/r1');
    const user = userEvent.setup();
    await user.click(await screen.findByText('DL/55'));
    expect(screen.getByText(/has not reported any document/)).toBeTruthy();
    expect(screen.getByText('Only 12 days left to claim this ITC.')).toBeTruthy();
    await user.type(screen.getByLabelText('Review note'), 'Called supplier');
    await user.click(screen.getByRole('button', { name: 'Mark resolved' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'PATCH /api/runs/r1/items/i1').body).toEqual({ state: 'RESOLVED', note: 'Called supplier' }));
    expect(await screen.findByText('resolved')).toBeTruthy();
  });

  test('suppliers tab drafts a message and tracks follow-up', async () => {
    routes['GET /api/runs/r1/vendors/07AABCD6666F1ZM/message'] = () => json(200, { subject: 'GST ITC mismatch for October 2026: 2 invoice(s) need correction', body: 'Dear Delhi Logistics,\n1. Invoice DL/55 ...' });
    routes['PUT /api/clients/c1/followups/07AABCD6666F1ZM'] = () => json(200, { followup: { state: 'CONTACTED', note: '' } });
    renderAt('/runs/r1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: /Suppliers/ }));
    expect(screen.getByText('No documents')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Draft message' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/2 invoice\(s\) need correction/)).toBeTruthy();
    expect(within(dialog).getByLabelText('Message body').value).toMatch(/Dear Delhi Logistics/);
    expect(within(dialog).getByRole('link', { name: 'Open in email' }).getAttribute('href')).toMatch(/^mailto:\?subject=GST%20ITC/);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Follow-up status for Delhi Logistics'), 'CONTACTED');
    await waitFor(() => expect(calls.find((c) => c.key === 'PUT /api/clients/c1/followups/07AABCD6666F1ZM').body).toEqual({ state: 'CONTACTED' }));
  });

  test('an unknown or foreign run shows a clean error', async () => {
    routes['GET /api/runs/r1'] = () => json(404, { error: 'Reconciliation not found' });
    renderAt('/runs/r1');
    expect((await screen.findByRole('alert')).textContent).toBe('Reconciliation not found');
  });
});
