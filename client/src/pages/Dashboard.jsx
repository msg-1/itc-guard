import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, inr, monthLabel } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Alert, Field, useAction, useForm } from '../ui.jsx';

function AddClient({ onCreated, onCancel }) {
  const { field, values } = useForm({ name: '', gstin: '' });
  const { busy, error, run } = useAction();
  return (
    <form className="card stack-sm" onSubmit={(e) => { e.preventDefault(); run(async () => onCreated((await api('/clients', { method: 'POST', body: values })).client)); }}>
      <h2>Add a client</h2>
      <div className="grid-2">
        <Field label="Business name" required maxLength={120} autoFocus {...field('name')} />
        <Field label="GSTIN" required maxLength={15} placeholder="36AAJCS4321K1Z?" style={{ textTransform: 'uppercase' }} {...field('gstin')} />
      </div>
      <Alert>{error}</Alert>
      <div className="row">
        <button className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add client'}</button>
        <button type="button" className="btn secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ClientCard({ c }) {
  const s = c.latestRun?.summary;
  return (
    <Link to={`/clients/${c.id}`} className="card client-card">
      <div className="row between">
        <h3>{c.name}</h3>
        {c.isSample && <span className="badge info">Sample</span>}
      </div>
      <code>{c.gstin}</code>
      {s ? (
        <div className="mini-stats">
          <div><span className="muted">ITC at risk</span><strong className={s.itcAtRisk > 0 ? 'text-bad' : ''}>{inr(s.itcAtRisk)}</strong></div>
          <div><span className="muted">Needs action</span><strong>{s.needsAction}</strong></div>
          <div><span className="muted">Matched</span><strong>{s.matchRate}%</strong></div>
          <div className="muted small">Last run: {monthLabel(c.latestRun.period)}</div>
        </div>
      ) : <p className="muted">No reconciliation yet. Upload GSTR-2B and the purchase register.</p>}
    </Link>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [data, setData] = useState(null);
  const [adding, setAdding] = useState(false);
  const { busy, error, setError, run } = useAction();

  const load = useCallback(() => api('/clients').then(setData).catch((e) => setError(e.message)), [setError]);
  useEffect(() => { load(); }, [load]);

  const realClients = data?.clients.filter((c) => !c.isSample) ?? [];
  const atLimit = data?.limit !== null && data?.limit !== undefined && realClients.length >= data.limit;
  const totals = (data?.clients ?? []).filter((c) => !c.isSample && c.latestRun).reduce((t, c) => ({
    risk: t.risk + c.latestRun.summary.itcAtRisk, action: t.action + c.latestRun.summary.needsAction,
  }), { risk: 0, action: 0 });

  return (
    <div className="stack">
      {!user.emailVerified && <div className="banner">Verify your email to unlock payments. Check your inbox.</div>}
      <div className="row between">
        <div>
          <h1>Clients</h1>
          <p className="muted">{realClients.length ? `ITC at risk across clients: ${inr(Math.round(totals.risk * 100) / 100)} · ${totals.action} documents need action` : 'Add a client GSTIN to start reconciling.'}</p>
        </div>
        <div className="row">
          <button type="button" className="btn secondary" disabled={busy}
            onClick={() => run(async () => nav(`/clients/${(await api('/clients/sample', { method: 'POST' })).client.id}`))}>
            {busy ? 'Preparing…' : 'Open sample client'}
          </button>
          {!adding && <button type="button" className="btn" onClick={() => setAdding(true)} disabled={atLimit}>Add client</button>}
        </div>
      </div>
      {atLimit && (
        <div className="banner">The free plan includes {data.limit} clients. <Link to="/billing">Upgrade to Pro</Link> for unlimited clients.</div>
      )}
      <Alert>{error}</Alert>
      {adding && <AddClient onCancel={() => setAdding(false)} onCreated={(c) => nav(`/clients/${c.id}`)} />}
      {!data && !error && <p role="status">Loading…</p>}
      {data && data.clients.length === 0 && !adding && (
        <div className="card empty">
          <h2>Start in 2 minutes</h2>
          <p>Open the sample client to see a full reconciliation with real-world problems, or add your first client.</p>
        </div>
      )}
      <div className="cards">{data?.clients.map((c) => <ClientCard key={c.id} c={c} />)}</div>
    </div>
  );
}
