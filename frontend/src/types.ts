export type LatLng = [number, number]; // [lat, lng]
export type Status = 'low' | 'optimal' | 'high';

export interface Farm {
  id: string;
  name: string;
  type: string;
  location: string;
  center: LatLng;
  areaHa: number;
}

export interface Field {
  id: string;
  code: string;
  name: string;
  crop: string;
  stage: string;
  areaHa: number;
  polygon: LatLng[];          // внешнее кольцо первого полигона (площадь, границы, демо-режим)
  shape?: LatLng[][][];       // полная геометрия: полигоны → кольца (внешнее + дыры); MultiPolygon целиком
  moisture: number;   // %
  ph: number;
  ndvi: number | null;       // null — нет наблюдения / нет значения (в live-режиме демо-значение не подставляется)
  latest: Observation | null; // latestObservation из /parcels
  soilTemp: number;   // °C
  ec: number;         // mS/cm
  organicMatter: number; // %
  nitrogen: number;   // mg/kg
  phosphorus: number;
  potassium: number;
  note: string;
  district: string;
  sensorId: string;
}

export type Layer = 'moisture' | 'ph' | 'ndvi' | 'health' | 'anomaly';

// Последнее спутниковое наблюдение участка (поле latestObservation из GET /parcels).
// ndvi === null — у наблюдения нет значения NDVI; anomaly === null — бэкенд не прислал признак аномалии.
export interface Observation {
  date: string | null;     // ISO-дата съёмки
  ndvi: number | null;
  anomaly: boolean | null; // признак аномалии считает бэкенд, фронт его не вычисляет
  previewJobId?: string | null;
}

export interface NdviRasterOverlay {
  fieldId: string;
  url: string;
  bounds: [[number, number], [number, number]];
}

export interface WeatherForecastDay {
  date: string;
  weatherCode: number;
  tempMax: number;
  tempMin: number;
  precipitation: number;
  windMax: number;
  evapotranspiration: number;
}

export interface WeatherForecast {
  current: {
    time: string;
    temperature: number;
    feelsLike: number;
    humidity: number;
    precipitation: number;
    weatherCode: number;
    windSpeed: number;
  };
  days: WeatherForecastDay[];
}

export interface Alert { id: string; title: string; text: string; fieldId?: string }

export type Priority = 'High priority' | 'Medium' | 'Low' | 'Scheduled';
export interface Recommendation {
  id: string; title: string; fieldId: string; priority: Priority; category: string;
  summary: string; action: string; due: string; status: 'To do' | 'In progress' | 'Done';
  reasons: { label: string; value: string }[];
}

export interface Device {
  id: string; name: string; type: 'Soil sensor' | 'Weather station' | 'Gateway'; location: string;
  status: 'Online' | 'Offline' | 'Low battery'; battery: number | null; lastSeen: string; reading: string;
}

export interface SavedReport { id: string; name: string; period: string; author: string; generated: string; format: 'PDF' | 'CSV' }

export interface Measurement { when: string; moisture: number; temp: number; ec: number; ph: number; source: string }
export interface SeriesPoint { label: string; value: number }
