import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Alert, Field, useAction, useForm } from '../ui.jsx';

export function Login() {
  const { signIn } = useAuth();
  const nav = useNavigate();
  const location = useLocation();
  const { field, values } = useForm({ email: '', password: '' });
  const { busy, error, run } = useAction();

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      signIn(await api('/auth/login', { method: 'POST', body: values }));
      nav(location.state?.from || '/dashboard', { replace: true });
    });
  };

  return (
    <form className="card narrow" onSubmit={submit} noValidate>
      <h1>Welcome back</h1>
      <Field label="Email" type="email" autoComplete="email" required {...field('email')} />
      <Field label="Password" type="password" autoComplete="current-password" required {...field('password')} />
      <Alert>{error}</Alert>
      <button className="btn" disabled={busy}>{busy ? 'Signing in…' : 'Log in'}</button>
      <p className="muted"><Link to="/forgot-password">Forgot password?</Link> · <Link to="/signup">Create an account</Link></p>
    </form>
  );
}

export function Signup() {
  const { signIn } = useAuth();
  const nav = useNavigate();
  const { field, values } = useForm({ name: '', email: '', password: '' });
  const { busy, error, run } = useAction();

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      signIn(await api('/auth/signup', { method: 'POST', body: values }));
      nav('/dashboard', { replace: true });
    });
  };

  return (
    <form className="card narrow" onSubmit={submit}>
      <h1>Create your account</h1>
      <Field label="Name" autoComplete="name" required maxLength={80} {...field('name')} />
      <Field label="Email" type="email" autoComplete="email" required {...field('email')} />
      <Field label="Password (10+ characters)" type="password" autoComplete="new-password" required minLength={10} maxLength={72} {...field('password')} />
      <Alert>{error}</Alert>
      <button className="btn" disabled={busy}>{busy ? 'Creating account…' : 'Sign up'}</button>
      <p className="muted">Already have an account? <Link to="/login">Log in</Link></p>
    </form>
  );
}

export function ForgotPassword() {
  const { field, values } = useForm({ email: '' });
  const { busy, error, run } = useAction();
  const [sent, setSent] = useState(false);

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      await api('/auth/forgot-password', { method: 'POST', body: values });
      setSent(true);
    });
  };

  return (
    <form className="card narrow" onSubmit={submit}>
      <h1>Reset your password</h1>
      {sent ? (
        <Alert kind="success">If an account exists for {values.email}, a reset link is on its way. It expires in 1 hour.</Alert>
      ) : (
        <>
          <Field label="Email" type="email" autoComplete="email" required {...field('email')} />
          <Alert>{error}</Alert>
          <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
        </>
      )}
      <p className="muted"><Link to="/login">Back to log in</Link></p>
    </form>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { field, values } = useForm({ password: '', confirm: '' });
  const { busy, error, setError, run } = useAction();

  const submit = (e) => {
    e.preventDefault();
    if (values.password !== values.confirm) return setError('Passwords do not match');
    run(async () => {
      await api('/auth/reset-password', { method: 'POST', body: { token: params.get('token') || '', password: values.password } });
      nav('/login', { replace: true, state: { from: '/dashboard' } });
    });
  };

  return (
    <form className="card narrow" onSubmit={submit}>
      <h1>Choose a new password</h1>
      <Field label="New password (10+ characters)" type="password" autoComplete="new-password" required minLength={10} maxLength={72} {...field('password')} />
      <Field label="Confirm password" type="password" autoComplete="new-password" required {...field('confirm')} />
      <Alert>{error}</Alert>
      <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Set password'}</button>
      <p className="muted">You will be signed out of every device.</p>
    </form>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const { user, setUser } = useAuth();
  const [state, setState] = useState({ status: 'working', message: '' });
  const started = useRef(false); // tokens are single-use; StrictMode would otherwise submit twice

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api('/auth/verify-email', { method: 'POST', body: { token: params.get('token') || '' } })
      .then((d) => {
        if (user) setUser(d.user);
        setState({ status: 'done', message: 'Your email is verified.' });
      })
      .catch((err) => setState({ status: 'error', message: err.message }));
  }, [params, user, setUser]);

  return (
    <div className="card narrow">
      <h1>Email verification</h1>
      {state.status === 'working' && <p role="status">Verifying…</p>}
      {state.status === 'done' && <Alert kind="success">{state.message}</Alert>}
      {state.status === 'error' && <Alert>{state.message}</Alert>}
      <Link className="btn" to={user ? '/dashboard' : '/login'}>Continue</Link>
    </div>
  );
}
