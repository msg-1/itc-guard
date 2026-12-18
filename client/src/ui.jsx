import { useState } from 'react';

export const APP_NAME = import.meta.env.VITE_APP_NAME || 'ITC Guard';

export function Alert({ kind = 'error', children }) {
  if (!children) return null;
  return <p className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</p>;
}

export function Field({ label, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input {...props} />
    </label>
  );
}

/** Runs an async action with busy + error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(fn) {
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (err) {
      setError(err.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

/** Form state helper: field('email') returns value/onChange props. */
export function useForm(initial) {
  const [values, setValues] = useState(initial);
  const field = (name) => ({ name, value: values[name], onChange: (e) => setValues({ ...values, [name]: e.target.value }) });
  return { values, setValues, field };
}
