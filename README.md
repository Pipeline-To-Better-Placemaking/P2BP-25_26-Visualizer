# P2BP-25_26-Visualizer

A real-time 3D visualization system that displays lidar point cloud scans of rooms with overlaid human tracking data from multi-camera systems.

## Overview

This system integrates lidar point cloud data with multi-camera human tracking to visualize person movement within 3D room models.

**Components:**
- Lidar point cloud data (JSON, CSV, PLY, OBJ formats)
- Multi-camera human tracking (4+ cameras)
- Interactive Three.js-based 3D viewer
- Coordinate transformation for aligning tracking data with point cloud space

## Features

- 3D point cloud rendering
- Human tracking path overlay
- Multi-camera support (4+ cameras)
- Coordinate calibration (one-time per room)
- Real-time tracking updates
- Stanford 3D dataset support
- Multiple point cloud formats (JSON, CSV, PLY, OBJ)

## Architecture

The system consists of three main components:

1. **Lidar Scanner** - Generates point cloud data
2. **.NET API Backend** - Processes point cloud and tracking data
3. **Angular Frontend** - Renders 3D visualization

Tracking data is provided by the P2BP-25_26-Hardware project, which runs the camera tracking system and outputs position data.

## Technology Stack

**Backend:**
- .NET 9.0 (ASP.NET Core Web API)
- Services: StanfordDatasetParserService, TrackingDataService, CoordinateTransformService, HomographyService

**Frontend:**
- Angular 20.3
- Three.js 0.160.1 for 3D rendering
- RxJS 7.8.0
- TypeScript 5.9.2

## Quick Start

### Prerequisites

- .NET 9.0 SDK ([Download](https://dotnet.microsoft.com/download))
- Node.js 18+ ([Download](https://nodejs.org/))
- npm (comes with Node.js)

### Installation

1. Clone the repository:
   ```bash
   git clone <repository-url>
   cd P2BP-25_26-Visualizer
   ```

2. Backend setup:
   ```bash
   cd GalleryModelApi
   dotnet restore
   ```

3. Frontend setup:
   ```bash
   cd gallery-frontend
   npm install
   ```

### Configuration

Configure tracking data paths and Stanford dataset location in `GalleryModelApi/appsettings.json`:

```json
{
  "StanfordDataset": {
    "BasePath": "/Users/samebaugh/P2BP-25_26-Visualizer/Stanford3dDataset_v1.2_Aligned_Version"
  },
  "Tracking": {
    "HardwareProjectPath": "/path/to/P2BP-25_26-Hardware",
    "PositionsCsv": "/path/to/positions.csv",
    "TracksDir": "/path/to/tracks",
    "OffsetX": 0,
    "OffsetY": 0,
    "OffsetZ": 0,
    "RotationAngle": 0,
    "ScaleX": 1.0,
    "ScaleZ": 1.0
  }
}
```

**Note:** The Stanford dataset path is automatically detected, but can be explicitly configured in `appsettings.json` if needed.

### Running the Application

1. Start the backend:
   ```bash
   cd GalleryModelApi
   dotnet run
   ```
   Backend runs on `http://localhost:5067`

2. Start the frontend:
   ```bash
   cd gallery-frontend
   npx ng serve
   # or: npm start
   ```
   Frontend runs on `http://localhost:4200`

3. Open `http://localhost:4200` in your browser

### Loading Stanford Dataset Rooms

You can load Stanford dataset rooms from the command line or web UI:

**Command Line:**
```bash
# List available areas
./list-rooms.sh

# List rooms in a specific area
./list-rooms.sh Area_1

# Load a room (default quality: downsample=5, maxPoints=200000)
./load-room.sh Area_1 hallway_1

# Load with custom quality settings
./load-room.sh Area_1 conferenceRoom_1 1 500000

# Load with maximum quality (all points, no downsampling)
./load-room.sh Area_1 hallway_1 1 0
```

**Web UI:**
- Use the "Stanford Dataset Area" and "Room" dropdowns in the frontend interface
- Rooms load automatically when selected

The command-line scripts will automatically detect if the backend is running and provide helpful error messages if not.

## Command-Line Tools

The project includes command-line scripts for loading Stanford dataset rooms:

- **`load-room.sh`** - Load a room from the command line
- **`list-rooms.sh`** - List available areas and rooms

## Documentation

TBD

## License

TBD
