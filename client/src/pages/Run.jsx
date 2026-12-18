import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadFile, inr, monthLabel } from '../api.js';
import { Alert, useAction } from '../ui.jsx';
import { ALERT_FLAGS, IMS_TONE, NEEDS_ACTION, STATUS_BY_KEY, STATUSES } from '../status.js';

function Tiles({ s }) {
  const tiles = [
    ['ITC as per books', s.itcAsPerBooks],
    ['ITC in GSTR-2B', s.itcAsPer2b],
    ['Claimable (matched)', s.claimableItc, 'ok'],
    ['ITC at risk', s.itcAtRisk, s.itcAtRisk > 0 ? 'bad' : ''],
    ['Reversal required', s.reversalRequired, s.reversalRequired > 0 ? 'warn' : ''],
  ];
  return (
    <div className="tiles">
      {tiles.map(([label, value, tone]) => (
        <div key={label} className={`card tile ${tone || ''}`}><span className="muted small">{label}</span><strong>{inr(value)}</strong></div>
      ))}
      <div className="card tile"><span className="muted small">Match rate</span><strong>{s.matchRate}%</strong>
        <span className="small muted">{s.needsAction} need action</span></div>
    </div>
  );
}

const Badge = ({ status }) => <span className={`badge ${STATUS_BY_KEY[status]?.tone}`}>{STATUS_BY_KEY[status]?.label || status}</span>;

function Compare({ item }) {
  const rows = [['Invoice no', 'docNo'], ['Date', 'docDate'], ['GSTIN', 'supplierGstin'], ['Taxable', 'taxable', true], ['IGST', 'igst', true], ['CGST', 'cgst', true], ['SGST', 'sgst', true], ['Total tax', 'tax', true]];
  return (
    <table className="compare">
      <thead><tr><th /><th>Your books</th><th>GSTR-2B</th></tr></thead>
      <tbody>
        {rows.map(([label, k, money]) => {
          const b = item.book?.[k]; const g = item.gst?.[k];
          const differs = item.book && item.gst && String(b) !== String(g);
          return (
            <tr key={k} className={differs ? 'differs' : ''}>
              <th>{label}</th><td>{money ? (item.book ? inr(b) : '—') : (b ?? '—')}</td><td>{money ? (item.gst ? inr(g) : '—') : (g ?? '—')}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Detail({ runId, item, onChange }) {
  const [note, setNote] = useState(item.review?.note || '');
  const { busy, error, run } = useAction();
  const ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }, []);
  const save = (body) => run(async () => onChange((await api(`/runs/${runId}/items/${item.id}`, { method: 'PATCH', body })).item));
  return (
    <div className="detail" ref={ref}>
      <div className="grid-2">
        <div className="stack-sm">
          <h4>Why</h4>
          <ul className="reasons">{item.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {item.flags.length > 0 && (
            <ul className="flags">{item.flags.map((f, i) => <li key={i} className={`flag ${f.code}`}>{f.message}</li>)}</ul>
          )}
          {item.imsAction && (
            <p><span className={`badge ${IMS_TONE[item.imsAction]}`}>IMS: {item.imsAction}</span> <span className="small">{item.imsReason}</span></p>
          )}
        </div>
        <Compare item={item} />
      </div>
      <div className="review row wrap">
        <input className="grow" maxLength={1000} placeholder="Add a note (e.g. supplier will amend in GSTR-1A)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Review note" />
        <button type="button" className="btn small secondary" disabled={busy} onClick={() => save({ note })}>Save note</button>
        <button type="button" className="btn small" disabled={busy} onClick={() => save({ state: 'RESOLVED', note })}>Mark resolved</button>
        <button type="button" className="btn small secondary" disabled={busy} onClick={() => save({ state: item.review?.state === 'IGNORED' ? 'OPEN' : 'IGNORED', note })}>
          {item.review?.state === 'IGNORED' ? 'Reopen' : 'Ignore'}
        </button>
      </div>
      <Alert>{error}</Alert>
    </div>
  );
}

function Documents({ run }) {
  const counts = run.summary.counts;
  const [status, setStatus] = useState('ACTION');
  const [q, setQ] = useState('');
  const [flag, setFlag] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: '50' });
    if (status === 'ACTION') params.set('status', NEEDS_ACTION.join(','));
    else if (status !== 'ALL') params.set('status', status);
    if (q.trim()) params.set('q', q.trim());
    if (flag) params.set('flag', flag);
    return api(`/runs/${run.id}/items?${params}`).then(setData).catch((e) => setError(e.message));
  }, [run.id, status, q, flag, page]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);

  const actionCount = NEEDS_ACTION.reduce((n, k) => n + (counts[k] || 0), 0);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const chips = [['ACTION', 'Needs action', actionCount], ['ALL', 'All', total], ...STATUSES.filter((s) => counts[s.key]).map((s) => [s.key, s.label, counts[s.key], s.tone])];
  const pick = (fn) => (v) => { fn(v); setPage(1); setOpen(null); };

  return (
    <div className="stack-sm">
      <div className="chips" role="tablist" aria-label="Filter by result">
        {chips.map(([key, label, n, tone]) => (
          <button key={key} type="button" role="tab" aria-selected={status === key} className={`chip ${tone || ''} ${status === key ? 'active' : ''}`} onClick={() => pick(setStatus)(key)}>
            {label} <span>{n}</span>
          </button>
        ))}
      </div>
      <div className="row wrap">
        <input type="search" className="grow" placeholder="Search invoice no, supplier name or GSTIN" value={q} onChange={(e) => pick(setQ)(e.target.value)} aria-label="Search documents" />
        <select value={flag} onChange={(e) => pick(setFlag)(e.target.value)} aria-label="Alert filter">
          <option value="">All alerts</option>
          {ALERT_FLAGS.map((f) => <option key={f.code} value={f.code}>{f.label}</option>)}
        </select>
      </div>
      <Alert>{error}</Alert>
      <div className="table-wrap">
        <table className="items">
          <thead><tr><th>Result</th><th>Supplier</th><th>Books invoice</th><th>2B invoice</th><th className="num">Books tax</th><th className="num">2B tax</th><th className="num">At risk</th><th>IMS</th><th /></tr></thead>
          <tbody>
            {data?.items.map((it) => (
              <Fragment key={it.id}>
                <tr className={`clickable ${open === it.id ? 'open' : ''} ${it.review?.state !== 'OPEN' ? 'reviewed' : ''}`} onClick={() => setOpen(open === it.id ? null : it.id)}>
                  <td><Badge status={it.status} />{it.flags.some((f) => ['TIME_BARRED', 'DEADLINE_NEAR', 'RULE37_REVERSAL_DUE', 'RULE37_DUE_SOON'].includes(f.code)) && <span className="dot" title="Deadline alert">⏰</span>}</td>
                  <td><div>{it.supplierName || '—'}</div><code className="small">{it.supplierGstin || ''}</code></td>
                  <td>{it.book?.docNo ?? '—'}<div className="small muted">{it.book?.docDate}</div></td>
                  <td>{it.gst?.docNo ?? '—'}<div className="small muted">{it.gst?.docDate}</div></td>
                  <td className="num">{it.book ? inr(it.book.tax) : '—'}</td>
                  <td className="num">{it.gst ? inr(it.gst.tax) : '—'}</td>
                  <td className={`num ${it.itcAtRisk > 0 ? 'text-bad' : ''}`}>{it.itcAtRisk ? inr(it.itcAtRisk) : it.reversalRequired ? <span className="text-warn">rev {inr(it.reversalRequired)}</span> : '—'}</td>
                  <td>{it.imsAction && <span className={`badge ${IMS_TONE[it.imsAction]}`}>{it.imsAction}</span>}</td>
                  <td className="small muted">{it.review?.state !== 'OPEN' ? it.review.state.toLowerCase() : it.review?.note ? '📝' : ''}</td>
                </tr>
                {open === it.id && (
                  <tr className="detail-row"><td colSpan={9}>
                    <Detail runId={run.id} item={it} onChange={(next) => setData((d) => ({ ...d, items: d.items.map((x) => (x.id === next.id ? next : x)) }))} />
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.items.length === 0 && <p className="muted">Nothing here. {status === 'ACTION' ? 'Every document is reconciled. 🎉' : ''}</p>}
      {data && data.pages > 1 && (
        <div className="row pager">
          <button type="button" className="btn small secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {data.page} of {data.pages} · {data.total} documents</span>
          <button type="button" className="btn small secondary" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

function MessageModal({ runId, vendor, onClose }) {
  const [msg, setMsg] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api(`/runs/${runId}/vendors/${vendor.gstin}/message`).then(setMsg).catch((e) => setError(e.message)); }, [runId, vendor.gstin]);
  useEffect(() => { const esc = (e) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc); }, [onClose]);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal card" role="dialog" aria-modal="true" aria-label={`Message to ${vendor.name}`} onClick={(e) => e.stopPropagation()}>
        <div className="row between"><h2>Message to {vendor.name || vendor.gstin}</h2><button type="button" className="link" onClick={onClose} aria-label="Close">✕</button></div>
        <Alert>{error}</Alert>
        {msg && (
          <>
            <p><strong>Subject:</strong> {msg.subject}</p>
            <textarea readOnly value={msg.body} rows={14} aria-label="Message body" />
            <div className="row">
              <button type="button" className="btn" onClick={async () => { await navigator.clipboard.writeText(`${msg.subject}\n\n${msg.body}`); setCopied(true); }}>{copied ? 'Copied ✓' : 'Copy message'}</button>
              <a className="btn secondary" href={`mailto:?subject=${encodeURIComponent(msg.subject)}&body=${encodeURIComponent(msg.body)}`}>Open in email</a>
              <a className="btn secondary" href={`https://wa.me/?text=${encodeURIComponent(`${msg.subject}\n\n${msg.body}`)}`} target="_blank" rel="noreferrer">WhatsApp</a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Suppliers({ run, clientId, onFollowup }) {
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const setState = (v, state) => api(`/clients/${clientId}/followups/${v.gstin}`, { method: 'PUT', body: { state } })
    .then(({ followup }) => onFollowup(v.gstin, followup)).catch((e) => setError(e.message));
  return (
    <div className="stack-sm">
      <p className="muted">Ranked by ITC at risk. Draft a message for each supplier that still has invoices to fix.</p>
      <Alert>{error}</Alert>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Supplier</th><th>Filed this period?</th><th className="num">Docs</th><th className="num">Issues</th><th className="num">ITC at risk</th><th>To chase</th><th>Follow-up</th><th /></tr></thead>
          <tbody>
            {run.vendors.map((v) => (
              <tr key={v.gstin}>
                <td><div>{v.name || '—'}</div><code className="small">{v.gstin}</code>{!v.gstinValid && <span className="badge bad">invalid GSTIN</span>}</td>
                <td>{v.reportedThisPeriod ? 'Yes' : <span className="text-bad">No documents</span>}</td>
                <td className="num">{v.documents}</td>
                <td className="num">{v.issues}</td>
                <td className={`num ${v.itcAtRisk > 0 ? 'text-bad' : ''}`}>{inr(v.itcAtRisk)}</td>
                <td className="small">{v.toChase.map((d) => d.docNo).join(', ') || '—'}</td>
                <td>
                  <select value={v.followup.state} onChange={(e) => setState(v, e.target.value)} aria-label={`Follow-up status for ${v.name}`}>
                    <option value="TO_CONTACT">To contact</option><option value="CONTACTED">Contacted</option><option value="RESOLVED">Resolved</option>
                  </select>
                </td>
                <td>{v.toChase.length > 0 && <button type="button" className="btn small secondary" onClick={() => setModal(v)}>Draft message</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {modal && <MessageModal runId={run.id} vendor={modal} onClose={() => setModal(null)} />}
    </div>
  );
}

export default function Run() {
  const { runId } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('docs');
  const [error, setError] = useState('');
  const exporter = useAction();
  const rerun = useAction();

  useEffect(() => { setData(null); api(`/runs/${runId}`).then(setData).catch((e) => setError(e.message)); }, [runId]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p role="status">Loading…</p>;
  const { run, client } = data;
  const s = run.summary;

  return (
    <div className="stack">
      <div className="row between wrap">
        <div>
          <Link to={`/clients/${client.id}`} className="muted small">← {client.name}</Link>
          <h1>GSTR-2B reconciliation · {monthLabel(run.period)}</h1>
          <p className="muted small">{client.gstin} · as of {run.asOf} · tolerance ₹{run.options.tolerance} · {s.totalBooksDocs} books docs vs {s.total2bDocs} in 2B</p>
        </div>
        <div className="row">
          <button type="button" className="btn secondary" disabled={rerun.busy}
            onClick={() => rerun.run(async () => nav(`/runs/${(await api(`/clients/${client.id}/periods/${run.period}/reconcile`, { method: 'POST' })).run.id}`))}>
            {rerun.busy ? 'Running…' : 'Re-run'}
          </button>
          <button type="button" className="btn" disabled={exporter.busy} onClick={() => exporter.run(() => downloadFile(`/runs/${run.id}/export`, 'reconciliation.xlsx'))}>
            {exporter.busy ? 'Preparing…' : 'Export to Excel'}
          </button>
        </div>
      </div>
      <Alert>{exporter.error || rerun.error}</Alert>
      <Tiles s={s} />
      {s.deadlineAlerts > 0 && (
        <div className="banner">⏰ {s.deadlineAlerts} document(s) have deadline alerts (Section 16(4) / 180-day payment rule). Use the alert filter to see them.</div>
      )}
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'docs'} className={tab === 'docs' ? 'active' : ''} onClick={() => setTab('docs')}>Documents</button>
        <button type="button" role="tab" aria-selected={tab === 'vendors'} className={tab === 'vendors' ? 'active' : ''} onClick={() => setTab('vendors')}>Suppliers ({run.vendors.length})</button>
      </div>
      {tab === 'docs' ? <Documents run={run} /> : (
        <Suppliers run={run} clientId={client.id}
          onFollowup={(gstin, f) => setData((d) => ({ ...d, run: { ...d.run, vendors: d.run.vendors.map((v) => (v.gstin === gstin ? { ...v, followup: f } : v)) } }))} />
      )}
    </div>
  );
}
