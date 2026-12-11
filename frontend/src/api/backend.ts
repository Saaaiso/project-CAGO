// Адаптер реального C#-бэкенда (/api/v1). В README бэкенда указаны только эндпоинты, но не схемы ответов,
// поэтому поля читаются «с запасом» по нескольким вероятным именам. Реальные JSON смотрите на /dev/api —
// если что-то не подтянулось, правится только этот файл.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { fmtDay } from '../i18n';
import type { Alert, Farm, Field, LatLng, Observation, SeriesPoint } from '../types';
import { polygonAreaHa } from '../utils';
import { fetchMe } from './auth';
import { http, httpBlob } from './client';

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
  ndviPreview: (jobId: string) => `/api/v1/jobs/${encodeURIComponent(jobId)}/ndvi-preview`,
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

// GeoJSON ([lng, lat]) → полигоны Leaflet: полигоны → кольца (внешнее + дыры) → точки [lat, lng].
// Поддерживаются Polygon, MultiPolygon, Feature и FeatureCollection.
function geoShape(raw: any): LatLng[][][] {
  let g = raw;
  if (typeof g === 'string') { try { g = JSON.parse(g); } catch { return []; } }
  if (g?.type === 'FeatureCollection') return Array.isArray(g.features) ? g.features.flatMap(geoShape) : [];
  if (g?.type === 'Feature') return geoShape(g.geometry);
  const polys: any[] = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
  const out: LatLng[][][] = [];
  for (const poly of polys) {
    if (!Array.isArray(poly)) continue;
    const rings: LatLng[][] = [];
    for (const r of poly) {
      if (!Array.isArray(r)) continue;
      const pts = r.filter((p: any) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p: any) => [p[1], p[0]] as LatLng);
      if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
      if (pts.length >= 3) rings.push(pts);
    }
    if (rings.length) out.push(rings);
  }
  return out;
}

// Нейтральные значения для показателей, которых нет в ответе /parcels (почвенные датчики в списке эндпоинтов не заявлены).
// NDVI здесь НЕТ намеренно: в live-режиме демо-NDVI не подставляется — нет данных значит null.
const NEUTRAL = { moisture: 30, ph: 6.5, soilTemp: 15, ec: 0.4, organicMatter: 3, nitrogen: 80, phosphorus: 30, potassium: 190 };

const dateOf = (o: any) => str(o?.date, o?.observedOn, o?.observedAt, o?.observed_at, o?.observationDate, o?.acquiredAt, o?.acquisitionDate, o?.sceneDate, o?.capturedAt);
const flag = (...v: any[]): boolean | null => {
  for (const x of v) { if (typeof x === 'boolean') return x; if (x === 'true') return true; if (x === 'false') return false; }
  return null;
};

function mapObservation(o: any): Observation | null {
  if (!o || typeof o !== 'object') return null;
  return {
    date: dateOf(o) ?? null,
    ndvi: num(o?.ndvi, o?.ndviMean, o?.ndvi_mean, o?.meanNdvi) ?? null,
    anomaly: flag(o?.isAnomaly, o?.anomaly, o?.anomalyFlag, o?.hasAnomaly),
    previewJobId: str(o?.previewJobId, o?.preview_job_id) ?? null,
  };
}

export async function fetchNdviPreview(jobId: string, signal?: AbortSignal): Promise<Blob> {
  return httpBlob(V1.ndviPreview(jobId), signal);
}

const geomOf = (p: any) => p?.geometry ?? p?.geom ?? p?.boundary ?? p?.geojson ?? p?.geoJson ?? p?.shape;

function mapParcel(p: any, i: number): Field | null {
  const shape = geoShape(geomOf(p));
  if (shape.length === 0) { console.warn('[parcels] участок без геометрии пропущен', p?.id); return null; }
  const polygon = shape[0][0];
  // NDVI — только из latestObservation (его присылает /parcels); если наблюдения нет, ndvi = null
  const latest = mapObservation(p?.latestObservation ?? p?.lastObservation);
  const id = str(p?.id, p?.parcelId, p?.uuid) ?? String(i);
  const attributes = p?.attributes ?? p?.attrs ?? {};
  const code = str(p?.code, p?.cadastralNumber, p?.cadastral_number, p?.number,
    attributes?.displayCode, attributes?.display_code) ?? id;
  return {
    id, code,
    name: str(p?.name, p?.title, attributes?.displayName, attributes?.display_name) ?? code,
    crop: str(p?.crop, p?.cropName, p?.crop_name, p?.cropType, p?.currentCrop,
      attributes?.cropName, attributes?.crop_name) ?? '—',
    stage: str(p?.stage, p?.growthStage) ?? '—',
    areaHa: +(num(p?.areaHa, p?.area_ha, p?.area, p?.areaHectares) ?? shape.reduce(
      (sum, rings) => sum + Math.max(0, polygonAreaHa(rings[0]) - rings.slice(1).reduce((holes, ring) => holes + polygonAreaHa(ring), 0)),
      0,
    )).toFixed(1),
    polygon, shape,
    moisture: NEUTRAL.moisture, ph: NEUTRAL.ph,
    ndvi: latest?.ndvi ?? null, latest,
    soilTemp: NEUTRAL.soilTemp, ec: NEUTRAL.ec, organicMatter: NEUTRAL.organicMatter,
    nitrogen: NEUTRAL.nitrogen, phosphorus: NEUTRAL.phosphorus, potassium: NEUTRAL.potassium,
    note: '',
    district: str(p?.district, p?.adminUnitName, p?.unitName, p?.adminUnit?.name) ?? '',
    sensorId: '—',
  };
}

// ---------- Постраничная загрузка GET /api/v1/parcels ----------
// ВНИМАНИЕ: имена параметров пагинации (page / pageSize) и поля конверта угаданы — README бэкенда схему не описывает.
// Сверить по Swagger; если другие — правится PAGINATION и parseEnvelope() ниже.
export const PAGINATION = { pageParam: 'page', sizeParam: 'pageSize', firstPage: 1, pageSize: 100, maxPages: 500 };

interface Envelope { items: any[]; total?: number; totalPages?: number; hasNext?: boolean; next?: string }
function parseEnvelope(r: any): Envelope {
  const items = rows(r);
  if (Array.isArray(r)) return { items };
  return {
    items,
    total: num(r?.total, r?.totalCount, r?.totalItems, r?.count),
    totalPages: num(r?.totalPages, r?.pageCount, r?.pages),
    hasNext: flag(r?.hasNext, r?.hasNextPage, r?.hasMore) ?? undefined,
    next: str(r?.nextLink, r?.nextCursor, r?.next, r?.links?.next, r?._links?.next?.href),
  };
}

// Относительный путь следующей страницы из nextLink: абсолютный URL → path+query, курсор → ?cursor=
function nextPath(next: string): string {
  if (next.startsWith('/')) return next;
  if (/^https?:\/\//i.test(next)) { try { const u = new URL(next); return u.pathname + u.search; } catch { /* ниже как курсор */ } }
  return `${V1.parcels}?cursor=${encodeURIComponent(next)}&${PAGINATION.sizeParam}=${PAGINATION.pageSize}`;
}

export interface ParcelsProgress { fields: Field[]; pages: number; total?: number }

// Загружает все страницы подряд. После каждой страницы вызывает onPage с накопленным списком — карта рисуется по мере загрузки.
// Бросает ошибку страницы: вызывающий код сохраняет уже загруженное (onPage успел его получить) и показывает ошибку.
export async function fetchAllParcels(onPage: (p: ParcelsProgress) => void, signal?: AbortSignal): Promise<ParcelsProgress> {
  const seen = new Set<string>();
  const all: Field[] = [];
  let total: number | undefined;
  let path = `${V1.parcels}?${PAGINATION.pageParam}=${PAGINATION.firstPage}&${PAGINATION.sizeParam}=${PAGINATION.pageSize}`;
  let pages = 0;
  let complete = false;
  for (let page = PAGINATION.firstPage; pages < PAGINATION.maxPages; page++) {
    const env = parseEnvelope(await http<any>('GET', path, undefined, signal));
    pages++;
    if (env.total !== undefined) total = env.total;
    const fresh = env.items.filter((p, i) => {
      const id = str(p?.id, p?.parcelId, p?.uuid) ?? `p${pages}-${i}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    all.push(...fresh.map((p, i) => mapParcel(p, all.length + i)).filter((f): f is Field => f !== null));
    onPage({ fields: [...all], pages, total });
    // Остановка: страница пустая / ничего нового (сервер игнорирует page) / сервер сказал, что дальше нет
    if (env.items.length === 0 || fresh.length === 0 || env.hasNext === false
      || (env.totalPages !== undefined && page >= env.totalPages + PAGINATION.firstPage - 1)
      || (total !== undefined && seen.size >= total)) {
      complete = true;
      break;
    }
    path = env.next ? nextPath(env.next)
      : `${V1.parcels}?${PAGINATION.pageParam}=${page + 1}&${PAGINATION.sizeParam}=${PAGINATION.pageSize}`;
  }
  if (!complete) throw new Error(`Parcel pagination exceeded ${PAGINATION.maxPages} pages`);
  return { fields: all, pages, total };
}

// История наблюдений участка: чтение GET /parcels/{id}/observations. Расчёт не запускается.
export async function fetchObservations(parcelId: string, signal?: AbortSignal): Promise<Observation[]> {
  const r = await http<any>('GET', V1.observations(parcelId), undefined, signal);
  return rows(r)
    .map(mapObservation)
    .filter((o): o is Observation => o !== null && !!o.date && Number.isFinite(Date.parse(o.date)))
    .sort((a, b) => Date.parse(a.date!) - Date.parse(b.date!));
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
    .map((o: any) => ({ t: Date.parse(dateOf(o) ?? ''), v: num(o?.ndvi, o?.ndviMean, o?.ndvi_mean) }))
    .filter((x): x is { t: number; v: number } => Number.isFinite(x.t) && x.v !== undefined && x.t >= since)
    .sort((a, b) => a.t - b.t)
    .map(x => ({ label: fmtDay(new Date(x.t)), value: +x.v.toFixed(2) }));
}
