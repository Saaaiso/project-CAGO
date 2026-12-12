// Сервисный слой. Реальный бэкенд (api/backend.ts) отдаёт: участки, оповещения, территорию (из /auth/me) и NDVI-ряд.
// Погода, поручения, устройства, отчёты, влажность и замеры пока демо — эндпоинтов для них в README бэкенда нет.
import { USE_MOCK } from './client';
import { fetchAlerts, fetchFarm, fetchNdviSeries, fetchParcelAt } from './backend';
import { pointInPolygon } from '../utils';
import * as M from '../mocks/data';
import type {
  Alert, Device, Farm, Field, Measurement, Recommendation, SavedReport, SeriesPoint, Weather,
} from '../types';

const delay = <T,>(v: T, ms = 250) => new Promise<T>(r => setTimeout(() => r(structuredClone(v)), ms));

let fieldsStore: Field[] = [...M.FIELDS];

export const getFarm = (): Promise<Farm> => (USE_MOCK ? delay(M.FARM) : fetchFarm());
// Участок под точкой клика по карте (null — там участка нет). Список участков на старте не грузится.
export const findFieldAt = (lat: number, lng: number): Promise<Field | null> =>
  USE_MOCK ? delay(fieldsStore.find(f => pointInPolygon(f.polygon, lat, lng)) ?? null) : fetchParcelAt(lat, lng);
export const getWeather = (): Promise<Weather> => delay(M.WEATHER);
export const getAlerts = (): Promise<Alert[]> => (USE_MOCK ? delay(M.ALERTS) : fetchAlerts());
export const getRecommendations = (): Promise<Recommendation[]> => delay(M.RECOMMENDATIONS);
export const getDevices = (): Promise<Device[]> => delay(M.DEVICES);
export const getSavedReports = (): Promise<SavedReport[]> => delay(M.SAVED_REPORTS);

export async function createField(input: Pick<Field, 'name' | 'crop' | 'polygon' | 'areaHa'>): Promise<Field> {
  const n = fieldsStore.length + 1;
  const f: Field = {
    id: `field-${Date.now()}`, code: `F-${String(n).padStart(2, '0')}`, stage: 'Planned', ...input,
    moisture: 30, ph: 6.4, ndvi: 0.5, soilTemp: 20, ec: 0.35, organicMatter: 3.5, nitrogen: 80, phosphorus: 30, potassium: 190,
    note: 'No sensor yet', sensorId: '—',
  };
  fieldsStore = [...fieldsStore, f];
  return delay(f, 300);
}

export const getMoistureSeries = (f: Field, days: number): Promise<SeriesPoint[]> =>
  delay(M.moistureSeries(f, days));
export const getNdviSeries = async (f: Field, days: number): Promise<SeriesPoint[]> => {
  if (!USE_MOCK) {
    try { const real = await fetchNdviSeries(f.id, days); if (real.length >= 2) return real; } catch { /* нет данных — демо-ряд */ }
  }
  return delay(M.ndviSeries(f, days));
};
export const getMeasurements = (f: Field): Promise<Measurement[]> =>
  delay(M.measurementHistory(f));

export const getRainfall = (): Promise<SeriesPoint[]> => delay(M.rainfall7d());
export const getIrrigationByField = () => delay(M.IRRIGATION_BY_FIELD);
