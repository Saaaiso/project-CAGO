namespace Cago.Backend.Security;

public static class ScopeSql
{
    public const string CountryCode = "KG";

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
              AND scope_unit.country_code = 'KG'
              AND role.code = ANY(@AllowedRoles)
            UNION
            SELECT country_unit.path
            FROM org.admin_unit AS country_unit
            WHERE country_unit.parent_id IS NULL
              AND country_unit.level = 0
              AND country_unit.country_code = 'KG'
              AND NOT country_unit.is_deleted
              AND EXISTS (
                  SELECT 1
                  FROM iam.user_role_scope AS admin_scope
                  JOIN iam.role AS admin_role ON admin_role.id = admin_scope.role_id
                  JOIN iam."user" AS account ON account.id = admin_scope.user_id
                  JOIN org.admin_unit AS admin_unit ON admin_unit.id = admin_scope.admin_unit_id
                  WHERE admin_scope.user_id = @UserId
                    AND account.is_active
                    AND NOT admin_unit.is_deleted
                    AND admin_unit.country_code = 'KG'
                    AND admin_role.code = 'system_admin'
              )
        ),
        authorized_units AS (
            SELECT DISTINCT unit.id, unit.parent_id, unit.level, unit.code, unit.name, unit.path, unit.geom
            FROM org.admin_unit AS unit
            JOIN scope_paths AS scope ON unit.path <@ scope.path
            WHERE NOT unit.is_deleted
              AND unit.country_code = 'KG'
        )
        """;
}
