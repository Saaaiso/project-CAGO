import type { WeatherForecast, WeatherForecastDay } from '../types';

interface OpenMeteoResponse {
  current?: {
    time?: unknown;
    temperature_2m?: unknown;
    apparent_temperature?: unknown;
    relative_humidity_2m?: unknown;
    precipitation?: unknown;
    weather_code?: unknown;
    wind_speed_10m?: unknown;
  };
  daily?: {
    time?: unknown;
    weather_code?: unknown;
    temperature_2m_max?: unknown;
    temperature_2m_min?: unknown;
    precipitation_sum?: unknown;
    wind_speed_10m_max?: unknown;
    et0_fao_evapotranspiration?: unknown;
  };
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Weather provider returned invalid ${label}`);
  }
  return value;
}

function numberArray(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) throw new Error(`Weather provider returned invalid ${label}`);
  return value.map((item, index) => numberValue(item, `${label}[${index}]`));
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`Weather provider returned invalid ${label}`);
  }
  return value;
}

export async function fetchWeatherForecast(latitude: number, longitude: number): Promise<WeatherForecast> {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,et0_fao_evapotranspiration',
    forecast_days: '7',
    temperature_unit: 'celsius',
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
    timezone: 'auto',
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!response.ok) throw new Error(`Weather forecast request failed (HTTP ${response.status})`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object') throw new Error('Weather provider returned an invalid response');

  const data = payload as OpenMeteoResponse;
  const current = data.current;
  const daily = data.daily;
  if (!current || !daily || typeof current.time !== 'string') {
    throw new Error('Weather provider response is missing current or daily forecast data');
  }

  const dates = stringArray(daily.time, 'daily.time');
  const codes = numberArray(daily.weather_code, 'daily.weather_code');
  const highs = numberArray(daily.temperature_2m_max, 'daily.temperature_2m_max');
  const lows = numberArray(daily.temperature_2m_min, 'daily.temperature_2m_min');
  const rain = numberArray(daily.precipitation_sum, 'daily.precipitation_sum');
  const wind = numberArray(daily.wind_speed_10m_max, 'daily.wind_speed_10m_max');
  const evapotranspiration = numberArray(daily.et0_fao_evapotranspiration, 'daily.et0_fao_evapotranspiration');
  const length = dates.length;
  if (!length || [codes, highs, lows, rain, wind, evapotranspiration].some(values => values.length !== length)) {
    throw new Error('Weather provider returned incomplete daily forecast data');
  }

  const days: WeatherForecastDay[] = dates.map((date, index) => ({
    date,
    weatherCode: codes[index],
    tempMax: highs[index],
    tempMin: lows[index],
    precipitation: rain[index],
    windMax: wind[index],
    evapotranspiration: evapotranspiration[index],
  }));

  return {
    current: {
      time: current.time,
      temperature: numberValue(current.temperature_2m, 'current.temperature_2m'),
      feelsLike: numberValue(current.apparent_temperature, 'current.apparent_temperature'),
      humidity: numberValue(current.relative_humidity_2m, 'current.relative_humidity_2m'),
      precipitation: numberValue(current.precipitation, 'current.precipitation'),
      weatherCode: numberValue(current.weather_code, 'current.weather_code'),
      windSpeed: numberValue(current.wind_speed_10m, 'current.wind_speed_10m'),
    },
    days,
  };
}
