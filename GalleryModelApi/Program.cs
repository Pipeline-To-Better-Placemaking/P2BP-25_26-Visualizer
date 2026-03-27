using System.Text.Json;
using System.Text.Json.Serialization;
using GalleryModelApi.Models;
using GalleryModelApi.Services;
using CoordinateTransformService = GalleryModelApi.Services.CoordinateTransformService;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Timeouts;
using Microsoft.AspNetCore.Mvc;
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
        // Allow any origin for development - scanner can upload from any IP
        policy.AllowAnyOrigin()
              .AllowAnyMethod()
              .AllowAnyHeader();
    });
});

// Configure file upload limits
builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = 104857600; // 100 MB
});

// Kestrel default MaxRequestBodySize is ~28.6 MB; allow large PLY/OBJ uploads (e.g. gallery scan)
builder.WebHost.ConfigureKestrel(serverOptions =>
{
    serverOptions.Limits.MaxRequestBodySize = 104857600; // 100 MB
});

// Register services
builder.Services.AddSingleton<PointCloudService>();
builder.Services.AddSingleton<GeometryCalculationService>();
builder.Services.AddSingleton<ObjParserService>();
builder.Services.AddSingleton<XyzParserService>();
builder.Services.AddSingleton<PlyParserService>();
builder.Services.AddSingleton<MeshGenerationService>();
builder.Services.AddSingleton<FastMeshService>();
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
builder.Services.AddSingleton<FloorPlanService>();
builder.Services.AddSingleton<RplidarScanService>();
builder.Services.AddControllers();
// TrackingDataService depends on CoordinateTransformService
builder.Services.AddSingleton<TrackingDataService>(sp =>
{
    var config = sp.GetRequiredService<IConfiguration>();
    var logger = sp.GetService<ILogger<TrackingDataService>>();
    var transformService = sp.GetRequiredService<CoordinateTransformService>();
    return new TrackingDataService(config, logger, transformService);
});

// Ensure JSON uses camelCase so frontend receives floorLevelPoints, boundaryPolygon, etc.
builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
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
var xyzParser = app.Services.GetRequiredService<XyzParserService>();
var plyParser = app.Services.GetRequiredService<PlyParserService>();
var meshService = app.Services.GetRequiredService<MeshGenerationService>();
var fastMeshService = app.Services.GetRequiredService<FastMeshService>();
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

// Store current mesh (generated automatically when room is loaded with maximum quality)
Mesh? currentMesh = null;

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

// Scanner upload endpoint - accepts points directly from scanner
app.MapPost("/api/scanner/upload", (ScannerUploadRequest request) =>
{
    if (request.Points == null || request.Points.Count == 0)
        return Results.BadRequest("No points provided");

    try
    {
        var points = new List<LidarPoint3D>();
        var convertFromMm = request.ConvertFromMillimeters ?? true;
        var scaleFactor = convertFromMm ? 0.1 : 1.0; // mm to cm conversion

        foreach (var point in request.Points)
        {
            var x = point.X * scaleFactor;
            var y = point.Y * scaleFactor;
            var z = point.Z * scaleFactor;

            // Extract RGB values
            int r = point.R ?? 150;
            int g = point.G ?? 150;
            int b = point.B ?? 150;

            // Calculate intensity from RGB
            var intensity = (r + g + b) / 3.0 / 255.0;
            var color = $"#{r:X2}{g:X2}{b:X2}";

            points.Add(new LidarPoint3D
            {
                X = x,
                Y = y,
                Z = z,
                Intensity = point.Intensity ?? intensity,
                Classification = 0,
                Color = color,
                Timestamp = DateTime.UtcNow,
                SensorId = request.SensorId ?? "rplidar"
            });
        }

        // Update global point cloud
        lidarPoints3D.Clear();
        lidarPoints3D.AddRange(points);

        // Clear current room tracking
        currentLoadedArea = null;
        currentLoadedRoom = null;

        // Generate mesh automatically using FastMeshService
        Mesh? generatedMesh = null;
        if (points.Count >= 3)
        {
            try
            {
                generatedMesh = fastMeshService.CreateWatertightMesh(points, targetMeshPoints: 20000);
                currentMesh = generatedMesh;
            }
            catch (Exception meshEx)
            {
                Console.WriteLine($"Warning: Failed to generate mesh automatically: {meshEx.Message}");
                currentMesh = null;
            }
        }

        return Results.Ok(new
        {
            pointCount = points.Count,
            meshGenerated = generatedMesh != null,
            meshVertexCount = generatedMesh?.VertexCount ?? 0,
            meshFaceCount = generatedMesh?.FaceCount ?? 0,
            message = "Point cloud uploaded successfully. Use /api/lidar/3d to retrieve it."
        });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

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

// XYZ file upload endpoint (for RPLidar scanner or any .xyz)
app.MapPost("/api/upload/xyz", async (IFormFile? fileA, IFormFile? fileB, [FromForm] string? sensorId, [FromForm] string? units) =>
{
    if (fileA == null && fileB == null)
        return Results.BadRequest("At least one .xyz file must be uploaded");

    var unitsVal = string.Equals(units, "m", StringComparison.OrdinalIgnoreCase) ? "m" : "mm";

    try
    {
        string? filePathA = null;
        string? filePathB = null;

        if (fileA != null)
        {
            if (!fileA.FileName.EndsWith(".xyz", StringComparison.OrdinalIgnoreCase))
                return Results.BadRequest("File A must be an .xyz file");

            var fileNameA = $"{Guid.NewGuid()}_{fileA.FileName}";
            filePathA = IOPath.Combine(uploadsDir, fileNameA);
            using (var stream = new FileStream(filePathA, FileMode.Create))
            {
                await fileA.CopyToAsync(stream);
            }
        }

        if (fileB != null)
        {
            if (!fileB.FileName.EndsWith(".xyz", StringComparison.OrdinalIgnoreCase))
                return Results.BadRequest("File B must be an .xyz file");

            var fileNameB = $"{Guid.NewGuid()}_{fileB.FileName}";
            filePathB = IOPath.Combine(uploadsDir, fileNameB);
            using (var stream = new FileStream(filePathB, FileMode.Create))
            {
                await fileB.CopyToAsync(stream);
            }
        }

        var points = xyzParser.ParseXyzFiles(filePathA!, filePathB, sensorId, unitsVal);

        if (points.Count == 0)
            return Results.BadRequest("No valid points found in .xyz files");

        // Update global point cloud
        lidarPoints3D.Clear();
        lidarPoints3D.AddRange(points);

        // Clear current room tracking (this is a new scan)
        currentLoadedArea = null;
        currentLoadedRoom = null;

        // Generate mesh automatically using FastMeshService
        Mesh? generatedMesh = null;
        if (points.Count >= 3)
        {
            try
            {
                generatedMesh = fastMeshService.CreateWatertightMesh(points, targetMeshPoints: 20000);
                currentMesh = generatedMesh;
            }
            catch (Exception meshEx)
            {
                Console.WriteLine($"Warning: Failed to generate mesh automatically: {meshEx.Message}");
                currentMesh = null;
            }
        }

        // Clean up uploaded files
        try
        {
            if (filePathA != null && File.Exists(filePathA))
                File.Delete(filePathA);
            if (filePathB != null && File.Exists(filePathB))
                File.Delete(filePathB);
        }
        catch { /* Ignore cleanup errors */ }

        return Results.Ok(new
        {
            pointCount = points.Count,
            meshGenerated = generatedMesh != null,
            meshVertexCount = generatedMesh?.VertexCount ?? 0,
            meshFaceCount = generatedMesh?.FaceCount ?? 0,
            message = "Point cloud loaded from .xyz files. Use /api/lidar/3d to retrieve it."
        });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
}).DisableAntiforgery();

// Load .xyz from server Data folder (e.g. real rplidar scan files in meters)
var dataDir = IOPath.Combine(app.Environment.ContentRootPath, "Data");
Directory.CreateDirectory(dataDir);
app.MapPost("/api/load-xyz-file", async (HttpRequest req) =>
{
    try
    {
        var body = await req.ReadFromJsonAsync<JsonElement>();
        var fileName = body.TryGetProperty("fileName", out var fn) ? fn.GetString() : null;
        var units = body.TryGetProperty("units", out var u) ? u.GetString() ?? "mm" : "mm";
        var sensorId = body.TryGetProperty("sensorId", out var s) ? s.GetString() : null;

        if (string.IsNullOrWhiteSpace(fileName) || !fileName.EndsWith(".xyz", StringComparison.OrdinalIgnoreCase))
            return Results.BadRequest("fileName must be a non-empty .xyz filename");

        if (fileName.Contains("..") || fileName.Contains(IOPath.DirectorySeparatorChar) || fileName.Contains('/'))
            return Results.BadRequest("fileName must be a simple filename (no path segments)");

        var fullPath = IOPath.Combine(dataDir, fileName);
        if (!File.Exists(fullPath))
            return Results.NotFound(new { error = $"File not found: {fileName}. Place .xyz files in GalleryModelApi/Data/." });

        var points = xyzParser.ParseXyzFile(fullPath, sensorId, units);
        if (points.Count == 0)
            return Results.BadRequest("No valid points found in .xyz file");

        lidarPoints3D.Clear();
        lidarPoints3D.AddRange(points);
        currentLoadedArea = null;
        currentLoadedRoom = null;

        Mesh? generatedMesh = null;
        if (points.Count >= 3)
        {
            try
            {
                generatedMesh = fastMeshService.CreateWatertightMesh(points, targetMeshPoints: 20000);
                currentMesh = generatedMesh;
            }
            catch (Exception meshEx)
            {
                Console.WriteLine($"Warning: Failed to generate mesh automatically: {meshEx.Message}");
                currentMesh = null;
            }
        }

        return Results.Ok(new
        {
            pointCount = points.Count,
            meshGenerated = generatedMesh != null,
            meshVertexCount = generatedMesh?.VertexCount ?? 0,
            meshFaceCount = generatedMesh?.FaceCount ?? 0,
            message = "Point cloud loaded from .xyz file. Use /api/lidar/3d to retrieve it."
        });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

// PLY file upload endpoint (for current RPLidar scanner - outputs .ply format)
app.MapPost("/api/upload/ply", async (IFormFile file, string? sensorId) =>
{
    if (file == null || file.Length == 0)
        return Results.BadRequest("No file uploaded");

    if (!file.FileName.EndsWith(".ply", StringComparison.OrdinalIgnoreCase))
        return Results.BadRequest("File must be a .ply file");

    try
    {
        // Save uploaded file
        var fileName = $"{Guid.NewGuid()}_{file.FileName}";
        var filePath = IOPath.Combine(uploadsDir, fileName);
        using (var stream = new FileStream(filePath, FileMode.Create))
        {
            await file.CopyToAsync(stream);
        }

        // Parse PLY file
        var points = plyParser.ParsePlyFile(filePath, sensorId);

        if (points.Count == 0)
        {
            // Clean up file before returning error
            try { File.Delete(filePath); } catch { }
            return Results.BadRequest("No valid points found in .ply file");
        }

        // Update global point cloud
        lidarPoints3D.Clear();
        lidarPoints3D.AddRange(points);

        // Clear current room tracking (this is a new scan)
        currentLoadedArea = null;
        currentLoadedRoom = null;

        // Generate mesh automatically using FastMeshService
        Mesh? generatedMesh = null;
        if (points.Count >= 3)
        {
            try
            {
                generatedMesh = fastMeshService.CreateWatertightMesh(points, targetMeshPoints: 20000);
                currentMesh = generatedMesh;
            }
            catch (Exception meshEx)
            {
                Console.WriteLine($"Warning: Failed to generate mesh automatically: {meshEx.Message}");
                currentMesh = null;
            }
        }

        // Clean up uploaded file
        try
        {
            if (File.Exists(filePath))
                File.Delete(filePath);
        }
        catch { /* Ignore cleanup errors */ }

        return Results.Ok(new
        {
            pointCount = points.Count,
            meshGenerated = generatedMesh != null,
            meshVertexCount = generatedMesh?.VertexCount ?? 0,
            meshFaceCount = generatedMesh?.FaceCount ?? 0,
            message = "Point cloud loaded from .ply file. Use /api/lidar/3d to retrieve it."
        });
    }
    catch (Exception ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
}).DisableAntiforgery();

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

// Rhino-compatible export formats
app.MapGet("/api/geometry/export/pointcloud/xyz", () =>
{
    if (lidarPoints3D.Count == 0)
        return Results.BadRequest("No point cloud loaded. Load a room first using /api/stanford/load-active");
    
    var xyzContent = exportService.ExportToXyz(lidarPoints3D);
    return Results.Text(xyzContent, "text/plain", System.Text.Encoding.UTF8);
});

app.MapGet("/api/geometry/export/pointcloud/xyz-rgb", () =>
{
    if (lidarPoints3D.Count == 0)
        return Results.BadRequest("No point cloud loaded. Load a room first using /api/stanford/load-active");
    
    var xyzContent = exportService.ExportToXyzRgb(lidarPoints3D);
    return Results.Text(xyzContent, "text/plain", System.Text.Encoding.UTF8);
});

app.MapGet("/api/geometry/export/pointcloud/txt", () =>
{
    if (lidarPoints3D.Count == 0)
        return Results.BadRequest("No point cloud loaded. Load a room first using /api/stanford/load-active");
    
    var txtContent = exportService.ExportToTxt(lidarPoints3D);
    return Results.Text(txtContent, "text/plain", System.Text.Encoding.UTF8);
});

app.MapGet("/api/geometry/export/pointcloud/pts", () =>
{
    if (lidarPoints3D.Count == 0)
        return Results.BadRequest("No point cloud loaded. Load a room first using /api/stanford/load-active");
    
    var ptsContent = exportService.ExportToPts(lidarPoints3D);
    return Results.Text(ptsContent, "text/plain", System.Text.Encoding.UTF8);
});

app.MapGet("/api/geometry/export/pointcloud/ply", () =>
{
    if (lidarPoints3D.Count == 0)
        return Results.BadRequest("No point cloud loaded. Load a room first using /api/stanford/load-active");
    
    var plyContent = exportService.ExportToPly(lidarPoints3D);
    return Results.Text(plyContent, "text/plain", System.Text.Encoding.UTF8);
});

app.MapGet("/api/geometry/export/json", () =>
{
    var geometry = geometryService.CalculateFullGeometry(lidarPoints3D);
    var jsonContent = exportService.ExportGeometryToJson(geometry);
    return Results.Text(jsonContent, "application/json");
});

// Mesh generation endpoint - uses FastMeshService for O(n log n) performance
app.MapPost("/api/geometry/mesh", (MeshGenerationRequest? request) =>
{
    try
    {
        // Get parameters from request or use defaults
        var targetMeshPoints = request?.TargetMeshPoints ?? 20000;
        var alphaValue = request?.AlphaValue ?? 30.0;
        var smoothingIterations = request?.SmoothingIterations ?? 5;
        var useLegacy = request?.UseLegacy ?? false;
        var forceRegenerate = request?.ForceRegenerate ?? false;
        
        // If we have a cached mesh and not forcing regeneration, use it
        if (currentMesh != null && !useLegacy && !forceRegenerate)
        {
            Console.WriteLine($"Using cached mesh: {currentMesh.VertexCount} vertices, {currentMesh.FaceCount} faces");
            var objContent = meshService.ExportMeshToObj(currentMesh);
            return Results.Text(objContent, "text/plain");
        }
        
        var pointsToUse = lidarPoints3D;
        Console.WriteLine($"Generating mesh from {pointsToUse.Count} points...");
        
        if (pointsToUse.Count == 0)
        {
            return Results.BadRequest("No points available to generate mesh");
        }
        
        Mesh mesh;
        if (useLegacy)
        {
            // Use legacy slow algorithm (for comparison/debugging)
            Console.WriteLine("Using LEGACY mesh generation (slow O(n²) algorithm)");
            mesh = meshService.CreateMeshFromPointCloud(pointsToUse);
            mesh = meshService.SmoothMeshLaplacian(mesh, iterations: smoothingIterations);
            mesh = meshService.OptimizeMesh(mesh);
        }
        else
        {
            // Use new fast algorithm with MIConvexHull
            Console.WriteLine($"Using FAST mesh generation (targetPoints={targetMeshPoints}, alpha={alphaValue})");
            mesh = fastMeshService.CreateWatertightMesh(pointsToUse, targetMeshPoints, alphaValue, smoothingIterations);
        }
        
        Console.WriteLine($"Mesh created: {mesh.VertexCount} vertices, {mesh.FaceCount} faces");
        
        if (mesh.FaceCount == 0)
        {
            Console.WriteLine("Warning: Mesh has no faces!");
            return Results.BadRequest("Mesh generation produced no faces. Check triangulation algorithm.");
        }
        
        // Cache the mesh
        currentMesh = mesh;
        
        var meshObjContent = meshService.ExportMeshToObj(mesh);
        Console.WriteLine($"Mesh exported: {meshObjContent.Length} bytes");
        return Results.Text(meshObjContent, "text/plain");
    }
    catch (Exception ex)
    {
        Console.WriteLine($"Error generating mesh: {ex.Message}");
        Console.WriteLine($"Stack trace: {ex.StackTrace}");
        return Results.BadRequest($"Error generating mesh: {ex.Message}");
    }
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
        
        // Always automatically generate watertight mesh when loading a room using FastMeshService
        if (points.Count >= 3)
        {
            try
            {
                currentMesh = fastMeshService.CreateWatertightMesh(points, targetMeshPoints: 20000);
            }
            catch (Exception meshEx)
            {
                // Log error but don't fail room loading
                Console.WriteLine($"Warning: Failed to generate mesh automatically: {meshEx.Message}");
                currentMesh = null;
            }
        }
        else
        {
            currentMesh = null;
        }
        
        return Results.Ok(new
        {
            area = request.Area,
            room = request.Room,
            pointCount = points.Count,
            meshGenerated = currentMesh != null,
            meshVertexCount = currentMesh?.VertexCount ?? 0,
            meshFaceCount = currentMesh?.FaceCount ?? 0,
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

// Floor Map: object detection from current point cloud (same data as 3D view)
app.MapGet("/api/rplidar/from-scan", (int maxFloorPoints = 1500, int maxCeilingPoints = 800) =>
{
    if (lidarPoints3D.Count == 0)
        return Results.NotFound(new { error = "No point cloud loaded. Upload a scan or load a room in the 3D view first." });
    try
    {
        var scanService = app.Services.GetRequiredService<RplidarScanService>();
        var result = scanService.ParseFromPointCloud(lidarPoints3D);
        // Subsample floor/ceiling/walls for frontend performance (same as RplidarController.GetScan)
        var floorSub = result.Floor.Count <= maxFloorPoints ? result.Floor : Enumerable.Range(0, maxFloorPoints)
            .Select(i => result.Floor[(int)((double)i * result.Floor.Count / maxFloorPoints)]).ToList();
        var ceilSub = result.Ceiling.Count <= maxCeilingPoints ? result.Ceiling : Enumerable.Range(0, maxCeilingPoints)
            .Select(i => result.Ceiling[(int)((double)i * result.Ceiling.Count / maxCeilingPoints)]).ToList();
        var wallSub = result.WallPoints.Count <= 3000 ? result.WallPoints : Enumerable.Range(0, 3000)
            .Select(i => result.WallPoints[(int)((double)i * result.WallPoints.Count / 3000)]).ToList();
        return Results.Ok(new
        {
            floor = floorSub.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2) }),
            obstacles = result.Obstacles.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2), Math.Round(p.Z, 2) }),
            clusterPoints = result.ClusterPoints.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2), Math.Round(p.Z, 2) }),
            ceiling = ceilSub.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2) }),
            wallPoints = wallSub.Select(p => new[] { Math.Round(p.X, 2), Math.Round(p.Y, 2) }),
            clusters = result.Clusters,
            meta = result.Meta
        });
    }
    catch (Exception ex)
    {
        Console.WriteLine($"[Rplidar/from-scan] Error: {ex.Message}");
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapControllers();

app.Run();

// Request models
public class MeshGenerationRequest
{
    public int TargetMeshPoints { get; set; } = 20000; // Points to use for mesh generation (downsampled)
    public double AlphaValue { get; set; } = 30.0; // Alpha shape parameter (larger = removes more triangles)
    public int SmoothingIterations { get; set; } = 5; // Laplacian smoothing iterations
    public bool UseLegacy { get; set; } = false; // Use legacy slow algorithm for comparison
    public bool ForceRegenerate { get; set; } = false; // Force regeneration even if mesh is cached
}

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
    // Note: Mesh generation is always enabled automatically when loading a room
}

public class ScannerPoint
{
    public double X { get; set; }
    public double Y { get; set; }
    public double Z { get; set; }
    public double? Intensity { get; set; }
    public int? R { get; set; }
    public int? G { get; set; }
    public int? B { get; set; }
}

public class ScannerUploadRequest
{
    public List<ScannerPoint> Points { get; set; } = new();
    public string? SensorId { get; set; }
    public bool? ConvertFromMillimeters { get; set; } // Default true
}
