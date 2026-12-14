import { useMemo } from 'react';
import { getWeather } from '../api/services';
import Icon from '../components/Icon';
import { BarChart, Card, ErrorBox, Loading, PageHead, StatCard } from '../components/Ui';
import { useAsync } from '../hooks/useAsync';
import { fmtDay, t, td } from '../i18n';
import { useFarm } from '../state/FarmContext';
import type { Field, LatLng } from '../types';

const DEFAULT_CENTER: LatLng = [42.87, 74.59];

function territoryCenter(fields: Field[], fallback: LatLng): LatLng {
  const points = fields.flatMap(field => field.polygon);
  const roundToTerritoryGrid = (coordinate: number) => Math.round(coordinate * 10) / 10;
  if (!points.length) return [roundToTerritoryGrid(fallback[0]), roundToTerritoryGrid(fallback[1])];
  const bounds = points.reduce(
    (current, point) => ({
      minLat: Math.min(current.minLat, point[0]),
      maxLat: Math.max(current.maxLat, point[0]),
      minLng: Math.min(current.minLng, point[1]),
      maxLng: Math.max(current.maxLng, point[1]),
    }),
    { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity },
  );
  return [
    roundToTerritoryGrid((bounds.minLat + bounds.maxLat) / 2),
    roundToTerritoryGrid((bounds.minLng + bounds.maxLng) / 2),
  ];
}

function weatherIcon(code: number): 'sun' | 'cloud' | 'rain' {
  if (code === 0 || code === 1) return 'sun';
  if (code >= 51 && code <= 67 || code >= 80 && code <= 82 || code >= 95) return 'rain';
  return 'cloud';
}

function weatherDescription(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 55) return 'Drizzle';
  if (code === 56 || code === 57) return 'Freezing drizzle';
  if (code >= 61 && code <= 65 || code >= 80 && code <= 82) return 'Rain';
  if (code === 66 || code === 67) return 'Freezing rain';
  if (code >= 71 && code <= 77 || code === 85 || code === 86) return 'Snow';
  if (code >= 95) return 'Thunderstorm';
  return 'Unknown weather condition';
}

function forecastDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export default function Weather() {
  const { farm, fields, parcelsStatus, loading, error, reload } = useFarm();
  const center = useMemo(() => territoryCenter(fields, farm?.center ?? DEFAULT_CENTER), [fields, farm?.center]);
  const w = useAsync(
    () => parcelsStatus === 'loading' ? Promise.resolve(null) : getWeather(center[0], center[1]),
    [center[0], center[1], parcelsStatus],
  );

  if (loading || parcelsStatus === 'loading' || w.loading) return <Loading />;
  if (w.error || !w.data) {
    return <ErrorBox
      message={w.error ?? error ?? t('No data')}
      onRetry={() => {
        w.reload();
        if (error || parcelsStatus === 'error') reload();
      }}
    />;
  }
  const d = w.data;
  const total = d.days.reduce((sum, day) => sum + day.precipitation, 0);
  const kmh = t('km/h');
  const mm = t('mm');
  const rainChart = d.days.map(day => ({
    label: fmtDay(forecastDate(day.date)),
    value: +day.precipitation.toFixed(1),
  }));

  return (
    <>
      <PageHead title={t('Weather')} sub={t('Forecast for {location}', { location: td(farm?.location ?? farm?.name ?? t('your territory')) })} />

      <div className="grid cols-2-1" style={{ marginBottom: 'var(--gap)' }}>
        <div className="card hero">
          <div className="card-sub" style={{ color: '#c9e0cf' }}>{t('Current conditions')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Icon name={weatherIcon(d.current.weatherCode)} size={30} />
            <div style={{ fontSize: 44, fontWeight: 600, letterSpacing: '-.02em' }}>{Math.round(d.current.temperature)}°C</div>
          </div>
          <div>{t(weatherDescription(d.current.weatherCode))} · {t('wind {n} km/h', { n: Math.round(d.current.windSpeed) })}</div>
          <div style={{ marginTop: 10, fontSize: 12.5, opacity: .85 }}>{t('Feels like {n}°C', { n: Math.round(d.current.feelsLike) })}</div>
        </div>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <StatCard label={t('Humidity')} value={Math.round(d.current.humidity)} unit="%" note={t('Relative')} />
          <StatCard label={t('Wind')} value={Math.round(d.current.windSpeed)} unit={kmh} note={t('Current')} />
          <StatCard label={t('Rain now')} value={d.current.precipitation.toFixed(1)} unit={mm} note={t('Current conditions')} />
          <StatCard label={t('Evapotranspiration')} value={d.days[0].evapotranspiration.toFixed(1)} unit={t('mm/d')} note={t('Estimated for today')} />
        </div>
      </div>

      <Card title={t('7-day forecast')} sub={t('Expected rainfall: {n} mm', { n: total })}>
        <div className="wx">
          {d.days.map((day, i) => (
            <div key={day.date} className={i === 0 ? 'today' : ''}>
              <small>{fmtDay(forecastDate(day.date), { weekday: true })}</small>
              <Icon name={weatherIcon(day.weatherCode)} size={20} />
              <b style={{ display: 'block' }}>{Math.round(day.tempMax)}°</b>
              <small>{Math.round(day.tempMin)}°</small>
              <small>{day.precipitation.toFixed(1)} {mm}</small>
            </div>
          ))}
        </div>
      </Card>

      <Card title={t('Rainfall outlook')} sub={t('Expected precipitation, mm/day')} className="mt">
        <BarChart data={rainChart} height={170} />
        <div className="card-sub" style={{ marginTop: 10 }}>
          {t('Regional forecast estimate, not an on-site weather-station measurement.')}
          {' · '}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>
        </div>
      </Card>
    </>
  );
}
