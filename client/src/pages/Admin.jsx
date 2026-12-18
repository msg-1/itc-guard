import { useCallback, useEffect, useState } from 'react';
import { api, formatMoney } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Alert } from '../ui.jsx';

export default function Admin() {
  const { user: me } = useAuth();
  const [stats, setStats] = useState(null);
  const [list, setList] = useState({ users: [], page: 1, pages: 1, total: 0 });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), search });
    Promise.all([api('/admin/stats'), api(`/admin/users?${qs}`)])
      .then(([s, l]) => { setStats(s); setList(l); })
      .catch((e) => setError(e.message));
  }, [page, search]);

  useEffect(() => {
    const t = setTimeout(load, 250); // debounce search typing
    return () => clearTimeout(t);
  }, [load]);

  async function update(id, change) {
    setError('');
    try {
      const { user } = await api(`/admin/users/${id}`, { method: 'PATCH', body: change });
      setList((l) => ({ ...l, users: l.users.map((u) => (u.id === id ? user : u)) }));
    } catch (e) { setError(e.message); }
  }

  return (
    <div className="stack">
      <h1>Admin</h1>
      {stats && (
        <div className="stats">
          <div className="card"><span className="muted">Users</span><strong>{stats.users}</strong></div>
          <div className="card"><span className="muted">Pro customers</span><strong>{stats.pro}</strong></div>
          <div className="card"><span className="muted">Revenue</span>
            <strong>{stats.revenue.length ? stats.revenue.map((r) => formatMoney(r.total, r.currency)).join(' + ') : formatMoney(0)}</strong>
          </div>
        </div>
      )}
      <div className="card">
        <label className="field"><span>Search users</span>
          <input type="search" value={search} placeholder="Name or email" onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </label>
        <Alert>{error}</Alert>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Email</th><th>Plan</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {list.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}{!u.emailVerified && <span className="muted"> (unverified)</span>}</td>
                  <td><span className={`badge ${u.plan}`}>{u.plan}</span></td>
                  <td>{u.role}</td>
                  <td>{u.disabled ? 'Disabled' : 'Active'}</td>
                  <td>
                    {u.id === me.id ? <span className="muted">You</span> : (
                      <div className="row">
                        <button type="button" className="btn small secondary" onClick={() => update(u.id, { disabled: !u.disabled })}>{u.disabled ? 'Enable' : 'Disable'}</button>
                        <button type="button" className="btn small secondary" onClick={() => update(u.id, { plan: u.plan === 'pro' ? 'free' : 'pro' })}>{u.plan === 'pro' ? 'Set Free' : 'Grant Pro'}</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row pager">
          <button type="button" className="btn small secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {list.page} of {list.pages} · {list.total} users</span>
          <button type="button" className="btn small secondary" disabled={page >= list.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}
