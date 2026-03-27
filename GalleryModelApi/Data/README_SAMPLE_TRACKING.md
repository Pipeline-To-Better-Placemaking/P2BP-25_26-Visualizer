# Sample tracking data (from P2BP-25_26-Hardware)

These files were copied from the **P2BP-25_26-Hardware** repo for local development and demos.

## Contents

- **`tracks/track_0_cam_cam0_local_0.json`** — Track from the Hardware repo (global_id 0).
- **`tracks/track_1_cam_cam0_local_0.json`** — Second synthetic track (same format) for overlay demo.
- **`tracks/track_2_cam_cam0_local_0.json`** — Third synthetic track (same format) for overlay demo.

  Track JSON format: `global_id`, `local_cam`, `first_seen_frame`, `last_seen_frame`, `positions` (each entry: `[frame_idx, unix_timestamp, cx, cy, gx, gy]`). Ground-plane coordinates `gx`, `gy` are in **centimeters** (camera homography space).

- **`positions.csv`** — Sample recent positions (same data as the track), in the standard CSV format: `global_id,camera_id,frame_idx,timestamp_iso,x_ground,y_ground,x1,y1,x2,y2,confidence`. Coordinates in **centimeters**.

- **`sample_hardware_config/config.json`** — Hardware runtime config (Tracking, Camera, TrackingCameras, CharucoBoard, HeartbeatInterval). **Not copied:** `cameras_runtime.json` (contains RTSP URLs and credentials).

## Using with the Visualizer backend

To use this sample tracking data:

1. In `appsettings.json`, set:
   - `Tracking:TracksDir` to `./Data/tracks` (or the full path to `GalleryModelApi/Data/tracks`).
   - `Tracking:PositionsCsv` to `./Data/positions.csv` to use the included sample positions.

2. The API endpoints `GET /api/tracking/tracks`, `GET /api/tracking/positions`, and `GET /api/tracking/active` will then serve this data (subject to the backend’s track/position parsing).

## Coordinates

Tracking positions are in **camera ground-plane** (x_ground, y_ground) in **centimeters**. The Visualizer applies the `Tracking` transform (OffsetX/Y/Z, RotationAngle, ScaleX/Z) in `appsettings.json` to align them with the point cloud / lidar space.
