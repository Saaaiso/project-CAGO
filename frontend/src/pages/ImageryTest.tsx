import { useRef, useState } from 'react';
import { Card, PageHead } from '../components/Ui';
import { USE_MOCK } from '../api/client';
import { createImageryRequest, DONE, FAILED, getImageryStatus, ImageryRequest } from '../api/imagery';

const POLL_MS = 2000;
const TIMEOUT_MS = 120_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const input: React.CSSProperties = { width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, font: 'inherit', background: '#fff' };

export default function ImageryTest() {
  const [form, setForm] = useState<ImageryRequest>({
    fieldName: 'Тестовое поле 1', lat: 43.238, lon: 76.945,
    dateFrom: iso(new Date(Date.now() - 14 * 864e5)), dateTo: iso(new Date()),
    source: 'sentinel-2', index: 'ndvi',
  });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('ожидание');
  const [reqId, setReqId] = useState('');
  const [image, setImage] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const logRef = useRef<HTMLDivElement>(null);

  const log = (m: string) => {
    setLines(l => [...l, `[${new Date().toLocaleTimeString()}] ${m}`]);
    setTimeout(() => logRef.current?.scrollTo(0, logRef.current.scrollHeight), 0);
  };
  const set = <K extends keyof ImageryRequest>(k: K, v: ImageryRequest[K]) => setForm(f => ({ ...f, [k]: v }));

  async function run() {
    setBusy(true); setImage(''); setReqId(''); setStatus('отправка…');
    try {
      log(`POST create ${JSON.stringify(form)}`);
      const { id } = await createImageryRequest(form);
      setReqId(id); log(`создан запрос id=${id}`);
      const start = Date.now();
      for (;;) {
        if (Date.now() - start > TIMEOUT_MS) throw new Error('таймаут ожидания');
        await new Promise(r => setTimeout(r, POLL_MS));
        const r = await getImageryStatus(id);
        setStatus(r.status); log(`статус: ${r.status}`);
        if (DONE.includes(r.status)) {
          if (r.imageUrl) { setImage(r.imageUrl); log('снимок получен'); }
          else log('готово, но imageUrl нет: ' + JSON.stringify(r));
          break;
        }
        if (FAILED.includes(r.status)) throw new Error(r.error ?? 'воркер вернул ошибку');
      }
    } catch (e) {
      setStatus('ошибка');
      log('ОШИБКА: ' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead
        title="Тест получения снимков"
        sub="UI → Backend (C#) → Redis → Python-воркер → Sentinel → MinIO → UI"
      />
      <p className="dev-note" style={{ marginBottom: 12 }}>
        Режим: <b>{USE_MOCK ? 'mock (VITE_USE_MOCK=true)' : 'реальный бэкенд'}</b>. Контракты — в <code>src/api/imagery.ts</code>.
      </p>

      <div className="grid cols-1-1">
        <Card title="Запрос">
          <div className="stack">
            <label>Название поля<input style={input} value={form.fieldName} onChange={e => set('fieldName', e.target.value)} /></label>
            <div className="grid cols-1-1">
              <label>Широта<input style={input} type="number" step="any" value={form.lat} onChange={e => set('lat', parseFloat(e.target.value))} /></label>
              <label>Долгота<input style={input} type="number" step="any" value={form.lon} onChange={e => set('lon', parseFloat(e.target.value))} /></label>
            </div>
            <div className="grid cols-1-1">
              <label>С даты<input style={input} type="date" value={form.dateFrom} onChange={e => set('dateFrom', e.target.value)} /></label>
              <label>По дату<input style={input} type="date" value={form.dateTo} onChange={e => set('dateTo', e.target.value)} /></label>
            </div>
            <div className="grid cols-1-1">
              <label>Источник
                <select style={input} value={form.source} onChange={e => set('source', e.target.value as ImageryRequest['source'])}>
                  <option value="sentinel-2">Sentinel-2</option>
                  <option value="sentinel-1">Sentinel-1</option>
                  <option value="weather">Погода</option>
                </select></label>
              <label>Индекс
                <select style={input} value={form.index} onChange={e => set('index', e.target.value as ImageryRequest['index'])}>
                  <option value="ndvi">NDVI</option>
                  <option value="rgb">RGB</option>
                </select></label>
            </div>
            <button className="btn primary" style={{ justifyContent: 'center', padding: 12 }} disabled={busy} onClick={run}>
              {busy ? 'Выполняется…' : 'Получить снимок'}
            </button>
          </div>
        </Card>

        <div className="grid" style={{ alignContent: 'start' }}>
          <Card title="Результат">
            <div>Статус: <span className={`badge ${status === 'ошибка' ? 'bad' : ''}`}>{status}</span> <span className="card-sub">{reqId && '#' + reqId}</span></div>
            {image && <img src={image} alt="снимок" style={{ maxWidth: '100%', borderRadius: 8, marginTop: 10 }} />}
          </Card>
          <Card title="Лог">
            <div ref={logRef} style={{ background: '#101810', color: '#b6f0b6', font: '12px/1.5 ui-monospace,monospace', padding: 10, borderRadius: 8, height: 200, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
              {lines.join('\n')}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
