#!/usr/bin/env python3
"""
Generate a realistic synthetic scan for an art gallery from a floor plan image.
Uses the floor plan to define the boundary (traced black outline, scaled by dimensions
on the image), adds configurable obstacles (movable walls, sculptures), and outputs
PLY/XYZ in the same format as the RPLidar scanner.
"""

import json
import math
import random
import argparse
from pathlib import Path

import numpy as np

try:
    import cv2
except ImportError:
    cv2 = None

# Feet to mm
FT_MM = 304.8


def load_config(config_path):
    """Load JSON config. Supports // comments by stripping them."""
    path = Path(config_path)
    if not path.exists():
        raise FileNotFoundError(f"Config not found: {config_path}")
    text = path.read_text()
    # Remove single-line // comments
    lines = []
    for line in text.split("\n"):
        if "//" in line:
            line = line[: line.index("//")].rstrip()
        lines.append(line)
    return json.loads("\n".join(lines))


def detect_outline_from_image(image_path, threshold=60, min_area_ratio=0.01):
    """
    Detect the black-outlined region in the floor plan image.
    Returns polygon as Nx2 numpy array in pixel coordinates (float).
    """
    if cv2 is None:
        raise RuntimeError("OpenCV is required for outline detection. Install with: pip install opencv-python")
    path = Path(image_path)
    if not path.exists():
        raise FileNotFoundError(f"Image not found: {image_path}")
    img = cv2.imread(str(path))
    if img is None:
        raise ValueError(f"Could not load image: {image_path}")
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    # Black marker: low intensity. Invert so black becomes white for contour of "marked" region.
    _, binary = cv2.threshold(gray, threshold, 255, cv2.THRESH_BINARY_INV)
    # Slight dilate to merge thin gaps
    kernel = np.ones((5, 5), np.uint8)
    binary = cv2.dilate(binary, kernel)
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    # Take largest contour by area (the main black outline)
    total_pixels = gray.shape[0] * gray.shape[1]
    best = None
    best_area = 0
    for c in contours:
        area = cv2.contourArea(c)
        if area < total_pixels * min_area_ratio:
            continue
        if area > best_area:
            best_area = area
            best = c
    if best is None:
        return None
    # Simplify polygon (reduce vertices)
    epsilon = 0.002 * cv2.arcLength(best, True)
    approx = cv2.approxPolyDP(best, epsilon, True)
    return approx.astype(np.float64).reshape(-1, 2)


def scale_polygon_to_mm(polygon_px, reference_length_feet, reference_pixel_length,
                       origin_at_corner=True):
    """
    Scale polygon from pixel coords to mm using one known dimension.
    reference_pixel_length: length in pixels of the segment that equals reference_length_feet.
    """
    if reference_pixel_length <= 0:
        raise ValueError("reference_pixel_length must be positive")
    mm_per_pixel = (reference_length_feet * FT_MM) / reference_pixel_length
    poly_mm = polygon_px * mm_per_pixel
    if origin_at_corner:
        min_xy = poly_mm.min(axis=0)
        poly_mm = poly_mm - min_xy
    return poly_mm


def polygon_centroid(poly):
    """Centroid of polygon (Nx2)."""
    n = len(poly)
    if n == 0:
        return np.array([0.0, 0.0])
    cx = poly[:, 0].sum() / n
    cy = poly[:, 1].sum() / n
    return np.array([cx, cy])


def point_in_polygon(p, poly):
    """Ray-casting; p is (x,y), poly is Nx2."""
    n = len(poly)
    inside = False
    j = n - 1
    for i in range(n):
        if ((poly[i, 1] > p[1]) != (poly[j, 1] > p[1])) and (
            p[0] < (poly[j, 0] - poly[i, 0]) * (p[1] - poly[i, 1]) / (poly[j, 1] - poly[i, 1]) + poly[i, 0]
        ):
            inside = not inside
        j = i
    return inside


def sample_wall_segment(p0, p1, height_mm, points_per_m, noise_mm, intensity_base=150):
    """Sample points on a vertical wall segment from p0 to p1 (2D), extruded to height_mm."""
    length_mm = np.linalg.norm(p1 - p0)
    if length_mm < 1:
        return []
    length_m = length_mm / 1000.0
    n_along = max(2, int(length_m * points_per_m))
    n_height = max(2, int((height_mm / 1000.0) * points_per_m))
    pts = []
    for i in range(n_along):
        for j in range(n_height):
            t = i / (n_along - 1) if n_along > 1 else 1
            h = j / (n_height - 1) if n_height > 1 else 1
            x = p0[0] + t * (p1[0] - p0[0])
            y = p0[1] + t * (p1[1] - p0[1])
            z = h * height_mm
            if noise_mm > 0:
                x += random.uniform(-noise_mm, noise_mm)
                y += random.uniform(-noise_mm, noise_mm)
                z += random.uniform(-noise_mm, noise_mm)
            intensity = intensity_base + (i + j) % 3 * 20
            pts.append((x, y, z, intensity))
    return pts


def sample_boundary_walls(poly_mm, wall_height_m, points_per_m, noise_mm):
    """Extrude 2D polygon to wall height and sample on inner faces. poly_mm is closed (first != last implied)."""
    wall_height_mm = wall_height_m * 1000.0
    all_pts = []
    n = len(poly_mm)
    for i in range(n):
        p0 = poly_mm[i]
        p1 = poly_mm[(i + 1) % n]
        all_pts.extend(sample_wall_segment(p0, p1, wall_height_mm, points_per_m, noise_mm))
    return all_pts


def sample_floor_simple(poly_mm, points_per_m, noise_mm, max_points=3000):
    """Sample floor without shapely: grid + point-in-polygon test."""
    minx, miny = poly_mm.min(axis=0)
    maxx, maxy = poly_mm.max(axis=0)
    area_mm2 = (maxx - minx) * (maxy - miny)
    area_m2 = area_mm2 / 1e6
    n_target = min(max_points, int(area_m2 * points_per_m * 2))
    n_target = max(100, n_target)
    pts = []
    step = math.sqrt(area_mm2 / n_target) if n_target > 0 else 500
    x = minx
    while x <= maxx and len(pts) < max_points:
        y = miny
        while y <= maxy and len(pts) < max_points:
            if point_in_polygon(np.array([x, y]), poly_mm):
                z = 0.0
                if noise_mm > 0:
                    xr = x + random.uniform(-noise_mm, noise_mm)
                    yr = y + random.uniform(-noise_mm, noise_mm)
                    zr = z + random.uniform(-noise_mm, noise_mm)
                else:
                    xr, yr, zr = x, y, z
                intensity = 120 + (len(pts) % 5) * 10
                pts.append((xr, yr, zr, intensity))
            y += step
        x += step
    return pts


def sample_movable_wall(start_mm, end_mm, height_m, thickness_mm, points_per_m, noise_mm):
    """start_mm, end_mm are (x,y). Wall is a thin box."""
    start = np.array(start_mm, dtype=float)
    end = np.array(end_mm, dtype=float)
    length_mm = np.linalg.norm(end - start)
    if length_mm < 1:
        return []
    height_mm = height_m * 1000.0
    t = thickness_mm / 2.0
    dir_ = (end - start) / length_mm
    perp = np.array([-dir_[1], dir_[0]])
    # Two long faces (sides) and top
    pts = []
    n_along = max(2, int((length_mm / 1000.0) * points_per_m))
    n_height = max(2, int((height_mm / 1000.0) * points_per_m))
    for side in [-1, 1]:
        o = start + perp * (side * t)
        for i in range(n_along):
            for j in range(n_height):
                ti = i / (n_along - 1) if n_along > 1 else 1
                hj = j / (n_height - 1) if n_height > 1 else 1
                xy = o + ti * (end - start) + perp * (side * t)
                z = hj * height_mm
                if noise_mm > 0:
                    xy = xy + np.array([random.uniform(-noise_mm, noise_mm), random.uniform(-noise_mm, noise_mm)])
                    z += random.uniform(-noise_mm, noise_mm)
                intensity = 160 + (i + j) % 3 * 15
                pts.append((float(xy[0]), float(xy[1]), z, intensity))
    # Top edge
    for i in range(n_along):
        ti = i / (n_along - 1) if n_along > 1 else 1
        xy = start + ti * (end - start)
        z = height_mm
        if noise_mm > 0:
            xy = xy + np.array([random.uniform(-noise_mm, noise_mm), random.uniform(-noise_mm, noise_mm)])
            z += random.uniform(-noise_mm, noise_mm)
        pts.append((float(xy[0]), float(xy[1]), z, 170))
    return pts


def sample_sculpture_box(center_mm, width_mm, depth_mm, height_mm, points_per_m, noise_mm):
    """Center (x,y), box half-sizes width/2, depth/2. Sample on visible surfaces."""
    cx, cy = center_mm[0], center_mm[1]
    hw, hd = width_mm / 2.0, depth_mm / 2.0
    pts = []
    # Four sides + top
    for face, (dx, dy) in enumerate([(hw, 0), (-hw, 0), (0, hd), (0, -hd)]):
        n_w = max(2, int((width_mm if abs(dx) > 0 else depth_mm) / 1000.0 * points_per_m))
        n_h = max(2, int(height_mm / 1000.0 * points_per_m))
        for i in range(n_w):
            for j in range(n_h):
                if abs(dx) > 0:  # front/back
                    x = cx - hw + (width_mm * i / (n_w - 1)) if n_w > 1 else cx
                    y = cy + dy
                else:
                    x = cx + dx
                    y = cy - hd + (depth_mm * i / (n_w - 1)) if n_w > 1 else cy
                z = height_mm * j / (n_h - 1) if n_h > 1 else height_mm
                if noise_mm > 0:
                    x += random.uniform(-noise_mm, noise_mm)
                    y += random.uniform(-noise_mm, noise_mm)
                    z += random.uniform(-noise_mm, noise_mm)
                pts.append((x, y, z, 155 + face * 5))
    # Top
    n_top = max(4, int((width_mm * depth_mm) / 1e6 * points_per_m * points_per_m))
    for _ in range(n_top):
        x = cx + random.uniform(-hw, hw)
        y = cy + random.uniform(-hd, hd)
        z = height_mm
        if noise_mm > 0:
            x += random.uniform(-noise_mm, noise_mm)
            y += random.uniform(-noise_mm, noise_mm)
            z += random.uniform(-noise_mm, noise_mm)
        pts.append((x, y, z, 180))
    return pts


def write_ply(points, filename):
    """Write points to PLY in exact scanner format (x y z intensity x3, mm, \\r\\n)."""
    n = len(points)
    with open(filename, "w") as f:
        f.write("ply\n")
        f.write("format ascii 1.0\n")
        f.write("comment Produced using a Raspberry Pi 3d scanner\n")
        f.write("comment In PLY format with 360 scans at 4500 mm maximum distance using 2 lidar rotations\n")
        f.write("element vertex %08d\n" % n)
        f.write("property float x\n")
        f.write("property float y\n")
        f.write("property float z\n")
        f.write("property float nx\n")
        f.write("property float ny\n")
        f.write("property float nz\n")
        f.write("element face 0\n")
        f.write("property list uchar float vertex_indices\n")
        f.write("end_header\n")
        for (x, y, z, intensity) in points:
            f.write(f"{x:.3f} {y:.3f} {z:.3f} {intensity} {intensity} {intensity}\r\n")
    print(f"Wrote PLY: {filename} ({n} points)")


def write_xyz(points, filename_prefix):
    """Write two XYZ files (front/back hemisphere by angle) in legacy scanner format."""
    file_a = f"{filename_prefix}_points_a.xyz"
    file_b = f"{filename_prefix}_points_b.xyz"
    pts_a = []
    pts_b = []
    for (x, y, z, intensity) in points:
        angle = math.atan2(y, x)
        lidar_angle = angle % (2 * math.pi)
        if lidar_angle <= math.pi / 2 or lidar_angle >= 3 * math.pi / 2:
            pts_a.append((x, y, z, intensity))
        else:
            pts_b.append((x, y, z, intensity))
    with open(file_a, "w") as f:
        for (x, y, z, intensity) in pts_a:
            f.write(f"{x:.3f} {y:.3f} {z:.3f} {intensity} {intensity} {intensity}\n")
    with open(file_b, "w") as f:
        for (x, y, z, intensity) in pts_b:
            f.write(f"{x:.3f} {y:.3f} {z:.3f} {intensity} {intensity} {intensity}\n")
    print(f"Wrote XYZ: {file_a} ({len(pts_a)} points), {file_b} ({len(pts_b)} points)")


def run(config_path, output_ply=None, output_xyz_prefix=None, include_floor=True):
    cfg = load_config(config_path)
    base_dir = Path(config_path).parent

    # Boundary: from image or override
    boundary_override = cfg.get("boundary_override_vertices_feet")
    if boundary_override is not None:
        # List of [x_ft, y_ft]; convert to mm and optionally recenter
        poly_mm = np.array(boundary_override, dtype=float) * FT_MM
        min_xy = poly_mm.min(axis=0)
        poly_mm = poly_mm - min_xy
        print("Using boundary from config (override polygon in feet)")
    else:
        image_path = cfg.get("floor_plan_image")
        if not image_path:
            raise ValueError("Config must have floor_plan_image or boundary_override_vertices_feet")
        image_path = Path(image_path)
        if not image_path.is_absolute():
            image_path = base_dir / image_path
        ref_ft = float(cfg["reference_length_feet"])
        ref_px = cfg.get("reference_pixel_length")
        ref_pts = cfg.get("reference_points_pixels")
        if ref_px is not None:
            ref_pixel_length = float(ref_px)
        elif ref_pts is not None:
            ax, ay = ref_pts[0], ref_pts[1]
            ref_pixel_length = math.hypot(ax[0] - ay[0], ax[1] - ay[1])
        else:
            raise ValueError("Config must have reference_pixel_length or reference_points_pixels")
        poly_px = detect_outline_from_image(str(image_path))
        if poly_px is None:
            raise RuntimeError("Could not detect outline in image. Use boundary_override_vertices_feet in config.")
        poly_mm = scale_polygon_to_mm(poly_px, ref_ft, ref_pixel_length, origin_at_corner=True)
        print(f"Detected outline: {len(poly_mm)} vertices, scaled with {ref_ft} ft = {ref_pixel_length} px")

    wall_height_m = float(cfg.get("wall_height_m", 2.4))
    points_per_m = int(cfg.get("point_density", 80))
    noise_mm = float(cfg.get("noise_mm", 2.0))

    all_points = []

    # Boundary walls
    wall_pts = sample_boundary_walls(poly_mm, wall_height_m, points_per_m, noise_mm)
    all_points.extend(wall_pts)
    print(f"Boundary walls: {len(wall_pts)} points")

    # Floor
    if include_floor and cfg.get("include_floor", True):
        floor_pts = sample_floor_simple(poly_mm, points_per_m, noise_mm)
        all_points.extend(floor_pts)
        print(f"Floor: {len(floor_pts)} points")

    # Obstacles (positions in mm relative to same origin as boundary)
    for obs in cfg.get("obstacles", []):
        kind = obs.get("type")
        if kind == "movable_wall":
            start = obs["start_mm"]
            end = obs["end_mm"]
            height_m = float(obs.get("height_m", 2.4))
            thickness_mm = float(obs.get("thickness_mm", 80))
            pts = sample_movable_wall(start, end, height_m, thickness_mm, points_per_m, noise_mm)
        elif kind == "sculpture":
            center = obs["center_mm"]
            w = float(obs.get("width_mm", 400))
            d = float(obs.get("depth_mm", 400))
            h = float(obs.get("height_mm", 1200))
            pts = sample_sculpture_box(center, w, d, h, points_per_m, noise_mm)
        else:
            continue
        all_points.extend(pts)
        print(f"Obstacle ({kind}): {len(pts)} points")

    if not all_points:
        raise RuntimeError("No points generated")

    # Output
    if output_ply is None:
        output_ply = base_dir / "gallery_scan_output.ply"
    if output_xyz_prefix is None:
        output_xyz_prefix = str(Path(output_ply).with_suffix(""))

    write_ply(all_points, output_ply)
    write_xyz(all_points, output_xyz_prefix)
    return all_points


def main():
    ap = argparse.ArgumentParser(description="Generate art gallery scan from floor plan image")
    ap.add_argument("config", nargs="?", default="gallery_scan_config.json", help="Path to JSON config")
    ap.add_argument("--ply", default=None, help="Output PLY path")
    ap.add_argument("--xyz-prefix", default=None, help="Output XYZ file prefix (two files)")
    ap.add_argument("--no-floor", action="store_true", help="Skip floor points")
    args = ap.parse_args()
    run(args.config, output_ply=args.ply, output_xyz_prefix=args.xyz_prefix, include_floor=not args.no_floor)


if __name__ == "__main__":
    main()
