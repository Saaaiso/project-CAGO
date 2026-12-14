from datetime import UTC, datetime

import numpy as np
import pytest
from rasterio.enums import ColorInterp
from rasterio.io import MemoryFile

import ndvi
import sentinel_worker as sw
from common import JobError

BBOX = [74.0, 42.0, 74.01, 42.01]
PARAMS = {
    "bbox": BBOX,
    "date_from": "2026-12-01",
    "date_to": "2026-12-12",
    "width": 4,
    "height": 1,
}
FOOTPRINT = {
    "type": "Polygon",
    "coordinates": [[[73, 41], [75, 41], [75, 43], [73, 43], [73, 41]]],
}


def bands(red, nir, scl, mask):
    data = np.array([[red], [nir], [scl], [mask]], dtype="float32")
    with MemoryFile() as f:
        with f.open(
            driver="GTiff", width=data.shape[2], height=1, count=4, dtype="float32"
        ) as dst:
            dst.write(data)
        return f.read()


def test_ndvi_formula_and_masking():
    # пиксели: валидный, валидный, облако, нет данных
    raw = bands([0.1, 0.2, 0.1, 0.1], [0.5, 0.2, 0.5, 0.5], [4, 5, 9, 4], [1, 1, 1, 0])
    tiff, stats = ndvi.compute(raw, BBOX, np.ones((1, 4), bool), {})
    assert stats == pytest.approx(
        {
            "ndvi_mean": 1 / 3,
            "ndvi_min": 0.0,
            "ndvi_max": 2 / 3,
            "valid_pixel_share": 0.5,
        },
        abs=1e-6,
    )
    with MemoryFile(tiff) as f, f.open() as src:
        assert src.crs.to_epsg() == 4326
        assert list(src.bounds) == pytest.approx(BBOX)
        assert np.isnan(src.read(1)[0, 2:]).all()

    preview = ndvi.preview_png(tiff)
    with MemoryFile(preview) as f, f.open() as src:
        assert src.count == 4
        assert src.colorinterp[-1] == ColorInterp.alpha
        assert src.read(4)[0, 0] == 230
        assert src.read(4)[0, 2:].tolist() == [0, 0]
        assert not np.array_equal(
            src.read([1, 2, 3])[:, 0, 0], src.read([1, 2, 3])[:, 0, 1]
        )


def test_pixels_outside_parcel_are_not_counted():
    raw = bands([0.1] * 4, [0.5] * 4, [4] * 4, [1] * 4)
    inside = np.array([[True, False, False, False]])
    assert ndvi.compute(raw, BBOX, inside, {})[1]["valid_pixel_share"] == 1.0


@pytest.mark.parametrize(
    "patch",
    [
        {"bbox": [1, 2, 0, 3]},
        {"date_to": "2026-11-01"},
        {"product": "rgb"},
        {"width": 0},
    ],
)
def test_invalid_params(patch):
    with pytest.raises(JobError) as error:
        sw.handle("job", PARAMS | patch, conn=None)
    assert error.value.code == "INVALID_PARAMS"


def scene(day):
    return sw.Scene(f"S2_{day}", datetime(2026, 12, day, 6, tzinfo=UTC), 5.0, FOOTPRINT)


def test_no_scene(monkeypatch):
    monkeypatch.setattr(sw, "find_scenes", lambda p, area: [])
    with pytest.raises(JobError) as error:
        sw.handle("job", PARAMS, conn=None)
    assert error.value.code == "NO_SCENE_FOUND"


def test_cloudy_newest_scene_falls_back_to_older(monkeypatch):
    cloudy = bands([0.1] * 4, [0.5] * 4, [9] * 4, [1] * 4)
    clear = bands([0.1] * 4, [0.5] * 4, [4] * 4, [1] * 4)
    monkeypatch.setattr(sw, "find_scenes", lambda p, area: [scene(10), scene(5)])
    monkeypatch.setattr(
        sw, "fetch_bands", lambda p, s: cloudy if s.acquired_at.day == 10 else clear
    )
    monkeypatch.setattr(
        sw.storage_worker, "upload_bytes", lambda key, *_: {"object_key": key}
    )
    outcome = sw.handle("job", PARAMS, conn=None)
    assert outcome.result["external_id"] == "S2_5"
    assert outcome.result["observation"]["observed_on"] == "2026-12-05"
    assert outcome.result["asset"]["object_key"] == "results/job/ndvi.tiff"
    assert outcome.result["preview_asset"]["object_key"] == "results/job/ndvi.png"
    assert outcome.save is None  # без parcel_id наблюдение не пишем


def test_catalog_filters_sorts_and_paginates(monkeypatch):
    def feature(day, cloud, geometry=FOOTPRINT):
        return {
            "id": f"S2_{day}",
            "geometry": geometry,
            "properties": {
                "datetime": f"2026-12-{day:02}T06:00:00Z",
                "eo:cloud_cover": cloud,
            },
        }

    far = {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]}
    pages = iter(
        [
            {
                "features": [feature(3, 1), feature(9, 80), feature(8, 1, far)],
                "context": {"next": 3},
            },
            {"features": [feature(7, 2)], "context": {}},
        ]
    )

    class Response:
        def json(self):
            return next(pages)

    monkeypatch.setattr(sw, "_post", lambda *a, **k: Response())
    p = sw.SentinelParams.model_validate(PARAMS)
    assert [s.external_id for s in sw.find_scenes(p, sw.box(*BBOX))] == ["S2_7", "S2_3"]
