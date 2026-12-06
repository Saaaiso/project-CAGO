import logging
import os
import signal
import socket
import time
import uuid

import psycopg
import redis
from psycopg.types.json import Json

import sentinel_worker
from common import JobError

log = logging.getLogger("worker")

STREAM = "cago:jobs"
GROUP = "cago-workers"                       # группу создаёт Backend
CONSUMER = f"{socket.gethostname()}-{os.getpid()}"   # уникальное имя на процесс
BLOCK_MS = 5_000
# Должно быть БОЛЬШЕ максимальной длительности задания, иначе живое задание
# будет ошибочно признано прерванным.
STALE_MS = int(os.getenv("JOB_STALE_MS", str(15 * 60 * 1000)))

# тип задания -> обработчик. Новый источник = одна строка здесь.
HANDLERS = {
    "sentinel.fetch_tile": sentinel_worker.handle,   # имя типа согласовать с Backend
}

r = redis.Redis(
    host=os.getenv("REDIS_HOST", "localhost"),
    port=int(os.getenv("REDIS_PORT", "6379")),
    username="cago-worker",
    password=os.environ["REDIS_WORKER_PASSWORD"],
    decode_responses=True,
)
conn = psycopg.connect(
    host=os.getenv("PG_HOST", "localhost"),
    port=int(os.getenv("PG_PORT", "5432")),
    dbname=os.environ["POSTGRES_DB"],
    user=os.environ["WORKER_DB_USER"],
    password=os.environ["WORKER_DB_PASSWORD"],
    autocommit=True,
)

running = True


def _stop(*_):
    global running
    running = False


def parse_job_id(fields: dict) -> str | None:
    try:
        return str(uuid.UUID(fields["job_id"]))
    except (KeyError, ValueError, TypeError):
        return None


def claim_job(job_id: str):
    """queued -> running. None, если задание уже взято, завершено, отменено или не найдено."""
    return conn.execute(
        """
        UPDATE platform.job
           SET status = 'running', attempts = attempts + 1, started_at = now()
         WHERE id = %s::uuid AND status = 'queued'
        RETURNING type, params
        """,
        (job_id,),
    ).fetchone()


def finish(job_id: str, status: str, result: dict):
    conn.execute(
        """
        UPDATE platform.job
           SET status = %s, result = %s, finished_at = now()
         WHERE id = %s::uuid AND status = 'running'
        """,
        (status, Json(result), job_id),
    )


def process(msg_id: str, fields: dict):
    job_id = parse_job_id(fields)
    if job_id is None:
        log.error("Сообщение %s без корректного job_id: %s", msg_id, fields)
        r.xack(STREAM, GROUP, msg_id)
        return

    job = claim_job(job_id)
    if job is None:
        # повторная доставка: задание уже обработано, отменено или идёт у другого
        log.info("Задание %s не в статусе queued, пропускаю", job_id)
        r.xack(STREAM, GROUP, msg_id)
        return

    job_type, params = job
    log.info("Задание %s (%s) запущено", job_id, job_type)

    try:
        handler = HANDLERS.get(job_type)
        if handler is None:
            raise JobError("UNKNOWN_JOB_TYPE", f"Нет обработчика для типа {job_type}")
        result = handler(job_id, params)
        status = "succeeded"
    except JobError as e:
        status, result = "failed", {"error": {"code": e.code, "message": e.message}}
    except Exception as e:
        log.exception("Задание %s: непредвиденная ошибка", job_id)
        status, result = "failed", {"error": {"code": "INTERNAL_ERROR", "message": str(e)[:500]}}

    # XACK только после записи конечного статуса. Если запись упадёт,
    # сообщение останется в PEL и будет разобрано при следующем старте.
    finish(job_id, status, result)
    r.xack(STREAM, GROUP, msg_id)
    log.info("Задание %s: %s", job_id, status)


def recover_one(msg_id: str, fields: dict):
    job_id = parse_job_id(fields or {})
    if job_id is None:
        r.xack(STREAM, GROUP, msg_id)
        return

    interrupted = conn.execute(
        """
        UPDATE platform.job
           SET status = 'failed', result = %s, finished_at = now()
         WHERE id = %s::uuid AND status = 'running'
        RETURNING id
        """,
        (Json({"error": {"code": "WORKER_INTERRUPTED",
                         "message": "Worker stopped before finishing the job"}}), job_id),
    ).fetchone()

    if interrupted:
        log.warning("Задание %s было прервано, помечено failed", job_id)
        r.xack(STREAM, GROUP, msg_id)
    else:
        # queued: воркер упал до начала работы, выполняем как обычно.
        # Остальные статусы process() сам пропустит и подтвердит.
        process(msg_id, fields)


def recover_pending():
    """При старте: забираем сообщения, зависшие у упавших воркеров."""
    cursor = "0-0"
    while running:
        try:
            res = r.xautoclaim(STREAM, GROUP, CONSUMER,
                               min_idle_time=STALE_MS, start_id=cursor, count=50)
        except redis.ResponseError as e:
            if "NOGROUP" in str(e):
                log.error("Группа %s ещё не создана Backend'ом, жду", GROUP)
                time.sleep(5)
                cursor = "0-0"
                continue
            raise
        cursor, messages = res[0], res[1]
        for msg_id, fields in messages:
            recover_one(msg_id, fields)
        if cursor == "0-0":
            break


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    recover_pending()
    log.info("Воркер %s запущен, типы: %s", CONSUMER, list(HANDLERS))

    while running:
        try:
            resp = r.xreadgroup(GROUP, CONSUMER, {STREAM: ">"}, count=1, block=BLOCK_MS)
        except redis.ResponseError as e:
            if "NOGROUP" in str(e):
                log.error("Группа %s ещё не создана Backend'ом, жду", GROUP)
                time.sleep(5)
                continue
            raise
        except redis.ConnectionError:
            log.error("Нет связи с Redis, повтор через 5 с")
            time.sleep(5)
            continue

        for _stream, messages in resp or []:
            for msg_id, fields in messages:
                try:
                    process(msg_id, fields)
                except Exception:
                    # сообщение остаётся в PEL, его разберёт recover_pending при старте
                    log.exception("Не удалось обработать сообщение %s", msg_id)

    log.info("Воркер остановлен")


if __name__ == "__main__":
    main()