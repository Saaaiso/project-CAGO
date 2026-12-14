using System.Text;
using Cago.Backend;
using Cago.Backend.Security;
using Minio;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using Npgsql;
using StackExchange.Redis;
using Cago.Backend.Jobs;

if (args.Length == 1 && args[0] == "--hash-password")
{
    Console.Write("Password: ");
    var password = ReadHiddenPassword();
    Console.WriteLine(PasswordHasher.Hash(password));
    return;
}

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls(builder.Configuration["ASPNETCORE_URLS"] ?? "http://localhost:5000");

var jwtKey = builder.Configuration["BACKEND_JWT_KEY"];
if (string.IsNullOrWhiteSpace(jwtKey) || Encoding.UTF8.GetByteCount(jwtKey) < 32)
{
    throw new InvalidOperationException("BACKEND_JWT_KEY must contain at least 32 bytes.");
}

var jwtIssuer = builder.Configuration["BACKEND_JWT_ISSUER"] ?? "cago";
var jwtAudience = builder.Configuration["BACKEND_JWT_AUDIENCE"] ?? "cago-api";
var jwtExpiry = int.TryParse(builder.Configuration["BACKEND_JWT_EXPIRY_SECONDS"], out var expiry) && expiry is >= 300 and <= 86400
    ? expiry
    : 3600;

var connectionString = new NpgsqlConnectionStringBuilder
{
    Host = builder.Configuration["POSTGRES_HOST"] ?? "localhost",
    Port = int.TryParse(builder.Configuration["POSTGRES_PORT"], out var port) ? port : 5432,
    Database = builder.Configuration["POSTGRES_DB"] ?? "cago",
    Username = builder.Configuration["APP_DB_USER"] ?? "back_aidar",
    Password = builder.Configuration["APP_DB_PASSWORD"] ?? "",
    Timeout = 5,
    CommandTimeout = 15,
    MaxPoolSize = 50
}.ConnectionString;

var redisOptions = new ConfigurationOptions
{
    EndPoints = { $"{builder.Configuration["REDIS_HOST"] ?? "localhost"}:{builder.Configuration["REDIS_PORT"] ?? "6379"}" },
    User = "cago-backend",                                          // не redis-admin
    Password = builder.Configuration["REDIS_BACKEND_PASSWORD"],
    AbortOnConnectFail = false                                      // не падать при старте, если Redis ещё поднимается
};
builder.Services.AddSingleton<IConnectionMultiplexer>(_ => ConnectionMultiplexer.Connect(redisOptions));
builder.Services.AddSingleton<JobService>();
builder.Services.AddHostedService<OutboxPublisher>();
builder.Services.AddSingleton<JobQueryService>();
var minioUser = builder.Configuration["MINIO_BACKEND_USER"];
var minioPassword = builder.Configuration["MINIO_BACKEND_PASSWORD"];
if (!string.IsNullOrWhiteSpace(minioUser) && !string.IsNullOrWhiteSpace(minioPassword))
{
    builder.Services.AddSingleton<IMinioClient>(_ => new MinioClient()
        .WithEndpoint(builder.Configuration["MINIO_ENDPOINT"] ?? "localhost:9000")
        .WithCredentials(minioUser, minioPassword)
        .WithSSL(false)
        .Build());
}

var parcelJobOptions = builder.Configuration.GetSection("ParcelJobs").Get<ParcelJobSchedulerOptions>()
    ?? new ParcelJobSchedulerOptions();
if (parcelJobOptions.Enabled)
{
    if (parcelJobOptions.PilotAdminUnitIds.Length == 0)
        throw new InvalidOperationException("ParcelJobs:PilotAdminUnitIds must be configured when parcel scheduling is enabled.");
    if (parcelJobOptions.MaxCloud is < 0 or > 100)
        throw new InvalidOperationException("ParcelJobs:MaxCloud must be between 0 and 100.");
    if (parcelJobOptions.Width < 1 || parcelJobOptions.Height < 1)
        throw new InvalidOperationException("ParcelJobs:Width and ParcelJobs:Height must be positive.");

    builder.Services.AddSingleton(parcelJobOptions);
    builder.Services.AddHostedService<ParcelJobScheduler>();
}

builder.Services.AddSingleton(NpgsqlDataSource.Create(connectionString));
builder.Services.AddSingleton(new JwtOptions(jwtKey, jwtIssuer, jwtAudience, jwtExpiry));
builder.Services.AddSingleton<JwtTokenService>();
builder.Services.AddSingleton<ApplicationBootstrapper>();
builder.Services.AddControllers();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(options =>
{
    options.SwaggerDoc("v1", new() { Title = "CAGO Government API", Version = "v1" });
    options.AddSecurityDefinition("Bearer", new Microsoft.OpenApi.Models.OpenApiSecurityScheme
    {
        Name = "Authorization",
        Type = Microsoft.OpenApi.Models.SecuritySchemeType.Http,
        Scheme = "bearer",
        BearerFormat = "JWT",
        In = Microsoft.OpenApi.Models.ParameterLocation.Header
    });
    options.AddSecurityRequirement(new Microsoft.OpenApi.Models.OpenApiSecurityRequirement
    {
        {
            new Microsoft.OpenApi.Models.OpenApiSecurityScheme
            {
                Reference = new Microsoft.OpenApi.Models.OpenApiReference
                {
                    Type = Microsoft.OpenApi.Models.ReferenceType.SecurityScheme,
                    Id = "Bearer"
                }
            },
            Array.Empty<string>()
        }
    });
});
builder.Services.AddProblemDetails();
builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.MapInboundClaims = false;
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidIssuer = jwtIssuer,
            ValidateAudience = true,
            ValidAudience = jwtAudience,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtKey)),
            ValidateLifetime = true,
            ClockSkew = TimeSpan.FromSeconds(30),
            RoleClaimType = "roles",
            NameClaimType = "name"
        };
    });
builder.Services.AddAuthorization(options =>
{
    options.AddPolicy(GovernmentRoles.Policy, policy =>
        policy.RequireAuthenticatedUser().RequireRole(GovernmentRoles.All));
});

var app = builder.Build();
await app.Services.GetRequiredService<ApplicationBootstrapper>().InitializeAsync(CancellationToken.None);
app.UseExceptionHandler();
app.UseSwagger();
app.UseSwaggerUI();
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();
app.Run();

static string ReadHiddenPassword()
{
    var chars = new List<char>();
    while (true)
    {
        var key = Console.ReadKey(intercept: true);
        if (key.Key == ConsoleKey.Enter) break;
        if (key.Key == ConsoleKey.Backspace)
        {
            if (chars.Count > 0) chars.RemoveAt(chars.Count - 1);
            continue;
        }
        if (!char.IsControl(key.KeyChar)) chars.Add(key.KeyChar);
    }

    Console.WriteLine();
    return new string(chars.ToArray());
}
