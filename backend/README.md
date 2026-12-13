# CAGO Backend

ASP.NET Core 8 API для сотрудников государственных органов. Публичной
регистрации и аккаунтов Farmer нет; действующий системный администратор
создаёт учётные записи сотрудников.

Коды `system_admin` и `aiyl_specialist` — константы приложения. Их ID берутся
из `iam.role` по коду; числовые ID ролей в коде не зашиты. Backend читает
`iam.user_role_scope` при каждом запросе и ограничивает данные территориями
назначения и их дочерними административными единицами. `system_admin` имеет
полный доступ ко всем административным единицам Кыргызстана и не ограничен
назначенным scope; специалист получает назначенную территорию и её потомков.
Кроме scope, Backend жёстко ограничивает доступ единицами с `country_code = 'KG'`;
данные других стран не выдаются.

## Запуск локально

Из корня репозитория запусти PostgreSQL/инфраструктуру, затем в PowerShell:

```powershell
cd backend
$env:POSTGRES_HOST = "localhost"
$env:POSTGRES_PORT = "5432"
$env:POSTGRES_DB = "cago"
$env:APP_DB_USER = "back_aidar"
$env:APP_DB_PASSWORD = "<APP_DB_PASSWORD из .env>"
$env:BACKEND_JWT_KEY = "<случайный секрет не короче 32 байт>"
$env:BACKEND_JWT_ISSUER = "cago"
$env:BACKEND_JWT_AUDIENCE = "cago-api"
dotnet restore
dotnet run
```

Для текущего Vite dev proxy API слушает `http://localhost:5000`.
Swagger: `http://localhost:5000/swagger`.

## Запуск в Docker

Собери образ из папки `backend`:

```powershell
docker build -t cago-backend .
```

Запускай контейнер с переменными окружения, перечисленными в разделе «Запуск
локально», например через локальный `.env`:

```powershell
docker run --rm -p 5000:5000 --env-file .env cago-backend
```

Не добавляй `.env` в образ. В `POSTGRES_HOST` и `REDIS_HOST` укажи адреса,
доступные именно из контейнера: `localhost` внутри Backend-контейнера указывает
на него самого. При использовании Docker network укажи имена сервисов в этой
сети.

## Первичная настройка учётной записи

Публичной регистрации нет. Учётные записи создаёт администратор БД или
действующий `system_admin` через `POST /api/v1/admin/accounts`; только
администраторы имеют доступ к управлению учётными записями. Администратор
может назначить сотруднику любую территорию Кыргызстана.

Backend при старте добавляет только отсутствующие роли `system_admin` и
`aiyl_specialist` в `iam.role`, назначая им свободные ID из БД. Миграция для
этих кодов не нужна. Для первого администратора можно временно задать
`BOOTSTRAP_ADMIN_LOGIN`, `BOOTSTRAP_ADMIN_PASSWORD` (12+ символов),
и `BOOTSTRAP_ADMIN_FULL_NAME`. Системному администратору автоматически
назначается корневая административная единица Кыргызстана для хранения роли;
его доступ не ограничивается этим scope. Существующую
учётную запись эта настройка не изменяет; после первого запуска bootstrap
переменные следует удалить.

Сгенерировать совместимый PBKDF2-хеш можно локально, не отображая пароль:

```powershell
dotnet run --project backend.csproj -- --hash-password
```

Используй полученный хеш только при настройке учётной записи сотрудника.
Для входа принимается login или email и пароль; email сотрудника может
отсутствовать.

## API

- `POST /api/v1/auth/login` — вход.
- `GET /api/v1/auth/me` — текущая учётная запись, роли и территориальные scope.
- `GET /api/v1/admin/accounts` — список учётных записей для администратора.
- `POST /api/v1/admin/accounts` — создание сотрудника администратором.
- `GET /api/v1/dashboard/summary` — сводные показатели доступной территории.
- `GET /api/v1/admin-units` — доступные административные единицы.
- `GET /api/v1/parcels` и `GET /api/v1/parcels/{id}` — участки без сведений о владельцах.
- `GET /api/v1/parcels/{id}/observations` — спутниковые показатели участка.
- `GET /api/v1/alerts` и `PATCH /api/v1/alerts/{id}/status` — ведомственные оповещения.
- `GET /api/v1/satellite-scenes` — сцены, связанные с доступными участками.
- `GET /api/v1/pastures` — пастбищные единицы.
- `GET /api/v1/crop-declarations` — агрегированные посевные декларации.
- `GET /api/v1/health` — доступность API и PostgreSQL.

Ошибки возвращаются в формате Problem Details. Географические поля выдаются
GeoJSON. Данные `land.subject`, документы, контакты организаций и личные данные
землепользователей в этих endpoints не возвращаются.

## Плановая обработка участков

Планировщик по умолчанию выключен. Для включения задай переменные окружения
Backend:

```powershell
$env:ParcelJobs__Enabled = "true"
$env:ParcelJobs__PilotAdminUnitIds__0 = "<GUID пилотной административной единицы>"
$env:ParcelJobs__RunDayUtc = "Monday"
$env:ParcelJobs__RunTimeUtc = "02:00"
```

Планировщик работает по UTC. При старте он проверяет последнее наступившее
расписание, а затем запускается еженедельно в заданный день и время. Для каждого
цикла выбираются активные неудалённые участки пилотной единицы и её дочерних
единиц; создаётся отдельное задание на участок для предыдущих семи полных
календарных дней. Геометрия участков должна иметь SRID 4326. Повторный запуск
использует тот же период из параметров задания; параллельные экземпляры Backend
синхронизируются advisory lock PostgreSQL. Задания и outbox-события создаются
в одной транзакции через существующий `platform.job`/`platform.outbox`.

## Проверки
Если запускаешь Backend прямо на компьютере, адреса сервисов: PostgreSQL `localhost:5433` (или порт из `POSTGRES_PORT`), Redis `localhost:6379`, MinIO `http://localhost:9000`. Внутри Docker-сети PostgreSQL доступен по `postgres:5432`. Имя базы — значение `POSTGRES_DB`, bucket MinIO — `cago-docs`. Не используй административные пароли и учётные записи Worker.

```powershell
dotnet build backend.csproj -c Release
dotnet test backend.csproj -c Release
```
