import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { t, td } from '../i18n';
import type { Field, LatLng, Layer, NdviRasterOverlay } from '../types';
import { layerColor, layerLegend, layerValue, NO_DATA_COLOR } from '../utils';

const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const SAT = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export interface ImageOverlay { url: string; bounds: [LatLng, LatLng]; opacity?: number }

const EMPTY_RASTER_OVERLAYS: NdviRasterOverlay[] = [];
const polygonsOf = (field: Field): LatLng[][][] => field.shape?.length ? field.shape : [[field.polygon]];
const boundsOf = (field: Field) => L.latLngBounds(polygonsOf(field).flatMap(polygon => polygon[0] ?? []));

interface Props {
  fields: Field[];
  selectedId?: string;
  onSelect?: (id: string) => void;
  onMapClick?: (lat: number, lng: number) => void; // клик по пустому месту карты
  center?: LatLng;
  layer?: Layer;
  satellite?: boolean;
  height?: number | string;
  zoomToSelected?: boolean;
  fitSignal?: number; // изменение значения → вписать все участки в экран (например, когда загрузка закончилась)
  // режим рисования нового поля
  drawing?: boolean;
  draft?: LatLng[];
  onDraftChange?: (p: LatLng[]) => void;
  overlay?: ImageOverlay | null;
  rasterOverlays?: NdviRasterOverlay[];
  className?: string;
  showLocationButton?: boolean;
  showDistrictButton?: boolean;
}

export default function FieldMap({
  fields, selectedId, onSelect, onMapClick, center, layer = 'moisture', satellite = false, height = 340, zoomToSelected = false, fitSignal,
  drawing = false, draft = [], onDraftChange, overlay, rasterOverlays = EMPTY_RASTER_OVERLAYS, className,
  showLocationButton = false, showDistrictButton = false,
}: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const tiles = useRef<L.TileLayer | null>(null);
  const polys = useRef<L.LayerGroup>(L.layerGroup());
  const draftLayer = useRef<L.LayerGroup>(L.layerGroup());
  const locationLayer = useRef<L.LayerGroup>(L.layerGroup());
  const rasterLayer = useRef<L.LayerGroup>(L.layerGroup());
  const overlayLayer = useRef<L.ImageOverlay | null>(null);
  const fittedFor = useRef('');
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  // актуальные callbacks без пересоздания карты
  const cb = useRef({ onSelect, onMapClick, onDraftChange, drawing, draft });
  cb.current = { onSelect, onMapClick, onDraftChange, drawing, draft };

  // init
  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: false, scrollWheelZoom: false, zoomSnap: 0.25, preferCanvas: true }).setView(center ?? [42.87, 74.59], center ? 11 : 12);
    map.current = m;
    L.control.attribution({ prefix: false }).addTo(m);
    m.createPane('ndviRasterPane').style.zIndex = '350';
    polys.current.addTo(m);
    rasterLayer.current.addTo(m);
    draftLayer.current.addTo(m);
    locationLayer.current.addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => {
      if (cb.current.drawing) cb.current.onDraftChange?.([...cb.current.draft, [e.latlng.lat, e.latlng.lng]]);
      else cb.current.onMapClick?.(e.latlng.lat, e.latlng.lng);
    });
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; tiles.current = null; };
  }, []);

  const locateMe = () => {
    if (!navigator.geolocation) {
      setLocationError('Your browser does not support geolocation.');
      return;
    }

    setLocationError('');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        const { latitude, longitude } = coords;
        const point: LatLng = [latitude, longitude];
        locationLayer.current.clearLayers();
        L.circle(point, {
          radius: Math.max(coords.accuracy, 20),
          color: '#1688ff',
          weight: 1,
          fillColor: '#1688ff',
          fillOpacity: 0.12,
        }).addTo(locationLayer.current);
        L.circleMarker(point, {
          radius: 7,
          color: '#fff',
          weight: 3,
          fillColor: '#1688ff',
          fillOpacity: 1,
        }).bindTooltip(t('Your location')).addTo(locationLayer.current);
        map.current?.flyTo(point, Math.max(map.current.getZoom(), 15), { duration: 0.6 });
        cb.current.onMapClick?.(latitude, longitude);
      },
      error => {
        setLocating(false);
        setLocationError(error.code === error.PERMISSION_DENIED
          ? 'Location permission was denied. Allow location access in your browser.'
          : error.code === error.TIMEOUT
            ? 'Location request timed out. Try again.'
            : 'Could not determine your location. Check GPS and network.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  };

  const showMyDistrict = () => {
    const m = map.current;
    if (!m || fields.length === 0) return;
    const bounds = L.latLngBounds(fields.flatMap(f => polygonsOf(f).flatMap(polygon => polygon[0] ?? [])));
    if (bounds.isValid()) m.flyToBounds(bounds, { padding: [24, 24], maxZoom: 12, duration: 0.6 });
  };

  // tiles
  useEffect(() => {
    const m = map.current; if (!m) return;
    tiles.current?.remove();
    tiles.current = L.tileLayer(satellite ? SAT : OSM, {
      maxZoom: 19,
      attribution: satellite ? 'Imagery © Esri' : '© OpenStreetMap',
    }).addTo(m);
    tiles.current.bringToBack();
  }, [satellite]);

  // polygons
  useEffect(() => {
    const m = map.current; if (!m) return;
    polys.current.clearLayers();
    if (!fields.length) fittedFor.current = '';
    fields.forEach(f => {
      const sel = f.id === selectedId;
      const hasRaster = layer === 'ndvi' && rasterOverlays.some(item => item.fieldId === f.id);
      polygonsOf(f).forEach(polygon => {
        const p = L.polygon(polygon, {
          color: sel ? '#111' : '#2f5d3c', weight: sel ? 3 : 1.2, fillColor: layerColor(f, layer), fillOpacity: hasRaster ? 0 : satellite ? 0.45 : 0.7,
        });
        const tip = document.createElement('div');
        const b = document.createElement('b'); b.textContent = td(f.name); tip.append(b, document.createElement('br'), `${td(f.crop)} · ${layerValue(f, layer)}`);
        p.bindTooltip(tip, { sticky: true });
        p.on('click', ev => { if (!cb.current.drawing) { L.DomEvent.stopPropagation(ev); cb.current.onSelect?.(f.id); } });
        polys.current.addLayer(p);
      });
    });
    // Вписываем участки в экран при первом появлении и по сигналу fitSignal; при догрузке страниц карту не дёргаем
    const key = fitSignal === undefined ? 'initial' : `signal:${fitSignal}`;
    if (fields.length && fittedFor.current !== key) {
      fittedFor.current = key;
      m.invalidateSize();
      m.fitBounds(L.latLngBounds(fields.flatMap(f => polygonsOf(f).flatMap(polygon => polygon[0] ?? []))), { padding: [16, 16] });
    }
  }, [fields, selectedId, layer, satellite, fitSignal, rasterOverlays]);

  // zoom to selected
  useEffect(() => {
    const m = map.current; if (!m || !zoomToSelected) return;
    const f = fields.find(x => x.id === selectedId);
    if (f) m.flyToBounds(boundsOf(f), { padding: [30, 30], maxZoom: 15, duration: 0.5 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, zoomToSelected]);

  // draft polygon
  useEffect(() => {
    const g = draftLayer.current; g.clearLayers();
    if (draft.length >= 3) L.polygon(draft, { color: '#1d4632', weight: 2, dashArray: '6 4', fillColor: '#2f7d52', fillOpacity: 0.25 }).addTo(g);
    else if (draft.length === 2) L.polyline(draft, { color: '#1d4632', weight: 2, dashArray: '6 4' }).addTo(g);
    draft.forEach(p => L.circleMarker(p, { radius: 5, color: '#1d4632', fillColor: '#fff', fillOpacity: 1, weight: 2 }).addTo(g));
  }, [draft]);

  // cursor + overlay
  useEffect(() => { if (el.current) el.current.style.cursor = drawing || onMapClick ? 'crosshair' : ''; }, [drawing, onMapClick]);
  useEffect(() => {
    const m = map.current; if (!m) return;
    overlayLayer.current?.remove(); overlayLayer.current = null;
    if (overlay) {
      overlayLayer.current = L.imageOverlay(overlay.url, overlay.bounds, { opacity: overlay.opacity ?? 0.85 }).addTo(m);
    }
  }, [overlay]);
  useEffect(() => {
    rasterLayer.current.clearLayers();
    if (layer !== 'ndvi') return;
    rasterOverlays.forEach(item => {
      L.imageOverlay(item.url, item.bounds, {
        pane: 'ndviRasterPane',
        opacity: 1,
        interactive: false,
      }).addTo(rasterLayer.current);
    });
  }, [layer, rasterOverlays]);

  return (
    <div className="map-shell" style={{ height }}>
      <div ref={el} className={`map ${className ?? ''}`} style={{ height: '100%' }} role="application" aria-label={t('Field map')} />
      {showDistrictButton && (
        <button
          className="map-district-button"
          type="button"
          onClick={showMyDistrict}
          disabled={fields.length === 0}
          aria-label={t('Show my district')}
          title={t('Show my district')}
        >
          <Icon name="fields" size={16} />
          {t('My district')}
        </button>
      )}
      {showLocationButton && (
        <>
          {locationError && <div className="map-location-error" role="alert">{t(locationError)}</div>}
          <button
            className="map-location-button"
            type="button"
            onClick={locateMe}
            disabled={locating}
            aria-label={t(locating ? 'Finding your location…' : 'Show my location')}
            title={t(locating ? 'Finding your location…' : 'Show my location')}
          >
            <Icon name="location" size={20} />
          </button>
        </>
      )}
    </div>
  );
}

export function MapLegend({ layer = 'moisture' }: { layer?: Layer }) {
  if (layer === 'ndvi') {
    return (
      <div className="legend ndvi-legend" aria-label={t('NDVI color scale')}>
        <span>-1</span>
        <div className="ndvi-gradient" role="img" aria-label={t('Low NDVI to high NDVI')} />
        <span>+1</span>
        <span><i style={{ background: NO_DATA_COLOR }} />{t('No data')}</span>
      </div>
    );
  }

  return (
    <div className="legend">
      {layerLegend(layer).map(l => (
        <span key={l.label}><i style={{ background: l.color }} />{l.label}</span>
      ))}
    </div>
  );
}
