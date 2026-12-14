import os

# модули воркера читают эти переменные при импорте
for name in (
    "CDSE_CLIENT_ID",
    "CDSE_CLIENT_SECRET",
    "MINIO_WORKER_USER",
    "MINIO_WORKER_PASSWORD",
):
    os.environ.setdefault(name, "test")
