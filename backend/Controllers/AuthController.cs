using System.Security.Claims;
using Cago.Backend.Models;
using Cago.Backend.Security;
using Dapper;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace Cago.Backend.Controllers;

[ApiController]
[Route("api/v1/auth")]
public sealed class AuthController(
    NpgsqlDataSource dataSource,
    JwtTokenService tokenService,
    JwtOptions jwtOptions) : ControllerBase
{
    [AllowAnonymous]
    [HttpPost("login")]
    [ProducesResponseType<LoginResponse>(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Login(LoginRequest request, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var account = await connection.QuerySingleOrDefaultAsync<AccountRow>(
            new CommandDefinition(
                """
                SELECT id, login, email, full_name AS "FullName", password_hash AS "PasswordHash", created_at AS "CreatedAt"
                FROM iam."user"
                WHERE is_active
                  AND (lower(login::text) = lower(@Identity) OR lower(email::text) = lower(@Identity))
                """,
                new { Identity = request.LoginIdentity.Trim() },
                cancellationToken: cancellationToken));

        if (account is null || !PasswordHasher.Verify(request.Password, account.PasswordHash))
        {
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized", detail: "Invalid credentials.");
        }

        var profile = await GetProfileAsync(connection, account.Id, cancellationToken);
        if (profile is null || profile.Roles.Length == 0)
        {
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized", detail: "This account has no supported government role.");
        }

        await connection.ExecuteAsync(new CommandDefinition(
            """UPDATE iam."user" SET last_login_at = now() WHERE id = @Id""",
            new { account.Id },
            cancellationToken: cancellationToken));

        var token = tokenService.Create(profile.Id, profile.FullName, profile.Email, profile.Roles);
        return Ok(new LoginResponse(token, jwtOptions.ExpiresIn, profile));
    }

    [Authorize(Policy = GovernmentRoles.Policy)]
    [HttpGet("me")]
    [ProducesResponseType<UserProfile>(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    public async Task<IActionResult> Me(CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(User.FindFirstValue("sub"), out var userId))
        {
            return Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Unauthorized");
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var profile = await GetProfileAsync(connection, userId, cancellationToken);
        if (profile is null || profile.Roles.Length == 0)
        {
            return Problem(statusCode: StatusCodes.Status403Forbidden, title: "Forbidden");
        }

        return Ok(profile);
    }

    private static async Task<UserProfile?> GetProfileAsync(
        NpgsqlConnection connection,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var account = await connection.QuerySingleOrDefaultAsync<AccountProfileRow>(
            new CommandDefinition(
                """
                SELECT id, login, email, full_name AS "FullName", created_at AS "CreatedAt"
                FROM iam."user"
                WHERE id = @UserId AND is_active
                """,
                new { UserId = userId },
                cancellationToken: cancellationToken));
        if (account is null) return null;

        var roles = (await connection.QueryAsync<string>(
            new CommandDefinition(
                """
                SELECT DISTINCT role.code
                FROM iam.user_role_scope AS user_scope
                JOIN iam.role AS role ON role.id = user_scope.role_id
                JOIN org.admin_unit AS scope_unit ON scope_unit.id = user_scope.admin_unit_id
                WHERE user_scope.user_id = @UserId
                  AND NOT scope_unit.is_deleted
                  AND scope_unit.country_code = @CountryCode
                  AND role.code = ANY(@AllowedRoles)
                ORDER BY role.code
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, CountryCode = ScopeSql.CountryCode },
                cancellationToken: cancellationToken))).ToArray();

        var scopes = (await connection.QueryAsync<UserScope>(
            new CommandDefinition(
                """
                SELECT DISTINCT unit.id AS "AdminUnitId", unit.code,
                       COALESCE(unit.name->>'ru', unit.name->>'ky', unit.name->>'en', unit.code) AS name,
                       unit.level
                FROM iam.user_role_scope AS user_scope
                JOIN iam.role AS role ON role.id = user_scope.role_id
                JOIN org.admin_unit AS unit ON unit.id = user_scope.admin_unit_id
                WHERE user_scope.user_id = @UserId
                  AND NOT EXISTS (
                      SELECT 1
                      FROM iam.user_role_scope AS admin_scope
                      JOIN iam.role AS admin_role ON admin_role.id = admin_scope.role_id
                      JOIN org.admin_unit AS admin_unit ON admin_unit.id = admin_scope.admin_unit_id
                      WHERE admin_scope.user_id = @UserId
                        AND NOT admin_unit.is_deleted
                        AND admin_unit.country_code = @CountryCode
                        AND admin_role.code = @SystemAdminRole
                  )
                  AND NOT unit.is_deleted
                  AND unit.country_code = @CountryCode
                  AND role.code = ANY(@AllowedRoles)
                ORDER BY unit.level, unit.code
                """,
                new { UserId = userId, AllowedRoles = GovernmentRoles.All, CountryCode = ScopeSql.CountryCode, SystemAdminRole = GovernmentRoles.SystemAdmin },
                cancellationToken: cancellationToken))).ToArray();

        return new UserProfile(account.Id, account.Login, account.Email, account.FullName, roles, scopes, account.CreatedAt);
    }

    private sealed record AccountRow(
        Guid Id,
        string Login,
        string? Email,
        string FullName,
        string? PasswordHash,
        DateTime CreatedAt);

    private sealed record AccountProfileRow(
        Guid Id,
        string Login,
        string? Email,
        string FullName,
        DateTime CreatedAt);
}
