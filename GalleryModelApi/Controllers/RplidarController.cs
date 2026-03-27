using Microsoft.AspNetCore.Mvc;
using GalleryModelApi.Services;

namespace GalleryModelApi.Controllers;

/// <summary>
/// Serves processed RPLidar scan data and obstacle detection results.
/// Follows the same pattern as existing room/tracking controllers.
///
/// Endpoints:
///   GET  /api/rplidar/scans                     — list available .xyz files
///   GET  /api/rplidar/scans/{filename}           — full classified scan
///   GET  /api/rplidar/scans/{filename}/obstacles  — obstacle clusters only
///   GET  /api/rplidar/scans/{filename}/floorplan  — 2D floor + obstacle footprints
///   POST /api/rplidar/upload                      — upload a new .xyz file
/// </summary>
[ApiController]
[Route("api/rplidar")]
public class RplidarController : ControllerBase
{
    private readonly RplidarScanService _scanService;
    private readonly IConfiguration _configuration;
    private readonly ILogger<RplidarController> _logger;

    public RplidarController(
        RplidarScanService scanService,
        IConfiguration configuration,
        ILogger<RplidarController> logger)
    {
        _scanService = scanService;
        _configuration = configuration;
        _logger = logger;
    }

    private string ScanDirectory =>
        _configuration.GetValue<string>("RplidarScan:ScanDirectory")
        ?? Path.Combine(Directory.GetCurrentDirectory(), "Data", "rplidar_scans");

    /// <summary>
    /// List all available .xyz scan files.
    /// </summary>
    [HttpGet("scans")]
    public IActionResult ListScans()
    {
        if (!Directory.Exists(ScanDirectory))
            return Ok(Array.Empty<object>());

        var scans = Directory.GetFiles(ScanDirectory, "*.xyz")
            .Select(f => new
            {
                filename = Path.GetFileName(f),
                sizeBytes = new FileInfo(f).Length,
                modified = new FileInfo(f).LastWriteTimeUtc
            })
            .OrderByDescending(s => s.modified)
            .ToList();

        return Ok(scans);
    }

    /// <summary>
    /// Get fully classified scan data (floor, obstacles, ceiling, clusters, meta).
    /// This is the primary endpoint the Angular frontend consumes.
    ///
    /// Optional query params for threshold tuning:
    ///   ?floorThreshold=-4.3&ceilingThreshold=-1.0
    /// </summary>
    [HttpGet("scans/{filename}")]
    public IActionResult GetScan(
        string filename,
        [FromQuery] double? floorThreshold,
        [FromQuery] double? ceilingThreshold,
        [FromQuery] int maxFloorPoints = 1500,
        [FromQuery] int maxCeilingPoints = 800)
    {
        var filePath = Path.Combine(ScanDirectory, filename);
        if (!System.IO.File.Exists(filePath))
            return NotFound(new { error = $"Scan file '{filename}' not found" });

        var result = _scanService.ParseXyzFile(filePath);

        // Subsample floor/ceiling/walls for frontend performance
        var floorSub = Subsample(result.Floor, maxFloorPoints);
        var ceilSub = Subsample(result.Ceiling, maxCeilingPoints);
        var wallSub = Subsample(result.WallPoints, 3000);

        return Ok(new
        {
            floor = floorSub.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2) }),
            obstacles = result.Obstacles.Select(p => new[] {
                Math.Round(p.X, 2), Math.Round(p.Y, 2), Math.Round(p.Z, 2)
            }),
            clusterPoints = result.ClusterPoints.Select(p => new[] {
                Math.Round(p.X, 2), Math.Round(p.Y, 2), Math.Round(p.Z, 2)
            }),
            ceiling = ceilSub.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2) }),
            wallPoints = wallSub.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2) }),
            clusters = result.Clusters,
            meta = result.Meta
        });
    }

    /// <summary>
    /// Get just the obstacle clusters — lightweight endpoint for the floor plan overlay.
    /// </summary>
    [HttpGet("scans/{filename}/obstacles")]
    public IActionResult GetObstacles(string filename)
    {
        var filePath = Path.Combine(ScanDirectory, filename);
        if (!System.IO.File.Exists(filePath))
            return NotFound(new { error = $"Scan file '{filename}' not found" });

        var result = _scanService.ParseXyzFile(filePath);
        return Ok(result.Clusters);
    }

    /// <summary>
    /// Get a compact 2D floor plan representation — floor boundary + obstacle
    /// bounding boxes. Designed for the 2D overlay view.
    /// </summary>
    [HttpGet("scans/{filename}/floorplan")]
    public IActionResult GetFloorplan(string filename)
    {
        var filePath = Path.Combine(ScanDirectory, filename);
        if (!System.IO.File.Exists(filePath))
            return NotFound(new { error = $"Scan file '{filename}' not found" });

        var result = _scanService.ParseXyzFile(filePath);

        // Compute floor boundary
        double fMinX = double.MaxValue, fMaxX = double.MinValue;
        double fMinY = double.MaxValue, fMaxY = double.MinValue;
        foreach (var p in result.Floor)
        {
            if (p.X < fMinX) fMinX = p.X;
            if (p.X > fMaxX) fMaxX = p.X;
            if (p.Y < fMinY) fMinY = p.Y;
            if (p.Y > fMaxY) fMaxY = p.Y;
        }

        return Ok(new
        {
            floorBounds = new {
                minX = Math.Round(fMinX, 2), maxX = Math.Round(fMaxX, 2),
                minY = Math.Round(fMinY, 2), maxY = Math.Round(fMaxY, 2)
            },
            obstacles = result.Clusters.Select(c => new
            {
                c.Id, c.Type, c.CenterX, c.CenterY,
                c.MinX, c.MaxX, c.MinY, c.MaxY,
                c.Width, c.Depth, c.AvgHeight, c.MaxHeight
            }),
            meta = result.Meta
        });
    }

    /// <summary>
    /// Upload a new .xyz scan file.
    /// </summary>
    [HttpPost("upload")]
    public async Task<IActionResult> UploadScan(IFormFile file)
    {
        if (file == null || file.Length == 0)
            return BadRequest(new { error = "No file provided" });

        if (!file.FileName.EndsWith(".xyz", StringComparison.OrdinalIgnoreCase))
            return BadRequest(new { error = "Only .xyz files are supported" });

        Directory.CreateDirectory(ScanDirectory);
        var destPath = Path.Combine(ScanDirectory, file.FileName);

        using (var stream = new FileStream(destPath, FileMode.Create))
        {
            await file.CopyToAsync(stream);
        }

        _logger.LogInformation("Uploaded scan: {Filename} ({Size} bytes)", file.FileName, file.Length);

        // Parse immediately and return result
        var result = _scanService.ParseXyzFile(destPath);
        return Ok(new
        {
            filename = file.FileName,
            meta = result.Meta,
            clusterCount = result.Clusters.Count
        });
    }

    // ─── Helpers ───

    private static List<System.Numerics.Vector2> Subsample(
        List<System.Numerics.Vector2> points, int maxCount)
    {
        if (points.Count <= maxCount) return points;
        var result = new List<System.Numerics.Vector2>(maxCount);
        var step = (double)points.Count / maxCount;
        for (int i = 0; i < maxCount; i++)
            result.Add(points[(int)(i * step)]);
        return result;
    }
}
