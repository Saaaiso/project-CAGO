import { FormEvent, useState } from 'react';
import Icon from '../components/Icon';
import LangSwitch from '../components/LangSwitch';
import { t } from '../i18n';
import { useAuth } from '../state/AuthContext';

export default function Login() {
  const { login } = useAuth();
  const [l, setL] = useState('');
  const [p, setP] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showAccessInfo, setShowAccessInfo] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await login(l.trim(), p); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, background: 'var(--bg)' }}>
      <form className="card" onSubmit={submit} style={{ width: 'min(380px, 100%)', display: 'grid', gap: 14, padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="brand" style={{ color: 'var(--green-900)' }}>
            <div className="brand-logo"><Icon name="logo" size={16} /></div><span>CAGO</span>
          </div>
          <LangSwitch compact />
        </div>
        <div>
          <h2 style={{ margin: 0 }}>{t('Sign in')}</h2>
          <div className="card-sub">{t('For government employees. Accounts are issued by an administrator.')}</div>
        </div>
        {err && <div className="alert err" role="alert"><b>{t('Could not sign in')}</b>{err}</div>}
        <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>{t('Login or email')}
          <input className="field-input" value={l} onChange={e => setL(e.target.value)} autoComplete="username" required autoFocus />
        </label>
        <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>{t('Password')}
          <input className="field-input" type="password" value={p} onChange={e => setP(e.target.value)} autoComplete="current-password" required />
        </label>
        <button className="btn primary" disabled={busy || !l || !p}>{busy ? t('Signing in…') : t('Sign in')}</button>
        <button
          className="btn"
          type="button"
          aria-expanded={showAccessInfo}
          aria-controls="access-request-instructions"
          style={{ width: '100%', justifyContent: 'center' }}
          onClick={() => setShowAccessInfo(open => !open)}
        >
          {t('Request access')}
        </button>
        {showAccessInfo && (
          <div
            id="access-request-instructions"
            className="card-sub"
            role="status"
            style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 'var(--r-sm)', lineHeight: 1.5 }}
          >
            {t('Contact your organization’s CAGO administrator to receive an account. Include your full name, work email, and department in your request.')}
          </div>
        )}
      </form>
    </div>
  );
}
