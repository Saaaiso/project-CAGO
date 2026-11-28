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
}
