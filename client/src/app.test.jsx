// UI flows against a fake API (fetch is stubbed): routing, auth state, token refresh, guards.
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './auth.jsx';
import { api, setAccessToken } from './api.js';

const asha = { id: 'u1', name: 'Asha', email: 'asha@example.com', role: 'user', plan: 'free', emailVerified: false };
let routes;
let calls;

function json(status, body) {
  return Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  calls = [];
  routes = {
    'POST /api/auth/refresh': () => json(401, { error: 'Session expired' }),
    'GET /api/clients': () => json(200, { clients: [], limit: 2 }),
  };
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    const key = `${opts.method || 'GET'} ${url.split('?')[0]}`;
    calls.push({ key, body: opts.body ? JSON.parse(opts.body) : undefined, headers: opts.headers });
    return (routes[key] || (() => json(404, { error: 'Not found' })))(opts);
  }));
  setAccessToken(null);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderAt = (path) => render(
  <React.StrictMode>
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider><App /></AuthProvider>
    </MemoryRouter>
  </React.StrictMode>
);

describe('auth flows', () => {
  test('signup lands on the dashboard with the verify-email banner', async () => {
    routes['POST /api/auth/signup'] = () => json(201, { accessToken: 'at1', user: asha });
    renderAt('/signup');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), 'Asha');
    await user.type(screen.getByLabelText('Email'), 'asha@example.com');
    await user.type(screen.getByLabelText(/Password/), 'correct-horse-42');
    await user.click(screen.getByRole('button', { name: 'Sign up' }));
    expect(await screen.findByRole('heading', { name: 'Clients' })).toBeTruthy();
    expect(screen.getByText(/verify your email/i)).toBeTruthy();
    expect(await screen.findByText('Start in 2 minutes')).toBeTruthy();
    const signup = calls.find((c) => c.key === 'POST /api/auth/signup');
    expect(signup.body).toEqual({ name: 'Asha', email: 'asha@example.com', password: 'correct-horse-42' });
    expect(signup.headers['X-Requested-With']).toBe('XMLHttpRequest');
  });

  test('failed login shows the server error and stays on the page', async () => {
    routes['POST /api/auth/login'] = () => json(401, { error: 'Invalid email or password' });
    renderAt('/login');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), 'a@b.co');
    await user.type(screen.getByLabelText('Password'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Invalid email or password');
  });

  test('a returning visitor is signed in silently from the refresh cookie', async () => {
    routes['POST /api/auth/refresh'] = () => json(200, { accessToken: 'at2', user: { ...asha, emailVerified: true } });
    renderAt('/dashboard');
    expect(await screen.findByRole('heading', { name: 'Clients' })).toBeTruthy();
    // StrictMode mounts twice; concurrent refreshes must share one request.
    expect(calls.filter((c) => c.key === 'POST /api/auth/refresh')).toHaveLength(1);
  });

  test('protected pages redirect guests to login', async () => {
    renderAt('/settings');
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy();
  });

  test('non-admins cannot open the admin page', async () => {
    routes['POST /api/auth/refresh'] = () => json(200, { accessToken: 'at3', user: asha });
    renderAt('/admin');
    expect(await screen.findByRole('heading', { name: 'Clients' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
  });

  test('email verification link is submitted exactly once, even in StrictMode', async () => {
    routes['POST /api/auth/verify-email'] = () => json(200, { user: { ...asha, emailVerified: true } });
    renderAt('/verify-email?token=abc123abc123abc123abc123');
    expect(await screen.findByText('Your email is verified.')).toBeTruthy();
    expect(calls.filter((c) => c.key === 'POST /api/auth/verify-email')).toHaveLength(1);
  });

  test('reset password checks that both passwords match before calling the API', async () => {
    renderAt('/reset-password?token=t');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/New password/), 'brand-new-password');
    await user.type(screen.getByLabelText('Confirm password'), 'different-password');
    await user.click(screen.getByRole('button', { name: 'Set password' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Passwords do not match');
    expect(calls.some((c) => c.key === 'POST /api/auth/reset-password')).toBe(false);
  });
});

describe('admin and billing', () => {
  test('admin sees stats and can disable a user', async () => {
    const admin = { ...asha, id: 'a1', name: 'Admin', role: 'admin', emailVerified: true };
    const bob = { id: 'u2', name: 'Bob', email: 'bob@example.com', role: 'user', plan: 'pro', emailVerified: true, disabled: false };
    routes['POST /api/auth/refresh'] = () => json(200, { accessToken: 'at', user: admin });
    routes['GET /api/admin/stats'] = () => json(200, { users: 2, pro: 1, revenue: [{ currency: 'INR', total: 49900, count: 1 }] });
    routes['GET /api/admin/users'] = () => json(200, { users: [admin, bob], total: 2, page: 1, pages: 1 });
    routes['PATCH /api/admin/users/u2'] = () => json(200, { user: { ...bob, disabled: true } });
    renderAt('/admin');
    expect(await screen.findByText('bob@example.com')).toBeTruthy();
    expect(screen.getByText('₹499.00')).toBeTruthy();
    expect(screen.getByText('You')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Disable' }));
    expect(await screen.findByRole('button', { name: 'Enable' })).toBeTruthy();
    expect(calls.find((c) => c.key === 'PATCH /api/admin/users/u2').body).toEqual({ disabled: true });
  });

  test('billing history renders paid payments', async () => {
    routes['POST /api/auth/refresh'] = () => json(200, { accessToken: 'at', user: { ...asha, plan: 'pro' } });
    routes['GET /api/billing/payments'] = () => json(200, { payments: [{ id: 'p1', plan: 'pro', amount: 49900, currency: 'INR', status: 'paid', paymentId: 'pay_123', createdAt: new Date().toISOString() }] });
    renderAt('/billing');
    expect(await screen.findByText('pay_123')).toBeTruthy();
    expect(screen.getByText('paid')).toBeTruthy();
  });
});

describe('api client', () => {
  test('expired access token is refreshed once and the request retried', async () => {
    setAccessToken('old');
    let meCalls = 0;
    routes['GET /api/auth/me'] = (opts) => {
      meCalls++;
      return opts.headers.Authorization === 'Bearer new' ? json(200, { user: asha }) : json(401, { error: 'Session expired' });
    };
    routes['POST /api/auth/refresh'] = () => json(200, { accessToken: 'new', user: asha });
    expect((await api('/auth/me')).user.name).toBe('Asha');
    expect(meCalls).toBe(2);
  });

  test('errors carry status and code', async () => {
    routes['POST /api/billing/order'] = () => json(403, { error: 'Please verify your email first', code: 'EMAIL_UNVERIFIED' });
    await expect(api('/billing/order', { method: 'POST' })).rejects.toMatchObject({ status: 403, code: 'EMAIL_UNVERIFIED' });
  });

  test('tokens are never written to localStorage', async () => {
    routes['POST /api/auth/login'] = () => json(200, { accessToken: 'secret-token', user: asha });
    await api('/auth/login', { method: 'POST', body: {} });
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret-token');
  });
});
