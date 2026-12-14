import hashlib
import io
import os

from minio import Minio
from minio.error import S3Error

from common import JobError

minio = Minio(
    os.getenv("MINIO_ENDPOINT", "localhost:9000"),
    access_key=os.environ["MINIO_WORKER_USER"],
    secret_key=os.environ["MINIO_WORKER_PASSWORD"],
    secure=os.getenv("MINIO_SECURE", "false").lower() == "true",
)
BUCKET = os.getenv(
    "MINIO_BUCKET", "cago-docs"
)  # создаётся Compose, воркер его не создаёт


def upload_bytes(object_key: str, data: bytes, content_type: str) -> dict:
    """Сохраняет результат в MinIO и возвращает ссылку для platform.job.result."""
    try:
        minio.put_object(
            BUCKET,
            object_key,
            io.BytesIO(data),
            length=len(data),
            content_type=content_type,
        )
    except S3Error as e:
        raise JobError("STORAGE_ERROR", f"MinIO upload failed: {e.code}") from e

    return {
        "bucket": BUCKET,
        "object_key": object_key,
        "size_bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "content_type": content_type,
    }
