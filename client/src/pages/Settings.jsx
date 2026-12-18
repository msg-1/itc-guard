import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, setAccessToken } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Alert, Field, useAction, useForm } from '../ui.jsx';

function Profile() {
  const { user, setUser } = useAuth();
  const { field, values } = useForm({ name: user.name });
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); setSaved(false); run(async () => { setUser((await api('/auth/me', { method: 'PATCH', body: values })).user); setSaved(true); }); }}>
      <h2>Profile</h2>
      <Field label="Name" required maxLength={80} {...field('name')} />
      <p className="muted">Email: {user.email}</p>
      <Alert>{error}</Alert>
      {saved && <Alert kind="success">Saved.</Alert>}
      <button className="btn" disabled={busy}>Save</button>
    </form>
  );
}

function ChangePassword() {
  const { signIn } = useAuth();
  const { field, values, setValues } = useForm({ currentPassword: '', newPassword: '' });
  const { busy, error, run } = useAction();
  const [done, setDone] = useState(false);
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); setDone(false); run(async () => { signIn(await api('/auth/change-password', { method: 'POST', body: values })); setValues({ currentPassword: '', newPassword: '' }); setDone(true); }); }}>
      <h2>Change password</h2>
      <Field label="Current password" type="password" autoComplete="current-password" required {...field('currentPassword')} />
      <Field label="New password (10+ characters)" type="password" autoComplete="new-password" required minLength={10} maxLength={72} {...field('newPassword')} />
      <Alert>{error}</Alert>
      {done && <Alert kind="success">Password changed. Other devices were signed out.</Alert>}
      <button className="btn" disabled={busy}>Update password</button>
    </form>
  );
}

function Sessions() {
  const { signOut } = useAuth();
  const nav = useNavigate();
  return (
    <div className="card">
      <h2>Sessions</h2>
      <p>Lost a device? Sign out everywhere, including this browser.</p>
      <button type="button" className="btn secondary" onClick={async () => { await signOut(true); nav('/login'); }}>Sign out of all devices</button>
    </div>
  );
}

function DeleteAccount() {
  const { setUser } = useAuth();
  const nav = useNavigate();
  const { field, values } = useForm({ password: '' });
  const { busy, error, run } = useAction();
  return (
    <form className="card danger" onSubmit={(e) => {
      e.preventDefault();
      if (!window.confirm('Delete your account permanently? This cannot be undone.')) return;
      run(async () => { await api('/auth/me', { method: 'DELETE', body: values }); setAccessToken(null); setUser(null); nav('/'); });
    }}>
      <h2>Delete account</h2>
      <p>Your account and sessions are deleted permanently. Payment records are kept for accounting.</p>
      <Field label="Confirm with your password" type="password" autoComplete="current-password" required {...field('password')} />
      <Alert>{error}</Alert>
      <button className="btn danger" disabled={busy}>Delete my account</button>
    </form>
  );
}

export default function Settings() {
  return (
    <div className="stack">
      <h1>Settings</h1>
      <Profile />
      <ChangePassword />
      <Sessions />
      <DeleteAccount />
    </div>
  );
}
