using GalleryModelApi.Models;
using ModelsPath = GalleryModelApi.Models.Path;

namespace GalleryModelApi.Services;

public class GrasshopperIntegrationService
{
    public GalleryGeometry GenerateFullGallery(double width, double height, double depth, bool includeOutlets)
    {
        return new GalleryGeometry
        {
            Name = "Generated Gallery",
            Width = width,
            Height = height,
            Depth = depth,
            Walls = new List<Wall>(),
            Objects = new List<GalleryObject>(),
            Paths = new List<ModelsPath>()
        };
    }
}
