import { useCallback } from 'react';
import { useToast } from '../components/Toast';
import { t } from '../i18n';
import { useFarm } from '../state/FarmContext';
import { pointInPolygon } from '../utils';

// Все участки уже загружены; выбор по карте не требует дополнительного API-запроса.
export function useMapPick() {
  const { fields, select } = useFarm();
  const toast = useToast();
  const pick = useCallback(async (lat: number, lng: number) => {
    const field = fields.find(f => {
      const polygons = f.shape?.length ? f.shape : [[f.polygon]];
      return polygons.some(rings => rings.length > 0
        && pointInPolygon(rings[0], lat, lng)
        && !rings.slice(1).some(ring => pointInPolygon(ring, lat, lng)));
    });
    if (field) select(field.id);
    else toast(t('No parcel at this point'));
  }, [fields, select, toast]);
  return { pick, looking: false };
}
