import { fmtDay, t } from './i18n';
import type { Field, Layer, LatLng, Status } from './types';

export const MOISTURE_TARGET = { min: 28, max: 35 };

export const statusOf = (moisture: number): Status =>
  moisture < 22 ? 'low' : moisture > 35 ? 'high' : 'optimal';

export const fieldStatus = (f: Field) => statusOf(f.moisture);

export const NO_DATA_COLOR = '#c4cbd0';

const NDVI_COLOR_STOPS: [number, string][] = [
  [-1, '#a50026'], [0, '#f46d43'], [0.2, '#fdae61'], [0.4, '#fee08b'],
  [0.6, '#d9ef8b'], [0.8, '#66bd63'], [1, '#006837'],
];

function ndviColor(value: number): string {
  const v = Math.max(-1, Math.min(1, value));
  for (let i = 1; i < NDVI_COLOR_STOPS.length; i++) {
    const [upper, upperColor] = NDVI_COLOR_STOPS[i];
    if (v > upper) continue;
    const [lower, lowerColor] = NDVI_COLOR_STOPS[i - 1];
    const fraction = (v - lower) / (upper - lower);
    const channels = [1, 3, 5].map(offset => {
      const a = parseInt(lowerColor.slice(offset, offset + 2), 16);
      const b = parseInt(upperColor.slice(offset, offset + 2), 16);
      return Math.round(a + (b - a) * fraction).toString(16).padStart(2, '0');
    });
    return `#${channels.join('')}`;
  }
  return NDVI_COLOR_STOPS[NDVI_COLOR_STOPS.length - 1][1];
}

// Цвет полигона для слоя карты. Нет значения (null) → серый «нет данных», демо-значение не подставляется.
export function layerColor(f: Field, layer: Layer): string {
  switch (layer) {
    case 'moisture': return f.moisture < 22 ? '#d99a3a' : f.moisture > 35 ? '#5b9bb8' : '#7fb069';
    case 'ph': return f.ph < 6 ? '#d99a3a' : f.ph > 7 ? '#8e7cc3' : '#7fb069';
    case 'ndvi':
    case 'health': return f.ndvi === null ? NO_DATA_COLOR : ndviColor(f.ndvi);
    case 'anomaly': return f.latest?.anomaly == null ? NO_DATA_COLOR : f.latest.anomaly ? '#c8452f' : '#7fb069';
  }
}

export function layerLegend(layer: Exclude<Layer, 'ndvi'>): { color: string; label: string }[] {
  switch (layer) {
    case 'moisture': return [{ color: '#d99a3a', label: t('Low <22%') }, { color: '#7fb069', label: t('Optimal 28–35%') }, { color: '#5b9bb8', label: t('High >35%') }];
    case 'ph': return [{ color: '#d99a3a', label: t('Acidic <6.0') }, { color: '#7fb069', label: t('Optimal 6.0–7.0') }, { color: '#8e7cc3', label: t('Alkaline >7.0') }];
    case 'anomaly': return [
      { color: '#c8452f', label: t('Anomaly') }, { color: '#7fb069', label: t('No anomaly') }, { color: NO_DATA_COLOR, label: t('No data') },
    ];
    default: return [{ color: '#d99a3a', label: t('Stressed <0.65') }, { color: '#b5c75a', label: t('Watch 0.65–0.75') }, { color: '#3f9a55', label: t('Healthy >0.75') }, { color: NO_DATA_COLOR, label: t('No data') }];
  }
}

export const fmtNdvi = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));

export function layerValue(f: Field, layer: Layer): string {
  if (layer === 'moisture') return `${f.moisture}%`;
  if (layer === 'ph') return `${f.ph}`;
  if (layer === 'anomaly') return f.latest?.anomaly == null ? t('No data') : f.latest.anomaly ? t('Anomaly') : t('No anomaly');
  return f.ndvi === null ? t('No data') : fmtNdvi(f.ndvi);
}

// Площадь полигона в гектарах (равнопромежуточная аппроксимация)
export function polygonAreaHa(poly: LatLng[]): number {
  if (poly.length < 3) return 0;
  const lat0 = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [y1, x1] = poly[i];
    const [y2, x2] = poly[(i + 1) % poly.length];
    a += x1 * kx * (y2 * ky) - x2 * kx * (y1 * ky);
  }
  return Math.abs(a / 2) / 10000;
}

export const fmtDate = (d = new Date()) => fmtDay(d, { weekday: true, year: true });

export function downloadCsv(name: string, rows: (string | number)[][]) {
  const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

// Попадает ли точка (lat, lng) в полигон (метод луча)
export function pointInPolygon(poly: LatLng[], lat: number, lng: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
