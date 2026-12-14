"""Расчёт NDVI по участку из каналов B04, B08, SCL и dataMask."""

import numpy as np
import rasterio
from rasterio.enums import ColorInterp
from rasterio.features import geometry_mask
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds

# Классы Scene Classification Layer, по которым NDVI не считаем: нет данных,
# дефект, тень облака, облака (средняя/высокая вероятность), перистые, снег.
SCL_INVALID = (0, 1, 3, 8, 9, 10, 11)
NDVI_COLOR_STOPS = (
    (-1.0, (165, 0, 38)),
    (0.0, (244, 109, 67)),
    (0.2, (253, 174, 97)),
    (0.4, (254, 224, 139)),
    (0.6, (217, 239, 139)),
    (0.8, (102, 189, 99)),
    (1.0, (0, 104, 55)),
)


def area_mask(geometry: dict, bbox: list[float], width: int, height: int) -> np.ndarray:
    """True для пикселей, центр которых лежит внутри геометрии."""
    return geometry_mask(
        [geometry],
        out_shape=(height, width),
        transform=from_bounds(*bbox, width, height),
        invert=True,
    )


def compute(bands_tiff: bytes, bbox: list[float], inside: np.ndarray, tags: dict):
    """(GeoTIFF с NDVI, метрики) либо None, если на участке нет ни одного валидного пикселя.

    Пиксели вне участка и непригодные пиксели записываются как NaN.
    valid_pixel_share = валидные пиксели / все пиксели участка.
    """
    with MemoryFile(bands_tiff) as src_file, src_file.open() as src:
        if src.count != 4 or src.shape != inside.shape:
            raise ValueError(f"unexpected raster: {src.count} bands, shape {src.shape}")
        red, nir, scl, data_mask = src.read().astype("float32")

    total = red + nir
    valid = (
        inside
        & (data_mask > 0)
        & ~np.isin(scl, SCL_INVALID)
        & np.isfinite(total)
        & (total > 0)
    )
    if not valid.any():
        return None

    ndvi = np.full(red.shape, np.nan, dtype="float32")
    ndvi[valid] = (nir[valid] - red[valid]) / total[valid]
    values = ndvi[valid]
    stats = {
        "ndvi_mean": round(float(values.mean(dtype="float64")), 6),
        "ndvi_min": round(float(values.min()), 6),
        "ndvi_max": round(float(values.max()), 6),
        "valid_pixel_share": round(float(valid.sum() / inside.sum()), 6),
    }

    height, width = ndvi.shape
    with MemoryFile() as out_file:
        with out_file.open(
            driver="GTiff",
            width=width,
            height=height,
            count=1,
            dtype="float32",
            crs="EPSG:4326",
            transform=from_bounds(*bbox, width, height),
            nodata=np.nan,
            compress=rasterio.enums.Compression.deflate.value,
        ) as dst:
            dst.write(ndvi, 1)
            dst.update_tags(**tags)
        return out_file.read(), stats


def preview_png(ndvi_tiff: bytes) -> bytes:
    """Colorize the per-pixel NDVI raster; invalid and out-of-parcel pixels stay transparent."""
    with MemoryFile(ndvi_tiff) as src_file, src_file.open() as src:
        values = src.read(1)

    valid = np.isfinite(values)
    clipped = np.clip(np.where(valid, values, 0), -1, 1)
    rgba = np.zeros((4, *values.shape), dtype="uint8")
    stop_values = np.array([stop[0] for stop in NDVI_COLOR_STOPS])
    for channel in range(3):
        stops = np.array([stop[1][channel] for stop in NDVI_COLOR_STOPS])
        rgba[channel] = np.interp(clipped, stop_values, stops).astype("uint8")
    rgba[3, valid] = 230

    height, width = values.shape
    with MemoryFile() as preview_file:
        with preview_file.open(
            driver="PNG",
            width=width,
            height=height,
            count=4,
            dtype="uint8",
        ) as dst:
            dst.write(rgba)
            dst.colorinterp = (
                ColorInterp.red,
                ColorInterp.green,
                ColorInterp.blue,
                ColorInterp.alpha,
            )
        return preview_file.read()
