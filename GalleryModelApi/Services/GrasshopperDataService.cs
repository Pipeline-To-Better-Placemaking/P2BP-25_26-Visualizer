using GalleryModelApi.Models;
using System.Text;

namespace GalleryModelApi.Services;

public class GrasshopperDataService
{
    public string ExportPointCloudToCsv(List<LidarPoint3D> points)
    {
        var sb = new StringBuilder();
        sb.AppendLine("X,Y,Z");
        foreach (var point in points)
        {
            sb.AppendLine($"{point.X},{point.Y},{point.Z}");
        }
        return sb.ToString();
    }

    public string ExportGeometryParametersToJson(GalleryGeometry geometry)
    {
        return System.Text.Json.JsonSerializer.Serialize(geometry, new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
    }

    public GalleryGeometry ImportFromGrasshopper(string jsonData)
    {
        return System.Text.Json.JsonSerializer.Deserialize<GalleryGeometry>(jsonData) 
            ?? new GalleryGeometry();
    }
}
