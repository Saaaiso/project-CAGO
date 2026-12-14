import os
from datetime import date

import psycopg
import requests
from psycopg.types.json import Jsonb

WFS_URL = "https://agromap.gov.kg/geoserver/wfs"
WFS_BBOX = "74.39,42.89,74.40,42.91"
ADMIN_UNIT_ID = "00000000-0000-7000-8000-000000000003"
ARABLE_CATEGORY_ID = 1
CROP_QUOTAS = {
    "Alfalfa": 31,
    "Barley": 7,
    "Beet": 1,
    "Corn": 2,
    "Soy": 3,
    "Wheat": 6,
}


def fetch_sample() -> list[dict]:
    response = requests.get(
        WFS_URL,
        params={
            "service": "WFS",
            "version": "1.0.0",
            "request": "GetFeature",
            "typeName": "agromap:contours_main",
            "outputFormat": "application/json",
            "maxFeatures": 200,
            "bbox": WFS_BBOX,
        },
        timeout=30,
    )
    response.raise_for_status()
    features = response.json()["features"]
    eligible = [
        feature
        for feature in features
        if int(feature["properties"].get("dst", -1)) == 16
        and int(feature["properties"].get("year", -1)) == 2022
        and 0 < float(feature["properties"].get("area", 0)) <= 5
    ]

    sample = []
    for crop, quota in CROP_QUOTAS.items():
        group = sorted(
            (
                feature
                for feature in eligible
                if feature["properties"].get("prd_clt_n") == crop
            ),
            key=lambda feature: int(feature["properties"]["id"]),
        )
        if len(group) < quota:
            raise RuntimeError(
                f"AgroMap returned only {len(group)} eligible {crop} contours; {quota} required."
            )
        indexes = (
            [round(i * (len(group) - 1) / (quota - 1)) for i in range(quota)]
            if quota > 1
            else [len(group) // 2]
        )
        sample.extend(group[index] for index in indexes)

    sample.sort(key=lambda feature: int(feature["properties"]["id"]))
    if len(sample) != 50:
        raise RuntimeError(f"Expected 50 AgroMap contours, got {len(sample)}.")
    return sample


def current_growing_season(today: date) -> tuple[int, str, str]:
    year = today.year if today.month >= 11 else today.year - 1
    return year, f"{year}-04-01", f"{year}-10-31"


def main() -> None:
    connection = psycopg.connect(
        host=os.environ["PG_HOST"],
        dbname=os.environ["POSTGRES_DB"],
        user=os.environ["POSTGRES_USER"],
        password=os.environ["POSTGRES_PASSWORD"],
        autocommit=True,
    )
    try:
        if (
            connection.execute(
                "SELECT count(*) FROM org.admin_unit WHERE id = %s AND NOT is_deleted",
                (ADMIN_UNIT_ID,),
            ).fetchone()[0]
            != 1
        ):
            raise RuntimeError("The Sokuluk development admin unit is missing.")
        if (
            connection.execute(
                "SELECT count(*) FROM ref.land_category WHERE id = %s",
                (ARABLE_CATEGORY_ID,),
            ).fetchone()[0]
            != 1
        ):
            raise RuntimeError("The arable land category is missing.")

        stored_count = connection.execute(
            """
            SELECT count(*)
            FROM land.parcel
            WHERE attrs->>'data_source' = 'agromap.gov.kg'
              AND attrs->>'source_layer' = 'contours_main'
              AND NOT is_deleted
            """
        ).fetchone()[0]
        sample = fetch_sample() if stored_count < 50 else None
        today = date.today()
        season_year, date_from, date_to = current_growing_season(today)
        batch_id = f"sokuluk-ndvi-{season_year}"
        imported = 0

        with connection.transaction():
            connection.execute(
                """
                UPDATE land.parcel
                SET status = 'archived', is_deleted = TRUE
                WHERE attrs->>'data_source' = 'synthetic_demo' AND NOT is_deleted
                """
            )

            if sample is not None:
                for sequence, feature in enumerate(sample, start=1):
                    properties = feature["properties"]
                    source_id = str(properties["id"])
                    code = f"SOK-{sequence:03d}"
                    name = f"Поле {sequence:03d}"
                    attrs = {
                        "data_source": "agromap.gov.kg",
                        "source_layer": "contours_main",
                        "source_feature_id": int(source_id),
                        "source_year": int(properties["year"]),
                        "source_region_code": int(properties["dst"]),
                        "cropName": properties["prd_clt_n"],
                        "displayCode": code,
                        "displayName": name,
                        "sourceAreaHa": float(properties["area"]),
                        "source_url": "https://agromap.gov.kg/map?lat=42.89804&lng=74.39539&z=10.87",
                        "boundary_note": "Сельскохозяйственный контур 2022 года; не является кадастровой выпиской",
                    }
                    existing = connection.execute(
                        """
                        SELECT id, is_deleted
                        FROM land.parcel
                        WHERE attrs->>'data_source' = 'agromap.gov.kg'
                          AND attrs->>'source_layer' = 'contours_main'
                          AND attrs->>'source_feature_id' = %s
                        """,
                        (source_id,),
                    ).fetchone()
                    if existing:
                        if existing[1]:
                            raise RuntimeError(
                                f"Source contour {source_id} is already deleted."
                            )
                        connection.execute(
                            """
                            UPDATE land.parcel
                            SET attrs = attrs || %s
                            WHERE id = %s
                            """,
                            (
                                Jsonb({"displayCode": code, "displayName": name}),
                                existing[0],
                            ),
                        )
                    else:
                        geometry = feature["geometry"]
                        if geometry["type"] not in ("Polygon", "MultiPolygon"):
                            raise RuntimeError(
                                f"Unsupported geometry type for source contour {source_id}."
                            )
                        connection.execute(
                            """
                            INSERT INTO land.parcel
                                (admin_unit_id, category_id, geom, area_ha, status, attrs)
                            VALUES
                                (%s, %s,
                                 ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s::text), 4326)),
                                 0, 'draft', %s)
                            """,
                            (
                                ADMIN_UNIT_ID,
                                ARABLE_CATEGORY_ID,
                                Jsonb(geometry),
                                Jsonb(attrs),
                            ),
                        )
                        imported += 1

            parcels = connection.execute(
                """
                SELECT id,
                       ARRAY[
                           ST_XMin(ST_Envelope(geom)), ST_YMin(ST_Envelope(geom)),
                           ST_XMax(ST_Envelope(geom)), ST_YMax(ST_Envelope(geom))
                       ]::float8[] AS bbox,
                       attrs->>'source_feature_id' AS source_feature_id
                FROM land.parcel
                WHERE attrs->>'data_source' = 'agromap.gov.kg'
                  AND attrs->>'source_layer' = 'contours_main'
                  AND NOT is_deleted
                ORDER BY (attrs->>'source_feature_id')::integer
                """
            ).fetchall()
            if len(parcels) != 50:
                raise RuntimeError(
                    f"Expected 50 active AgroMap contours, found {len(parcels)}."
                )

            jobs_created = 0
            jobs_reused = 0
            for parcel_id, bbox, _source_feature_id in parcels:
                existing = connection.execute(
                    """
                    SELECT id, params
                    FROM platform.job
                    WHERE type = 'sentinel.fetch_tile'
                      AND params->>'parcel_id' = %s
                      AND params->>'date_from' = %s
                      AND params->>'date_to' = %s
                    ORDER BY created_at
                    LIMIT 1
                    """,
                    (str(parcel_id), date_from, date_to),
                ).fetchone()
                if existing:
                    params = dict(existing[1])
                    params["demo_batch"] = batch_id
                    connection.execute(
                        "UPDATE platform.job SET params = %s WHERE id = %s",
                        (Jsonb(params), existing[0]),
                    )
                    jobs_reused += 1
                    continue

                job_id = connection.execute(
                    """
                    INSERT INTO platform.job (type, status, params)
                    VALUES ('sentinel.fetch_tile', 'queued', %s)
                    RETURNING id
                    """,
                    (
                        Jsonb(
                            {
                                "parcel_id": str(parcel_id),
                                "bbox": bbox,
                                "date_from": date_from,
                                "date_to": date_to,
                                "max_cloud": 50,
                                "width": 512,
                                "height": 512,
                                "demo_batch": batch_id,
                            }
                        ),
                    ),
                ).fetchone()[0]
                connection.execute(
                    """
                    INSERT INTO platform.outbox (aggregate, aggregate_id, type, payload)
                    VALUES ('job', %s, 'job.queued', %s)
                    """,
                    (
                        job_id,
                        Jsonb(
                            {
                                "job_id": str(job_id),
                                "type": "sentinel.fetch_tile",
                                "event_version": 1,
                            }
                        ),
                    ),
                )
                jobs_created += 1

            batch_count = connection.execute(
                """
                SELECT count(*)
                FROM platform.job
                WHERE type = 'sentinel.fetch_tile'
                  AND params->>'demo_batch' = %s
                """,
                (batch_id,),
            ).fetchone()[0]
            if batch_count != 50:
                raise RuntimeError(
                    f"Expected 50 jobs in {batch_id}, found {batch_count}."
                )

        print(
            f"Demo ready: 50 Sokuluk contours, {imported} imported, "
            f"{jobs_created} NDVI jobs queued, {jobs_reused} existing jobs reused "
            f"for {date_from} through {date_to}."
        )
    finally:
        connection.close()


if __name__ == "__main__":
    main()
