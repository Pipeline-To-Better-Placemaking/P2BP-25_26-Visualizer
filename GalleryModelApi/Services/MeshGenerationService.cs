using GalleryModelApi.Models;
using System.Text;

namespace GalleryModelApi.Services;

public class Mesh
{
    public List<Point3D> Vertices { get; set; } = new();
    public List<int[]> Faces { get; set; } = new();
}

public class MeshGenerationService
{
    public Mesh CreateMeshFromPointCloud(List<LidarPoint3D> points)
    {
        var mesh = new Mesh
        {
            Vertices = points.Select(p => new Point3D { X = p.X, Y = p.Y, Z = p.Z }).ToList()
        };
        // Add mesh generation logic here
        return mesh;
    }

    public Mesh OptimizeMesh(Mesh mesh)
    {
        // Add mesh optimization logic here
        return mesh;
    }

    public string ExportMeshToObj(Mesh mesh)
    {
        var sb = new StringBuilder();
        foreach (var vertex in mesh.Vertices)
        {
            sb.AppendLine($"v {vertex.X} {vertex.Z} {vertex.Y}");
        }
        foreach (var face in mesh.Faces)
        {
            sb.AppendLine($"f {string.Join(" ", face.Select(i => i + 1))}");
        }
        return sb.ToString();
    }
}
