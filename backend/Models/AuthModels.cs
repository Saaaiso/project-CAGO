using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;

namespace Cago.Backend.Models;

public sealed class LoginRequest : IValidatableObject
{
    [MaxLength(320)]
    public string? Identity { get; init; }

    [JsonPropertyName("login"), MaxLength(320)]
    public string? Login { get; init; }

    [Required, MinLength(1), MaxLength(128)]
    public string Password { get; init; } = "";

    [JsonIgnore]
    public string LoginIdentity =>
        !string.IsNullOrWhiteSpace(Identity) ? Identity : Login ?? "";

    public IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        if (string.IsNullOrWhiteSpace(Identity) && string.IsNullOrWhiteSpace(Login))
            yield return new ValidationResult(
                "Either identity or login is required.",
                new[] { nameof(Identity), nameof(Login) });
    }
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
