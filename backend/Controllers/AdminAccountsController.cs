using System.Security.Claims;
using Cago.Backend.Models;
using Cago.Backend.Security;
using Dapper;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace Cago.Backend.Controllers;

[ApiController]
[Route("api/v1/admin/accounts")]
[Authorize(Policy = GovernmentRoles.Policy, Roles = GovernmentRoles.SystemAdmin)]
public sealed class AdminAccountsController(NpgsqlDataSource dataSource) : ControllerBase
{
    [HttpGet]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> List(CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var rows = await connection.QueryAsync<AccountScopeRow>(new CommandDefinition(
            """
            SELECT account.id AS "Id", account.login AS "Login", account.email AS "Email",
                   account.full_name AS "FullName", account.is_active AS "IsActive",
                   account.created_at AS "CreatedAt", role.code AS "RoleCode",
                   unit.id AS "AdminUnitId", unit.code AS "AdminUnitCode",
                   COALESCE(unit.name->>'ru', unit.name->>'ky', unit.name->>'en', unit.code) AS "AdminUnitName",
                   unit.level AS "AdminUnitLevel"
            FROM iam."user" AS account
            JOIN iam.user_role_scope AS user_scope ON user_scope.user_id = account.id
            JOIN iam.role AS role ON role.id = user_scope.role_id
            JOIN org.admin_unit AS unit ON unit.id = user_scope.admin_unit_id
            WHERE role.code = ANY(@AllowedRoles)
              AND unit.country_code = @CountryCode
              AND NOT unit.is_deleted
            ORDER BY account.created_at DESC, account.login, unit.level, unit.code
            """,
            new { AllowedRoles = GovernmentRoles.All, CountryCode = ScopeSql.CountryCode },
            cancellationToken: cancellationToken));

        var items = rows
            .GroupBy(row => new { row.Id, row.Login, row.Email, row.FullName, row.IsActive, row.CreatedAt })
            .Select(group =>
            {
                var roles = group.Select(row => row.RoleCode).Distinct().ToArray();
                var scopes = roles.Contains(GovernmentRoles.SystemAdmin)
                    ? Array.Empty<object>()
                    : group.Where(row => row.AdminUnitId.HasValue)
                        .Select(row => new
                        {
                            adminUnitId = row.AdminUnitId,
                            code = row.AdminUnitCode,
                            name = row.AdminUnitName,
                            level = row.AdminUnitLevel
                        })
                        .Distinct()
                        .Cast<object>()
                        .ToArray();
                return new
                {
                    id = group.Key.Id,
                    login = group.Key.Login,
                    email = group.Key.Email,
                    fullName = group.Key.FullName,
                    isActive = group.Key.IsActive,
                    createdAt = group.Key.CreatedAt,
                    roles,
                    hasFullCountryAccess = roles.Contains(GovernmentRoles.SystemAdmin),
                    scopes
                };
            })
            .ToArray();
        return Ok(new { items });
    }

    [HttpPost]
    [ProducesResponseType(StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Create(AccountProvisionRequest request, CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(User.FindFirstValue("sub"), out var adminId))
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized");
        if (request.RoleCode is not (GovernmentRoles.SystemAdmin or GovernmentRoles.AiylSpecialist))
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Unsupported government role.");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var targetInScope = await connection.ExecuteScalarAsync<bool>(new CommandDefinition(
            $"""
            {ScopeSql.Cte}
            SELECT EXISTS (SELECT 1 FROM authorized_units WHERE id = @AdminUnitId)
            """,
            new { UserId = adminId, AllowedRoles = GovernmentRoles.All, request.AdminUnitId },
            transaction,
            cancellationToken: cancellationToken));
        if (!targetInScope)
            return Problem(statusCode: StatusCodes.Status403Forbidden, title: "The requested administrative unit is outside your scope.");

        var roleId = await connection.ExecuteScalarAsync<short?>(new CommandDefinition(
            "SELECT id FROM iam.role WHERE code = @RoleCode",
            new { request.RoleCode },
            transaction,
            cancellationToken: cancellationToken));
        if (roleId is null)
            return Problem(statusCode: StatusCodes.Status409Conflict, title: "The requested role is not configured in the database.");

        var userId = Guid.NewGuid();
        try
        {
            await connection.ExecuteAsync(new CommandDefinition(
                """
                INSERT INTO iam."user" (id, login, email, full_name, password_hash)
                VALUES (@UserId, @Login, @Email, @FullName, @PasswordHash)
                """,
                new
                {
                    UserId = userId,
                    Login = request.Login.Trim(),
                    Email = string.IsNullOrWhiteSpace(request.Email) ? null : request.Email.Trim(),
                    FullName = request.FullName.Trim(),
                    PasswordHash = PasswordHasher.Hash(request.Password)
                },
                transaction,
                cancellationToken: cancellationToken));
            await connection.ExecuteAsync(new CommandDefinition(
                """
                INSERT INTO iam.user_role_scope (user_id, role_id, admin_unit_id)
                VALUES (@UserId, @RoleId, @AdminUnitId)
                """,
                new { UserId = userId, RoleId = roleId.Value, request.AdminUnitId },
                transaction,
                cancellationToken: cancellationToken));
            await transaction.CommitAsync(cancellationToken);
        }
        catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            await transaction.RollbackAsync(cancellationToken);
            return Problem(statusCode: StatusCodes.Status409Conflict, title: "Login or email is already in use.");
        }

        return Created($"/api/v1/admin/accounts/{userId}", new
        {
            id = userId,
            login = request.Login.Trim(),
            email = string.IsNullOrWhiteSpace(request.Email) ? null : request.Email.Trim(),
            fullName = request.FullName.Trim(),
            roleCode = request.RoleCode,
            adminUnitId = request.AdminUnitId
        });
    }

    private sealed record AccountScopeRow(
        Guid Id,
        string Login,
        string? Email,
        string FullName,
        bool IsActive,
        DateTime CreatedAt,
        string RoleCode,
        Guid? AdminUnitId,
        string? AdminUnitCode,
        string? AdminUnitName,
        short? AdminUnitLevel);
}
