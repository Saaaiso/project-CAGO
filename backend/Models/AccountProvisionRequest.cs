using System.ComponentModel.DataAnnotations;

namespace Cago.Backend.Models;

public sealed class AccountProvisionRequest
{
    [Required, MinLength(3), MaxLength(100)]
    public string Login { get; init; } = "";

    [EmailAddress, MaxLength(320)]
    public string? Email { get; init; }

    [Required, MinLength(1), MaxLength(200)]
    public string FullName { get; init; } = "";

    [Required, MinLength(12), MaxLength(128)]
    public string Password { get; init; } = "";

    [Required]
    public string RoleCode { get; init; } = "";

    [Required]
    public Guid AdminUnitId { get; init; }
}
