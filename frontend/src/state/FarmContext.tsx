import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createField, getAlerts, getFarm, loadParcels } from '../api/services';
import type { Alert, Farm, Field } from '../types';

// «fields» — все участки территории пользователя. Загружаются при входе постранично (GET /parcels),
// карта получает их по мере прихода страниц. Клик по участку ничего не запрашивает у «расчётных» эндпоинтов.
export type ParcelsStatus = 'loading' | 'ready' | 'error';

interface Ctx {
  farm: Farm | null;
  fields: Field[];
  alerts: Alert[];
  loading: boolean;           // для страниц, которым нужны хотя бы какие-то данные: ферма или первая страница ещё не пришли
  error: string | null;       // ошибка, при которой показать нечего
  parcelsStatus: ParcelsStatus;
  parcelsError: string | null; // ошибка загрузки страницы (часть участков могла уже загрузиться)
  pagesLoaded: number;
  parcelsTotal: number | null; // если бэкенд отдал общее число
  selectedId: string;
  selected: Field | null;
  select: (id: string) => void;
  addField: (input: Pick<Field, 'name' | 'crop' | 'polygon' | 'areaHa'>) => Promise<Field>;
  reload: () => void;
}

const FarmCtx = createContext<Ctx | null>(null);

export function FarmProvider({ children }: { children: ReactNode }) {
  const [farm, setFarm] = useState<Farm | null>(null);
  const [farmLoading, setFarmLoading] = useState(true);
  const [farmError, setFarmError] = useState<string | null>(null);
  const [fields, setFields] = useState<Field[]>([]);
  const [allAlerts, setAllAlerts] = useState<Alert[]>([]);
  const [parcelsStatus, setParcelsStatus] = useState<ParcelsStatus>('loading');
  const [parcelsError, setParcelsError] = useState<string | null>(null);
  const [pagesLoaded, setPagesLoaded] = useState(0);
  const [parcelsTotal, setParcelsTotal] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setFarmLoading(true);
    getFarm().then(f => { if (alive) { setFarm(f); setFarmError(null); } })
      .catch(e => { if (alive) setFarmError((e as Error).message); })
      .finally(() => { if (alive) setFarmLoading(false); });
    return () => { alive = false; };
  }, [tick]);

  // Загрузка всех участков при входе (и по «Повторить»)
  useEffect(() => {
    const ac = new AbortController();
    setParcelsStatus('loading'); setParcelsError(null); setPagesLoaded(0); setParcelsTotal(null); setFields([]); setSelectedId('');
    loadParcels(p => {
      if (ac.signal.aborted) return;
      setFields(p.fields); setPagesLoaded(p.pages); setParcelsTotal(p.total ?? null);
    }, ac.signal)
      .then(() => { if (!ac.signal.aborted) setParcelsStatus('ready'); })
      .catch(e => { if (!ac.signal.aborted) { setParcelsError((e as Error).message); setParcelsStatus('error'); } });
    return () => ac.abort();
  }, [tick]);

  // Оповещения — один раз после загрузки участков; показываем только по загруженным участкам
  useEffect(() => {
    if (parcelsStatus !== 'ready') return;
    let alive = true;
    getAlerts().then(a => { if (alive) setAllAlerts(a); }).catch(() => { /* оповещения не критичны для карты */ });
    return () => { alive = false; };
  }, [parcelsStatus, tick]);

  const addField = useCallback(async (input: Pick<Field, 'name' | 'crop' | 'polygon' | 'areaHa'>) => {
    const f = await createField(input);
    setFields(prev => [...prev, f]);
    setSelectedId(f.id);
    return f;
  }, []);

  const value = useMemo<Ctx>(() => ({
    farm, fields, parcelsStatus, parcelsError, pagesLoaded, parcelsTotal, selectedId,
    loading: farmLoading || (parcelsStatus === 'loading' && fields.length === 0),
    error: farmError ?? (parcelsStatus === 'error' && fields.length === 0 ? parcelsError : null),
    alerts: allAlerts.filter(a => a.fieldId && fields.some(f => f.id === a.fieldId)),
    selected: fields.find(f => f.id === selectedId) ?? null,
    select: setSelectedId, addField, reload: () => setTick(t => t + 1),
  }), [farm, fields, allAlerts, farmLoading, farmError, parcelsStatus, parcelsError, pagesLoaded, parcelsTotal, selectedId, addField]);

  return <FarmCtx.Provider value={value}>{children}</FarmCtx.Provider>;
}

export function useFarm() {
  const c = useContext(FarmCtx);
  if (!c) throw new Error('useFarm must be used inside FarmProvider');
  return c;
}
