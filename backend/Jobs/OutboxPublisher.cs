using System.Text.Json;
using Dapper;
using Npgsql;
using StackExchange.Redis;

namespace Cago.Backend.Jobs;

public sealed class OutboxPublisher(NpgsqlDataSource db, IConnectionMultiplexer redis, ILogger<OutboxPublisher> log)
    : BackgroundService
{
    private const string Stream = "cago:jobs";
    private const string Group = "cago-workers";

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try
        {
            await EnsureGroupAsync(ct);

            while (!ct.IsCancellationRequested)
            {
                try
                {
                    var sent = await PublishBatchAsync();
                    if (sent == 0) await Task.Delay(1000, ct);   // очередь пуста, ждём
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    // Redis или БД недоступны: события остаются в outbox, попробуем позже
                    log.LogError(e, "Не удалось опубликовать outbox, повтор через 5 с");
                    await Task.Delay(5000, ct);
                }
            }
        }
        catch (OperationCanceledException) { /* остановка приложения */ }
    }

    /// Группу создаёт Backend (договор). BUSYGROUP значит "уже есть", это нормально.
    private async Task EnsureGroupAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await redis.GetDatabase().StreamCreateConsumerGroupAsync(
                    Stream, Group, StreamPosition.Beginning, createStream: true);
                return;
            }
            catch (RedisServerException e) when (e.Message.StartsWith("BUSYGROUP"))
            {
                return;
            }
            catch (Exception e)
            {
                log.LogError(e, "Не удалось создать consumer group, повтор через 5 с");
                await Task.Delay(5000, ct);
            }
        }
    }

    private async Task<int> PublishBatchAsync()
    {
        await using var conn = await db.OpenConnectionAsync();

        var rows = (await conn.QueryAsync<OutboxRow>(
            """
            SELECT id AS Id, payload::text AS Payload
              FROM platform.outbox
             WHERE published_at IS NULL
             ORDER BY id
             LIMIT 50
            """)).ToList();

        var rdb = redis.GetDatabase();
        foreach (var row in rows)
        {
            using var doc = JsonDocument.Parse(row.Payload);
            var p = doc.RootElement;

            await rdb.StreamAddAsync(Stream, new NameValueEntry[]
            {
                new("event_version", p.GetProperty("event_version").GetInt32()),
                new("event_id",      row.Id),                                  // outbox.id по договору
                new("job_id",        p.GetProperty("job_id").GetString()),
                new("type",          p.GetProperty("type").GetString()),
            });

            // published_at ставим ТОЛЬКО после успешного XADD
            await conn.ExecuteAsync(
                "UPDATE platform.outbox SET published_at = now() WHERE id = @id",
                new { id = row.Id });
        }
        return rows.Count;
    }

    private sealed record OutboxRow(long Id, string Payload);
}