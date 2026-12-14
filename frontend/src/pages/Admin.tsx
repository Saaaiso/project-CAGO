import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AdminUnit, createStaffAccount, fetchAdminUnits, fetchManagedAccounts, ManagedAccount } from '../api/admin';
import { DEMO_ADMIN } from '../api/client';
import { useAuth } from '../state/AuthContext';
import { Badge, Card, ErrorBox, Loading, PageHead } from '../components/Ui';
import { useToast } from '../components/Toast';
import { t, td } from '../i18n';

interface StaffForm {
  fullName: string;
  login: string;
  email: string;
  password: string;
  adminUnitId: string;
}

const EMPTY_FORM: StaffForm = { fullName: '', login: '', email: '', password: '', adminUnitId: '' };

function accessLabel(account: ManagedAccount): string {
  if (account.hasFullCountryAccess || account.roles.includes('system_admin')) return t('Full access · Kyrgyzstan');
  return account.scopes.map(scope => `${t(`Scope level ${scope.level}`)} · ${td(scope.name)}`).join(', ') || t('No territory assigned');
}

export default function Admin() {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = user?.roles.includes('system_admin') ?? false;
  const [accounts, setAccounts] = useState<ManagedAccount[]>([]);
  const [units, setUnits] = useState<AdminUnit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState<StaffForm>(EMPTY_FORM);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const [nextAccounts, nextUnits] = await Promise.all([fetchManagedAccounts(), fetchAdminUnits()]);
      setAccounts(nextAccounts);
      setUnits(nextUnits);
      setForm(current => ({
        ...current,
        adminUnitId: current.adminUnitId || nextUnits.find(unit => unit.level === 0)?.id || '',
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { void load(); }, [load]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setFormError('');
    try {
      await createStaffAccount({
        ...form,
        fullName: form.fullName.trim(),
        login: form.login.trim(),
        email: form.email.trim(),
        roleCode: 'aiyl_specialist',
      });
      setForm(EMPTY_FORM);
      toast(t('Staff account created'));
      await load();
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSubmitting(false);
    }
  }

  if (!isAdmin) {
    return <ErrorBox message={t('Only system administrators can manage staff accounts.')} />;
  }

  return (
    <>
      <PageHead title={t('Staff access')} sub={t('Administrators have full access to Kyrgyzstan. Assign each staff account a territory.')} />
      {DEMO_ADMIN && (
        <div className="alert" role="status" style={{ marginBottom: 16 }}>
          <b>{t('Demo admin mode')}</b>{t('Changes here use sample data only and are not sent to the backend.')}
        </div>
      )}

      <Card title={t('Create staff account')} sub={t('Accounts can only be created by a system administrator.')}>
        <form className="form-grid" onSubmit={submit}>
          <div className="form-row">
            <label>{t('Full name')}
              <input className="field-input" autoComplete="name" required maxLength={200} value={form.fullName}
                onChange={event => setForm(current => ({ ...current, fullName: event.target.value }))} />
            </label>
            <label>{t('Login')}
              <input className="field-input" autoComplete="username" required minLength={3} maxLength={100} value={form.login}
                onChange={event => setForm(current => ({ ...current, login: event.target.value }))} />
            </label>
          </div>
          <div className="form-row">
            <label>{t('Work email')}
              <input className="field-input" type="email" autoComplete="email" maxLength={320} value={form.email}
                onChange={event => setForm(current => ({ ...current, email: event.target.value }))} />
            </label>
            <label>{t('Initial password')}
              <input className="field-input" type="password" autoComplete="new-password" required minLength={12} maxLength={128}
                value={form.password} onChange={event => setForm(current => ({ ...current, password: event.target.value }))} />
            </label>
          </div>
          <label>{t('Territory access')}
            <select className="field-input" required value={form.adminUnitId}
              onChange={event => setForm(current => ({ ...current, adminUnitId: event.target.value }))}>
              <option value="" disabled>{t('Choose a territory')}</option>
              {units.map(unit => (
                <option key={unit.id} value={unit.id}>
                  {unit.level === 0 ? `${t('Entire Kyrgyzstan')} · ${td(unit.name)}` : `${t(`Scope level ${unit.level}`)} · ${td(unit.name)}`}
                </option>
              ))}
            </select>
          </label>
          {formError && <div className="alert err" role="alert"><b>{t('Could not create account')}</b>{formError}</div>}
          <div><button className="btn primary" type="submit" disabled={submitting || !form.adminUnitId}>
            {submitting ? t('Creating…') : t('Create staff account')}
          </button></div>
        </form>
      </Card>

      <Card title={t('Staff accounts')} sub={t('Current accounts and their access levels')} style={{ marginTop: 16 }}>
        {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={() => void load()} /> : accounts.length === 0
          ? <div className="empty">{t('No staff accounts yet.')}</div>
          : <div className="table-wrap">
            <table className="t">
              <thead><tr><th>{t('Name')}</th><th>{t('Login')}</th><th>{t('Work email')}</th><th>{t('Territory access')}</th><th>{t('Status')}</th></tr></thead>
              <tbody>{accounts.map(account => (
                <tr key={account.id}>
                  <td>{td(account.fullName)}</td>
                  <td>{account.login}</td>
                  <td>{account.email || '—'}</td>
                  <td>{accessLabel(account)}</td>
                  <td><Badge kind={account.isActive ? 'info' : 'bad'}>{t(account.isActive ? 'Active' : 'Disabled')}</Badge></td>
                </tr>
              ))}</tbody>
            </table>
          </div>}
      </Card>
    </>
  );
}
