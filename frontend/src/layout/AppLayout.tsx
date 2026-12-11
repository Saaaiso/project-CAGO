import { NavLink, Outlet, useLocation } from 'react-router-dom';
import Icon from '../components/Icon';
import LangSwitch from '../components/LangSwitch';
import { USE_MOCK } from '../api/client';
import { t, td } from '../i18n';
import { useAuth } from '../state/AuthContext';
import { useFarm } from '../state/FarmContext';
import { fmtDate } from '../utils';
import { NAV } from './nav';

export default function AppLayout() {
  const { pathname } = useLocation();
  const { farm, alerts } = useFarm();
  const today = fmtDate();
  const { user, logout } = useAuth();
  const isAdmin = user?.roles.includes('system_admin') ?? false;
  const visibleNav = NAV.filter(item => !item.adminOnly || isAdmin);
  const current = visibleNav.find(n => (n.path === '/' ? pathname === '/' : pathname.startsWith(n.path)));
  const roleLabel = user?.roles.includes('system_admin') ? t('System administrator')
    : user?.roles.includes('aiyl_specialist') ? t('Aiyl okmotu specialist') : t('Agriculture ministry specialist');
  const userName = user?.name || td('Aigerim S.');
  const initials = userName.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="shell">
      {/* Desktop sidebar / tablet icon rail */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo"><Icon name="logo" size={16} /></div>
          <span>CAGO</span>
        </div>
        <div className="farm-switch">
          <b>{farm ? td(farm.name) : '—'}</b>
          <span>{farm ? (farm.areaHa > 0 ? `${td(farm.type)} · ${farm.areaHa} ${t('ha')}` : td(farm.type)) : ''}</span>
        </div>
        <nav className="nav">
          {visibleNav.map(n => (
            <NavLink key={n.path} to={n.path} end={n.path === '/'} title={t(n.label)}>
              <Icon name={n.icon} />
              <span>{t(n.label)}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="avatar">{initials}</div>
          <span><b>{userName}</b><br />{roleLabel}{!USE_MOCK && <><br /><a href="#" onClick={e => { e.preventDefault(); logout(); }} style={{ color: 'inherit', opacity: .8, fontSize: 11 }}>{t('Sign out')}</a></>}</span>
        </div>
      </aside>

      <div className="main">
        {/* Mobile header */}
        <div className="mobile-top">
          <span className="mobile-farm">{farm ? td(farm.name) : 'CAGO'}</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <LangSwitch compact />
            <span style={{ position: 'relative', display: 'inline-flex' }}><Icon name="bell" />{alerts.length > 0 && <i className="bell-dot" />}</span>
          </span>
        </div>

        {/* Tablet / desktop header */}
        <header className="topbar">
          <div className="crumbs">{t('Workspace')} / <b>{current ? t(current.label) : ''}</b></div>
          <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
            <LangSwitch />
            <span>{today}</span>
            <span style={{ position: 'relative', display: 'inline-flex' }}><Icon name="bell" size={16} />{alerts.length > 0 && <i className="bell-dot" />}</span>
          </div>
        </header>

        <div className="banner">{USE_MOCK ? t('Sample data workspace · Illustrative regions, readings and directives · Weather forecast from Open-Meteo') : t('Live data: parcels, alerts, NDVI · Weather forecast from Open-Meteo · Soil and directives are sample data')}</div>

        <main className="content">
          <Outlet />
        </main>
      </div>

      {/* Mobile bottom navigation */}
      <nav className="bottom-nav">
        {visibleNav.filter(n => n.mobile).map(n => (
          <NavLink key={n.path} to={n.path} end={n.path === '/'}>
            <Icon name={n.icon} />
            {t(n.short ?? n.label)}
          </NavLink>
        ))}
        <NavLink to="/more">
          <Icon name="more" />
          {t('More')}
        </NavLink>
      </nav>
    </div>
  );
}
