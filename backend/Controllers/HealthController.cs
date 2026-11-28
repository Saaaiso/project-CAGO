using Dapper;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace Cago.Backend.Controllers;

[ApiController]
[Route("api/v1/health")]
public sealed class HealthController(NpgsqlDataSource dataSource, ILogger<HealthController> logger) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Get(CancellationToken cancellationToken)
    {
        try
        {
            await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
            await connection.ExecuteScalarAsync<int>(new CommandDefinition("SELECT 1", cancellationToken: cancellationToken));
            return Ok(new { status = "Healthy", postgres = "Healthy" });
        }
        catch (NpgsqlException exception)
        {
            logger.LogError(exception, "Health check could not connect to PostgreSQL.");
            return Problem(statusCode: StatusCodes.Status503ServiceUnavailable, title: "Service Unavailable", detail: "PostgreSQL is unavailable.");
        }
    }
}
