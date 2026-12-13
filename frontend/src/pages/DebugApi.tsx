import { useState } from 'react';
import { http } from '../api/client';
import { V1 } from '../api/backend';
import { PageHead } from '../components/Ui';

// Служебная страница: показывает сырой JSON каждого эндпоинта бэкенда (маршрут /dev/api, в меню нет).
/* eslint-disable @typescript-eslint/no-explicit-any */
const LIST: { label: string; path: () => string | null }[] = [
  { label: 'health', path: () => V1.health },
  { label: 'auth/me', path: () => V1.me },
  { label: 'dashboard/summary', path: () => V1.summary },
  { label: 'admin-units', path: () => V1.adminUnits },
  { label: 'parcels', path: () => V1.parcels },
  { label: 'parcels/{id}/observations', path: () => (last.parcelId ? V1.observations(last.parcelId) : null) },
  { label: 'alerts', path: () => V1.alerts },
  { label: 'satellite-scenes', path: () => V1.scenes },
  { label: 'pastures', path: () => V1.pastures },
  { label: 'crop-declarations', path: () => V1.declarations },
];
const last: { parcelId?: string } = {};

export default function DebugApi() {
  const [out, setOut] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  async function run(label: string, path: string | null) {
    if (!path) { setOut(o => ({ ...o, [label]: 'Сначала вызовите parcels — нужен id участка' })); return; }
    setBusy(label);
    const t0 = performance.now();
    try {
      const r: any = await http('GET', path);
      if (label === 'parcels') { const first = (Array.isArray(r) ? r : r?.items ?? r?.data ?? [])[0]; if (first?.id != null) last.parcelId = String(first.id); }
      const txt = JSON.stringify(r, null, 2);
      setOut(o => ({ ...o, [label]: `GET ${path}  ·  ${Math.round(performance.now() - t0)} мс\n${txt.length > 12000 ? txt.slice(0, 12000) + '\n… (обрезано)' : txt}` }));
    } catch (e) {
      setOut(o => ({ ...o, [label]: `GET ${path}\nОШИБКА: ${(e as Error).message}` }));
    } finally { setBusy(''); }
  }

  return (
    <>
      <PageHead title="API debug" sub="Сырые ответы бэкенда. Скопируйте JSON, если нужно поправить маппинг в src/api/backend.ts." />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        {LIST.map(x => <button key={x.label} className="btn" disabled={!!busy} onClick={() => run(x.label, x.path())}>{x.label}</button>)}
      </div>
      {LIST.filter(x => out[x.label]).map(x => (
        <pre key={x.label} className="card" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, maxHeight: 360, overflow: 'auto', marginBottom: 12 }}>{out[x.label]}</pre>
      ))}
    </>
  );
}
