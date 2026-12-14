import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = {};

try {
  const contents = await readFile(resolve(root, '.env'), 'utf8');
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith('#')) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    env[match[1]] = value;
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const login = process.env.BOOTSTRAP_ADMIN_LOGIN ?? env.BOOTSTRAP_ADMIN_LOGIN;
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? env.BOOTSTRAP_ADMIN_PASSWORD;
if (!login || !password || /^change-me/i.test(password)) {
  throw new Error('Set valid BOOTSTRAP_ADMIN_LOGIN and BOOTSTRAP_ADMIN_PASSWORD in .env or the environment.');
}

const port = process.env.BACKEND_PORT ?? env.BACKEND_PORT ?? '5000';
const apiBase = (process.env.CAGO_API_BASE_URL ?? `http://localhost:${port}/api/v1`).replace(/\/+$/, '');

async function request(path, { token, method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    let detail = '';
    try {
      const problem = await response.json();
      detail = problem.detail ?? problem.title ?? '';
    } catch {
      detail = '';
    }
    throw new Error(`${method} ${path} failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  return response;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const loginResponse = await request('/auth/login', {
  method: 'POST',
  body: { login, password },
}).then(response => response.json());
assert(typeof loginResponse.accessToken === 'string' && loginResponse.accessToken.length > 0, 'Login did not return an access token.');
const token = loginResponse.accessToken;
console.log('PASS login returns a bearer token');

const profile = await request('/auth/me', { token }).then(response => response.json());
assert(Array.isArray(profile.roles) && profile.roles.length > 0, 'The authenticated account has no government role.');
console.log('PASS authenticated profile and role are available');

const parcels = [];
let total = null;
for (let page = 1; page <= 1000; page++) {
  const result = await request(`/parcels?page=${page}&pageSize=100`, { token }).then(response => response.json());
  assert(Array.isArray(result.items), 'The parcel endpoint did not return an items array.');
  total = Number.isFinite(result.total) ? result.total : total;
  parcels.push(...result.items);
  if (result.items.length === 0 || total !== null && parcels.length >= total) break;
}
assert(parcels.length > 0, 'No parcels are visible in the account territory.');
assert(total === null || parcels.length >= total, 'Parcel pagination stopped before all territory parcels were loaded.');
console.log(`PASS loaded ${parcels.length} parcels within the account territory`);

const parcel = parcels.find(item =>
  item.latestObservation &&
  typeof item.latestObservation.observedOn === 'string' &&
  Number.isFinite(item.latestObservation.ndviMean),
);
assert(parcel, 'No parcel has a saved NDVI observation; seed and process the live demo jobs first.');
assert(parcel.geometry && ['Polygon', 'MultiPolygon'].includes(parcel.geometry.type), 'The selected parcel has no Polygon/MultiPolygon geometry.');
console.log('PASS parcel map data includes geometry and the latest saved NDVI');

const parcelId = encodeURIComponent(parcel.id);
const details = await request(`/parcels/${parcelId}`, { token }).then(response => response.json());
assert(details.id === parcel.id, 'The parcel detail endpoint returned a different parcel.');
const observations = await request(`/parcels/${parcelId}/observations?days=3650`, { token }).then(response => response.json());
assert(Array.isArray(observations), 'The parcel history endpoint did not return an array.');
assert(
  observations.some(item => item.observedOn?.slice(0, 10) === parcel.latestObservation.observedOn.slice(0, 10)),
  `Latest observation date ${parcel.latestObservation.observedOn} is missing from history (newest: ${observations[0]?.observedOn ?? 'none'}).`,
);
console.log('PASS parcel details and NDVI history contain the latest observation');

const previewJobId = parcel.latestObservation.previewJobId;
if (previewJobId) {
  const preview = await request(`/jobs/${encodeURIComponent(previewJobId)}/ndvi-preview`, { token });
  const bytes = new Uint8Array(await preview.arrayBuffer());
  assert(preview.headers.get('content-type')?.includes('image/png'), 'The NDVI preview response is not image/png.');
  assert(bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71, 'The NDVI preview is not a valid PNG.');
  console.log('PASS protected NDVI preview is available');
} else {
  console.log('SKIP NDVI preview: no preview job is linked to the selected observation');
}
