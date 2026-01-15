namespace GalleryModelApi.Models;

public class TrackingPosition
{
    public int GlobalId { get; set; }       // Unique person ID
    public string CameraId { get; set; } = string.Empty;    // Camera identifier
    public int FrameIdx { get; set; }       // Frame number
    public DateTime Timestamp { get; set; } // Detection timestamp
    public double? XGround { get; set; }    // Ground-plane X (cm)
    public double? YGround { get; set; }    // Ground-plane Y (cm)
    public double X1 { get; set; }          // Bounding box left
    public double Y1 { get; set; }          // Bounding box top
    public double X2 { get; set; }          // Bounding box right
    public double Y2 { get; set; }          // Bounding box bottom
    public double Confidence { get; set; }   // Detection confidence
}

public class PathPoint
{
    public Point3D Position { get; set; } = new();
    public DateTime Timestamp { get; set; }
}

public class Point3D
{
    public double X { get; set; }
    public double Y { get; set; }
    public double Z { get; set; }
}

public class TrackingPath
{
    public int GlobalId { get; set; }           // Unique person ID
    public string CameraId { get; set; } = string.Empty;        // Primary camera
    public string Id { get; set; } = string.Empty;              // Track identifier
    public string IndividualId { get; set; } = string.Empty;    // Person identifier
    public List<PathPoint> Points { get; set; } = new();     // List of path points
    public DateTime StartTime { get; set; }      // First detection
    public DateTime EndTime { get; set; }        // Last detection
    public int FirstSeenFrame { get; set; }      // First frame number
    public int LastSeenFrame { get; set; }       // Last frame number
    public int NumDetections { get; set; }        // Number of detections
}
