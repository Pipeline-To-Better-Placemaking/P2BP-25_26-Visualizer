namespace GalleryModelApi.Models;

/// <summary>
/// 2D floor plan data generated from Stanford 3D dataset annotations.
/// Projects 3D point clouds onto the ground plane (top-down view) with
/// axis-aligned bounding boxes for each annotated object.
/// </summary>
public class FloorPlanData
{
    public string Area { get; set; } = string.Empty;
    public string Room { get; set; } = string.Empty;

    /// <summary>Floor boundary in cm (Stanford X, Y ground plane)</summary>
    public double FloorMinX { get; set; }
    public double FloorMinY { get; set; }
    public double FloorMaxX { get; set; }
    public double FloorMaxY { get; set; }

    /// <summary>Optional: boundary polygon (e.g. L-shaped room) as list of [x,y] in cm. When set, use instead of rectangle.</summary>
    public List<BoundaryPoint>? BoundaryPolygon { get; set; }

    /// <summary>Optional: raw floor-level points (X,Y in cm) from scan — direct 1:1 mapping to 2D. When set, 2D view draws these as dots.</summary>
    public List<BoundaryPoint>? FloorLevelPoints { get; set; }

    /// <summary>All annotated objects with their 2D bounding boxes</summary>
    public List<FloorPlanObject> Objects { get; set; } = new();
}

/// <summary>Single point for boundary polygon (cm).</summary>
public class BoundaryPoint
{
    public double X { get; set; }
    public double Y { get; set; }
}

/// <summary>
/// A single annotated object projected onto the 2D ground plane.
/// </summary>
public class FloorPlanObject
{
    /// <summary>Annotation file name, e.g. "chair_1"</summary>
    public string Name { get; set; } = string.Empty;

    /// <summary>Category: "obstacle" or "structure"</summary>
    public string Category { get; set; } = string.Empty;

    /// <summary>Object type extracted from annotation name, e.g. "chair", "table", "wall"</summary>
    public string Type { get; set; } = string.Empty;

    /// <summary>2D axis-aligned bounding box on ground plane (cm)</summary>
    public double MinX { get; set; }
    public double MinY { get; set; }
    public double MaxX { get; set; }
    public double MaxY { get; set; }

    /// <summary>Center of the bounding box (cm)</summary>
    public double CenterX { get; set; }
    public double CenterY { get; set; }

    /// <summary>Suggested display color (hex, e.g. "#E74C3C")</summary>
    public string Color { get; set; } = string.Empty;

    /// <summary>Optional: obstacle footprint clipped to room boundary (1:1 with room). When set, draw this instead of AABB.</summary>
    public List<BoundaryPoint>? Polygon { get; set; }
}
