import { Link } from 'react-router-dom';
import Icon from '../components/Icon';
import { PageHead } from '../components/Ui';
import { t } from '../i18n';
import { NAV } from '../layout/nav';
import { useAuth } from '../state/AuthContext';

// Мобильный экран «More»: все разделы, которых нет в нижней навигации
export default function More() {
  const { user } = useAuth();
  const isAdmin = user?.roles.includes('system_admin') ?? false;
  return (
    <>
      <PageHead title={t('More')} sub={t('All sections of the officer workspace.')} />
      <div className="list">
        {NAV.filter(n => !n.mobile && (!n.adminOnly || isAdmin)).map(n => (
          <Link key={n.path} to={n.path} className="list-item row-between">
            <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Icon name={n.icon} /><b style={{ display: 'inline' }}>{t(n.label)}</b></span>
            <span>›</span>
          </Link>
        ))}
      </div>
    </>
  );
}
