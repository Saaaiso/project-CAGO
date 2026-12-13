# Worker — инструкция для участника команды

Привет! Ты отвечаешь за Worker — фоновую обработку заданий CAGO.

## Что уже есть

В репозитории есть схема PostgreSQL с миграциями, Docker Compose для PostgreSQL/PostGIS, Redis и MinIO. Worker-приложение лежит в этой папке (`acquisition_worker.py` — цикл обработки, `sentinel_worker.py` — загрузка снимков Sentinel-2, `storage_worker.py` — MinIO) и запускается сервисом `worker` в `compose.yaml`.

Общий договор с Backend по заданиям, Redis, PostgreSQL и MinIO описан в [`../docs/team/backend-worker-contract.md`](../docs/team/backend-worker-contract.md). Сверяйтесь с ним при реализации и меняйте формат только согласованно.

## Как начать

Склонируй репозиторий. В PowerShell из его корневой папки выполни:

```powershell
Copy-Item .env.example .env
```

Открой `.env`, замени все пароли `change-me-*` на свои уникальные и не отправляй этот файл другим. Запусти инфраструктуру:

```powershell
docker compose up -d --build
docker compose ps
```

PostgreSQL, Redis и MinIO должны быть в состоянии `healthy`. Если сервис не запустился, посмотри его лог, например: `docker compose logs redis`.

## Что использовать Worker

Worker подключается к PostgreSQL с пользователем и паролем из `WORKER_DB_USER` и `WORKER_DB_PASSWORD` — этому пользователю выдана роль `worker_rw`. Для Redis используй пользователя `cago-worker` и пароль `REDIS_WORKER_PASSWORD`. Для MinIO — `MINIO_WORKER_USER` и `MINIO_WORKER_PASSWORD`.

Если Worker запущен прямо на компьютере, адреса: PostgreSQL `localhost:5433` (или порт из `POSTGRES_PORT`), Redis `localhost:6379`, MinIO `http://localhost:9000`. Внутри Docker-сети PostgreSQL доступен по `postgres:5432`. Имя базы — `POSTGRES_DB`, bucket MinIO — `cago-docs`. Не используй учётные данные Backend или административные пароли. Права Worker на PostgreSQL описаны в `db/usage.md`.

Worker читает `platform.job.params`, обрабатывает сообщение из Redis Stream `cago:jobs`, сохраняет статус и результат в PostgreSQL, а затем подтверждает сообщение в Redis. Формат сообщения, статусы и правила для файлов описаны в договоре выше.

## Запуск и проверка

В `.env` нужны ключи Copernicus: `CDSE_CLIENT_ID` и `CDSE_CLIENT_SECRET` (OAuth-клиент в дашборде Sentinel Hub). Затем:

```powershell
docker compose up -d --build
docker compose logs -f worker
```

В логе должна появиться строка «Воркер ... запущен, типы: ['sentinel.fetch_tile']». Если Backend ещё не создал consumer group `cago-workers`, Worker пишет об этом и ждёт.

Локально без Docker: `cd workers`, `pip install -r requirements.txt`, задать те же переменные окружения и выполнить `python acquisition_worker.py`.
