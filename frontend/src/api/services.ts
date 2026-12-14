// Сервисный слой. Реальный бэкенд (api/backend.ts) отдаёт: участки, оповещения, территорию (из /auth/me) и NDVI-ряд.
// Погода загружается из Open-Meteo; поручения, устройства, отчёты, влажность и замеры пока демо.
import { USE_MOCK } from './client';
import { fetchAlerts, fetchAllParcels, fetchFarm, fetchNdviSeries, fetchObservations, ParcelsProgress } from './backend';
import { fetchWeatherForecast } from './weather';
import * as M from '../mocks/data';
import type {
  Alert, Device, Farm, Field, Measurement, Observation, Recommendation, SavedReport, SeriesPoint,
} from '../types';

const delay = <T,>(v: T, ms = 250) => new Promise<T>(r => setTimeout(() => r(structuredClone(v)), ms));

let fieldsStore: Field[] = [...M.FIELDS];

export const getFarm = (): Promise<Farm> => (USE_MOCK ? delay(M.FARM) : fetchFarm());
// Все участки доступной территории. Live: GET /parcels постранично (карта рисуется по мере прихода страниц).
// Мок: те же вызовы onPage, страницами по 2 участка — чтобы в демо было видно постраничную загрузку.
export async function loadParcels(onPage: (p: ParcelsProgress) => void, signal?: AbortSignal): Promise<ParcelsProgress> {
  if (!USE_MOCK) return fetchAllParcels(onPage, signal);
  const size = 2;
  for (let i = 0; i < fieldsStore.length; i += size) {
    await delay(null, 350);
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    onPage({ fields: structuredClone(fieldsStore.slice(0, i + size)), pages: i / size + 1, total: fieldsStore.length });
  }
  return { fields: structuredClone(fieldsStore), pages: Math.ceil(fieldsStore.length / size), total: fieldsStore.length };
}

// История наблюдений выбранного участка (чтение). Расчёт по клику не запускается.
export async function getObservations(f: Field, signal?: AbortSignal): Promise<Observation[]> {
  if (!USE_MOCK) return fetchObservations(f.id, signal);
  const pts = M.ndviSeries(f, 12);
  return delay(pts.map((p, i) => ({
    date: new Date(Date.now() - (pts.length - 1 - i) * 5 * 864e5).toISOString(), ndvi: p.value, anomaly: p.value < 0.65,
  })));
}
export const getWeather = fetchWeatherForecast;
export const getAlerts = (): Promise<Alert[]> => (USE_MOCK ? delay(M.ALERTS) : fetchAlerts());
export const getRecommendations = (): Promise<Recommendation[]> => delay(M.RECOMMENDATIONS);
export const getDevices = (): Promise<Device[]> => delay(M.DEVICES);
export const getSavedReports = (): Promise<SavedReport[]> => delay(M.SAVED_REPORTS);

export async function createField(input: Pick<Field, 'name' | 'crop' | 'polygon' | 'areaHa'>): Promise<Field> {
  const n = fieldsStore.length + 1;
  const f: Field = {
    id: `field-${Date.now()}`, code: `F-${String(n).padStart(2, '0')}`, stage: 'Planned', district: '', latest: null, ...input,
    moisture: 30, ph: 6.4, ndvi: null, soilTemp: 20, ec: 0.35, organicMatter: 3.5, nitrogen: 80, phosphorus: 30, potassium: 190,
    note: 'No sensor yet', sensorId: '—',
  };
  fieldsStore = [...fieldsStore, f];
  return delay(f, 300);
}

export const getMoistureSeries = (f: Field, days: number): Promise<SeriesPoint[]> =>
  delay(M.moistureSeries(f, days));
export const getNdviSeries = async (f: Field, days: number): Promise<SeriesPoint[]> => {
  // live: только реальный ряд (может быть пустым → «Not enough data»); демо-ряд подставляется лишь в режиме моков
  if (!USE_MOCK) return fetchNdviSeries(f.id, days);
  return delay(M.ndviSeries(f, days));
};
export const getMeasurements = (f: Field): Promise<Measurement[]> =>
  delay(M.measurementHistory(f));

export const getRainfall = (): Promise<SeriesPoint[]> => delay(M.rainfall7d());
export const getIrrigationByField = () => delay(M.IRRIGATION_BY_FIELD);
