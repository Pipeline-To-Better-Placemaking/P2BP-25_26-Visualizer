using GalleryModelApi.Models;
using Microsoft.Extensions.Configuration;
using IOPath = System.IO.Path;

namespace GalleryModelApi.Services;

public class StanfordDatasetParserService
{
    private readonly string _basePath;
    
    public string GetBasePath() => _basePath; // Public method for debugging

    public StanfordDatasetParserService(IConfiguration configuration)
    {
        // Hardcoded path - the actual dataset location (most reliable)
        // Use Path.GetFullPath to normalize the path
        var actualPath = IOPath.GetFullPath("/Users/samebaugh/P2BP-25_26-Visualizer/Stanford3dDataset_v1.2_Aligned_Version");
        
        // Force check - this should always work
        if (Directory.Exists(actualPath))
        {
            _basePath = actualPath;
            System.Console.WriteLine($"[StanfordDatasetParserService] Using hardcoded path: {_basePath}");
            return;
        }
        
        System.Console.WriteLine($"[StanfordDatasetParserService] Hardcoded path not found: {actualPath}, trying fallbacks...");
        
        // Get path from configuration
        var configuredPath = configuration.GetValue<string>("StanfordDataset:BasePath");
        
        if (!string.IsNullOrEmpty(configuredPath) && Directory.Exists(configuredPath))
        {
            _basePath = configuredPath;
            return;
        }
        
        // Fallback: Try multiple locations to find the dataset
        var currentDir = Directory.GetCurrentDirectory();
        
        // Option 1: Project root (parent of GalleryModelApi)
        var projectRoot = Directory.GetParent(currentDir)?.FullName;
        var datasetPath1 = projectRoot != null ? IOPath.Combine(projectRoot, "Stanford3dDataset_v1.2_Aligned_Version") : null;
        
        // Option 2: Current directory
        var datasetPath2 = IOPath.Combine(currentDir, "Stanford3dDataset_v1.2_Aligned_Version");
        
        // Check each path in order
        if (datasetPath1 != null && Directory.Exists(datasetPath1))
        {
            _basePath = datasetPath1;
        }
        else if (Directory.Exists(datasetPath2))
        {
            _basePath = datasetPath2;
        }
        else
        {
            // Default to configured path or project root
            _basePath = configuredPath ?? datasetPath1 ?? datasetPath2;
        }
    }

    public List<string> GetAreas()
    {
        if (!Directory.Exists(_basePath))
            return new List<string>();

        return Directory.GetDirectories(_basePath)
            .Select(dir => IOPath.GetFileName(dir))
            .Where(name => name.StartsWith("Area_"))
            .OrderBy(name => name)
            .ToList();
    }

    public List<string> GetRooms(string area)
    {
        var areaPath = IOPath.Combine(_basePath, area);
        if (!Directory.Exists(areaPath))
            return new List<string>();

        return Directory.GetDirectories(areaPath)
            .Select(dir => IOPath.GetFileName(dir))
            .OrderBy(name => name)
            .ToList();
    }

    public List<string> GetAnnotations(string area, string room)
    {
        var roomPath = IOPath.Combine(_basePath, area, room, "Annotations");
        if (!Directory.Exists(roomPath))
            return new List<string>();

        return Directory.GetFiles(roomPath, "*.txt")
            .Select(file => IOPath.GetFileNameWithoutExtension(file))
            .OrderBy(name => name)
            .ToList();
    }

    public List<LidarPoint3D> LoadRoom(string area, string room, int downsample = 1, int maxPoints = 0)
    {
        var roomPath = IOPath.Combine(_basePath, area, room);
        if (!Directory.Exists(roomPath))
            throw new DirectoryNotFoundException($"Room path not found: {roomPath}");

        var allPoints = new List<LidarPoint3D>();
        var txtFiles = Directory.GetFiles(roomPath, "*.txt");

        foreach (var file in txtFiles)
        {
            var points = ParseFile(file, downsample, maxPoints);
            allPoints.AddRange(points);
        }

        // Apply maxPoints limit if specified
        if (maxPoints > 0 && allPoints.Count > maxPoints)
        {
            allPoints = allPoints.Take(maxPoints).ToList();
        }

        return allPoints;
    }

    public List<LidarPoint3D> LoadAnnotation(string area, string room, string objectName, int downsample = 1, int maxPoints = 0)
    {
        var annotationPath = IOPath.Combine(_basePath, area, room, "Annotations", $"{objectName}.txt");
        if (!File.Exists(annotationPath))
            throw new FileNotFoundException($"Annotation file not found: {annotationPath}");

        return ParseFile(annotationPath, downsample, maxPoints);
    }

    public List<LidarPoint3D> ParseFile(string filePath, int downsample = 1, int maxPoints = 0)
    {
        if (!File.Exists(filePath))
            throw new FileNotFoundException($"File not found: {filePath}");

        var points = new List<LidarPoint3D>();
        var lines = File.ReadAllLines(filePath);
        var count = 0;

        for (int i = 0; i < lines.Length; i++)
        {
            // Apply downsampling
            if (i % downsample != 0)
                continue;

            var line = lines[i].Trim();
            if (string.IsNullOrEmpty(line))
                continue;

            var parts = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 6)
                continue;

            // Format: X Y Z R G B (meters, convert to cm)
            var x = double.Parse(parts[0]) * 100; // Convert meters to cm
            var y = double.Parse(parts[1]) * 100;
            var z = double.Parse(parts[2]) * 100;
            var r = int.Parse(parts[3]);
            var g = int.Parse(parts[4]);
            var b = int.Parse(parts[5]);

            // Stanford coordinate system: X, Y=depth, Z=height
            // Map to our system: X, Y=depth, Z=height
            points.Add(new LidarPoint3D
            {
                X = x,
                Y = y, // depth
                Z = z, // height
                Intensity = 0.8,
                Classification = 0,
                Color = $"#{r:X2}{g:X2}{b:X2}"
            });

            count++;
            if (maxPoints > 0 && count >= maxPoints)
                break;
        }

        return points;
    }
}
