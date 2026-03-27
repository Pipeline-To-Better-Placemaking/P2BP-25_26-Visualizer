import { Component, OnInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RplidarScanService, RplidarScanData, ObstacleCluster } from './rplidar-scan.service';
import { FloorMapComponent, TrackingPathInput } from './floor-map.component';

@Component({
  selector: 'app-floor-map-view',
  standalone: true,
  imports: [CommonModule, FormsModule, FloorMapComponent],
  template: `
    <div class="floor-map-layout">

      <!-- Sidebar controls -->
      <aside class="floor-map-sidebar">
        <h2>Floor Map</h2>

        <!-- Source: current point cloud (same as 3D view) or file -->
        <section class="panel">
          <label>Source</label>
          <p *ngIf="showingCurrentPointCloud" class="source-current">
            Current point cloud (from 3D view)
          </p>
          <p *ngIf="!scanData && !loading" class="source-empty">
            No point cloud loaded. Upload .xyz in 3D view, or select a file below.
          </p>
          <button *ngIf="showingCurrentPointCloud" type="button" (click)="loadFromCurrentPointCloud()">Refresh from 3D view</button>
          <button *ngIf="scanData && !showingCurrentPointCloud" type="button" (click)="loadFromCurrentPointCloud()">Use current 3D view</button>
          <ng-container *ngIf="!showingCurrentPointCloud || !scanData">
            <label class="select-label">Or select a scan file:</label>
            <select (change)="onScanSelected($event)">
              <option value="">Select a scan...</option>
              <option *ngFor="let s of scanFiles" [value]="s.filename">
                {{ s.filename }} ({{ (s.sizeBytes / 1024).toFixed(0) }}KB)
              </option>
            </select>
          </ng-container>
          <p *ngIf="loading" class="loading-msg">Loading...</p>
        </section>

        <!-- Layer toggles -->
        <section class="panel" *ngIf="scanData">
          <h3>Layers</h3>
          <label><input type="checkbox" [(ngModel)]="showFloor" (change)="onLayerChange()"> Floor</label>
          <label><input type="checkbox" [(ngModel)]="showObstacles" (change)="onLayerChange()"> Obstacles</label>
          <label><input type="checkbox" [(ngModel)]="showCeiling" (change)="onLayerChange()"> Ceiling</label>
          <label><input type="checkbox" [(ngModel)]="showBboxes" (change)="onLayerChange()"> Bounding Boxes</label>
          <label><input type="checkbox" [(ngModel)]="showGrid" (change)="onLayerChange()"> Grid</label>
        </section>

        <!-- Stats -->
        <section class="panel" *ngIf="scanData">
          <h3>Scan Info</h3>
          <div class="stat">Total points: {{ scanData.meta.totalPoints | number }}</div>
          <div class="stat">Ceiling height: {{ scanData.meta.ceilingHeight }}m</div>
          <div class="stat">Scan radius: {{ scanData.meta.scanRadius }}m</div>
          <div class="stat">Clusters: {{ scanData.clusters.length }}</div>
        </section>

        <!-- Obstacle list -->
        <section class="panel" *ngIf="scanData">
          <h3>Obstacles</h3>
          <div class="cluster-list">
            <div *ngFor="let c of scanData.clusters; let i = index"
                 class="cluster-item"
                 (click)="focusCluster(c)">
              <span class="badge" [ngClass]="c.type">{{ c.type === 'low_obstacle' ? 'low' : 'obstacle' }}</span>
              <span>#{{ i + 1 }}</span>
              <span class="dims">{{ c.width.toFixed(1) }}×{{ c.depth.toFixed(1) }}m</span>
            </div>
          </div>
        </section>

        <section class="panel">
          <button (click)="floorMap?.resetView()">Reset View</button>
        </section>
      </aside>

      <!-- Map viewport -->
      <app-floor-map
        #floorMap
        [scanData]="scanData"
        [trackingPaths]="trackingPaths"
        [showFloor]="showFloor"
        [showObstacles]="showObstacles"
        [showCeiling]="showCeiling"
        [showBoundingBoxes]="showBboxes"
        [showGrid]="showGrid"
        (clusterClicked)="onClusterClicked($event)"
        class="floor-map-canvas">
      </app-floor-map>

    </div>
  `,
  styles: [`
    .floor-map-layout {
      display: flex;
      height: 100%;
      width: 100%;
      background: #0a0c10;
      color: #c8cdd5;
      font-family: 'DM Sans', sans-serif;
    }
    .floor-map-sidebar {
      width: 280px;
      min-width: 280px;
      background: #12151c;
      border-right: 1px solid #1e2330;
      overflow-y: auto;
      padding: 16px;
    }
    .floor-map-sidebar h2 {
      font-size: 14px;
      color: #00e5ff;
      font-family: 'JetBrains Mono', monospace;
      letter-spacing: 1px;
      text-transform: uppercase;
      margin-bottom: 16px;
    }
    .floor-map-sidebar h3 {
      font-size: 10px;
      color: #6b7280;
      font-family: 'JetBrains Mono', monospace;
      letter-spacing: 1px;
      text-transform: uppercase;
      margin-bottom: 8px;
    }
    .panel {
      margin-bottom: 16px;
      padding-bottom: 16px;
      border-bottom: 1px solid #1e2330;
    }
    .panel label {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 0;
      font-size: 13px;
      cursor: pointer;
    }
    .panel select {
      width: 100%;
      background: #1a1f2e;
      color: #c8cdd5;
      border: 1px solid #1e2330;
      padding: 6px 8px;
      border-radius: 4px;
      font-size: 12px;
      margin-top: 4px;
    }
    .panel button {
      width: 100%;
      background: #1a1f2e;
      color: #c8cdd5;
      border: 1px solid #1e2330;
      padding: 8px;
      border-radius: 4px;
      cursor: pointer;
      font-size: 12px;
    }
    .panel button:hover { border-color: #00e5ff; }
    .source-current { font-size: 12px; color: #00e5ff; margin: 4px 0; }
    .source-empty { font-size: 12px; color: #6b7280; margin: 4px 0; }
    .select-label { display: block; margin-top: 8px; font-size: 11px; color: #6b7280; }
    .loading-msg { font-size: 12px; color: #6b7280; margin: 4px 0; }
    .stat {
      font-size: 12px;
      padding: 2px 0;
      font-family: 'JetBrains Mono', monospace;
    }
    .cluster-list { max-height: 200px; overflow-y: auto; }
    .cluster-item {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 0;
      font-size: 12px;
      cursor: pointer;
    }
    .cluster-item:hover { background: rgba(255,255,255,0.04); }
    .badge {
      font-family: 'JetBrains Mono', monospace;
      font-size: 9px;
      padding: 2px 6px;
      border-radius: 3px;
      background: rgba(255,68,68,0.2);
      color: #ff4444;
      text-transform: uppercase;
    }
    .badge.obstacle { background: rgba(255,68,68,0.2); color: #ff4444; }
    .badge.low_obstacle { background: rgba(255,170,0,0.2); color: #ffaa00; }
    .dims { font-family: 'JetBrains Mono', monospace; font-size: 10px; color: #6b7280; }
    .floor-map-canvas { flex: 1; }
  `]
})
export class FloorMapViewComponent implements OnInit {
  @ViewChild('floorMap') floorMap!: FloorMapComponent;

  scanFiles: { filename: string; sizeBytes: number; modified: string }[] = [];
  scanData: RplidarScanData | null = null;
  trackingPaths: TrackingPathInput[] = [];
  /** True when data is from current 3D view point cloud (same upload as 3D). */
  showingCurrentPointCloud = false;
  loading = false;

  // Layer visibility
  showFloor = true;
  showObstacles = true;
  showCeiling = false;
  showBboxes = true;
  showGrid = true;

  constructor(private rplidarService: RplidarScanService) {}

  ngOnInit(): void {
    this.rplidarService.listScans().subscribe(scans => {
      this.scanFiles = scans;
    });
    // Prefer current point cloud (same .xyz as 3D view) when available
    this.loadFromCurrentPointCloud();
  }

  /** Load object detection from the current point cloud (same data as 3D view). */
  loadFromCurrentPointCloud(): void {
    this.loading = true;
    this.rplidarService.loadScanFromCurrentPointCloud().subscribe({
      next: (data) => {
        this.scanData = data;
        this.showingCurrentPointCloud = true;
        this.loading = false;
        this.loadTrackingForScan();
      },
      error: () => {
        this.loading = false;
        // No point cloud in 3D view — leave scanData null; user can select a file
        if (!this.scanData) this.showingCurrentPointCloud = false;
      }
    });
  }

  onScanSelected(event: Event): void {
    const filename = (event.target as HTMLSelectElement).value;
    if (!filename) return;

    this.showingCurrentPointCloud = false;
    this.rplidarService.loadScan(filename).subscribe(data => {
      this.scanData = data;
      this.loadTrackingForScan();
    });
  }

  /**
   * Load tracking data and transform to lidar coordinate space.
   * Wire up TrackingDataService and CoordinateTransformService to pass
   * camera coords converted to lidar frame (meters, origin at scanner).
   */
  private loadTrackingForScan(): void {
    this.trackingPaths = [];
  }

  onClusterClicked(cluster: ObstacleCluster): void {
    console.log('Cluster clicked:', cluster);
  }

  focusCluster(cluster: ObstacleCluster): void {
    this.floorMap?.focusCluster(cluster);
  }

  onLayerChange(): void {
    // Inputs are bound via property binding, Angular change detection handles the rest
  }
}
