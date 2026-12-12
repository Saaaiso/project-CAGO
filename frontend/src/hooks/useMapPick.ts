import { useCallback } from 'react';
import { useToast } from '../components/Toast';
import { t } from '../i18n';
import { useFarm } from '../state/FarmContext';

// Обработчик клика по карте: определить участок под точкой и открыть его данные
export function useMapPick() {
  const { openAt, looking } = useFarm();
  const toast = useToast();
  const pick = useCallback(async (lat: number, lng: number) => {
    try {
      const f = await openAt(lat, lng);
      if (!f) toast(t('No parcel at this point'));
    } catch (e) {
      toast((e as Error).message);
    }
  }, [openAt, toast]);
  return { pick, looking };
}
