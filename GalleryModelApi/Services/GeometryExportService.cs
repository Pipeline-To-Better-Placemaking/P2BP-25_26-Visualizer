using GalleryModelApi.Models;
using System.Text;

namespace GalleryModelApi.Services;

public class GeometryExportService
{
    public string ExportRoomGeometryToObj(GalleryGeometry geometry)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Room Geometry OBJ Export");
        sb.AppendLine($"# Width: {geometry.Width}, Height: {geometry.Height}, Depth: {geometry.Depth}");
        // Add geometry export logic here
        return sb.ToString();
    }

    public string ExportPointCloudToObj(List<LidarPoint3D> points)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Point Cloud OBJ Export");
        foreach (var point in points)
        {
            sb.AppendLine($"v {point.X} {point.Z} {point.Y}");
        }
        return sb.ToString();
    }

    public string ExportToCsv(List<LidarPoint3D> points)
    {
        var sb = new StringBuilder();
        sb.AppendLine("X,Y,Z,Intensity,Classification,Color");
        foreach (var point in points)
        {
            sb.AppendLine($"{point.X},{point.Y},{point.Z},{point.Intensity},{point.Classification},{point.Color ?? ""}");
        }
        return sb.ToString();
    }

    public string ExportGeometryToJson(GalleryGeometry geometry)
    {
        return System.Text.Json.JsonSerializer.Serialize(geometry, new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
    }
}
