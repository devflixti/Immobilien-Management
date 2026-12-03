import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ErrorBox, Field } from '../../ui';
import { AuthLayout } from './Login';

export function SetupPage() {
  const { refresh } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ organizationName: '', name: '', email: '', password: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errs = fieldErrors(error);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/setup', f);
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      <form className="stack" style={{ ['--gap' as string]: '16px' }} onSubmit={submit}>
        <div>
          <h1>Verwaltung einrichten</h1>
          <p className="muted" style={{ marginTop: 6 }}>Einmalig: Ihre Firma und Ihr Administrator-Zugang.</p>
        </div>
        {!!error && !Object.keys(errs).length && <ErrorBox error={error} />}
        <Field label="Name der Hausverwaltung" error={errs.organizationName}>{(id) => <input id={id} className="input" required value={f.organizationName} onChange={set('organizationName')} placeholder="z. B. Musterverwaltung GmbH" />}</Field>
        <Field label="Ihr Name" error={errs.name}>{(id) => <input id={id} className="input" required autoComplete="name" value={f.name} onChange={set('name')} />}</Field>
        <Field label="E-Mail" error={errs.email}>{(id) => <input id={id} className="input" type="email" required autoComplete="email" value={f.email} onChange={set('email')} />}</Field>
        <Field label="Passwort" error={errs.password} hint="Mind. 10 Zeichen, Buchstaben und Zahl/Sonderzeichen">{(id) => <input id={id} className="input" type="password" required autoComplete="new-password" value={f.password} onChange={set('password')} />}</Field>
        <button className="btn btn--primary btn--lg btn--block" disabled={busy}>{busy ? 'Wird eingerichtet …' : 'Einrichten & loslegen'}</button>
      </form>
    </AuthLayout>
  );
}
