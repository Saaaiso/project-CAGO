namespace Cago.Backend.Security;

public static class GovernmentRoles
{
    public const string SystemAdmin = "system_admin";
    public const string AiylSpecialist = "aiyl_specialist";
    public const string Policy = "GovernmentStaff";
    public static readonly string[] All = [SystemAdmin, AiylSpecialist];
}

public sealed record JwtOptions(string Key, string Issuer, string Audience, int ExpiresIn);
