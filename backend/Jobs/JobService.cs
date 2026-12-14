using System.Globalization;
using System.Text.Json;
using Dapper;
using Npgsql;

namespace Cago.Backend.Jobs;

public sealed class JobService(NpgsqlDataSource db)
{
    /// Создаёт задание и outbox-событие в одной транзакции.
    public async Task<Guid> EnqueueAsync(string type, object parameters, Guid? requestedBy, CancellationToken ct = default)
    {
        var jobId = Guid.NewGuid();

        await using var conn = await db.OpenConnectionAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        await InsertQueuedJobAsync(conn, tx, jobId, type, parameters, requestedBy);

        await tx.CommitAsync(ct);
        return jobId;
    }

    public async Task<ParcelJobBatchResult> EnqueuePilotParcelsForPeriodAsync(
        Guid[] pilotAdminUnitIds,
        DateOnly dateFrom,
        DateOnly dateTo,
        int maxCloud,
        int width,
        int height,
        CancellationToken ct = default)
    {
        var unitIds = pilotAdminUnitIds.Distinct().ToArray();
        if (unitIds.Length == 0)
            throw new InvalidOperationException("At least one pilot admin-unit ID must be configured.");
        if (dateTo < dateFrom)
            throw new ArgumentOutOfRangeException(nameof(dateTo), "The period end must not be before its start.");

        var dateFromText = dateFrom.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var dateToText = dateTo.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        await using var conn = await db.OpenConnectionAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var lockAcquired = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('cago:parcel-job-scheduler', 0))",
            transaction: tx,
            cancellationToken: ct));
        if (!lockAcquired)
            return new ParcelJobBatchResult(0, 0, SkippedBecauseAnotherInstance: true);

        var validPilotUnits = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            """
            SELECT count(*)
            FROM org.admin_unit
            WHERE id = ANY(@PilotAdminUnitIds)
              AND NOT is_deleted
            """,
            new { PilotAdminUnitIds = unitIds },
            tx,
            cancellationToken: ct));
        if (validPilotUnits != unitIds.Length)
            throw new InvalidOperationException("One or more configured pilot admin-unit IDs are missing or deleted.");

        var parcels = (await conn.QueryAsync<ParcelCandidate>(new CommandDefinition(
            """
            WITH pilot_paths AS (
                SELECT path
                FROM org.admin_unit
                WHERE id = ANY(@PilotAdminUnitIds)
                  AND NOT is_deleted
            ),
            pilot_units AS (
                SELECT unit.id
                FROM org.admin_unit unit
                JOIN pilot_paths pilot ON unit.path <@ pilot.path
                WHERE NOT unit.is_deleted
            )
            SELECT p.id AS Id,
                   ST_SRID(p.geom) AS GeometrySrid,
                   ST_XMin(ST_Envelope(p.geom)) AS MinLon,
                   ST_YMin(ST_Envelope(p.geom)) AS MinLat,
                   ST_XMax(ST_Envelope(p.geom)) AS MaxLon,
                   ST_YMax(ST_Envelope(p.geom)) AS MaxLat
            FROM land.parcel p
            WHERE NOT p.is_deleted
              AND p.status = 'active'
              AND p.admin_unit_id IN (SELECT id FROM pilot_units)
            ORDER BY p.id
            """,
            new { PilotAdminUnitIds = unitIds },
            tx,
            cancellationToken: ct))).ToArray();

        var created = 0;
        var alreadyExisted = 0;
        foreach (var parcel in parcels)
        {
            if (parcel.GeometrySrid != 4326 ||
                parcel.MinLon is null || parcel.MinLat is null ||
                parcel.MaxLon is null || parcel.MaxLat is null)
            {
                throw new InvalidOperationException(
                    $"Parcel {parcel.Id} must have a non-empty geometry with SRID 4326.");
            }

            var existingJobId = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition(
                """
                SELECT id
                FROM platform.job
                WHERE type = @Type
                  AND params ->> 'parcel_id' = @ParcelId
                  AND params ->> 'date_from' = @DateFrom
                  AND params ->> 'date_to' = @DateTo
                LIMIT 1
                """,
                new
                {
                    Type = "sentinel.fetch_tile",
                    ParcelId = parcel.Id.ToString("D"),
                    DateFrom = dateFromText,
                    DateTo = dateToText
                },
                tx,
                cancellationToken: ct));
            if (existingJobId is not null)
            {
                alreadyExisted++;
                continue;
            }

            var jobParams = new Dictionary<string, object>
            {
                ["parcel_id"] = parcel.Id,
                ["bbox"] = new[] { parcel.MinLon.Value, parcel.MinLat.Value, parcel.MaxLon.Value, parcel.MaxLat.Value },
                ["date_from"] = dateFromText,
                ["date_to"] = dateToText,
                ["max_cloud"] = maxCloud,
                ["width"] = width,
                ["height"] = height
            };

            await InsertQueuedJobAsync(conn, tx, Guid.NewGuid(), "sentinel.fetch_tile", jobParams, requestedBy: null);
            created++;
        }

        await tx.CommitAsync(ct);
        return new ParcelJobBatchResult(created, alreadyExisted, SkippedBecauseAnotherInstance: false);
    }

    private static async Task InsertQueuedJobAsync(
        NpgsqlConnection conn,
        NpgsqlTransaction tx,
        Guid jobId,
        string type,
        object parameters,
        Guid? requestedBy)
    {
        await conn.ExecuteAsync(
            """
            INSERT INTO platform.job (id, type, status, params, created_by)
            VALUES (@id, @type, 'queued', CAST(@paramsJson AS jsonb), @requestedBy)
            """,
            new { id = jobId, type, paramsJson = JsonSerializer.Serialize(parameters), requestedBy },
            tx);

        var payload = JsonSerializer.Serialize(new { job_id = jobId, type, event_version = 1 });
        await conn.ExecuteAsync(
            """
            INSERT INTO platform.outbox (aggregate, aggregate_id, type, payload)
            VALUES ('job', @id, 'job.queued', CAST(@payload AS jsonb))
            """,
            new { id = jobId, payload },
            tx);
    }

    public async Task<JobRow?> GetAsync(Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<JobRow>(
            """
            SELECT id AS Id, type AS Type, status AS Status, result::text AS Result,
                   attempts AS Attempts, created_at AS CreatedAt,
                   started_at AS StartedAt, finished_at AS FinishedAt
              FROM platform.job
             WHERE id = @id
            """,
            new { id });
    }

    private sealed record ParcelCandidate(
        Guid Id, int? GeometrySrid, double? MinLon, double? MinLat, double? MaxLon, double? MaxLat);
}

public sealed record ParcelJobBatchResult(int Created, int AlreadyExisted, bool SkippedBecauseAnotherInstance);

public sealed record JobRow(
    Guid Id, string Type, string Status, string? Result,
    int Attempts, DateTime CreatedAt, DateTime? StartedAt, DateTime? FinishedAt);