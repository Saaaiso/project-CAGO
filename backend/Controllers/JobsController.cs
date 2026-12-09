using Cago.Backend.Jobs;
using Cago.Backend.Security;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Minio;
using Minio.DataModel.Args;
using Minio.Exceptions;

namespace Cago.Backend.Controllers;

[ApiController]
[Route("api/v1/jobs")]
[Authorize(Policy = GovernmentRoles.Policy)]
public sealed class JobsController(
    JobService jobs,
    JobQueryService queries,
    IConfiguration configuration,
    ILogger<JobsController> logger,
    IMinioClient? minio = null) : ControllerBase
{
    private static readonly string[] Statuses = ["queued", "running", "succeeded", "failed", "cancelled"];

    public sealed record SentinelTileRequest(
        double[] Bbox, string DateFrom, string DateTo,
        int MaxCloud = 30, int Width = 512, int Height = 512);

    private Guid? CurrentUserId =>
        Guid.TryParse(User.FindFirst("sub")?.Value, out var id) ? id : null;

    /// Ручной запрос одного снимка по произвольному bbox.
    [HttpPost("sentinel-tile")]
    public async Task<IActionResult> CreateSentinelTile(SentinelTileRequest req)
    {
        if (req.Bbox is not { Length: 4 })
            return BadRequest(new { error = "bbox must be [lon_min, lat_min, lon_max, lat_max]" });

        var jobParams = new Dictionary<string, object>
        {
            ["bbox"] = req.Bbox,
            ["date_from"] = req.DateFrom,
            ["date_to"] = req.DateTo,
            ["max_cloud"] = req.MaxCloud,
            ["width"] = req.Width,
            ["height"] = req.Height,
        };

        var jobId = await jobs.EnqueueAsync("sentinel.fetch_tile", jobParams, requestedBy: CurrentUserId);
        return Accepted($"/api/v1/jobs/{jobId}", new { id = jobId, status = "queued" });
    }

    /// Статусы и результаты заданий, доступных пользователю (в том числе по участкам).
    [HttpGet]
    public async Task<IActionResult> List(
        [FromQuery] Guid? parcelId = null,
        [FromQuery] string? status = null,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        CancellationToken ct = default)
    {
        if (CurrentUserId is not { } userId)
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized");
        if (page < 1 || pageSize is < 1 or > 100)
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid pagination values.");
        if (status is not null && !Statuses.Contains(status, StringComparer.Ordinal))
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid job status.");

        var (items, total) = await queries.ListAsync(userId, parcelId, status, page, pageSize, ct);
        return Ok(new { items, page, pageSize, total });
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Get(Guid id, CancellationToken ct)
    {
        if (CurrentUserId is not { } userId)
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized");

        var job = await queries.GetAsync(userId, id, ct);
        return job is null ? NotFound() : Ok(job);
    }

    [HttpGet("{id:guid}/ndvi-preview")]
    public async Task<IActionResult> GetNdviPreview(Guid id, CancellationToken ct)
    {
        if (CurrentUserId is not { } userId)
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized");

        var job = await queries.GetAsync(userId, id, ct);
        if (job is null || job.Type != "sentinel.fetch_tile" || job.Status != "succeeded" ||
            job.Result is not { } result ||
            !result.TryGetProperty("preview_asset", out var asset) ||
            !asset.TryGetProperty("object_key", out var keyElement))
            return NotFound();

        var objectKey = keyElement.GetString();
        if (string.IsNullOrWhiteSpace(objectKey) ||
            !objectKey.StartsWith($"results/{id:D}/", StringComparison.Ordinal) ||
            !objectKey.EndsWith(".png", StringComparison.Ordinal))
            return NotFound();

        var bucket = configuration["MINIO_BUCKET"];
        if (minio is null || string.IsNullOrWhiteSpace(bucket))
            return Problem(
                statusCode: StatusCodes.Status503ServiceUnavailable,
                title: "NDVI preview storage is not configured.");

        await using var image = new MemoryStream();
        try
        {
            await minio.GetObjectAsync(
                new GetObjectArgs()
                    .WithBucket(bucket)
                    .WithObject(objectKey)
                    .WithCallbackStream(stream => stream.CopyTo(image)),
                ct);
        }
        catch (MinioException exception)
        {
            logger.LogError(exception, "Could not read NDVI preview for job {JobId}", id);
            return Problem(
                statusCode: StatusCodes.Status503ServiceUnavailable,
                title: "NDVI preview is temporarily unavailable.");
        }

        return File(image.ToArray(), "image/png");
    }
}