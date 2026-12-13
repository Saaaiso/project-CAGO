using System.Text.Json;
using Cago.Backend.Jobs;
using Cago.Backend.Security;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Cago.Backend.Controllers;

[ApiController]
[Route("api/v1/jobs")]
[Authorize(Policy = GovernmentRoles.Policy)]
public sealed class JobsController(JobService jobs) : ControllerBase
{
    public sealed record SentinelTileRequest(
        double[] Bbox, string DateFrom, string DateTo,
        int MaxCloud = 30, int Width = 512, int Height = 512);

    [HttpPost("sentinel-tile")]
    public async Task<IActionResult> CreateSentinelTile(SentinelTileRequest req)
    {
        if (req.Bbox is not { Length: 4 })
            return BadRequest(new { error = "bbox must be [lon_min, lat_min, lon_max, lat_max]" });

        // Ключи params в snake_case, так их ждёт воркер (SentinelParams)
        var jobParams = new Dictionary<string, object>
        {
            ["bbox"] = req.Bbox,
            ["date_from"] = req.DateFrom,
            ["date_to"] = req.DateTo,
            ["max_cloud"] = req.MaxCloud,
            ["width"] = req.Width,
            ["height"] = req.Height,
        };

        // TODO: подставить id пользователя из JWT-клейма вместо null
        Guid? userId = Guid.TryParse(User.FindFirst("sub")?.Value, out var uid) ? uid : null;
        var jobId = await jobs.EnqueueAsync("sentinel.fetch_tile", jobParams, requestedBy: userId);

        return Accepted($"/api/v1/jobs/{jobId}", new { id = jobId, status = "queued" });
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Get(Guid id)
    {
        var job = await jobs.GetAsync(id);
        if (job is null) return NotFound();

        return Ok(new
        {
            job.Id, job.Type, job.Status, job.Attempts,
            job.CreatedAt, job.StartedAt, job.FinishedAt,
            Result = job.Result is null ? (JsonElement?)null : JsonSerializer.Deserialize<JsonElement>(job.Result)
        });
    }
}