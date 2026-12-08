import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createField, findFieldAt, getAlerts, getFarm } from '../api/services';
import type { Alert, Farm, Field } from '../types';

// «fields» — только участки, которые пользователь открыл кликом по карте. На старте их нет: данные
// запрашиваются у бэкенда лишь после клика по участку.
interface Ctx {
  farm: Farm | null;
  fields: Field[];
  alerts: Alert[];
  loading: boolean;
  error: string | null;
  selectedId: string;
  selected: Field | null;
  select: (id: string) => void;
  openAt: (lat: number, lng: number) => Promise<Field | null>;
  looking: boolean;
  clear: () => void;
  addField: (input: Pick<Field, 'name' | 'crop' | 'polygon' | 'areaHa'>) => Promise<Field>;
  reload: () => void;
}

const FarmCtx = createContext<Ctx | null>(null);

export function FarmProvider({ children }: { children: ReactNode }) {
  const [farm, setFarm] = useState<Farm | null>(null);
  const [fields, setFields] = useState<Field[]>([]);
  const [allAlerts, setAllAlerts] = useState<Alert[]>([]);
  const [loading, setLoading] = useState(true);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [tick, setTick] = useState(0);
  const alertsRequested = useRef(false);

  useEffect(() => {
    setLoading(true);
    getFarm().then(f => { setFarm(f); setError(null); }).catch(e => setError((e as Error).message)).finally(() => setLoading(false));
  }, [tick]);

  const openAt = useCallback(async (lat: number, lng: number) => {
    setLooking(true);
    try {
      const f = await findFieldAt(lat, lng);
      if (!f) return null;
      setFields(prev => (prev.some(x => x.id === f.id) ? prev.map(x => (x.id === f.id ? f : x)) : [...prev, f]));
      setSelectedId(f.id);
      // оповещения подгружаем один раз — после первого открытого участка, показываем только по открытым
      if (!alertsRequested.current) {
        alertsRequested.current = true;
        getAlerts().then(setAllAlerts).catch(() => { alertsRequested.current = false; });
      }
      return f;
    } finally { setLooking(false); }
  }, []);

  const addField = useCallback(async (input: Pick<Field, 'name' | 'crop' | 'polygon' | 'areaHa'>) => {
    const f = await createField(input);
    setFields(prev => [...prev, f]);
    setSelectedId(f.id);
    return f;
  }, []);

  const clear = useCallback(() => { setFields([]); setSelectedId(''); }, []);

  const value = useMemo<Ctx>(() => ({
    farm, fields, loading, error, selectedId, looking,
    alerts: allAlerts.filter(a => a.fieldId && fields.some(f => f.id === a.fieldId)),
    selected: fields.find(f => f.id === selectedId) ?? null,
    select: setSelectedId, openAt, clear, addField, reload: () => setTick(t => t + 1),
  }), [farm, fields, allAlerts, loading, error, selectedId, looking, openAt, clear, addField]);

  return <FarmCtx.Provider value={value}>{children}</FarmCtx.Provider>;
}

export function useFarm() {
  const c = useContext(FarmCtx);
  if (!c) throw new Error('useFarm must be used inside FarmProvider');
  return c;
}
