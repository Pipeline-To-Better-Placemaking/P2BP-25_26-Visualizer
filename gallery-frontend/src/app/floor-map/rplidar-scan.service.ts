import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

// Use same API base as gallery.service so requests hit the backend
const API_BASE = 'http://localhost:5067/api';

// ─── Interfaces matching the .NET DTOs ───

export interface ObstacleCluster {
  id: number;
  centerX: number;
  centerY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  avgHeight: number;
  maxHeight: number;
  pointCount: number;
  width: number;
  depth: number;
  type: 'obstacle' | 'low_obstacle';
  /** 4 corners [x,y] for oriented (rotated) bbox */
  orientedBbox?: [number, number][];
  rotationDeg?: number;
}

export interface ScanMeta {
  totalPoints: number;
  floorZ: number;
  ceilingHeight: number;
  scanRadius: number;
  floorThreshold: number;
  ceilingThreshold: number;
}

export interface RplidarScanData {
  floor: [number, number][];
  obstacles: [number, number, number][];       // all obstacle-band points (context: walls, structure)
  clusterPoints: [number, number, number][];  // only valid cluster points (highlighted obstacles)
  ceiling: [number, number][];
  wallPoints?: [number, number][];             // points near floor boundary, any Z (full room outline)
  clusters: ObstacleCluster[];
  meta: ScanMeta;
}

export interface ScanFileInfo {
  filename: string;
  sizeBytes: number;
  modified: string;
}

export interface FloorplanData {
  floorBounds: { minX: number; maxX: number; minY: number; maxY: number };
  obstacles: ObstacleCluster[];
  meta: ScanMeta;
}

@Injectable({ providedIn: 'root' })
export class RplidarScanService {
  private readonly baseUrl = `${API_BASE}/rplidar`;

  constructor(private http: HttpClient) {}

  /** List available .xyz scan files from the backend. */
  listScans(): Observable<ScanFileInfo[]> {
    return this.http.get<ScanFileInfo[]>(`${this.baseUrl}/scans`);
  }

  /**
   * Load object detection from the current point cloud (same data as 3D view).
   * Use this when the user has uploaded or loaded a scan in the 3D view — Floor Map and 3D show the same data.
   * Returns 404 if no point cloud is loaded.
   */
  loadScanFromCurrentPointCloud(options?: {
    maxFloorPoints?: number;
    maxCeilingPoints?: number;
  }): Observable<RplidarScanData> {
    let params = new HttpParams();
    if (options?.maxFloorPoints !== undefined)
      params = params.set('maxFloorPoints', options.maxFloorPoints.toString());
    if (options?.maxCeilingPoints !== undefined)
      params = params.set('maxCeilingPoints', options.maxCeilingPoints.toString());
    return this.http.get<RplidarScanData>(`${this.baseUrl}/from-scan`, { params });
  }

  /**
   * Load full classified scan data for a given .xyz file.
   * This returns floor points, obstacle points, ceiling points,
   * detected clusters, and scan metadata.
   */
  loadScan(
    filename: string,
    options?: {
      floorThreshold?: number;
      ceilingThreshold?: number;
      maxFloorPoints?: number;
      maxCeilingPoints?: number;
    }
  ): Observable<RplidarScanData> {
    let params = new HttpParams();
    if (options?.floorThreshold !== undefined)
      params = params.set('floorThreshold', options.floorThreshold.toString());
    if (options?.ceilingThreshold !== undefined)
      params = params.set('ceilingThreshold', options.ceilingThreshold.toString());
    if (options?.maxFloorPoints !== undefined)
      params = params.set('maxFloorPoints', options.maxFloorPoints.toString());
    if (options?.maxCeilingPoints !== undefined)
      params = params.set('maxCeilingPoints', options.maxCeilingPoints.toString());

    return this.http.get<RplidarScanData>(
      `${this.baseUrl}/scans/${encodeURIComponent(filename)}`,
      { params }
    );
  }

  /** Load just obstacle clusters (lightweight). */
  loadObstacles(filename: string): Observable<ObstacleCluster[]> {
    return this.http.get<ObstacleCluster[]>(
      `${this.baseUrl}/scans/${encodeURIComponent(filename)}/obstacles`
    );
  }

  /** Load compact 2D floor plan (floor bounds + obstacle bboxes). */
  loadFloorplan(filename: string): Observable<FloorplanData> {
    return this.http.get<FloorplanData>(
      `${this.baseUrl}/scans/${encodeURIComponent(filename)}/floorplan`
    );
  }

  /** Upload a new .xyz scan file. */
  uploadScan(file: File): Observable<{ filename: string; meta: ScanMeta; clusterCount: number }> {
    const formData = new FormData();
    formData.append('file', file, file.name);
    return this.http.post<{ filename: string; meta: ScanMeta; clusterCount: number }>(
      `${this.baseUrl}/upload`,
      formData
    );
  }
}
