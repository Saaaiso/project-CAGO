using System.Text.Json;
using Cago.Backend.Security;
using Dapper;
using Npgsql;

namespace Cago.Backend.Jobs;

public sealed record JobView(
    Guid Id, string Type, string Status, Guid? ParcelId, string? DateFrom, string? DateTo,
    int Attempts, DateTime CreatedAt, DateTime? StartedAt, DateTime? FinishedAt, JsonElement? Result);

/// Чтение статусов и результатов заданий для Frontend с территориальной проверкой.
/// Задание видно, если его создал сам пользователь или оно относится к участку
/// (params.parcel_id) в территории пользователя.
public sealed class JobQueryService(NpgsqlDataSource db)
{
    public async Task<(IReadOnlyList<JobView> Items, long Total)> ListAsync(
        Guid userId, Guid? parcelId, string? status, int page, int pageSize, CancellationToken ct)
    {
        var rows = await QueryRowsAsync(userId, null, parcelId, status, pageSize, (page - 1) * pageSize, ct);
        return (rows.Select(ToView).ToList(), rows.Count > 0 ? rows[0].TotalCount : 0);
    }

    /// null, если задания нет или оно вне прав пользователя (наружу это один и тот же 404).
    public async Task<JobView?> GetAsync(Guid userId, Guid id, CancellationToken ct)
    {
        var rows = await QueryRowsAsync(userId, id, null, null, 1, 0, ct);
        return rows.Count == 0 ? null : ToView(rows[0]);
    }

    private async Task<List<JobListRow>> QueryRowsAsync(
        Guid userId, Guid? id, Guid? parcelId, string? status, int limit, int offset, CancellationToken ct)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        var rows = await conn.QueryAsync<JobListRow>(new CommandDefinition(
            $$"""
            {{ScopeSql.Cte}},
            job_rows AS (
                SELECT j.id, j.type, j.status, j.attempts, j.created_by, j.created_at,
                       j.started_at, j.finished_at, j.result::text AS result,
                       j.params->>'date_from' AS date_from, j.params->>'date_to' AS date_to,
                       CASE WHEN j.params->>'parcel_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                            THEN (j.params->>'parcel_id')::uuid END AS parcel_id
                FROM platform.job j
                WHERE (@Id IS NULL OR j.id = @Id)
                  AND (@Status IS NULL OR j.status = @Status)
            )
            SELECT jr.id AS "Id", jr.type AS "Type", jr.status AS "Status", jr.attempts AS "Attempts",
                   jr.parcel_id AS "ParcelId", jr.date_from AS "DateFrom", jr.date_to AS "DateTo",
                   jr.created_at AS "CreatedAt", jr.started_at AS "StartedAt", jr.finished_at AS "FinishedAt",
                   jr.result AS "Result", count(*) OVER() AS "TotalCount"
            FROM job_rows jr
            WHERE (@ParcelId IS NULL OR jr.parcel_id = @ParcelId)
              AND (jr.created_by = @UserId
                   OR jr.parcel_id IN (
                        SELECT p.id FROM land.parcel p
                        WHERE NOT p.is_deleted
                          AND p.admin_unit_id IN (SELECT id FROM authorized_units)))
            ORDER BY jr.created_at DESC, jr.id
            LIMIT @Limit OFFSET @Offset
            """,
            new
            {
                UserId = userId,
                AllowedRoles = GovernmentRoles.All,
                Id = id,
                ParcelId = parcelId,
                Status = status,
                Limit = limit,
                Offset = offset,
            },
            cancellationToken: ct));
        return rows.ToList();
    }

    private static JobView ToView(JobListRow r) => new(
        r.Id, r.Type, r.Status, r.ParcelId, r.DateFrom, r.DateTo, r.Attempts,
        r.CreatedAt, r.StartedAt, r.FinishedAt, ParseJson(r.Result));

    private static JsonElement? ParseJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.Clone();
    }

    private sealed class JobListRow
    {
        public Guid Id { get; set; }
        public string Type { get; set; } = "";
        public string Status { get; set; } = "";
        public int Attempts { get; set; }
        public Guid? ParcelId { get; set; }
        public string? DateFrom { get; set; }
        public string? DateTo { get; set; }
        public DateTime CreatedAt { get; set; }
        public DateTime? StartedAt { get; set; }
        public DateTime? FinishedAt { get; set; }
        public string? Result { get; set; }
        public long TotalCount { get; set; }
    }
}
