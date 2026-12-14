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
GROUP = "cago-workers"  # группу создаёт Backend
CONSUMER = f"{socket.gethostname()}-{os.getpid()}"  # уникальное имя на процесс
BLOCK_MS = 5_000
# Должно быть БОЛЬШЕ максимальной длительности задания, иначе живое задание
# будет ошибочно признано прерванным.
STALE_MS = int(os.getenv("JOB_STALE_MS", str(15 * 60 * 1000)))
RECOVER_EVERY_S = 60  # как часто искать зависшие сообщения

# тип задания -> обработчик. Новый источник = одна строка здесь.
HANDLERS = {
    "sentinel.fetch_tile": sentinel_worker.handle,  # имя типа согласовать с Backend
}

r = redis.Redis(
    host=os.getenv("REDIS_HOST", "localhost"),
    port=int(os.getenv("REDIS_PORT", "6379")),
    username="cago-worker",
    password=os.environ["REDIS_WORKER_PASSWORD"],
    decode_responses=True,
    socket_timeout=BLOCK_MS / 1000 + 5,
)


def connect():
    return psycopg.connect(
        host=os.getenv("PG_HOST", "localhost"),
        port=int(os.getenv("PG_PORT", "5432")),
        dbname=os.environ["POSTGRES_DB"],
        user=os.environ["WORKER_DB_USER"],
        password=os.environ["WORKER_DB_PASSWORD"],
        autocommit=True,
    )


conn = connect()

running = True


def _stop(*_):
    global running
    running = False


def parse_job_id(fields: dict) -> str | None:
    try:
        return str(uuid.UUID(fields["job_id"]))
    except (KeyError, ValueError, TypeError):
        return None


def ensure_db():
    """Переподключается, если соединение оборвалось (например, перезапуск PostgreSQL)."""
    global conn
    if conn.closed:
        conn = connect()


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


def finish(job_id: str, status: str, result: dict) -> bool:
    cur = conn.execute(
        """
        UPDATE platform.job
           SET status = %s, result = %s, finished_at = now()
         WHERE id = %s::uuid AND status = 'running'
        """,
        (status, Json(result), job_id),
    )
    return cur.rowcount == 1


def complete(job_id: str, status: str, result: dict, save=None):
    """Статус задания и наблюдение фиксируются одной транзакцией."""
    with conn.transaction():
        if not finish(job_id, status, result):
            log.warning("Задание %s уже не running, результат отброшен", job_id)
        elif save is not None:
            save(conn)


def process(msg_id: str, fields: dict):
    ensure_db()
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

    save = None
    try:
        handler = HANDLERS.get(job_type)
        if handler is None:
            raise JobError("UNKNOWN_JOB_TYPE", f"Нет обработчика для типа {job_type}")
        outcome = handler(job_id, params, conn)
        status, result, save = "succeeded", outcome.result, outcome.save
    except JobError as e:
        status, result = "failed", {"error": {"code": e.code, "message": e.message}}
    except Exception as e:
        log.exception("Задание %s: непредвиденная ошибка", job_id)
        status, result = (
            "failed",
            {"error": {"code": "INTERNAL_ERROR", "message": str(e)[:500]}},
        )

    # XACK только после записи конечного статуса. Если запись упадёт,
    # сообщение останется в PEL и будет разобрано при следующем старте.
    try:
        complete(job_id, status, result, save)
    except psycopg.Error as e:
        if conn.closed:
            raise
        log.exception("Задание %s: не удалось сохранить результат", job_id)
        status = "failed"
        complete(
            job_id,
            status,
            {"error": {"code": "DATABASE_ERROR", "message": str(e)[:500]}},
        )
    r.xack(STREAM, GROUP, msg_id)
    log.info("Задание %s: %s", job_id, status)


def recover_one(msg_id: str, fields: dict):
    job_id = parse_job_id(fields or {})
    if job_id is None:
        r.xack(STREAM, GROUP, msg_id)
        return

    ensure_db()
    interrupted = conn.execute(
        """
        UPDATE platform.job
           SET status = 'failed', result = %s, finished_at = now()
         WHERE id = %s::uuid AND status = 'running'
        RETURNING id
        """,
        (
            Json(
                {
                    "error": {
                        "code": "WORKER_INTERRUPTED",
                        "message": "Worker stopped before finishing the job",
                    }
                }
            ),
            job_id,
        ),
    ).fetchone()

    if interrupted:
        log.warning("Задание %s было прервано, помечено failed", job_id)
        r.xack(STREAM, GROUP, msg_id)
    else:
        # queued: воркер упал до начала работы, выполняем как обычно.
        # Остальные статусы process() сам пропустит и подтвердит.
        process(msg_id, fields)


def recover_pending():
    """Забираем сообщения, зависшие у упавших воркеров."""
    cursor = "0-0"
    while running:
        try:
            res = r.xautoclaim(
                STREAM,
                GROUP,
                CONSUMER,
                min_idle_time=STALE_MS,
                start_id=cursor,
                count=50,
            )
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
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    recover_pending()
    log.info("Воркер %s запущен, типы: %s", CONSUMER, list(HANDLERS))

    last_recovery = time.monotonic()
    while running:
        # сообщение упавшего воркера становится "старым" не сразу после рестарта,
        # поэтому проверяем не только при запуске
        if time.monotonic() - last_recovery >= RECOVER_EVERY_S:
            try:
                recover_pending()
            except Exception:
                log.exception("Не удалось восстановить зависшие задания")
            last_recovery = time.monotonic()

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
        except redis.TimeoutError:
            log.error("Redis не ответил вовремя, повтор через 5 с")
            time.sleep(5)
            continue

        for _stream, messages in resp or []:
            for msg_id, fields in messages:
                try:
                    process(msg_id, fields)
                except Exception:
                    # сообщение остаётся в PEL, его разберёт recover_pending
                    log.exception("Не удалось обработать сообщение %s", msg_id)

    log.info("Воркер остановлен")


if __name__ == "__main__":
    main()
