using Cago.Backend.Security;
using Dapper;
using Npgsql;

namespace Cago.Backend;

public sealed class ApplicationBootstrapper(
    NpgsqlDataSource dataSource,
    IConfiguration configuration,
    ILogger<ApplicationBootstrapper> logger)
{
    private static readonly (string Code, string Name)[] RequiredRoles =
    [
        (GovernmentRoles.SystemAdmin, """{"ru":"Системный администратор","ky":"Системалык администратор"}"""),
        (GovernmentRoles.AiylSpecialist, """{"ru":"Специалист айыл окмоту","ky":"Айыл өкмөтүнүн адиси"}""")
    ];

    public async Task InitializeAsync(CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using (var transaction = await connection.BeginTransactionAsync(cancellationToken))
        {
            await connection.ExecuteAsync(new CommandDefinition(
                "SELECT pg_advisory_xact_lock(hashtext('cago.gov-role-codes'))",
                transaction: transaction,
                cancellationToken: cancellationToken));

            var nextId = await connection.ExecuteScalarAsync<int>(new CommandDefinition(
                "SELECT COALESCE(max(id), 0)::integer + 1 FROM iam.role",
                transaction: transaction,
                cancellationToken: cancellationToken));

            foreach (var role in RequiredRoles)
            {
                var existingId = await connection.ExecuteScalarAsync<short?>(new CommandDefinition(
                    "SELECT id FROM iam.role WHERE code = @Code",
                    new { role.Code },
                    transaction,
                    cancellationToken: cancellationToken));
                if (existingId is not null) continue;

                if (nextId is <= 0 or > short.MaxValue)
                    throw new InvalidOperationException("No available iam.role identifiers.");
                await connection.ExecuteAsync(new CommandDefinition(
                    """
                    INSERT INTO iam.role (id, code, name)
                    VALUES (@Id, @Code, CAST(@Name AS jsonb))
                    """,
                    new { Id = (short)nextId, role.Code, role.Name },
                    transaction,
                    cancellationToken: cancellationToken));
                nextId++;
            }

            await transaction.CommitAsync(cancellationToken);
        }

        await ProvisionInitialAdminAsync(connection, cancellationToken);
    }

    private async Task ProvisionInitialAdminAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var login = configuration["BOOTSTRAP_ADMIN_LOGIN"];
        if (string.IsNullOrWhiteSpace(login)) return;

        var password = configuration["BOOTSTRAP_ADMIN_PASSWORD"];
        var fullName = configuration["BOOTSTRAP_ADMIN_FULL_NAME"];
        var email = configuration["BOOTSTRAP_ADMIN_EMAIL"];
        var adminUnitCode = configuration["BOOTSTRAP_ADMIN_UNIT_CODE"];
        if (string.IsNullOrWhiteSpace(password) || password.Length < 12 ||
            string.IsNullOrWhiteSpace(fullName) || string.IsNullOrWhiteSpace(adminUnitCode))
        {
            throw new InvalidOperationException(
                "Bootstrap admin requires BOOTSTRAP_ADMIN_PASSWORD (12+ characters), BOOTSTRAP_ADMIN_FULL_NAME, and BOOTSTRAP_ADMIN_UNIT_CODE.");
        }

        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var existingId = await connection.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            """SELECT id FROM iam."user" WHERE lower(login::text) = lower(@Login)""",
            new { Login = login.Trim() },
            transaction,
            cancellationToken: cancellationToken));
        if (existingId is not null)
        {
            logger.LogInformation("Bootstrap administrator already exists; credentials were not changed.");
            await transaction.CommitAsync(cancellationToken);
            return;
        }

        var adminUnitId = await connection.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            """
            SELECT id FROM org.admin_unit
            WHERE code = @AdminUnitCode AND NOT is_deleted
            ORDER BY level LIMIT 1
            """,
            new { AdminUnitCode = adminUnitCode.Trim() },
            transaction,
            cancellationToken: cancellationToken));
        if (adminUnitId is null)
            throw new InvalidOperationException("BOOTSTRAP_ADMIN_UNIT_CODE does not match an active administrative unit.");

        var roleId = await connection.ExecuteScalarAsync<short>(new CommandDefinition(
            "SELECT id FROM iam.role WHERE code = @RoleCode",
            new { RoleCode = GovernmentRoles.SystemAdmin },
            transaction,
            cancellationToken: cancellationToken));

        var userId = Guid.NewGuid();
        await connection.ExecuteAsync(new CommandDefinition(
            """
            INSERT INTO iam."user" (id, login, email, full_name, password_hash)
            VALUES (@Id, @Login, @Email, @FullName, @PasswordHash)
            """,
            new
            {
                Id = userId,
                Login = login.Trim(),
                Email = string.IsNullOrWhiteSpace(email) ? null : email.Trim(),
                FullName = fullName.Trim(),
                PasswordHash = PasswordHasher.Hash(password)
            },
            transaction,
            cancellationToken: cancellationToken));
        await connection.ExecuteAsync(new CommandDefinition(
            """
            INSERT INTO iam.user_role_scope (user_id, role_id, admin_unit_id)
            VALUES (@UserId, @RoleId, @AdminUnitId)
            """,
            new { UserId = userId, RoleId = roleId, AdminUnitId = adminUnitId },
            transaction,
            cancellationToken: cancellationToken));
        await transaction.CommitAsync(cancellationToken);
        logger.LogWarning("Created the initial system administrator from bootstrap environment variables.");
    }
}
