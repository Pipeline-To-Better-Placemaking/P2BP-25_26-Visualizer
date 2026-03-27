# Data Flow Verification: Scanner → Visualizer

This document traces the complete data flow from a lidar scan to visualization in the frontend.

## Complete Pipeline

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│ STEP 1: SCANNER HARDWARE (Raspberry Pi)                                         │
│                                                                                 │
│   RPLidar → area_3d_scanner_web.py                                              │
│   • Reads distance and angle from lidar sensor                                  │
│   • Calculates X, Y, Z coordinates in MILLIMETERS                               │
│   • X = horizontal (xprime * costheta)                                          │
│   • Y = horizontal (-xprime * sintheta)                                         │
│   • Z = height (zprime)                                                         │
└─────────────────────────────────────────────────────────────────────────────────┘
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ STEP 2: XYZ FILE OUTPUT                                                         │
│                                                                                 │
│   Files created:                                                                │
│   • web_scanner/scans/{prefix}_points_a.xyz (front hemisphere)                  │
│   • web_scanner/scans/{prefix}_points_b.xyz (back hemisphere)                   │
│                                                                                 │
│   Format: "x y z r g b\n" (space-separated, millimeters, no header)             │
│   Example: "1234.5 -567.8 901.2 150 150 150"                                    │
│                                                                                 │
│   Code: sf.write_xyz_point_from_intensity(outfile_a, x, y, z, intensity_val)    │
│         → xyz_file.write(f"{x} {y} {z} {r} {g} {b}\n")                          │
└─────────────────────────────────────────────────────────────────────────────────┘
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ STEP 3: AUTO-UPLOAD (upload_to_visualizer.py)                                   │
│                                                                                 │
│   Triggered automatically after scan completes (if autoUpload: true)            │
│                                                                                 │
│   1. Reads both XYZ files                                                       │
│   2. Parses each line: x=float, y=float, z=float, r=int, g=int, b=int           │
│   3. Creates JSON payload:                                                      │
│      {                                                                          │
│        "Points": [                                                              │
│          {"X": 1234.5, "Y": -567.8, "Z": 901.2, "R": 150, "G": 150, "B": 150}, │
│          ...                                                                    │
│        ],                                                                       │
│        "SensorId": "rplidar-001",                                               │
│        "ConvertFromMillimeters": true                                           │
│      }                                                                          │
│   4. POST to http://[visualizer-ip]:5067/api/scanner/upload                     │
│                                                                                 │
│   Features:                                                                     │
│   • 3 retry attempts on network failure                                         │
│   • 600-second timeout for large scans                                          │
│   • Detailed error messages                                                     │
└─────────────────────────────────────────────────────────────────────────────────┘
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ STEP 4: API ENDPOINT (/api/scanner/upload)                                      │
│                                                                                 │
│   Location: GalleryModelApi/Program.cs                                          │
│                                                                                 │
│   Processing:                                                                   │
│   1. Receives JSON payload                                                      │
│   2. Converts mm → cm: scaleFactor = 0.1                                        │
│      x_cm = point.X * 0.1                                                       │
│      y_cm = point.Y * 0.1                                                       │
│      z_cm = point.Z * 0.1                                                       │
│   3. Converts RGB to hex color: "#969696"                                       │
│   4. Creates LidarPoint3D objects                                               │
│   5. Replaces global lidarPoints3D list                                         │
│   6. Generates mesh using FastMeshService                                       │
│                                                                                 │
│   Response:                                                                     │
│   {                                                                             │
│     "pointCount": 500000,                                                       │
│     "meshGenerated": true,                                                      │
│     "meshVertexCount": 20000,                                                   │
│     "meshFaceCount": 38000,                                                     │
│     "message": "Point cloud uploaded successfully..."                           │
│   }                                                                             │
└─────────────────────────────────────────────────────────────────────────────────┘
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ STEP 5: FRONTEND FETCH (/api/lidar/3d)                                          │
│                                                                                 │
│   Location: gallery-frontend/src/app/services/gallery.service.ts                │
│                                                                                 │
│   • Frontend polls /api/lidar/3d to get current point cloud                     │
│   • Can manually refresh via "Refresh Point Cloud" button                       │
│   • Returns array of LidarPoint3D objects:                                      │
│     [                                                                           │
│       {                                                                         │
│         "x": 123.45,      // centimeters                                        │
│         "y": -56.78,      // centimeters (depth)                                │
│         "z": 90.12,       // centimeters (height)                               │
│         "intensity": 0.59,                                                      │
│         "color": "#969696",                                                     │
│         "sensorId": "rplidar-001"                                               │
│       },                                                                        │
│       ...                                                                       │
│     ]                                                                           │
└─────────────────────────────────────────────────────────────────────────────────┘
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ STEP 6: THREE.JS RENDERING (renderPointCloud)                                   │
│                                                                                 │
│   Location: gallery-view.component.ts                                           │
│                                                                                 │
│   Coordinate Mapping (API → Three.js):                                          │
│   • API X (left/right)  → Three.js X (left/right)                               │
│   • API Z (height)      → Three.js Y (up/down)                                  │
│   • API Y (depth)       → Three.js Z (forward/backward)                         │
│                                                                                 │
│   Code:                                                                         │
│     positions[i * 3] = point.x - centerX;       // X stays X                    │
│     positions[i * 3 + 1] = (point.z) - centerZ; // Z → Y (height)               │
│     positions[i * 3 + 2] = point.y - centerY;   // Y → Z (depth)                │
│                                                                                 │
│   Color Handling:                                                               │
│   • Uses hex color from API (e.g., "#969696")                                   │
│   • Parses to RGB for Three.js Color object                                     │
│   • Preserves original scanner intensity                                        │
│                                                                                 │
│   Centering:                                                                    │
│   • Calculates bounding box of all points                                       │
│   • Centers point cloud at Three.js origin (0, 0, 0)                            │
│   • Auto-adjusts camera to view entire scene                                    │
│                                                                                 │
│   Mesh Rendering:                                                               │
│   • Loads generated mesh from /api/geometry/mesh                                │
│   • Renders as solid surface over point cloud                                   │
└─────────────────────────────────────────────────────────────────────────────────┘

## Coordinate System Summary

```
Scanner (mm)          API (cm)              Three.js
─────────────         ─────────             ─────────
X (horizontal) ────→  X (left/right) ────→  X (left/right)
Y (horizontal) ────→  Y (depth)      ────→  Z (forward/backward)
Z (height)     ────→  Z (height)     ────→  Y (up/down)
```

## Unit Conversions

1. Scanner outputs: **millimeters (mm)**
2. API stores: **centimeters (cm)** (automatic conversion: mm * 0.1)
3. Three.js renders: **centimeters (cm)** (same as API)

## Verification Points

### ✓ File Format Match
- Scanner writes: `x y z r g b` (space-separated)
- Upload parses: `parts.split()` → X, Y, Z, R, G, B

### ✓ Unit Conversion
- Scanner: millimeters
- API `ConvertFromMillimeters: true` → divides by 10
- Result: centimeters

### ✓ Coordinate Mapping
- Scanner X → API X → Three.js X (horizontal left/right)
- Scanner Y → API Y → Three.js Z (horizontal depth)
- Scanner Z → API Z → Three.js Y (vertical height)

### ✓ Color Preservation
- Scanner: intensity value (0-255)
- XYZ file: `r g b` (same intensity for all channels)
- API: hex color `#RRGGBB`
- Three.js: RGB color (0-1 range)

### ✓ Auto-Upload Path
- Scanner creates: `web_scanner/scans/{prefix}_points_a.xyz`
- Upload script looks: `web_scanner/scans/{prefix}_points_a.xyz` ✓

## Testing the Pipeline

1. **Manual Test**: Upload a known XYZ file via web interface
2. **API Test**: POST to `/api/scanner/upload` with sample points
3. **Visual Test**: Run a scan and verify it appears in visualizer

## Troubleshooting

### Scan doesn't appear in visualizer
1. Check auto-upload is enabled: `config_visualizer.json` → `autoUpload: true`
2. Check API URL is correct: `config_visualizer.json` → `apiUrl`
3. Check network connectivity: `ping [visualizer-ip]`
4. Check API is running: `curl http://[ip]:5067/api/lidar/3d`

### Points appear in wrong location
1. Verify coordinate mapping in frontend
2. Check mm→cm conversion is happening
3. Verify point cloud centering

### Colors are wrong
1. Check hex color parsing in frontend
2. Verify intensity values in XYZ file (0-255)
