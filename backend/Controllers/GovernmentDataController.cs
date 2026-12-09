using System.Security.Claims;
using System.Text.Json;
using Cago.Backend.Security;
using Dapper;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace Cago.Backend.Controllers;

[ApiController]
[Route("api/v1")]
[Authorize(Policy = GovernmentRoles.Policy)]
public sealed class GovernmentDataController(NpgsqlDataSource dataSource) : ControllerBase
{
    [HttpGet("dashboard/summary")]
    public async Task<IActionResult> Dashboard(CancellationToken cancellationToken)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var result = await connection.QuerySingleAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT
                    (SELECT count(*) FROM authorized_units) AS "territoryCount",
                    (SELECT count(*) FROM land.parcel p
                     WHERE NOT p.is_deleted AND p.admin_unit_id IN (SELECT id FROM authorized_units)) AS "parcelCount",
                    (SELECT COALESCE(sum(p.area_ha), 0) FROM land.parcel p
                     WHERE NOT p.is_deleted AND p.admin_unit_id IN (SELECT id FROM authorized_units)) AS "parcelAreaHa",
                    (SELECT count(*) FROM pasture.pasture_unit p
                     WHERE NOT p.is_deleted AND p.admin_unit_id IN (SELECT id FROM authorized_units)) AS "pastureCount",
                    (SELECT count(*) FROM monitoring.alert a
                     WHERE a.status IN ('open', 'ack') AND a.admin_unit_id IN (SELECT id FROM authorized_units)) AS "openAlertCount",
                    (SELECT max(o.observed_on) FROM monitoring.parcel_observation o
                     JOIN land.parcel p ON p.id = o.parcel_id
                     WHERE NOT p.is_deleted AND p.admin_unit_id IN (SELECT id FROM authorized_units)) AS "latestObservationDate"
                """,
                ScopeParameters(userId),
                cancellationToken: cancellationToken));
        if (result.territoryCount == 0) return ForbiddenScope();
        return Ok(result);
    }

    [HttpGet("admin-units")]
    public async Task<IActionResult> AdminUnits(CancellationToken cancellationToken)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var rows = await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT id, parent_id AS "parentId", level, code,
                       COALESCE(name->>'ru', name->>'ky', name->>'en', code) AS name,
                       ST_AsGeoJSON(geom)::json AS geometry
                FROM authorized_units
                ORDER BY level, code
                """,
                ScopeParameters(userId),
                cancellationToken: cancellationToken));
        var items = rows.ToArray();
        if (items.Length == 0) return ForbiddenScope();
        foreach (IDictionary<string, object?> row in items)
            row["geometry"] = ParseJson(row["geometry"] as string);
        return Ok(items);
    }

    [HttpGet("parcels")]
    public async Task<IActionResult> Parcels(
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        [FromQuery] Guid? adminUnitId = null,
        [FromQuery] string? status = null,
        CancellationToken cancellationToken = default)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        if (page < 1 || pageSize is < 1 or > 100)
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid pagination values.");
        var allowedStatuses = new[] { "active", "archived", "disputed", "draft" };
        if (status is not null && !allowedStatuses.Contains(status, StringComparer.Ordinal))
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid parcel status.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var parameters = ScopeParameters(userId, new { AdminUnitId = adminUnitId, Status = status });
        var count = await connection.ExecuteScalarAsync<int>(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT count(*)
                FROM land.parcel p
                WHERE NOT p.is_deleted
                  AND p.admin_unit_id IN (SELECT id FROM authorized_units)
                  AND (@AdminUnitId IS NULL OR p.admin_unit_id = @AdminUnitId)
                  AND (@Status IS NULL OR p.status = @Status)
                """,
                parameters,
                cancellationToken: cancellationToken));
        var items = (await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT p.id, p.cadastral_number AS "cadastralNumber", p.admin_unit_id AS "adminUnitId",
                       unit.code AS "adminUnitCode",
                       COALESCE(unit.name->>'ru', unit.name->>'ky', unit.name->>'en', unit.code) AS "adminUnitName",
                       category.code AS "categoryCode", p.area_ha AS "areaHa", p.status,
                       p.attrs AS attributes, ST_AsGeoJSON(p.geom)::json AS geometry,
                       p.valid_from AS "validFrom", p.updated_at AS "updatedAt",
                       latest.observation AS "latestObservation"
                FROM land.parcel p
                JOIN org.admin_unit unit ON unit.id = p.admin_unit_id
                JOIN ref.land_category category ON category.id = p.category_id
                LEFT JOIN LATERAL (
                    SELECT jsonb_build_object(
                        'observedOn', o.observed_on,
                        'ndviMean', o.ndvi_mean,
                        'ndviMin', o.ndvi_min,
                        'ndviMax', o.ndvi_max,
                        'validPixelShare', o.valid_pixel_share,
                        'provider', scene.provider,
                        'cloudCover', scene.cloud_cover,
                        'previewJobId', preview_job.id
                    ) AS observation
                    FROM monitoring.parcel_observation o
                    JOIN monitoring.satellite_scene scene ON scene.id = o.scene_id
                    LEFT JOIN LATERAL (
                        SELECT j.id
                        FROM platform.job j
                        WHERE j.type = 'sentinel.fetch_tile'
                          AND j.status = 'succeeded'
                          AND j.params->>'parcel_id' = p.id::text
                          AND j.result->>'external_id' = scene.external_id
                          AND j.result->'preview_asset'->>'object_key' IS NOT NULL
                        ORDER BY j.finished_at DESC NULLS LAST, j.id
                        LIMIT 1
                    ) preview_job ON TRUE
                    WHERE o.parcel_id = p.id
                    ORDER BY o.observed_on DESC, scene.acquired_at DESC, o.scene_id DESC
                    LIMIT 1
                ) latest ON TRUE
                WHERE NOT p.is_deleted
                  AND p.admin_unit_id IN (SELECT id FROM authorized_units)
                  AND (@AdminUnitId IS NULL OR p.admin_unit_id = @AdminUnitId)
                  AND (@Status IS NULL OR p.status = @Status)
                ORDER BY p.updated_at DESC, p.id
                LIMIT @Limit OFFSET @Offset
                """,
                new
                {
                    UserId = userId,
                    AllowedRoles = GovernmentRoles.All,
                    AdminUnitId = adminUnitId,
                    Status = status,
                    Limit = pageSize,
                    Offset = (page - 1) * pageSize
                },
                cancellationToken: cancellationToken))).ToArray();

                 foreach (IDictionary<string, object?> row in items)
        {
            row["geometry"] = ParseJson(row["geometry"] as string);
            row["attributes"] = ParseJson(row["attributes"] as string);
            row["latestObservation"] = ParseJson(row["latestObservation"] as string);
        }

        if (count == 0 && !await HasScopeAsync(connection, userId, cancellationToken)) return ForbiddenScope();
        return Ok(new { items, page, pageSize, total = count });
    }

    [HttpGet("parcels/{parcelId:guid}")]
    public async Task<IActionResult> Parcel(Guid parcelId, CancellationToken cancellationToken)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var item = await connection.QuerySingleOrDefaultAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT p.id, p.cadastral_number AS "cadastralNumber", p.admin_unit_id AS "adminUnitId",
                       unit.code AS "adminUnitCode",
                       COALESCE(unit.name->>'ru', unit.name->>'ky', unit.name->>'en', unit.code) AS "adminUnitName",
                       category.code AS "categoryCode", p.area_ha AS "areaHa", p.status,
                       p.attrs AS attributes, ST_AsGeoJSON(p.geom)::json AS geometry,
                       p.valid_from AS "validFrom", p.version, p.updated_at AS "updatedAt"
                FROM land.parcel p
                JOIN org.admin_unit unit ON unit.id = p.admin_unit_id
                JOIN ref.land_category category ON category.id = p.category_id
                WHERE p.id = @ParcelId AND NOT p.is_deleted
                  AND p.admin_unit_id IN (SELECT id FROM authorized_units)
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, ParcelId = parcelId },
                cancellationToken: cancellationToken));
        if (item is null) return NotFoundProblem();
        var row = (IDictionary<string, object?>)item;
        row["geometry"] = ParseJson(row["geometry"] as string);
        row["attributes"] = ParseJson(row["attributes"] as string);
        return Ok(item);
    }

    [HttpGet("parcels/{parcelId:guid}/observations")]
    public async Task<IActionResult> ParcelObservations(
        Guid parcelId,
        [FromQuery] int days = 90,
        CancellationToken cancellationToken = default)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        if (days is < 1 or > 3650)
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "days must be between 1 and 3650.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var observations = await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT o.observed_on AS "observedOn", o.ndvi_mean AS "ndviMean",
                       o.ndvi_min AS "ndviMin", o.ndvi_max AS "ndviMax",
                       o.valid_pixel_share AS "validPixelShare", scene.provider AS provider,
                       scene.cloud_cover AS "cloudCover"
                FROM monitoring.parcel_observation o
                JOIN land.parcel p ON p.id = o.parcel_id
                JOIN monitoring.satellite_scene scene ON scene.id = o.scene_id
                WHERE p.id = @ParcelId AND NOT p.is_deleted
                  AND p.admin_unit_id IN (SELECT id FROM authorized_units)
                  AND o.observed_on >= current_date - @Days
                ORDER BY o.observed_on DESC
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, ParcelId = parcelId, Days = days },
                cancellationToken: cancellationToken));
        var result = observations.ToArray();
        if (result.Length == 0 && !await ParcelIsAccessibleAsync(connection, userId, parcelId, cancellationToken))
            return NotFoundProblem();
        return Ok(result);
    }

    [HttpGet("alerts")]
    public async Task<IActionResult> Alerts(
        [FromQuery] string? status = null,
        [FromQuery] string? severity = null,
        [FromQuery] int limit = 100,
        CancellationToken cancellationToken = default)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        if (status is not null && status is not ("open" or "ack" or "resolved"))
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid alert status.");
        if (severity is not null && severity is not ("info" or "warning" or "critical"))
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid alert severity.");
        if (limit is < 1 or > 500)
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "limit must be between 1 and 500.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var items = await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT a.id, a.rule_code AS "ruleCode", a.parcel_id AS "parcelId",
                       p.cadastral_number AS "cadastralNumber", a.admin_unit_id AS "adminUnitId",
                       unit.code AS "adminUnitCode", a.severity, a.status, a.raised_at AS "raisedAt",
                       a.payload
                FROM monitoring.alert a
                JOIN land.parcel p ON p.id = a.parcel_id
                JOIN org.admin_unit unit ON unit.id = a.admin_unit_id
                WHERE a.admin_unit_id IN (SELECT id FROM authorized_units)
                  AND (@Status IS NULL OR a.status = @Status)
                  AND (@Severity IS NULL OR a.severity = @Severity)
                ORDER BY a.raised_at DESC
                LIMIT @Limit
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, Status = status, Severity = severity, Limit = limit },
                cancellationToken: cancellationToken));
        if (!await HasScopeAsync(connection, userId, cancellationToken)) return ForbiddenScope();
        var list = items.ToArray();
        foreach (IDictionary<string, object?> row in list)
            row["payload"] = ParseJson(row["payload"] as string);
        return Ok(list);
    }

    [HttpPatch("alerts/{alertId:guid}/status")]
    public async Task<IActionResult> UpdateAlertStatus(
        Guid alertId,
        AlertStatusRequest request,
        CancellationToken cancellationToken)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        if (request.Status is not ("ack" or "resolved"))
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Status must be ack or resolved.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var updated = await connection.QuerySingleOrDefaultAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte},
                changed AS (
                    UPDATE monitoring.alert
                    SET status = @Status
                    WHERE id = @AlertId
                      AND admin_unit_id IN (SELECT id FROM authorized_units)
                    RETURNING id, rule_code AS "ruleCode", parcel_id AS "parcelId",
                              admin_unit_id AS "adminUnitId", severity, status, raised_at AS "raisedAt", payload
                )
                SELECT * FROM changed
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, AlertId = alertId, request.Status },
                cancellationToken: cancellationToken));
        if (updated is null) return NotFoundProblem();
        var row = (IDictionary<string, object?>)updated;
        row["payload"] = ParseJson(row["payload"] as string);
        return Ok(updated);
    }

    [HttpGet("satellite-scenes")]
    public async Task<IActionResult> SatelliteScenes(
        [FromQuery] int limit = 100,
        CancellationToken cancellationToken = default)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        if (limit is < 1 or > 500)
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "limit must be between 1 and 500.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var items = await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT DISTINCT scene.id, scene.provider, scene.external_id AS "externalId",
                       scene.acquired_at AS "acquiredAt", scene.cloud_cover AS "cloudCover",
                       scene.status, scene.cog_object_key AS "objectKey"
                FROM monitoring.satellite_scene scene
                JOIN monitoring.parcel_observation observation ON observation.scene_id = scene.id
                JOIN land.parcel parcel ON parcel.id = observation.parcel_id
                WHERE NOT parcel.is_deleted
                  AND parcel.admin_unit_id IN (SELECT id FROM authorized_units)
                ORDER BY scene.acquired_at DESC
                LIMIT @Limit
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, Limit = limit },
                cancellationToken: cancellationToken));
        if (!await HasScopeAsync(connection, userId, cancellationToken)) return ForbiddenScope();
        return Ok(items);
    }

    [HttpGet("pastures")]
    public async Task<IActionResult> Pastures(
        [FromQuery] Guid? adminUnitId = null,
        CancellationToken cancellationToken = default)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var items = await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT pasture.id, pasture.parcel_id AS "parcelId", pasture.admin_unit_id AS "adminUnitId",
                       unit.code AS "adminUnitCode",
                       COALESCE(pasture.name->>'ru', pasture.name->>'ky', pasture.name->>'en') AS name,
                       pasture.season, pasture.area_ha AS "areaHa",
                       pasture.carrying_capacity_su AS "carryingCapacitySu",
                       ST_AsGeoJSON(pasture.geom)::json AS geometry
                FROM pasture.pasture_unit pasture
                JOIN org.admin_unit unit ON unit.id = pasture.admin_unit_id
                WHERE NOT pasture.is_deleted
                  AND pasture.admin_unit_id IN (SELECT id FROM authorized_units)
                  AND (@AdminUnitId IS NULL OR pasture.admin_unit_id = @AdminUnitId)
                ORDER BY unit.code, pasture.id
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, AdminUnitId = adminUnitId },
                cancellationToken: cancellationToken));
        if (!await HasScopeAsync(connection, userId, cancellationToken)) return ForbiddenScope();
        var list = items.ToArray();
        foreach (IDictionary<string, object?> row in list)
            row["geometry"] = ParseJson(row["geometry"] as string);
        return Ok(list);
    }

    [HttpGet("crop-declarations")]
    public async Task<IActionResult> CropDeclarations(
        [FromQuery] short? year = null,
        CancellationToken cancellationToken = default)
    {
        if (!TryGetUserId(out var userId)) return UnauthorizedProblem();
        if (year is < 1900 or > 2200)
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid year.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var items = await connection.QueryAsync(
            new CommandDefinition(
                $"""
                {ScopeSql.Cte}
                SELECT season.year, season.code AS "seasonCode", crop.code AS "cropCode",
                       COUNT(*) AS "declarationCount", SUM(declaration.area_ha) AS "areaHa"
                FROM crop.crop_declaration declaration
                JOIN crop.season season ON season.id = declaration.season_id
                JOIN ref.crop crop ON crop.id = declaration.crop_id
                JOIN land.parcel parcel ON parcel.id = declaration.parcel_id
                WHERE parcel.admin_unit_id IN (SELECT id FROM authorized_units)
                  AND NOT parcel.is_deleted
                  AND (@Year IS NULL OR season.year = @Year)
                GROUP BY season.year, season.code, crop.code
                ORDER BY season.year DESC, season.code, crop.code
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, Year = year },
                cancellationToken: cancellationToken));
        if (!await HasScopeAsync(connection, userId, cancellationToken)) return ForbiddenScope();
        var list = items.ToArray();
        foreach (IDictionary<string, object?> row in list)
            row["geometry"] = ParseJson(row["geometry"] as string);
        return Ok(list);
    }

private static JsonElement? ParseJson(string? json)
{
    if (string.IsNullOrWhiteSpace(json)) return null;
    using var doc = JsonDocument.Parse(json);
    return doc.RootElement.Clone();
}

    private bool TryGetUserId(out Guid userId) =>
        Guid.TryParse(User.FindFirstValue("sub"), out userId);

    private static object ScopeParameters(Guid userId, object? additional = null)
    {
        var parameters = new DynamicParameters();
        parameters.Add("UserId", userId);
        parameters.Add("AllowedRoles", GovernmentRoles.All);
        if (additional is not null) parameters.AddDynamicParams(additional);
        return parameters;
    }

    private static async Task<bool> HasScopeAsync(
        NpgsqlConnection connection,
        Guid userId,
        CancellationToken cancellationToken)
    {
        return await connection.ExecuteScalarAsync<bool>(new CommandDefinition(
            $"""
            {ScopeSql.Cte}
            SELECT EXISTS (SELECT 1 FROM authorized_units)
            """,
            new { UserId = userId, AllowedRoles = GovernmentRoles.All },
            cancellationToken: cancellationToken));
    }

    private static async Task<bool> ParcelIsAccessibleAsync(
        NpgsqlConnection connection,
        Guid userId,
        Guid parcelId,
        CancellationToken cancellationToken)
    {
        return await connection.ExecuteScalarAsync<bool>(new CommandDefinition(
            $"""
            {ScopeSql.Cte}
            SELECT EXISTS (
                SELECT 1 FROM land.parcel p
                WHERE p.id = @ParcelId AND NOT p.is_deleted
                  AND p.admin_unit_id IN (SELECT id FROM authorized_units)
            )
            """,
            new { UserId = userId, AllowedRoles = GovernmentRoles.All, ParcelId = parcelId },
            cancellationToken: cancellationToken));
    }

    private IActionResult UnauthorizedProblem() =>
        Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized");

    private IActionResult ForbiddenScope() =>
        Problem(statusCode: StatusCodes.Status403Forbidden, title: "No active administrative-unit scope is assigned to this account.");

    private IActionResult NotFoundProblem() =>
        Problem(statusCode: StatusCodes.Status404NotFound, title: "Not Found");
}

public sealed class AlertStatusRequest
{
    public string Status { get; init; } = "";
}
