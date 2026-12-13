// Адаптер реального C#-бэкенда (/api/v1). В README бэкенда указаны только эндпоинты, но не схемы ответов,
// поэтому поля читаются «с запасом» по нескольким вероятным именам. Реальные JSON смотрите на /dev/api —
// если что-то не подтянулось, правится только этот файл.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { fmtDay } from '../i18n';
import type { Alert, Farm, Field, LatLng, SeriesPoint } from '../types';
import { pointInPolygon, polygonAreaHa } from '../utils';
import { fetchMe } from './auth';
import { http } from './client';

export const V1 = {
  health: '/api/v1/health',
  me: '/api/v1/auth/me',
  summary: '/api/v1/dashboard/summary',
  adminUnits: '/api/v1/admin-units',
  parcels: '/api/v1/parcels',
  parcel: (id: string) => `/api/v1/parcels/${encodeURIComponent(id)}`,
  observations: (id: string) => `/api/v1/parcels/${encodeURIComponent(id)}/observations`,
  alerts: '/api/v1/alerts',
  alertStatus: (id: string) => `/api/v1/alerts/${encodeURIComponent(id)}/status`,
  scenes: '/api/v1/satellite-scenes',
  pastures: '/api/v1/pastures',
  declarations: '/api/v1/crop-declarations',
};

const rows = (r: any): any[] => (Array.isArray(r) ? r : r?.items ?? r?.data ?? r?.results ?? r?.value ?? []);
const num = (...v: any[]): number | undefined => {
  for (const x of v) { const n = typeof x === 'string' ? parseFloat(x) : x; if (typeof n === 'number' && Number.isFinite(n)) return n; }
  return undefined;
};
const str = (...v: any[]): string | undefined => {
  for (const x of v) { if (typeof x === 'string' && x) return x; if (typeof x === 'number') return String(x); }
  return undefined;
};

// GeoJSON ([lng, lat]) → внешнее кольцо Leaflet ([lat, lng])
function ring(raw: any): LatLng[] {
  let g = raw;
  if (typeof g === 'string') { try { g = JSON.parse(g); } catch { return []; } }
  if (g?.type === 'Feature') g = g.geometry;
  let c = g?.coordinates;
  if (g?.type === 'MultiPolygon') c = c?.[0];
  const r = c?.[0];
  if (!Array.isArray(r)) return [];
  const pts: LatLng[] = r.filter((p: any) => Array.isArray(p) && p.length >= 2).map((p: any) => [p[1], p[0]] as LatLng);
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  return pts;
}

// Нейтральные значения для показателей, которых нет в ответе /parcels (почвенные датчики в списке эндпоинтов не заявлены)
const NEUTRAL = { moisture: 30, ph: 6.5, ndvi: 0.7, soilTemp: 15, ec: 0.4, organicMatter: 3, nitrogen: 80, phosphorus: 30, potassium: 190 };

function mapParcel(p: any, i: number): Field | null {
  const polygon = ring(p?.geometry ?? p?.geom ?? p?.boundary ?? p?.geojson ?? p?.geoJson ?? p?.shape);
  if (polygon.length < 3) { console.warn('[parcels] участок без геометрии пропущен', p?.id); return null; }
  const o = p?.latestObservation ?? p?.lastObservation ?? p?.observation ?? {};
  const id = str(p?.id, p?.parcelId, p?.uuid) ?? String(i);
  const code = str(p?.code, p?.cadastralNumber, p?.cadastral_number, p?.number) ?? id;
  const ndvi = num(p?.ndvi, p?.latestNdvi, o?.ndvi, o?.ndviMean);
  return {
    id, code,
    name: str(p?.name, p?.title) ?? code,
    crop: str(p?.crop, p?.cropName, p?.crop_name, p?.cropType, p?.currentCrop) ?? '—',
    stage: str(p?.stage, p?.growthStage) ?? '—',
    areaHa: +(num(p?.areaHa, p?.area_ha, p?.area, p?.areaHectares) ?? polygonAreaHa(polygon)).toFixed(1),
    polygon,
    moisture: num(p?.moisture, p?.soilMoisture, o?.soilMoisture, o?.moisture) ?? NEUTRAL.moisture,
    ph: num(p?.ph, o?.ph) ?? NEUTRAL.ph,
    ndvi: ndvi ?? NEUTRAL.ndvi,
    soilTemp: NEUTRAL.soilTemp, ec: NEUTRAL.ec, organicMatter: NEUTRAL.organicMatter,
    nitrogen: NEUTRAL.nitrogen, phosphorus: NEUTRAL.phosphorus, potassium: NEUTRAL.potassium,
    note: str(p?.district, p?.adminUnitName, p?.unitName, p?.adminUnit?.name) ?? '',
    sensorId: '—',
  };
}

// Список участков грузится только при первом клике по карте и на экране не рисуется — он нужен лишь,
// чтобы определить, в какой участок попал клик (отдельного эндпоинта «участок по точке» в README нет).
let listCache: { at: number; p: Promise<any[]> } | null = null;
function parcelList(): Promise<any[]> {
  if (listCache && Date.now() - listCache.at < 60_000) return listCache.p;
  const p = http<any>('GET', V1.parcels).then(rows);
  p.catch(() => { listCache = null; });
  listCache = { at: Date.now(), p };
  return p;
}

const geomOf = (p: any) => p?.geometry ?? p?.geom ?? p?.boundary ?? p?.geojson ?? p?.geoJson ?? p?.shape;

// Клик по карте → участок под точкой + его карточка и последнее спутниковое наблюдение. null — под точкой участка нет.
export async function fetchParcelAt(lat: number, lng: number): Promise<Field | null> {
  const list = await parcelList();
  const hit = list.find(p => { const r = ring(geomOf(p)); return r.length >= 3 && pointInPolygon(r, lat, lng); });
  if (!hit) return null;
  let merged = hit;
  const id = str(hit?.id, hit?.parcelId, hit?.uuid);
  if (id) {
    const [d, o] = await Promise.allSettled([http<any>('GET', V1.parcel(id)), http<any>('GET', V1.observations(id))]);
    if (d.status === 'fulfilled' && d.value && typeof d.value === 'object') merged = { ...hit, ...d.value };
    if (o.status === 'fulfilled') {
      const withDate = rows(o.value).map((x: any) => ({ x, t: Date.parse(str(x?.date, x?.observedAt, x?.observed_at, x?.acquiredAt, x?.sceneDate, x?.capturedAt) ?? '') }));
      const latest = withDate.filter(w => Number.isFinite(w.t)).sort((p, q) => q.t - p.t)[0]?.x ?? rows(o.value)[0];
      if (latest) merged = { ...merged, latestObservation: latest };
    }
  }
  return mapParcel(merged, 0);
}

export async function fetchAlerts(): Promise<Alert[]> {
  const r = await http<any>('GET', V1.alerts);
  return rows(r).map((a: any, i: number): Alert => ({
    id: str(a?.id) ?? String(i),
    title: str(a?.title, a?.type, a?.alertType, a?.category, a?.code) ?? 'Alert',
    text: str(a?.message, a?.description, a?.text, a?.details) ?? '',
    fieldId: str(a?.parcelId, a?.parcel_id, a?.fieldId),
  }));
}

// Отдельного эндпоинта «хозяйство» нет: на старте берём только территорию из /auth/me, участки не грузим
export async function fetchFarm(): Promise<Farm> {
  const me = await fetchMe().catch(() => null);
  const unit = me?.unitName || 'Territory';
  return { id: 'territory', name: unit, type: 'Territory', location: unit, center: [42.87, 74.59], areaHa: 0 };
}

// Динамика NDVI из спутниковых показателей участка. Если точек мало — вызывающий код возьмёт демо-ряд.
export async function fetchNdviSeries(fieldId: string, days: number): Promise<SeriesPoint[]> {
  const r = await http<any>('GET', V1.observations(fieldId));
  const since = Date.now() - days * 864e5;
  return rows(r)
    .map((o: any) => ({ t: Date.parse(str(o?.date, o?.observedAt, o?.observed_at, o?.acquiredAt, o?.sceneDate, o?.capturedAt) ?? ''), v: num(o?.ndvi, o?.ndviMean, o?.ndvi_mean) }))
    .filter((x): x is { t: number; v: number } => Number.isFinite(x.t) && x.v !== undefined && x.t >= since)
    .sort((a, b) => a.t - b.t)
    .map(x => ({ label: fmtDay(new Date(x.t)), value: +x.v.toFixed(2) }));
}
