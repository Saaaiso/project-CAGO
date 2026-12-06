namespace Cago.Backend.Security;

public static class ScopeSql
{
    public const string Cte = """
        WITH scope_paths AS (
            SELECT DISTINCT scope_unit.path
            FROM iam.user_role_scope AS user_scope
            JOIN iam.role AS role ON role.id = user_scope.role_id
            JOIN org.admin_unit AS scope_unit ON scope_unit.id = user_scope.admin_unit_id
            JOIN iam."user" AS account ON account.id = user_scope.user_id
            WHERE user_scope.user_id = @UserId
              AND account.is_active
              AND NOT scope_unit.is_deleted
              AND role.code = ANY(@AllowedRoles)
        ),
        authorized_units AS (
            SELECT DISTINCT unit.id, unit.parent_id, unit.level, unit.code, unit.name, unit.path, unit.geom
            FROM org.admin_unit AS unit
            JOIN scope_paths AS scope ON unit.path <@ scope.path
            WHERE NOT unit.is_deleted
        )
        """;
}
