using System.Text.Json;
using GalleryModelApi.Models;
using GalleryModelApi.Services;
using CoordinateTransformService = GalleryModelApi.Services.CoordinateTransformService;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Timeouts;
using Microsoft.Extensions.FileProviders;
using IOPath = System.IO.Path;

var builder = WebApplication.CreateBuilder(args);

// Configure request timeouts for long-running operations (like loading 3.8M points)
// Note: RequestTimeoutOptions API may vary by .NET version
// builder.Services.Configure<RequestTimeoutOptions>(options =>
// {
//     options.DefaultTimeout = TimeSpan.FromMinutes(10); // 10 minutes for large loads
// });

// Configure CORS
builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.WithOrigins("http://localhost:4200", "http://127.0.0.1:4200")
              .AllowAnyMethod()
              .AllowAnyHeader()
              .AllowCredentials();
    });
});

// Configure file upload limits
builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = 104857600; // 100 MB
});

// Register services
builder.Services.AddSingleton<PointCloudService>();
builder.Services.AddSingleton<GeometryCalculationService>();
builder.Services.AddSingleton<ObjParserService>();
builder.Services.AddSingleton<MeshGenerationService>();
builder.Services.AddSingleton<GeometryExportService>();
builder.Services.AddSingleton<RhinoService>();
builder.Services.AddSingleton<GrasshopperIntegrationService>();
builder.Services.AddSingleton<PathTrackingService>();
builder.Services.AddSingleton<GrasshopperDataService>();
builder.Services.AddSingleton<StanfordDatasetParserService>(sp =>
{
    var config = sp.GetRequiredService<IConfiguration>();
    return new StanfordDatasetParserService(config);
});
builder.Services.AddSingleton<CoordinateTransformService>();
builder.Services.AddSingleton<HomographyService>();
builder.Services.AddSingleton<TestTrackingDataGenerator>();
// TrackingDataService depends on CoordinateTransformService
builder.Services.AddSingleton<TrackingDataService>(sp =>
{
    var config = sp.GetRequiredService<IConfiguration>();
    var logger = sp.GetService<ILogger<TrackingDataService>>();
    var transformService = sp.GetRequiredService<CoordinateTransformService>();
    return new TrackingDataService(config, logger, transformService);
});

var app = builder.Build();

// Enable CORS (must be before other middleware)
app.UseCors();

// Create uploads directory if it doesn't exist (must be before FileProvider)
var uploadsDir = IOPath.Combine(builder.Environment.ContentRootPath, "wwwroot", "uploads");
Directory.CreateDirectory(uploadsDir);

// Enable static files for uploads
app.UseStaticFiles();
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new PhysicalFileProvider(uploadsDir),
    RequestPath = "/uploads"
});

// Default mock data (used only if no point cloud is loaded)
// In production, this is replaced by real lidar scan data via /api/lidar/3d or /api/stanford/load-active
var lidarPoints2D = Enumerable.Range(0, 40).Select(i => new LidarPoint
{
    X = 600 + 350 * Math.Cos(i * Math.PI / 20.0),
    Y = 400 + 350 * Math.Sin(i * Math.PI / 20.0)
}).ToList();

var pointCloudService = app.Services.GetRequiredService<PointCloudService>();
var geometryService = app.Services.GetRequiredService<GeometryCalculationService>();
var objParser = app.Services.GetRequiredService<ObjParserService>();
var meshService = app.Services.GetRequiredService<MeshGenerationService>();
var exportService = app.Services.GetRequiredService<GeometryExportService>();
var rhinoService = app.Services.GetRequiredService<RhinoService>();
var grasshopperService = app.Services.GetRequiredService<GrasshopperIntegrationService>();
var pathService = app.Services.GetRequiredService<PathTrackingService>();
var grasshopperDataService = app.Services.GetRequiredService<GrasshopperDataService>();
var stanfordParser = app.Services.GetRequiredService<StanfordDatasetParserService>();
var trackingService = app.Services.GetRequiredService<TrackingDataService>();

// Track currently loaded Stanford room
string? currentLoadedArea = null;
string? currentLoadedRoom = null;

// Default mock 3D point cloud (used only if no real data is loaded)
// In production, this is replaced by real lidar scan data
var lidarPoints3D = pointCloudService.Convert2DTo3D(lidarPoints2D, 0.0)
    .Select((p, i) => new LidarPoint3D
    {
        X = p.X,
        Y = p.Y,
        Z = 50 + 30 * Math.Sin(i * 0.5),
        Intensity = 0.8 + 0.2 * (i % 10) / 10.0,
        Classification = i % 3,
        Timestamp = DateTime.UtcNow.AddSeconds(-i * 2)
    }).ToList();

// Change log (currently unused, kept for potential future features)
var changes = Array.Empty<object>();

// 2D lidar endpoint (backward compatibility - deprecated, use /api/lidar/3d)
app.MapGet("/api/lidar", () => lidarPoints2D.Select(p => new { x = p.X, y = p.Y }));

// 3D lidar endpoint
app.MapGet("/api/lidar/3d", () => lidarPoints3D);

// Geometry calculation endpoint
app.MapPost("/api/geometry/calculate", (List<LidarPoint3D>? points) =>
{
    var pointsToUse = points ?? lidarPoints3D;
    return geometryService.CalculateFullGeometry(pointsToUse);
});

// 3D room geometry endpoint
app.MapGet("/api/geometry/room", () =>
{
    var geometry = geometryService.CalculateFullGeometry(lidarPoints3D);
    return geometry;
});

// Changes endpoint (currently unused, kept for potential future features)
// app.MapGet("/api/changes", () => changes);

// OBJ file upload endpoint
app.MapPost("/api/upload/obj", async (IFormFile file) =>
{
    if (file == null || file.Length == 0)
        return Results.BadRequest("No file uploaded");

    if (!file.FileName.EndsWith(".obj", StringComparison.OrdinalIgnoreCase))
        return Results.BadRequest("File must be an OBJ file");

    var fileName = $"{Guid.NewGuid()}_{file.FileName}";
    var filePath = IOPath.Combine(uploadsDir, fileName);

    using (var stream = new FileStream(filePath, FileMode.Create))
    {
        await file.CopyToAsync(stream);
    }

    // Parse OBJ file
    using (var stream = new FileStream(filePath, FileMode.Open))
    {
        var meshData = objParser.ParseObjFile(stream);
        var pointCloud = objParser.ExtractPointCloudFromObj(stream);

        return Results.Ok(new
        {
            fileName,
            filePath = $"/uploads/{fileName}",
            vertexCount = meshData.Vertices.Count,
            faceCount = meshData.Faces.Count,
            pointCloudCount = pointCloud.Count
        });
    }
});

// Geometry export endpoints
app.MapGet("/api/geometry/export/obj", () =>
{
    var geometry = geometryService.CalculateFullGeometry(lidarPoints3D);
    var objContent = exportService.ExportRoomGeometryToObj(geometry);
    return Results.Text(objContent, "text/plain");
});

app.MapGet("/api/geometry/export/pointcloud/obj", () =>
{
    var objContent = exportService.ExportPointCloudToObj(lidarPoints3D);
    return Results.Text(objContent, "text/plain");
});

app.MapGet("/api/geometry/export/pointcloud/csv", () =>
{
    var csvContent = exportService.ExportToCsv(lidarPoints3D);
    return Results.Text(csvContent, "text/csv");
});

app.MapGet("/api/geometry/export/json", () =>
{
    var geometry = geometryService.CalculateFullGeometry(lidarPoints3D);
    var jsonContent = exportService.ExportGeometryToJson(geometry);
    return Results.Text(jsonContent, "application/json");
});

// Mesh generation endpoint
app.MapPost("/api/geometry/mesh", (List<LidarPoint3D>? points) =>
{
    var pointsToUse = points ?? lidarPoints3D;
    var mesh = meshService.CreateMeshFromPointCloud(pointsToUse);
    var optimizedMesh = meshService.OptimizeMesh(mesh);
    var objContent = meshService.ExportMeshToObj(optimizedMesh);
    return Results.Text(objContent, "text/plain");
});

// Advanced geometry endpoints (Phase 4)
app.MapPost("/api/geometry/generate", (GenerateGeometryRequest? request) =>
{
    var width = request?.Width ?? 1200;
    var height = request?.Height ?? 800;
    var depth = request?.Depth ?? 600;
    var includeOutlets = request?.IncludeOutlets ?? true;

    var geometry = grasshopperService.GenerateFullGallery(width, height, depth, includeOutlets);
    return Results.Ok(geometry);
});

app.MapGet("/api/geometry/export/3dm", () =>
{
    var geometry = geometryService.CalculateFullGeometry(lidarPoints3D);
    // Convert to mesh and export as 3DM
    var mesh = meshService.CreateMeshFromPointCloud(lidarPoints3D);
    var content = rhinoService.ExportTo3DM(mesh);
    return Results.Bytes(System.Text.Encoding.UTF8.GetBytes(content), "application/octet-stream");
});

// Path tracking endpoints (Phase 5)
app.MapPost("/api/paths", (PathRequest request) =>
{
    var path = pathService.RecordPath(request.IndividualId, request.Points);
    return Results.Ok(path);
});

app.MapGet("/api/paths", () =>
{
    return Results.Ok(pathService.GetAllPaths());
});

app.MapGet("/api/paths/{id}/timeline", (string id) =>
{
    var path = pathService.GetPathTimeline(id);
    if (path == null)
        return Results.NotFound();
    return Results.Ok(path);
});

// Grasshopper data exchange endpoints (Phase 6)
app.MapGet("/api/grasshopper/pointcloud", () =>
{
    var csv = grasshopperDataService.ExportPointCloudToCsv(lidarPoints3D);
    return Results.Text(csv, "text/csv");
});

app.MapGet("/api/grasshopper/geometry", () =>
{
    var geometry = geometryService.CalculateFullGeometry(lidarPoints3D);
    var json = grasshopperDataService.ExportGeometryParametersToJson(geometry);
    return Results.Text(json, "application/json");
});

app.MapPost("/api/grasshopper/import", (string jsonData) =>
{
    try
    {
        var geometry = grasshopperDataService.ImportFromGrasshopper(jsonData);
        return Results.Ok(geometry);
    }
    catch (Exception ex)
    {
        return Results.BadRequest(ex.Message);
    }
});

// Stanford Dataset endpoints
app.MapGet("/api/stanford/areas", () =>
{
    try
    {
        var areas = stanfordParser.GetAreas();
        return Results.Ok(areas);
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

// Debug endpoint to check dataset path
app.MapGet("/api/stanford/debug-path", () =>
{
    var basePath = stanfordParser.GetBasePath();
    var exists = Directory.Exists(basePath);
    var actualPath = "/Users/samebaugh/P2BP-25_26-Visualizer/Stanford3dDataset_v1.2_Aligned_Version";
    var actualExists = Directory.Exists(actualPath);
    return Results.Ok(new { 
        basePath, 
        exists, 
        actualPath,
        actualExists,
        currentDir = Directory.GetCurrentDirectory() 
    });
});

app.MapGet("/api/stanford/rooms", (string? area) =>
{
    if (string.IsNullOrEmpty(area))
        return Results.BadRequest("Area parameter is required");

    try
    {
        var rooms = stanfordParser.GetRooms(area);
        return Results.Ok(rooms);
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapGet("/api/stanford/load", (string? area, string? room, int downsample = 1, int maxPoints = 0) =>
{
    if (string.IsNullOrEmpty(area) || string.IsNullOrEmpty(room))
        return Results.BadRequest("Area and room parameters are required");

    try
    {
        var points = stanfordParser.LoadRoom(area, room, downsample, maxPoints);
        return Results.Ok(new
        {
            area,
            room,
            pointCount = points.Count,
            points
        });
    }
    catch (FileNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapGet("/api/stanford/annotations", (string? area, string? room) =>
{
    if (string.IsNullOrEmpty(area) || string.IsNullOrEmpty(room))
        return Results.BadRequest("Area and room parameters are required");

    try
    {
        var annotations = stanfordParser.GetAnnotations(area, room);
        return Results.Ok(annotations);
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapGet("/api/stanford/load-annotation", (string? area, string? room, string? @object, int downsample = 1, int maxPoints = 0) =>
{
    if (string.IsNullOrEmpty(area) || string.IsNullOrEmpty(room) || string.IsNullOrEmpty(@object))
        return Results.BadRequest("Area, room, and object parameters are required");

    try
    {
        var points = stanfordParser.LoadAnnotation(area, room, @object, downsample, maxPoints);
        return Results.Ok(new
        {
            area,
            room,
            objectName = @object,
            pointCount = points.Count,
            points
        });
    }
    catch (FileNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapPost("/api/stanford/load-file", (LoadFileRequest request) =>
{
    if (string.IsNullOrEmpty(request.FilePath))
        return Results.BadRequest("FilePath is required");

    try
    {
        var points = stanfordParser.ParseFile(request.FilePath, request.Downsample, request.MaxPoints);
        return Results.Ok(new
        {
            filePath = request.FilePath,
            pointCount = points.Count,
            points
        });
    }
    catch (FileNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

// Load Stanford room and set it as the active point cloud for /api/lidar/3d
app.MapPost("/api/stanford/load-active", (LoadActiveRequest request) =>
{
    if (string.IsNullOrEmpty(request.Area) || string.IsNullOrEmpty(request.Room))
        return Results.BadRequest("Area and room parameters are required");

    try
    {
        var points = stanfordParser.LoadRoom(request.Area, request.Room, request.Downsample, request.MaxPoints);
        
        // Update the global lidarPoints3D to use Stanford data
        lidarPoints3D.Clear();
        lidarPoints3D.AddRange(points);
        
        // Track currently loaded room
        currentLoadedArea = request.Area;
        currentLoadedRoom = request.Room;
        
        // Generate matching test tracking data for this room
        var testDataGenerator = app.Services.GetRequiredService<TestTrackingDataGenerator>();
        var config = app.Services.GetRequiredService<IConfiguration>();
        var hardwarePath = config.GetValue<string>("Tracking:HardwareProjectPath") ?? "";
        
        if (!string.IsNullOrEmpty(hardwarePath) && Directory.Exists(hardwarePath))
        {
            testDataGenerator.GenerateTestData(points, hardwarePath);
        }
        
        return Results.Ok(new
        {
            area = request.Area,
            room = request.Room,
            pointCount = points.Count,
            message = "Point cloud loaded and set as active. Matching test tracking data generated. Use /api/lidar/3d to retrieve it."
        });
    }
    catch (FileNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

// Get currently loaded room info
app.MapGet("/api/stanford/current-room", () =>
{
    return Results.Ok(new
    {
        area = currentLoadedArea ?? "",
        room = currentLoadedRoom ?? "",
        hasRoom = !string.IsNullOrEmpty(currentLoadedArea) && !string.IsNullOrEmpty(currentLoadedRoom)
    });
});

// Tracking data endpoints (from P2BP-25_26-Hardware integration)
app.MapGet("/api/tracking/positions", (int? limit) =>
{
    var trackingService = app.Services.GetRequiredService<TrackingDataService>();
    var positions = trackingService.GetRecentPositions(limit ?? 1000);
    return Results.Ok(positions);
});

app.MapGet("/api/tracking/tracks", () =>
{
    var trackingService = app.Services.GetRequiredService<TrackingDataService>();
    var tracks = trackingService.GetAllTracks();
    return Results.Ok(tracks);
});

app.MapGet("/api/tracking/tracks/{globalId}", (int globalId) =>
{
    var trackingService = app.Services.GetRequiredService<TrackingDataService>();
    var track = trackingService.GetTrackByGlobalId(globalId);
    return track != null ? Results.Ok(track) : Results.NotFound(new { error = $"Track with global ID {globalId} not found" });
});

app.MapGet("/api/tracking/active", (int? seconds) =>
{
    var trackingService = app.Services.GetRequiredService<TrackingDataService>();
    var active = trackingService.GetActiveTracks(seconds ?? 30);
    return Results.Ok(active);
});

// Homography endpoints - expose homography calibration data
app.MapGet("/api/tracking/scenarios", () =>
{
    var homographyService = app.Services.GetRequiredService<HomographyService>();
    var scenarios = homographyService.GetAvailableScenarios();
    return Results.Ok(scenarios);
});

app.MapGet("/api/tracking/scenarios/{scenario}/cameras", (string scenario) =>
{
    var homographyService = app.Services.GetRequiredService<HomographyService>();
    var cameras = homographyService.GetAvailableCameras(scenario);
    return Results.Ok(cameras);
});

app.MapGet("/api/tracking/scenarios/{scenario}/bounds", (string scenario) =>
{
    var homographyService = app.Services.GetRequiredService<HomographyService>();
    var bounds = homographyService.GetWorldBounds(scenario);
    return bounds != null ? Results.Ok(bounds) : Results.NotFound(new { error = $"Scenario '{scenario}' not found" });
});

// Calibration and transformation endpoints
app.MapGet("/api/tracking/calibration/config", () =>
{
    var transformService = app.Services.GetRequiredService<CoordinateTransformService>();
    var config = transformService.GetConfiguration();
    return Results.Ok(config);
});

app.MapGet("/api/tracking/calibration/test", (double? x, double? y) =>
{
    var transformService = app.Services.GetRequiredService<CoordinateTransformService>();
    var testX = x ?? 150.5; // Default test value from sample data
    var testY = y ?? 200.3; // Default test value from sample data
    var result = transformService.TestTransformation(testX, testY);
    return Results.Ok(result);
});

app.MapGet("/api/tracking/scenarios/{scenario}/homography/{camera}", (string scenario, string camera) =>
{
    var homographyService = app.Services.GetRequiredService<HomographyService>();
    var homography = homographyService.LoadHomography(scenario, camera);
    if (homography == null)
    {
        return Results.NotFound(new { error = $"Homography for scenario '{scenario}' camera '{camera}' not found" });
    }
    
    // Convert matrix to JSON-serializable format
    var matrixArray = new double[3][];
    for (int i = 0; i < 3; i++)
    {
        matrixArray[i] = new double[3];
        for (int j = 0; j < 3; j++)
        {
            matrixArray[i][j] = homography.Matrix[i, j];
        }
    }
    
    return Results.Ok(new
    {
        scenario,
        camera,
        matrix = matrixArray
    });
});

app.Run();

// Request models
public class GenerateGeometryRequest
{
    public double Width { get; set; }
    public double Height { get; set; }
    public double Depth { get; set; }
    public bool IncludeOutlets { get; set; } = true;
}

public class PathRequest
{
    public string IndividualId { get; set; } = string.Empty;
    public List<PathPoint> Points { get; set; } = new();
}

public class LoadFileRequest
{
    public string FilePath { get; set; } = string.Empty;
    public int Downsample { get; set; } = 1;
    public int MaxPoints { get; set; } = 0;
}

public class LoadActiveRequest
{
    public string Area { get; set; } = string.Empty;
    public string Room { get; set; } = string.Empty;
    public int Downsample { get; set; } = 1; // No downsampling - maximum detail
    public int MaxPoints { get; set; } = 0; // No limit - load all points
}
