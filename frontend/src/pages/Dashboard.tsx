import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ANOMALIES_ENABLED } from '../api/client';
import { getObservations } from '../api/services';
import FieldMap, { MapLegend } from '../components/FieldMap';
import Icon from '../components/Icon';
import { Badge, Card, Empty, LineChart, Loading, PageHead, Segmented, StatCard } from '../components/Ui';
import { useAsync } from '../hooks/useAsync';
import { useNdviPreviews } from '../hooks/useNdviPreviews';
import { fmtDay, t, td } from '../i18n';
import { useFarm } from '../state/FarmContext';
import type { Field, Layer } from '../types';
import { fmtNdvi, layerColor } from '../utils';

type MapLayer = Extract<Layer, 'ndvi' | 'anomaly'>;

const fmtDate = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && Number.isFinite(d.getTime()) ? fmtDay(d, { year: true }) : '—';
};

// Экран после входа: все участки доступной территории на карте, слой NDVI (и аномалий, если правило согласовано),
// клик по участку открывает подробности и историю наблюдений. Всё — чтение; расчёты по клику не запускаются.
export default function Dashboard() {
  const { farm, fields, selected, select, parcelsStatus, parcelsError, pagesLoaded, parcelsTotal, reload } = useFarm();
  const [layer, setLayer] = useState<MapLayer>('ndvi');
  const [sat, setSat] = useState(false);
  const activeLayer: MapLayer = ANOMALIES_ENABLED ? layer : 'ndvi';
  const previews = useNdviPreviews(fields);

  const stats = useMemo(() => {
    const withNdvi = fields.filter((f): f is Field & { ndvi: number } => f.ndvi !== null);
    const area = fields.reduce((s, f) => s + f.areaHa, 0);
    const ndviArea = withNdvi.reduce((s, f) => s + f.areaHa, 0);
    const mean = ndviArea > 0 ? withNdvi.reduce((s, f) => s + f.ndvi * f.areaHa, 0) / ndviArea : null;
    const dates = fields.map(f => Date.parse(f.latest?.date ?? '')).filter(Number.isFinite);
    return { area: Math.round(area), withNdvi: withNdvi.length, mean, lastDate: dates.length ? new Date(Math.max(...dates)).toISOString() : null };
  }, [fields]);

  // «Нет данных»: загрузка завершилась без ошибок, а участков нет
  if (parcelsStatus === 'loading' && fields.length === 0) {
    return (
      <>
        <PageHead title={t('Overview')} sub={t('All parcels of your territory')} />
        <Card><Loading label={t('Loading parcels…')} /></Card>
      </>
    );
  }
  if (parcelsStatus === 'error' && fields.length === 0) {
    return (
      <>
        <PageHead title={t('Overview')} sub={t('All parcels of your territory')} />
        <div className="alert err" role="alert">
          <b>{t('Could not load parcels')}</b>{parcelsError}
          <div style={{ marginTop: 8 }}><button className="btn" onClick={reload}>{t('Retry')}</button></div>
        </div>
      </>
    );
  }
  if (parcelsStatus === 'ready' && fields.length === 0) {
    return (
      <>
        <PageHead title={t('Overview')} sub={t('All parcels of your territory')} />
        <Card><Empty>{t('No parcels in your territory yet.')}</Empty></Card>
      </>
    );
  }

  const loadingMore = parcelsStatus === 'loading';
  const countLabel = parcelsTotal ? `${fields.length} / ${parcelsTotal}` : String(fields.length);

  return (
    <>
      <PageHead title={t('Overview')} sub={farm?.name ? `${td(farm.name)} · ${t('all parcels of your territory')}` : t('All parcels of your territory')} />

      {parcelsStatus === 'error' && (
        <div className="alert err" role="alert" style={{ marginBottom: 12 }}>
          <b>{t('Not all parcels were loaded')}</b>
          {t('Showing {n} parcels. Error: {msg}', { n: fields.length, msg: parcelsError ?? '' })}
          <div style={{ marginTop: 8 }}><button className="btn" onClick={reload}>{t('Retry')}</button></div>
        </div>
      )}
      {stats.withNdvi === 0 && parcelsStatus !== 'loading' && (
        <div className="alert" style={{ marginBottom: 12 }}><b>{t('No NDVI data yet')}</b>{t('Parcels have no satellite observations so far.')}</div>
      )}
      {previews.error && (
        <div className="alert err" role="alert" style={{ marginBottom: 12 }}>
          <b>{t('Could not load NDVI pixel layer')}</b>{previews.error}
        </div>
      )}

      <div className="grid stats">
        <StatCard label={t('Parcels')} value={countLabel} note={loadingMore ? t('Loading… page {n}', { n: pagesLoaded }) : undefined} />
        <StatCard label={t('Total area')} value={stats.area.toLocaleString()} unit={t('ha')} />
        <StatCard label={t('With NDVI data')} value={stats.withNdvi} unit={`/ ${fields.length}`} />
        <StatCard label={t('Mean NDVI')} value={fmtNdvi(stats.mean)} note={t('Area-weighted, latest observation')} />
        <StatCard label={t('Latest observation')} value={<span style={{ fontSize: 18 }}>{fmtDate(stats.lastDate)}</span>} />
      </div>

      <div className="grid cols-2-1">
        <Card title={t('Parcel map')}
          sub={loadingMore ? t('Loading parcels… {n} loaded', { n: fields.length }) : t('Click a parcel for details and history')}
          action={loadingMore ? <span className="spinner" role="status" aria-label={t('Loading…')} /> : undefined}>
          <div className="toolbar">
            {ANOMALIES_ENABLED
              ? <Segmented<MapLayer> value={layer} onChange={setLayer} options={[{ value: 'ndvi', label: 'NDVI' }, { value: 'anomaly', label: t('Anomalies') }]} />
              : <Badge kind="info">NDVI</Badge>}
            <button className={`btn ${sat ? 'on' : ''}`} style={{ padding: '4px 10px' }} onClick={() => setSat(s => !s)}>
              <Icon name="satellite" size={14} />{t('Satellite')}
            </button>
          </div>
          <FieldMap fields={fields} selectedId={selected?.id} onSelect={select} center={farm?.center} layer={activeLayer} satellite={sat}
            rasterOverlays={previews.overlays} zoomToSelected fitSignal={parcelsStatus === 'ready' ? pagesLoaded : 0}
            height={460} showDistrictButton />
          <MapLegend layer={activeLayer} />
        </Card>

        {selected
          ? <ParcelDetails f={selected} layer={activeLayer} onClose={() => select('')} />
          : <Card title={t('Parcel details')}><Empty>{t('Select a parcel on the map to see its details and NDVI history.')}</Empty></Card>}
      </div>
    </>
  );
}

function ParcelDetails({ f, layer, onClose }: { f: Field; layer: MapLayer; onClose: () => void }) {
  // История — чтение GET /parcels/{id}/observations при выборе участка; отдельный расчёт не запускается
  const hist = useAsync(() => getObservations(f), [f.id]);
  const obs = hist.data ?? [];
  const series = useMemo(() => obs.filter(o => o.ndvi !== null).map(o => ({ label: fmtDay(new Date(o.date!)), value: +(o.ndvi as number).toFixed(2) })), [obs]);
  const color = layerColor(f, layer);
  const last = f.latest;

  return (
    <Card title={td(f.name)} sub={[f.code, td(f.crop), f.district && td(f.district)].filter(Boolean).join(' · ')}
      action={<button className="icon-btn" onClick={onClose} aria-label={t('Close')}>✕</button>}>
      <div className="kv">
        <div><div className="k">{t('Area')}</div><div className="v">{f.areaHa} <small>{t('ha')}</small></div></div>
        <div>
          <div className="k">{t('Latest NDVI')}</div>
          <div className="v" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <i style={{ width: 10, height: 10, borderRadius: '50%', background: color, display: 'inline-block' }} />{fmtNdvi(f.ndvi)}
          </div>
          <div className="k">{f.ndvi === null ? t('No NDVI data') : fmtDate(last?.date)}</div>
        </div>
        {ANOMALIES_ENABLED && (
          <div>
            <div className="k">{t('Anomaly')}</div>
            <div className="v" style={{ fontSize: 15 }}>{last?.anomaly == null ? t('No data') : last.anomaly ? t('Detected') : t('Not detected')}</div>
          </div>
        )}
      </div>

      <h4 style={{ margin: '16px 0 6px', fontSize: 13 }}>{t('NDVI history')}</h4>
      {hist.loading && <Loading />}
      {hist.error && (
        <div className="alert err" role="alert"><b>{t('Could not load history')}</b>{hist.error}
          <div style={{ marginTop: 8 }}><button className="btn" onClick={hist.reload}>{t('Retry')}</button></div></div>
      )}
      {!hist.loading && !hist.error && obs.length === 0 && <Empty>{t('No observations for this parcel yet.')}</Empty>}
      {!hist.loading && !hist.error && obs.length > 0 && (
        <>
          <LineChart data={series} height={150} decimals={2} />
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="t">
              <thead><tr><th>{t('Date')}</th><th>NDVI</th>{ANOMALIES_ENABLED && <th>{t('Anomaly')}</th>}</tr></thead>
              <tbody>
                {[...obs].reverse().slice(0, 8).map(o => (
                  <tr key={o.date}>
                    <td>{fmtDate(o.date)}</td><td>{fmtNdvi(o.ndvi)}</td>
                    {ANOMALIES_ENABLED && <td>{o.anomaly == null ? '—' : o.anomaly ? t('Yes') : t('No')}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="page-actions" style={{ marginTop: 14 }}>
        <Link to="/crops" className="btn">{t('Crop monitoring')}</Link>
      </div>
    </Card>
  );
}
