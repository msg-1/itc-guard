import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, inr, monthLabel, uploadFile } from '../api.js';
import { Alert, useAction } from '../ui.jsx';

const lastMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

function Issues({ title, list, tone }) {
  if (!list?.length) return null;
  return (
    <details className={`issues ${tone}`}>
      <summary>{list.length} {title}</summary>
      <ul>{list.slice(0, 50).map((e, i) => <li key={i}>Row {e.row}: {e.message}</li>)}</ul>
      {list.length > 50 && <p className="muted small">Showing the first 50.</p>}
    </details>
  );
}

function UploadBox({ title, hint, accept, current, onFile, busy, error, testId }) {
  const input = useRef(null);
  return (
    <div className={`upload-box ${current ? 'done' : ''}`}>
      <div className="row between">
        <h3>{title}</h3>
        {current && <span className="badge ok">✓ {current.docCount} documents</span>}
      </div>
      <p className="muted small">{hint}</p>
      {current && <p className="small">File: <strong>{current.filename}</strong></p>}
      <input ref={input} type="file" accept={accept} hidden data-testid={testId}
        onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) onFile(f); }} />
      <button type="button" className="btn secondary" disabled={busy} onClick={() => input.current.click()}>
        {busy ? 'Reading file…' : current ? 'Replace file' : 'Choose file'}
      </button>
      <Alert>{error}</Alert>
      <Issues title="rows skipped (fix and re-upload)" list={current?.errors} tone="bad" />
      <Issues title="warnings" list={current?.warnings} tone="warn" />
    </div>
  );
}

function SettingsPanel({ client, onSaved }) {
  const nav = useNavigate();
  const [tolerance, setTolerance] = useState(client.tolerance);
  const { busy, error, run } = useAction();
  return (
    <details className="card">
      <summary><strong>Client settings</strong></summary>
      <div className="stack-sm" style={{ marginTop: 12 }}>
        <label className="field"><span>Matching tolerance (₹ per tax head)</span>
          <input type="number" min="0" max="1000" step="1" value={tolerance} onChange={(e) => setTolerance(e.target.value)} />
        </label>
        <div className="row">
          <button type="button" className="btn secondary" disabled={busy}
            onClick={() => run(async () => onSaved((await api(`/clients/${client.id}`, { method: 'PATCH', body: { tolerance: Number(tolerance) } })).client))}>Save</button>
          <button type="button" className="btn danger" disabled={busy}
            onClick={() => window.confirm(`Delete ${client.name} and all its uploads and reconciliations? This cannot be undone.`)
              && run(async () => { await api(`/clients/${client.id}`, { method: 'DELETE' }); nav('/dashboard'); })}>Delete client</button>
        </div>
        <Alert>{error}</Alert>
      </div>
    </details>
  );
}

export default function Client() {
  const { clientId } = useParams();
  const nav = useNavigate();
  const [client, setClient] = useState(null);
  const [periods, setPeriods] = useState([]);
  const [period, setPeriod] = useState(null);
  const [loadError, setLoadError] = useState('');
  const twoB = useAction();
  const books = useAction();
  const recon = useAction();

  const load = useCallback(async () => {
    try {
      const [c, p] = await Promise.all([api(`/clients/${clientId}`), api(`/clients/${clientId}/periods`)]);
      setClient(c.client);
      setPeriods(p.periods);
      setPeriod((cur) => cur ?? p.periods[0]?.period ?? lastMonth());
    } catch (e) { setLoadError(e.message); }
  }, [clientId]);
  useEffect(() => { load(); }, [load]);

  if (loadError) return <Alert>{loadError}</Alert>;
  if (!client || !period) return <p role="status">Loading…</p>;
  const current = periods.find((p) => p.period === period) || {};

  const upload2b = (file) => twoB.run(async () => {
    const { upload } = await uploadFile(`/clients/${clientId}/uploads/2b`, file);
    setPeriod(upload.period); // the file decides the period
    await load();
  });
  const uploadBooks = (file) => books.run(async () => {
    await uploadFile(`/clients/${clientId}/uploads/books`, file, { period });
    await load();
  });

  return (
    <div className="stack">
      <div>
        <Link to="/dashboard" className="muted small">← All clients</Link>
        <h1>{client.name}</h1>
        <code>{client.gstin}</code>
      </div>

      <div className="card stack-sm">
        <div className="row between wrap">
          <h2>Reconcile a month</h2>
          <label className="row small">Return period
            <input type="month" value={period} max="2099-12" onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Return period" />
          </label>
        </div>
        <div className="grid-2">
          <UploadBox title="1. GSTR-2B (JSON)" testId="file-2b" accept=".json,application/json" current={current.twoB}
            hint="GST portal → Returns Dashboard → GSTR-2B → Download → Generate JSON file. The period is read from the file."
            onFile={upload2b} busy={twoB.busy} error={twoB.error} />
          <UploadBox title="2. Purchase register (Excel / CSV)" testId="file-books" accept=".xlsx,.csv" current={current.books}
            hint={<>Export from Tally, Zoho, Busy or any ERP. Columns are detected automatically. <a href="/api/template/purchase-register.xlsx">Download template</a></>}
            onFile={uploadBooks} busy={books.busy} error={books.error} />
        </div>
        <div className="row">
          <button type="button" className="btn big" disabled={!current.twoB || !current.books || recon.busy}
            onClick={() => recon.run(async () => nav(`/runs/${(await api(`/clients/${clientId}/periods/${period}/reconcile`, { method: 'POST' })).run.id}`))}>
            {recon.busy ? 'Reconciling…' : `Reconcile ${monthLabel(period)}`}
          </button>
          {current.latestRun && <Link to={`/runs/${current.latestRun.id}`}>Open last result</Link>}
        </div>
        <Alert>{recon.error}</Alert>
      </div>

      {periods.length > 0 && (
        <div className="card">
          <h2>History</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Period</th><th>GSTR-2B</th><th>Books</th><th>ITC at risk</th><th>Needs action</th><th>Matched</th><th /></tr></thead>
              <tbody>
                {periods.map((p) => (
                  <tr key={p.period}>
                    <td><button type="button" className="link" onClick={() => setPeriod(p.period)}>{monthLabel(p.period)}</button></td>
                    <td>{p.twoB ? `${p.twoB.docCount} docs` : '—'}</td>
                    <td>{p.books ? `${p.books.docCount} docs${p.books.errorCount ? ` (${p.books.errorCount} rows skipped)` : ''}` : '—'}</td>
                    <td className={p.latestRun?.summary.itcAtRisk > 0 ? 'text-bad' : ''}>{p.latestRun ? inr(p.latestRun.summary.itcAtRisk) : '—'}</td>
                    <td>{p.latestRun ? p.latestRun.summary.needsAction : '—'}</td>
                    <td>{p.latestRun ? `${p.latestRun.summary.matchRate}%` : '—'}</td>
                    <td>{p.latestRun && <Link to={`/runs/${p.latestRun.id}`}>Open</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <SettingsPanel client={client} onSaved={setClient} />
    </div>
  );
}
