import os
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Literal

import requests
from psycopg.types.json import Json
from pydantic import BaseModel, Field, ValidationError, model_validator
from requests.adapters import HTTPAdapter
from shapely.errors import GEOSException
from shapely.geometry import box, mapping, shape
from urllib3.util.retry import Retry

import ndvi
import storage_worker
from common import JobError

CLIENT_ID = os.environ["CDSE_CLIENT_ID"]
CLIENT_SECRET = os.environ["CDSE_CLIENT_SECRET"]

TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
CATALOG_URL = "https://sh.dataspace.copernicus.eu/api/v1/catalog/1.0.0/search"
PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process"

PROVIDER = "sentinel-2"
# Сколько самых свежих сцен проверить, если участок на них полностью закрыт облаками.
# Вместе с таймаутами это держит задание короче JOB_STALE_MS.
MAX_SCENE_ATTEMPTS = 5

EVALSCRIPT = """
//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B04", "B08", "SCL", "dataMask"] }],
    output: { bands: 4, sampleType: "FLOAT32" }
  };
}
function evaluatePixel(s) {
  return [s.B04, s.B08, s.SCL, s.dataMask];
}
"""

# Повторяем только временные отказы. Retry-After не используем: Sentinel Hub
# может присылать его в миллисекундах, а urllib3 читает секунды.
_http = requests.Session()
_http.mount(
    "https://",
    HTTPAdapter(
        max_retries=Retry(
            total=3,
            connect=3,
            read=0,
            status=3,
            backoff_factor=2,
            status_forcelist=(429, 500, 502, 503, 504),
            allowed_methods=None,
            respect_retry_after_header=False,
            raise_on_status=False,
        )
    ),
)

_token = {"value": None, "expires_at": 0}


class SentinelParams(BaseModel):
    """Формат platform.job.params для sentinel.fetch_tile."""

    # None только у ручного запроса по bbox (POST /api/v1/jobs/sentinel-tile)
    parcel_id: uuid.UUID | None = None
    bbox: list[float] = Field(
        min_length=4, max_length=4
    )  # [lon_min, lat_min, lon_max, lat_max]
    date_from: date
    date_to: date
    product: Literal["ndvi"] = "ndvi"  # планировщик Backend это поле не присылает
    max_cloud: int = Field(30, ge=0, le=100)
    width: int = Field(512, ge=1, le=2500)
    height: int = Field(512, ge=1, le=2500)

    @model_validator(mode="after")
    def check_ranges(self):
        west, south, east, north = self.bbox
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            raise ValueError(
                "bbox must be [lon_min, lat_min, lon_max, lat_max] in EPSG:4326"
            )
        if self.date_from > self.date_to:
            raise ValueError("date_from must not be after date_to")
        return self


@dataclass
class Scene:
    external_id: str
    acquired_at: datetime
    cloud_cover: float
    footprint: dict


@dataclass
class Outcome:
    """result идёт в platform.job.result; save пишет наблюдение в той же транзакции."""

    result: dict
    save: Callable | None = None


def get_token() -> str:
    if _token["value"] and time.time() < _token["expires_at"] - 30:
        return _token["value"]
    resp = _http.post(
        TOKEN_URL,
        data={
            "grant_type": "client_credentials",
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
        },
        timeout=30,
    )
    resp.raise_for_status()
    data = resp.json()
    _token["value"] = data["access_token"]
    _token["expires_at"] = time.time() + data["expires_in"]
    return _token["value"]


def _post(url: str, body: dict, timeout: int) -> requests.Response:
    try:
        resp = _http.post(
            url,
            json=body,
            headers={"Authorization": f"Bearer {get_token()}"},
            timeout=timeout,
        )
        resp.raise_for_status()
    except requests.RequestException as e:
        detail = e.response.text[:300] if e.response is not None else ""
        raise JobError(
            "SOURCE_UNAVAILABLE", f"Copernicus request failed: {e} {detail}".strip()
        ) from e
    return resp


def find_scenes(p: SentinelParams, area) -> list[Scene]:
    """Сцены L2A за период с облачностью <= max_cloud, целиком покрывающие area. Свежие первыми."""
    body = {
        "collections": ["sentinel-2-l2a"],
        "bbox": p.bbox,
        "datetime": f"{p.date_from}T00:00:00Z/{p.date_to}T23:59:59Z",
        "filter": f"eo:cloud_cover <= {p.max_cloud}",
        "filter-lang": "cql2-text",
        "limit": 100,
    }
    scenes = []
    while True:
        try:
            page = _post(CATALOG_URL, body, timeout=30).json()
            for feature in page["features"]:
                props = feature["properties"]
                cloud = props.get("eo:cloud_cover")
                if cloud is None or cloud > p.max_cloud:
                    continue
                if not shape(feature["geometry"]).covers(area):
                    continue
                scenes.append(
                    Scene(
                        external_id=feature["id"],
                        acquired_at=datetime.fromisoformat(
                            props["datetime"]
                        ).astimezone(UTC),
                        cloud_cover=round(float(cloud), 2),
                        footprint=feature["geometry"],
                    )
                )
        except (KeyError, TypeError, ValueError, GEOSException) as e:
            raise JobError(
                "SOURCE_UNAVAILABLE", f"Unexpected catalog response: {e!r}"
            ) from e

        next_page = page.get("context", {}).get("next")
        if next_page is None:
            break
        body["next"] = next_page

    return sorted(
        scenes, key=lambda s: (-s.acquired_at.timestamp(), s.cloud_cover, s.external_id)
    )


def fetch_bands(p: SentinelParams, scene: Scene) -> bytes:
    """TIFF с каналами B04, B08, SCL, dataMask только за момент съёмки выбранной сцены."""
    second = timedelta(seconds=1)
    body = {
        "input": {
            "bounds": {
                "bbox": p.bbox,
                "properties": {"crs": "http://www.opengis.net/def/crs/EPSG/0/4326"},
            },
            "data": [
                {
                    "type": "sentinel-2-l2a",
                    "dataFilter": {
                        "timeRange": {
                            "from": f"{scene.acquired_at - second:%Y-%m-%dT%H:%M:%SZ}",
                            "to": f"{scene.acquired_at + second:%Y-%m-%dT%H:%M:%SZ}",
                        },
                        "maxCloudCoverage": p.max_cloud,
                    },
                    "processing": {"upsampling": "NEAREST", "downsampling": "NEAREST"},
                }
            ],
        },
        "output": {
            "width": p.width,
            "height": p.height,
            "responses": [{"identifier": "default", "format": {"type": "image/tiff"}}],
        },
        "evalscript": EVALSCRIPT,
    }
    return _post(PROCESS_URL, body, timeout=120).content


def load_parcel_geometry(conn, parcel_id: uuid.UUID) -> dict:
    row = conn.execute(
        "SELECT ST_AsGeoJSON(geom)::jsonb FROM land.parcel WHERE id = %s AND NOT is_deleted",
        (parcel_id,),
    ).fetchone()
    if row is None:
        raise JobError("PARCEL_NOT_FOUND", f"Parcel {parcel_id} not found")
    return row[0]


def save_observation(conn, parcel_id: uuid.UUID, scene: Scene, stats: dict):
    """Идемпотентно: сцена уникальна по (provider, external_id),
    наблюдение по (parcel_id, observed_on, scene_id)."""
    # footprint в схеме типа Polygon: составной контур не сохраняем
    scene_id = conn.execute(
        """
        INSERT INTO monitoring.satellite_scene
               (provider, external_id, acquired_at, cloud_cover, footprint, status)
        SELECT %s, %s, %s, %s,
               CASE WHEN ST_NumGeometries(g) = 1 THEN ST_GeometryN(g, 1) END,
               'processed'
          FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON(%s::jsonb::text), 4326) AS g) f
        ON CONFLICT (provider, external_id)
        DO UPDATE SET cloud_cover = EXCLUDED.cloud_cover, status = 'processed'
        RETURNING id
        """,
        (
            PROVIDER,
            scene.external_id,
            scene.acquired_at,
            scene.cloud_cover,
            Json(scene.footprint),
        ),
    ).fetchone()[0]

    conn.execute(
        """
        INSERT INTO monitoring.parcel_observation
               (parcel_id, observed_on, scene_id, ndvi_mean, ndvi_min, ndvi_max, valid_pixel_share)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (parcel_id, observed_on, scene_id)
        DO UPDATE SET ndvi_mean = EXCLUDED.ndvi_mean, ndvi_min = EXCLUDED.ndvi_min,
                      ndvi_max = EXCLUDED.ndvi_max,
                      valid_pixel_share = EXCLUDED.valid_pixel_share
        """,
        (
            parcel_id,
            scene.acquired_at.date(),
            scene_id,
            stats["ndvi_mean"],
            stats["ndvi_min"],
            stats["ndvi_max"],
            stats["valid_pixel_share"],
        ),
    )


def handle(job_id: str, params: dict, conn) -> Outcome:
    """Обработчик задания: один участок на одно задание."""
    try:
        p = SentinelParams.model_validate(params)
    except ValidationError as e:
        details = "; ".join(
            f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors()
        )
        raise JobError("INVALID_PARAMS", details) from e

    geometry = (
        load_parcel_geometry(conn, p.parcel_id)
        if p.parcel_id
        else mapping(box(*p.bbox))
    )
    inside = ndvi.area_mask(geometry, p.bbox, p.width, p.height)
    if not inside.any():
        raise JobError(
            "INVALID_PARAMS",
            "No pixel of the requested size falls inside the parcel; check bbox",
        )

    scenes = find_scenes(p, shape(geometry))
    for scene in scenes[:MAX_SCENE_ATTEMPTS]:
        acquired_at = f"{scene.acquired_at:%Y-%m-%dT%H:%M:%SZ}"
        raw = fetch_bands(p, scene)
        try:
            computed = ndvi.compute(
                raw,
                p.bbox,
                inside,
                tags={
                    "provider": PROVIDER,
                    "external_id": scene.external_id,
                    "acquired_at": acquired_at,
                    "cloud_cover": str(scene.cloud_cover),
                },
            )
        except (ValueError, OSError) as e:  # ошибки чтения rasterio наследуют OSError
            raise JobError(
                "SOURCE_UNAVAILABLE", f"Unreadable raster from Copernicus: {e}"
            ) from e
        if computed is None:
            continue  # над участком сплошные облака/снег/нет данных
        tiff, stats = computed

        # ключ зависит только от job_id: повторный запуск перезапишет тот же объект
        asset = storage_worker.upload_bytes(
            f"results/{job_id}/ndvi.tiff", tiff, "image/tiff"
        )
        preview = storage_worker.upload_bytes(
            f"results/{job_id}/ndvi.png",
            ndvi.preview_png(tiff),
            "image/png",
        )
        result = {
            "product": p.product,
            "parcel_id": str(p.parcel_id) if p.parcel_id else None,
            "provider": PROVIDER,
            "external_id": scene.external_id,
            "acquired_at": acquired_at,
            "cloud_cover": scene.cloud_cover,
            "observation": {
                "observed_on": scene.acquired_at.date().isoformat(),
                **stats,
            },
            "asset": asset,
            "preview_asset": preview,
        }
        save = None
        if p.parcel_id:

            def save(tx, scene=scene, stats=stats):
                save_observation(tx, p.parcel_id, scene, stats)

        return Outcome(result, save)

    checked = min(len(scenes), MAX_SCENE_ATTEMPTS)
    reason = (
        f"{checked} newest scene(s) have no valid pixels over the parcel"
        if scenes
        else "no scene covers the parcel within the period and cloud limit"
    )
    raise JobError("NO_SCENE_FOUND", f"No suitable Sentinel-2 scene: {reason}")
