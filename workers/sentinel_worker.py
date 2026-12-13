import os
import time
import uuid

import requests
from pydantic import BaseModel, Field, ValidationError

import storage_worker
from common import JobError

CLIENT_ID = os.environ["CDSE_CLIENT_ID"]
CLIENT_SECRET = os.environ["CDSE_CLIENT_SECRET"]

TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process"

EVALSCRIPT = """
//VERSION=3
function setup() {
  return { input: ["B04", "B03", "B02"], output: { bands: 3 } };
}
function evaluatePixel(s) {
  return [2.5 * s.B04, 2.5 * s.B03, 2.5 * s.B02];
}
"""

_token = {"value": None, "expires_at": 0}


class SentinelParams(BaseModel):
    """Формат platform.job.params для этого типа. Согласовать с Backend."""
    bbox: list[float] = Field(min_length=4, max_length=4)   # [lon_min, lat_min, lon_max, lat_max]
    date_from: str
    date_to: str
    max_cloud: int = 30
    width: int = 512
    height: int = 512


def get_token() -> str:
    if _token["value"] and time.time() < _token["expires_at"] - 30:
        return _token["value"]
    resp = requests.post(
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


def fetch_tile(p: SentinelParams) -> bytes:
    body = {
        "input": {
            "bounds": {
                "bbox": p.bbox,
                "properties": {"crs": "http://www.opengis.net/def/crs/EPSG/0/4326"},
            },
            "data": [{
                "type": "sentinel-2-l2a",
                "dataFilter": {
                    "timeRange": {
                        "from": f"{p.date_from}T00:00:00Z",
                        "to": f"{p.date_to}T23:59:59Z",
                    },
                    "maxCloudCoverage": p.max_cloud,
                    "mosaickingOrder": "leastCC",
                },
            }],
        },
        "output": {
            "width": p.width,
            "height": p.height,
            "responses": [{"identifier": "default", "format": {"type": "image/tiff"}}],
        },
        "evalscript": EVALSCRIPT,
    }
    try:
        resp = requests.post(
            PROCESS_URL,
            json=body,
            headers={"Authorization": f"Bearer {get_token()}"},
            timeout=120,
        )
        resp.raise_for_status()
    except requests.RequestException as e:
        raise JobError("SOURCE_UNAVAILABLE", f"Copernicus request failed: {e}") from e
    return resp.content


def handle(job_id: str, params: dict) -> dict:
    """Обработчик задания. Возвращает значение для platform.job.result."""
    try:
        p = SentinelParams.model_validate(params)
    except ValidationError as e:
        details = "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors())
        raise JobError("INVALID_PARAMS", details) from e

    data = fetch_tile(p)

    # ключ генерируем сами, без пользовательских имён
    object_key = f"results/{job_id}/{uuid.uuid4()}.tiff"
    obj = storage_worker.upload_bytes(object_key, data, "image/tiff")
    return {"outputs": [obj]}