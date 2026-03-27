using GalleryModelApi.Models;

namespace GalleryModelApi.Services;

/// <summary>
/// Generates 2D floor plan data from Stanford 3D dataset annotations.
/// Projects per-object 3D point clouds onto the ground plane (top-down XY)
/// and computes axis-aligned bounding boxes for each annotated object.
/// 
/// IMPORTANT: Only objects that are DIRECTLY on the ground are included as
/// obstacles. The service checks each object's minimum Z (height) coordinate
/// against the floor level. Objects sitting on desks, mounted on walls, near
/// the ceiling, etc. are excluded. This ensures the 2D floor plan accurately
/// represents ground-level obstacles relevant for navigation/placement.
/// </summary>
public class FloorPlanService
{
    private readonly StanfordDatasetParserService _stanfordParser;

    /// <summary>
    /// Maximum height (in cm) above the floor level for an object to be
    /// considered "on the ground". Objects whose minZ is more than this
    /// threshold above the floor surface are excluded from the floor plan.
    /// 20 cm accommodates slight floor unevenness and object base offsets.
    /// </summary>
    private const double GroundContactThresholdCm = 20.0;

    // Object types classified as obstacles (furniture, equipment on the ground)
    // NOTE: "board" (whiteboard/bulletin board) is excluded — boards are wall-mounted
    // and never ground-level obstacles. They are treated as structure instead.
    private static readonly HashSet<string> ObstacleTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "chair", "table", "bookcase", "sofa", "column", "clutter"
    };

    // Object types classified as structural elements
    private static readonly HashSet<string> StructureTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "wall", "floor", "ceiling", "beam", "door", "window", "stairs", "board"
    };

    // Structure types that should always be shown (they define room boundaries)
    // even if their minZ is elevated (e.g. windows sit above ground but define the room)
    private static readonly HashSet<string> AlwaysShowStructureTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "wall", "floor", "door", "stairs"
    };

    // Structure types that are never useful in a 2D ground-level floor plan
    private static readonly HashSet<string> AlwaysExcludeTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "ceiling"
    };

    // Color map for object types
    private static readonly Dictionary<string, string> TypeColors = new(StringComparer.OrdinalIgnoreCase)
    {
        { "chair",    "#E74C3C" },  // red
        { "table",    "#3498DB" },  // blue
        { "bookcase", "#8E44AD" },  // purple
        { "sofa",     "#E67E22" },  // dark orange
        { "board",    "#1ABC9C" },  // teal
        { "column",   "#F39C12" },  // orange
        { "clutter",  "#95A5A6" },  // gray
        { "wall",     "#2C3E50" },  // dark blue-gray
        { "floor",    "#BDC3C7" },  // light gray
        { "ceiling",  "#D5DBDB" },  // very light gray
        { "beam",     "#7F8C8D" },  // medium gray
        { "door",     "#27AE60" },  // green
        { "window",   "#5DADE2" },  // light blue
        { "stairs",   "#AF7AC5" },  // light purple
    };

    public FloorPlanService(StanfordDatasetParserService stanfordParser)
    {
        _stanfordParser = stanfordParser;
    }

    /// <summary>
    /// Generate a 2D floor plan for the specified Stanford dataset room.
    /// Only includes objects that are directly on the ground level.
    /// </summary>
    public FloorPlanData GenerateFloorPlan(string area, string room)
    {
        var annotations = _stanfordParser.GetAnnotations(area, room);

        if (annotations.Count == 0)
        {
            throw new InvalidOperationException($"No annotations found for {area}/{room}");
        }

        // ── Pass 1: Determine ground level from the floor annotation ──
        double floorLevelZ = DetermineFloorLevel(area, room, annotations);
        Console.WriteLine($"[FloorPlanService] Ground level for {area}/{room}: {floorLevelZ:F1} cm");

        // ── Pass 2: Load all annotations, compute bounding boxes, and filter ──
        var floorPlan = new FloorPlanData
        {
            Area = area,
            Room = room,
            FloorMinX = double.MaxValue,
            FloorMinY = double.MaxValue,
            FloorMaxX = double.MinValue,
            FloorMaxY = double.MinValue
        };

        foreach (var annotationName in annotations)
        {
            try
            {
                // Heavy downsampling — we only need bounding boxes, not full detail
                var points = _stanfordParser.LoadAnnotation(area, room, annotationName, downsample: 10, maxPoints: 5000);

                if (points.Count == 0)
                    continue;

                // Extract object type from annotation name (e.g., "chair_1" -> "chair")
                var objectType = ExtractObjectType(annotationName);

                // Always skip types that never belong in a 2D floor plan
                if (AlwaysExcludeTypes.Contains(objectType))
                    continue;

                // Compute 3D AABB (need Z range for ground-contact check)
                double minX = double.MaxValue, minY = double.MaxValue, minZ = double.MaxValue;
                double maxX = double.MinValue, maxY = double.MinValue, maxZ = double.MinValue;

                foreach (var p in points)
                {
                    // Stanford coords: X = left/right, Y = depth (forward), Z = height
                    if (p.X < minX) minX = p.X;
                    if (p.X > maxX) maxX = p.X;
                    if (p.Y < minY) minY = p.Y;
                    if (p.Y > maxY) maxY = p.Y;
                    if (p.Z < minZ) minZ = p.Z;
                    if (p.Z > maxZ) maxZ = p.Z;
                }

                var category = ClassifyObject(objectType);

                // ── Ground-contact filtering ──
                // For obstacles: only include if the object touches the ground
                // For structure: walls/doors/stairs are always shown; others (beam, window)
                // are only shown if they touch the ground
                bool touchesGround = (minZ - floorLevelZ) <= GroundContactThresholdCm;

                if (category == "obstacle" && !touchesGround)
                {
                    Console.WriteLine($"[FloorPlanService] Excluding '{annotationName}' — minZ={minZ:F1}cm is {minZ - floorLevelZ:F1}cm above ground (threshold={GroundContactThresholdCm}cm)");
                    continue;
                }

                if (category == "structure" && !AlwaysShowStructureTypes.Contains(objectType) && !touchesGround)
                {
                    Console.WriteLine($"[FloorPlanService] Excluding structure '{annotationName}' — not on ground (minZ={minZ:F1}cm)");
                    continue;
                }

                var color = GetObjectColor(objectType);

                var obj = new FloorPlanObject
                {
                    Name = annotationName,
                    Category = category,
                    Type = objectType,
                    MinX = minX,
                    MinY = minY,
                    MaxX = maxX,
                    MaxY = maxY,
                    CenterX = (minX + maxX) / 2.0,
                    CenterY = (minY + maxY) / 2.0,
                    Color = color
                };

                floorPlan.Objects.Add(obj);

                // Update overall floor boundary from all objects
                if (minX < floorPlan.FloorMinX) floorPlan.FloorMinX = minX;
                if (minY < floorPlan.FloorMinY) floorPlan.FloorMinY = minY;
                if (maxX > floorPlan.FloorMaxX) floorPlan.FloorMaxX = maxX;
                if (maxY > floorPlan.FloorMaxY) floorPlan.FloorMaxY = maxY;
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[FloorPlanService] Warning: Failed to load annotation '{annotationName}': {ex.Message}");
            }
        }

        // If we found a floor annotation, use its bounds as the primary floor boundary
        var floorObj = floorPlan.Objects.FirstOrDefault(o => o.Type == "floor");
        if (floorObj != null)
        {
            floorPlan.FloorMinX = floorObj.MinX;
            floorPlan.FloorMinY = floorObj.MinY;
            floorPlan.FloorMaxX = floorObj.MaxX;
            floorPlan.FloorMaxY = floorObj.MaxY;
        }

        var totalObstacles = floorPlan.Objects.Count(o => o.Category == "obstacle");
        var totalStructure = floorPlan.Objects.Count(o => o.Category == "structure");
        Console.WriteLine($"[FloorPlanService] Floor plan for {area}/{room}: {totalObstacles} ground obstacles, {totalStructure} structure elements");

        return floorPlan;
    }

    /// <summary>
    /// Determine the ground level (Z coordinate in cm) by examining the floor annotation.
    /// Falls back to 0 if no floor annotation is found.
    /// </summary>
    private double DetermineFloorLevel(string area, string room, List<string> annotations)
    {
        // Look for a floor annotation to establish the ground-level Z
        var floorAnnotation = annotations.FirstOrDefault(a =>
            ExtractObjectType(a).Equals("floor", StringComparison.OrdinalIgnoreCase));

        if (floorAnnotation == null)
        {
            Console.WriteLine($"[FloorPlanService] No floor annotation found for {area}/{room}, using Z=0 as ground level");
            return 0.0;
        }

        try
        {
            // Load a sample of floor points to determine the average Z (ground level)
            var floorPoints = _stanfordParser.LoadAnnotation(area, room, floorAnnotation, downsample: 50, maxPoints: 500);

            if (floorPoints.Count == 0)
                return 0.0;

            // Use the minimum Z of the floor as the ground reference level
            // (floor surfaces are typically very flat, so min ≈ avg)
            return floorPoints.Min(p => p.Z);
        }
        catch
        {
            return 0.0;
        }
    }

    /// <summary>
    /// Extract the object type from an annotation name.
    /// E.g. "chair_1" -> "chair", "conferenceTable_2" -> "conferencetable"
    /// </summary>
    private static string ExtractObjectType(string annotationName)
    {
        // Remove trailing _N (number suffix)
        var lastUnderscore = annotationName.LastIndexOf('_');
        if (lastUnderscore > 0 && int.TryParse(annotationName[(lastUnderscore + 1)..], out _))
        {
            return annotationName[..lastUnderscore].ToLowerInvariant();
        }
        return annotationName.ToLowerInvariant();
    }

    /// <summary>
    /// Classify an object type as "obstacle" or "structure".
    /// </summary>
    private static string ClassifyObject(string objectType)
    {
        if (ObstacleTypes.Contains(objectType))
            return "obstacle";
        if (StructureTypes.Contains(objectType))
            return "structure";
        // Default: treat unknown types as obstacles
        return "obstacle";
    }

    /// <summary>
    /// Get the display color for an object type.
    /// </summary>
    private static string GetObjectColor(string objectType)
    {
        if (TypeColors.TryGetValue(objectType, out var color))
            return color;
        // Default color for unknown types
        return "#95A5A6";
    }

    /// <summary>
    /// Generate a 2D floor plan from the current point cloud (gallery scan / PLY/XYZ).
    /// Simplified: identify floor level, then map all floor-level points (X,Y) directly to 2D (FloorLevelPoints). No wall/obstacle logic — just 1:1 point mapping.
    /// </summary>
    public FloorPlanData? GenerateFloorPlanFromPointCloud(IReadOnlyList<LidarPoint3D> points)
    {
        if (points == null || points.Count < 10)
            return null;

        // 1. Identify the floor layer (low Z)
        var sortedZ = points.Select(p => p.Z).OrderBy(z => z).ToList();
        int floorIdx = Math.Min(Math.Max(sortedZ.Count / 30, 1), sortedZ.Count - 1);
        double floorZ = sortedZ[floorIdx];
        if (floorZ > sortedZ[0] + 15)
            floorZ = sortedZ[0];

        // 2. Floor-level band: everything at or near the floor (floor + bases of walls/obstacles) — map these directly to 2D
        const double floorLevelBandCm = 15.0;
        var floorLevelPoints = points
            .Where(p => p.Z <= floorZ + floorLevelBandCm)
            .Select(p => new BoundaryPoint { X = p.X, Y = p.Y })
            .ToList();

        double minX = points.Min(p => p.X);
        double maxX = points.Max(p => p.X);
        double minY = points.Min(p => p.Y);
        double maxY = points.Max(p => p.Y);

        var floorPlan = new FloorPlanData
        {
            Area = "Scan",
            Room = "Current",
            FloorMinX = minX,
            FloorMinY = minY,
            FloorMaxX = maxX,
            FloorMaxY = maxY,
            FloorLevelPoints = floorLevelPoints,
            Objects = new List<FloorPlanObject>()
        };

        floorPlan.Objects.Add(new FloorPlanObject
        {
            Name = "floor_1",
            Category = "structure",
            Type = "floor",
            MinX = minX,
            MinY = minY,
            MaxX = maxX,
            MaxY = maxY,
            CenterX = (minX + maxX) / 2.0,
            CenterY = (minY + maxY) / 2.0,
            Color = "#BDC3C7"
        });

        return floorPlan;
    }

    /// <summary>
    /// Wall-first room boundary: build occupancy grid from all points, march from outer edges inward (first hit = wall),
    /// flood "outside" from boundary, then trace the inner edge of the wall as the room boundary polygon.
    /// </summary>
    private static List<BoundaryPoint>? ComputeRoomBoundaryFromPointCloud(IReadOnlyList<LidarPoint3D> points, double minX, double minY, double maxX, double maxY, double cellSize)
    {
        if (points == null || points.Count < 10) return null;
        int nx = Math.Max(3, (int)Math.Ceiling((maxX - minX) / cellSize));
        int ny = Math.Max(3, (int)Math.Ceiling((maxY - minY) / cellSize));
        var occupied = new bool[nx, ny];
        foreach (var p in points)
        {
            int ix = (int)Math.Floor((p.X - minX) / cellSize);
            int iy = (int)Math.Floor((p.Y - minY) / cellSize);
            if (ix >= 0 && ix < nx && iy >= 0 && iy < ny)
                occupied[ix, iy] = true;
        }
        var isWall = new bool[nx, ny];
        for (int iy = 0; iy < ny; iy++)
        {
            for (int ix = 0; ix < nx; ix++)
                if (occupied[ix, iy]) { isWall[ix, iy] = true; break; }
        }
        for (int iy = 0; iy < ny; iy++)
        {
            for (int ix = nx - 1; ix >= 0; ix--)
                if (occupied[ix, iy]) { isWall[ix, iy] = true; break; }
        }
        for (int ix = 0; ix < nx; ix++)
        {
            for (int iy = 0; iy < ny; iy++)
                if (occupied[ix, iy]) { isWall[ix, iy] = true; break; }
        }
        for (int ix = 0; ix < nx; ix++)
        {
            for (int iy = ny - 1; iy >= 0; iy--)
                if (occupied[ix, iy]) { isWall[ix, iy] = true; break; }
        }
        var isOutside = new bool[nx, ny];
        var queue = new Queue<(int ix, int iy)>();
        for (int ix = 0; ix < nx; ix++)
        {
            if (!occupied[ix, 0] && !isOutside[ix, 0]) { isOutside[ix, 0] = true; queue.Enqueue((ix, 0)); }
            if (!occupied[ix, ny - 1] && !isOutside[ix, ny - 1]) { isOutside[ix, ny - 1] = true; queue.Enqueue((ix, ny - 1)); }
        }
        for (int iy = 0; iy < ny; iy++)
        {
            if (!occupied[0, iy] && !isOutside[0, iy]) { isOutside[0, iy] = true; queue.Enqueue((0, iy)); }
            if (!occupied[nx - 1, iy] && !isOutside[nx - 1, iy]) { isOutside[nx - 1, iy] = true; queue.Enqueue((nx - 1, iy)); }
        }
        while (queue.Count > 0)
        {
            var (ix, iy) = queue.Dequeue();
            foreach (var (dx, dy) in new[] { (-1, 0), (1, 0), (0, -1), (0, 1) })
            {
                int nx2 = ix + dx, ny2 = iy + dy;
                if (nx2 >= 0 && nx2 < nx && ny2 >= 0 && ny2 < ny && !occupied[nx2, ny2] && !isOutside[nx2, ny2])
                {
                    isOutside[nx2, ny2] = true;
                    queue.Enqueue((nx2, ny2));
                }
            }
        }
        var segments = new List<(double x1, double y1, double x2, double y2)>();
        for (int ix = 0; ix < nx; ix++)
        for (int iy = 0; iy < ny; iy++)
        {
            if (occupied[ix, iy] || isOutside[ix, iy]) continue;
            double x0 = minX + ix * cellSize, x1 = minX + (ix + 1) * cellSize;
            double y0 = minY + iy * cellSize, y1 = minY + (iy + 1) * cellSize;
            if (ix > 0 && isWall[ix - 1, iy]) segments.Add((x0, y0, x0, y1));
            if (ix < nx - 1 && isWall[ix + 1, iy]) segments.Add((x1, y0, x1, y1));
            if (iy > 0 && isWall[ix, iy - 1]) segments.Add((x0, y0, x1, y0));
            if (iy < ny - 1 && isWall[ix, iy + 1]) segments.Add((x0, y1, x1, y1));
        }
        if (segments.Count == 0) return null;
        return ChainSegmentsToPolygon(segments);
    }

    /// <summary>Returns true if the polygon is degenerate (e.g. thin strip or line) so it should not be used as room boundary.</summary>
    private static bool IsDegeneratePolygon(List<BoundaryPoint> poly)
    {
        if (poly == null || poly.Count < 3) return true;
        double pMinX = poly.Min(p => p.X), pMaxX = poly.Max(p => p.X);
        double pMinY = poly.Min(p => p.Y), pMaxY = poly.Max(p => p.Y);
        double area = (pMaxX - pMinX) * (pMaxY - pMinY);
        return area < 100.0; // cm²; reject thin-strip boundaries
    }

    private static bool PointInPolygon(List<BoundaryPoint> poly, double px, double py)
    {
        int n = poly.Count;
        bool inside = false;
        for (int i = 0, j = n - 1; i < n; j = i++)
        {
            if (((poly[i].Y > py) != (poly[j].Y > py)) &&
                (px < (poly[j].X - poly[i].X) * (py - poly[i].Y) / (poly[j].Y - poly[i].Y) + poly[i].X))
                inside = !inside;
        }
        return inside;
    }

    private static double DistanceToPolygonBoundary(List<BoundaryPoint> poly, double px, double py)
    {
        double best = double.MaxValue;
        int n = poly.Count;
        for (int i = 0, j = n - 1; i < n; j = i++)
        {
            double d = DistancePointToSegment(px, py, poly[j].X, poly[j].Y, poly[i].X, poly[i].Y);
            if (d < best) best = d;
        }
        return best;
    }

    private static double DistancePointToSegment(double px, double py, double x1, double y1, double x2, double y2)
    {
        double dx = x2 - x1, dy = y2 - y1;
        double len2 = dx * dx + dy * dy;
        if (len2 < 1e-10) return Math.Sqrt((px - x1) * (px - x1) + (py - y1) * (py - y1));
        double t = Math.Clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
        double qx = x1 + t * dx, qy = y1 + t * dy;
        return Math.Sqrt((px - qx) * (px - qx) + (py - qy) * (py - qy));
    }

    private static List<BoundaryPoint>? ClipRectangleToPolygon(double rMinX, double rMinY, double rMaxX, double rMaxY, List<BoundaryPoint> clipPoly)
    {
        double cx = clipPoly.Average(p => p.X), cy = clipPoly.Average(p => p.Y);
        double Cross(double ax, double ay, double bx, double by) => ax * by - ay * bx;
        var subject = new List<(double x, double y)> { (rMinX, rMinY), (rMaxX, rMinY), (rMaxX, rMaxY), (rMinX, rMaxY) };
        for (int ei = 0; ei < clipPoly.Count; ei++)
        {
            var edgeP = clipPoly[ei];
            var edgeNext = clipPoly[(ei + 1) % clipPoly.Count];
            double ex = edgeNext.X - edgeP.X, ey = edgeNext.Y - edgeP.Y;
            double sideCentroid = Cross(cx - edgeP.X, cy - edgeP.Y, ex, ey);
            var nextSubject = new List<(double x, double y)>();
            int n = subject.Count;
            for (int i = 0; i < n; i++)
            {
                var curr = subject[i];
                var prev = subject[(i + n - 1) % n];
                double sideCurr = Cross(curr.x - edgeP.X, curr.y - edgeP.Y, ex, ey);
                double sidePrev = Cross(prev.x - edgeP.X, prev.y - edgeP.Y, ex, ey);
                bool currInside = (sideCurr >= 0) == (sideCentroid >= 0);
                bool prevInside = (sidePrev >= 0) == (sideCentroid >= 0);
                if (currInside != prevInside)
                {
                    double denom = (prev.x - curr.x) * ey - (prev.y - curr.y) * ex;
                    double t = Math.Abs(denom) < 1e-10 ? 0.5 : ((prev.x - edgeP.X) * ey - (prev.y - edgeP.Y) * ex) / denom;
                    t = Math.Clamp(t, 0, 1);
                    nextSubject.Add((prev.x + t * (curr.x - prev.x), prev.y + t * (curr.y - prev.y)));
                }
                if (currInside) nextSubject.Add(curr);
            }
            subject = nextSubject;
            if (subject.Count == 0) return null;
        }
        return subject.Select(p => new BoundaryPoint { X = p.x, Y = p.y }).ToList();
    }

    private static List<BoundaryPoint>? ClipPolygonToPolygon(List<BoundaryPoint> subjectPoly, List<BoundaryPoint> clipPoly)
    {
        if (subjectPoly == null || subjectPoly.Count < 3 || clipPoly == null || clipPoly.Count < 3) return null;
        double cx = clipPoly.Average(p => p.X), cy = clipPoly.Average(p => p.Y);
        double Cross(double ax, double ay, double bx, double by) => ax * by - ay * bx;
        var subject = subjectPoly.Select(p => (x: p.X, y: p.Y)).ToList();
        for (int ei = 0; ei < clipPoly.Count; ei++)
        {
            var edgeP = clipPoly[ei];
            var edgeNext = clipPoly[(ei + 1) % clipPoly.Count];
            double ex = edgeNext.X - edgeP.X, ey = edgeNext.Y - edgeP.Y;
            double sideCentroid = Cross(cx - edgeP.X, cy - edgeP.Y, ex, ey);
            var nextSubject = new List<(double x, double y)>();
            int n = subject.Count;
            for (int i = 0; i < n; i++)
            {
                var curr = subject[i];
                var prev = subject[(i + n - 1) % n];
                double sideCurr = Cross(curr.x - edgeP.X, curr.y - edgeP.Y, ex, ey);
                double sidePrev = Cross(prev.x - edgeP.X, prev.y - edgeP.Y, ex, ey);
                bool currInside = (sideCurr >= 0) == (sideCentroid >= 0);
                bool prevInside = (sidePrev >= 0) == (sideCentroid >= 0);
                if (currInside != prevInside)
                {
                    double denom = (prev.x - curr.x) * ey - (prev.y - curr.y) * ex;
                    double t = Math.Abs(denom) < 1e-10 ? 0.5 : ((prev.x - edgeP.X) * ey - (prev.y - edgeP.Y) * ex) / denom;
                    t = Math.Clamp(t, 0, 1);
                    nextSubject.Add((prev.x + t * (curr.x - prev.x), prev.y + t * (curr.y - prev.y)));
                }
                if (currInside) nextSubject.Add(curr);
            }
            subject = nextSubject;
            if (subject.Count == 0) return null;
        }
        return subject.Select(p => new BoundaryPoint { X = p.x, Y = p.y }).ToList();
    }

    /// <summary>Compute footprint polygon (e.g. cross, L) from obstacle points by rasterizing and tracing outer contour. Uses fine cell size to capture base shape.</summary>
    private static List<BoundaryPoint>? ComputeFootprintPolygonFromPoints(List<LidarPoint3D> points, double minX, double minY, double maxX, double maxY, double cellSize = 5.0)
    {
        if (points == null || points.Count < 3) return null;
        int nx = Math.Max(1, (int)Math.Ceiling((maxX - minX) / cellSize));
        int ny = Math.Max(1, (int)Math.Ceiling((maxY - minY) / cellSize));
        var grid = new bool[nx, ny];
        foreach (var p in points)
        {
            int ix = (int)Math.Floor((p.X - minX) / cellSize);
            int iy = (int)Math.Floor((p.Y - minY) / cellSize);
            if (ix >= 0 && ix < nx && iy >= 0 && iy < ny)
                grid[ix, iy] = true;
        }
        var segments = new List<(double x1, double y1, double x2, double y2)>();
        for (int ix = 0; ix < nx; ix++)
        for (int iy = 0; iy < ny; iy++)
        {
            if (!grid[ix, iy]) continue;
            double x0 = minX + ix * cellSize, x1 = minX + (ix + 1) * cellSize;
            double y0 = minY + iy * cellSize, y1 = minY + (iy + 1) * cellSize;
            if (ix == 0 || !grid[ix - 1, iy]) segments.Add((x0, y0, x0, y1));
            if (ix == nx - 1 || !grid[ix + 1, iy]) segments.Add((x1, y0, x1, y1));
            if (iy == 0 || !grid[ix, iy - 1]) segments.Add((x0, y0, x1, y0));
            if (iy == ny - 1 || !grid[ix, iy + 1]) segments.Add((x0, y1, x1, y1));
        }
        if (segments.Count == 0) return null;
        return ChainSegmentsToPolygon(segments);
    }

    private static List<BoundaryPoint>? ChainSegmentsToPolygon(List<(double x1, double y1, double x2, double y2)> segments)
    {
        var pointToNext = new Dictionary<string, List<(double x, double y)>>();
        string key(double x, double y) => $"{Math.Round(x, 2):F2},{Math.Round(y, 2):F2}";
        foreach (var (x1, y1, x2, y2) in segments)
        {
            var k1 = key(x1, y1); var k2 = key(x2, y2);
            if (!pointToNext.ContainsKey(k1)) pointToNext[k1] = new List<(double x, double y)>();
            pointToNext[k1].Add((x: x2, y: y2));
            if (!pointToNext.ContainsKey(k2)) pointToNext[k2] = new List<(double x, double y)>();
            pointToNext[k2].Add((x: x1, y: y1));
        }
        var polygon = new List<BoundaryPoint>();
        var first = segments[0];
        double px = first.x1, py = first.y1, fromX = first.x2, fromY = first.y2;
        polygon.Add(new BoundaryPoint { X = px, Y = py });
        const int maxVerts = 500;
        for (int step = 0; step < maxVerts; step++)
        {
            var k = key(px, py);
            if (!pointToNext.TryGetValue(k, out var nexts) || nexts.Count == 0) break;
            double inDx = px - fromX, inDy = py - fromY;
            double nextX = 0, nextY = 0;
            double bestCross = double.MinValue;
            foreach (var n in nexts)
            {
                if (Math.Abs(n.x - fromX) < 0.01 && Math.Abs(n.y - fromY) < 0.01) continue;
                double outDx = n.x - px, outDy = n.y - py;
                double cross = inDx * outDy - inDy * outDx;
                if (cross > bestCross) { bestCross = cross; nextX = n.x; nextY = n.y; }
            }
            if (Math.Abs(nextX - polygon[0].X) < 0.01 && Math.Abs(nextY - polygon[0].Y) < 0.01)
                break;
            fromX = px; fromY = py;
            px = nextX; py = nextY;
            polygon.Add(new BoundaryPoint { X = px, Y = py });
        }
        return polygon.Count >= 3 ? polygon : null;
    }

    /// <summary>Compute boundary polygon (e.g. L-shape) from floor points by rasterizing and tracing outer contour.</summary>
    private static List<BoundaryPoint>? ComputeBoundaryPolygonFromPoints(List<LidarPoint3D> floorPoints, double minX, double minY, double maxX, double maxY)
    {
        if (floorPoints.Count < 10) return null;
        const double cellSize = 30.0;
        int nx = Math.Max(1, (int)Math.Ceiling((maxX - minX) / cellSize));
        int ny = Math.Max(1, (int)Math.Ceiling((maxY - minY) / cellSize));
        var grid = new bool[nx, ny];
        foreach (var p in floorPoints)
        {
            int ix = (int)Math.Floor((p.X - minX) / cellSize);
            int iy = (int)Math.Floor((p.Y - minY) / cellSize);
            if (ix >= 0 && ix < nx && iy >= 0 && iy < ny)
                grid[ix, iy] = true;
        }
        // Collect boundary segments (outer edge of interior cells): each is (x1,y1,x2,y2) in world cm
        var segments = new List<(double x1, double y1, double x2, double y2)>();
        for (int ix = 0; ix < nx; ix++)
        for (int iy = 0; iy < ny; iy++)
        {
            if (!grid[ix, iy]) continue;
            double cx = minX + (ix + 0.5) * cellSize;
            double cy = minY + (iy + 0.5) * cellSize;
            double x0 = minX + ix * cellSize, x1 = minX + (ix + 1) * cellSize;
            double y0 = minY + iy * cellSize, y1 = minY + (iy + 1) * cellSize;
            if (ix == 0 || !grid[ix - 1, iy]) segments.Add((x0, y0, x0, y1)); // left
            if (ix == nx - 1 || !grid[ix + 1, iy]) segments.Add((x1, y0, x1, y1)); // right
            if (iy == 0 || !grid[ix, iy - 1]) segments.Add((x0, y0, x1, y0)); // bottom
            if (iy == ny - 1 || !grid[ix, iy + 1]) segments.Add((x0, y1, x1, y1)); // top
        }
        if (segments.Count == 0) return null;
        return ChainSegmentsToPolygon(segments);
    }

    private static void Dfs((int, int) cell, Dictionary<(int, int), List<LidarPoint3D>> grid,
        HashSet<(int, int)> visited, List<(int, int)> component)
    {
        if (visited.Contains(cell)) return;
        visited.Add(cell);
        component.Add(cell);
        int x = cell.Item1, y = cell.Item2;
        // 4-connected so two nearby obstacles (e.g. two lower crosses) don't merge into one
        foreach (var delta in new[] { (-1, 0), (1, 0), (0, -1), (0, 1) })
        {
            var next = (x + delta.Item1, y + delta.Item2);
            if (grid.ContainsKey(next))
                Dfs(next, grid, visited, component);
        }
    }
}
