using GalleryModelApi.Models;
using ModelsPath = GalleryModelApi.Models.Path;

namespace GalleryModelApi.Services;

public class PathTrackingService
{
    private readonly Dictionary<string, ModelsPath> _paths = new();

    public ModelsPath RecordPath(string individualId, List<PathPoint> points)
    {
        var path = new ModelsPath
        {
            Id = Guid.NewGuid().ToString(),
            IndividualId = individualId,
            Points = points,
            StartTime = points.FirstOrDefault()?.Timestamp ?? DateTime.UtcNow,
            EndTime = points.LastOrDefault()?.Timestamp ?? DateTime.UtcNow
        };

        _paths[path.Id] = path;
        return path;
    }

    public List<ModelsPath> GetAllPaths()
    {
        return _paths.Values.ToList();
    }

    public ModelsPath? GetPathTimeline(string id)
    {
        return _paths.TryGetValue(id, out var path) ? path : null;
    }
}
