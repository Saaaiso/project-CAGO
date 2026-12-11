import { useEffect, useState } from 'react';
import { fetchNdviPreview } from '../api/backend';
import type { Field, NdviRasterOverlay } from '../types';

export function useNdviPreviews(fields: Field[]) {
  const [overlays, setOverlays] = useState<NdviRasterOverlay[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const urls: string[] = [];
    const fieldsWithPreview = fields.filter(field => field.latest?.previewJobId);
    setOverlays([]);
    setError(null);
    setLoading(fieldsWithPreview.length > 0);

    Promise.allSettled(fieldsWithPreview.map(async field => {
      const points = field.shape?.flat(2) ?? field.polygon;
      if (!points.length) throw new Error(`Parcel ${field.id} has no geometry for its NDVI raster.`);
      const jobId = field.latest?.previewJobId;
      if (!jobId) throw new Error(`Parcel ${field.id} has no NDVI preview job.`);
      const bounds = points.reduce<NdviRasterOverlay['bounds']>((current, [latitude, longitude]) => [
        [Math.min(current[0][0], latitude), Math.min(current[0][1], longitude)],
        [Math.max(current[1][0], latitude), Math.max(current[1][1], longitude)],
      ], [[Infinity, Infinity], [-Infinity, -Infinity]]);
      const blob = await fetchNdviPreview(jobId, controller.signal);
      const url = URL.createObjectURL(blob);
      urls.push(url);
      return { fieldId: field.id, url, bounds };
    })).then(results => {
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
      const next = results
        .filter((result): result is PromiseFulfilledResult<NdviRasterOverlay> => result.status === 'fulfilled')
        .map(result => result.value);
      if (active) setOverlays(next);
      else urls.forEach(URL.revokeObjectURL);
    }).catch(reason => {
      urls.forEach(URL.revokeObjectURL);
      if (active) setError((reason as Error).message);
    }).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
      urls.forEach(URL.revokeObjectURL);
    };
  }, [fields]);

  return { overlays, error, loading };
}
