using System.Globalization;
using Cago.Backend.Jobs;
using Npgsql;

namespace Cago.Backend;

public sealed class ParcelJobSchedulerOptions
{
    public bool Enabled { get; set; }
    public Guid[] PilotAdminUnitIds { get; set; } = [];
    public string RunDayUtc { get; set; } = "Monday";
    public string RunTimeUtc { get; set; } = "02:00";
    public int MaxCloud { get; set; } = 30;
    public int Width { get; set; } = 512;
    public int Height { get; set; } = 512;
}

public sealed class ParcelJobScheduler(
    JobService jobs,
    ParcelJobSchedulerOptions options,
    ILogger<ParcelJobScheduler> logger) : BackgroundService
{
    private readonly DayOfWeek runDay = ParseRunDay(options.RunDayUtc);
    private readonly TimeOnly runTime = ParseRunTime(options.RunTimeUtc);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var nextRun = GetNextRun(DateTimeOffset.UtcNow);
        var runAt = nextRun.AddDays(-7);

        while (!stoppingToken.IsCancellationRequested)
        {
            await RunUntilSuccessfulAsync(runAt, stoppingToken);

            var delay = nextRun - DateTimeOffset.UtcNow;
            if (delay > TimeSpan.Zero)
                await Task.Delay(delay, stoppingToken);

            runAt = nextRun;
            nextRun = nextRun.AddDays(7);
        }
    }

    private async Task RunUntilSuccessfulAsync(DateTimeOffset scheduledAt, CancellationToken ct)
    {
        var dateTo = DateOnly.FromDateTime(scheduledAt.UtcDateTime).AddDays(-1);
        var dateFrom = dateTo.AddDays(-6);

        while (!ct.IsCancellationRequested)
        {
            try
            {
                var result = await jobs.EnqueuePilotParcelsForPeriodAsync(
                    options.PilotAdminUnitIds,
                    dateFrom,
                    dateTo,
                    options.MaxCloud,
                    options.Width,
                    options.Height,
                    ct);

                if (result.SkippedBecauseAnotherInstance)
                {
                    logger.LogInformation(
                        "Another backend instance owns parcel-job schedule {ScheduledAt}; retrying in one minute.",
                        scheduledAt);
                    await Task.Delay(TimeSpan.FromMinutes(1), ct);
                    continue;
                }

                logger.LogInformation(
                    "Parcel-job schedule {ScheduledAt} completed for {DateFrom} through {DateTo}: " +
                    "{Created} created, {AlreadyExisted} already existed.",
                    scheduledAt, dateFrom, dateTo, result.Created, result.AlreadyExisted);
                return;
            }
            catch (NpgsqlException exception) when (!ct.IsCancellationRequested)
            {
                logger.LogError(
                    exception,
                    "Parcel-job schedule {ScheduledAt} failed; retrying the same period in one minute.",
                    scheduledAt);
                await Task.Delay(TimeSpan.FromMinutes(1), ct);
            }
            catch (InvalidOperationException exception) when (!ct.IsCancellationRequested)
            {
                logger.LogError(
                    exception,
                    "Parcel-job schedule {ScheduledAt} has invalid configuration or parcel geometry; retrying the same period in five minutes.",
                    scheduledAt);
                await Task.Delay(TimeSpan.FromMinutes(5), ct);
            }
        }
    }

    private DateTimeOffset GetNextRun(DateTimeOffset now)
    {
        var daysUntilRun = ((int)runDay - (int)now.UtcDateTime.DayOfWeek + 7) % 7;
        var candidate = DateTime.SpecifyKind(
            now.UtcDateTime.Date.AddDays(daysUntilRun).Add(runTime.ToTimeSpan()),
            DateTimeKind.Utc);
        var next = new DateTimeOffset(candidate);
        return next <= now ? next.AddDays(7) : next;
    }

    private static DayOfWeek ParseRunDay(string value) =>
        Enum.TryParse<DayOfWeek>(value, ignoreCase: true, out var day)
            ? day
            : throw new InvalidOperationException($"ParcelJobs:RunDayUtc value '{value}' is invalid.");

    private static TimeOnly ParseRunTime(string value) =>
        TimeOnly.TryParse(value, CultureInfo.InvariantCulture, out var time)
            ? time
            : throw new InvalidOperationException($"ParcelJobs:RunTimeUtc value '{value}' is invalid.");
}
