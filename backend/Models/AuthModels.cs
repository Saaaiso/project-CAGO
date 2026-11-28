using System.ComponentModel.DataAnnotations;

namespace Cago.Backend.Models;

public sealed class LoginRequest
{
    [Required, MinLength(1), MaxLength(320)]
    public string Identity { get; init; } = "";

    [Required, MinLength(1), MaxLength(128)]
    public string Password { get; init; } = "";
}

public sealed record UserProfile(
    Guid Id,
    string Login,
    string? Email,
    string FullName,
    string[] Roles,
    IReadOnlyList<UserScope> Scopes,
    DateTime CreatedAt);

public sealed record UserScope(Guid AdminUnitId, string Code, string Name, short Level);

public sealed record LoginResponse(string AccessToken, int ExpiresIn, UserProfile User);
