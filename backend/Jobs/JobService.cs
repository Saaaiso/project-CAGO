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

        await tx.CommitAsync(ct);
        return jobId;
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
}

public sealed record JobRow(
    Guid Id, string Type, string Status, string? Result,
    int Attempts, DateTime CreatedAt, DateTime? StartedAt, DateTime? FinishedAt);