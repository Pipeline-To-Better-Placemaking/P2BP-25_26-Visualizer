import { Component, OnInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RplidarScanService, RplidarScanData } from '../floor-map/rplidar-scan.service';
import { TrackingService, TrackingPath } from '../services/tracking.service';
import { SolidObjectsSceneComponent, SolidObjectsTrackingPath } from './solid-objects-scene.component';

/** Sample tracking paths in scanner coordinates (meters). Same format as P2BP-25_26-Hardware tracking output. */
const SAMPLE_TRACKING_PATHS: SolidObjectsTrackingPath[] = [
  {
    id: 'sample-1',
    color: '#22c55e',
    points: [
      { x: -1.5, y: 0, z: -1 }, { x: 0, y: 0, z: 0.5 }, { x: 1.5, y: 0, z: 0 },
      { x: 2, y: 0, z: 1.5 }, { x: 0.5, y: 0, z: 2 }, { x: -1, y: 0, z: 1 }
    ]
  },
  {
    id: 'sample-2',
    color: '#eab308',
    points: [
      { x: 2.5, y: 0, z: 2.5 }, { x: 3.5, y: 0, z: 1.5 }, { x: 3, y: 0, z: 0.5 }, { x: 2, y: 0, z: 1 }
    ]
  }
];

@Component({
  selector: 'app-solid-objects-view',
  standalone: true,
  imports: [CommonModule, FormsModule, SolidObjectsSceneComponent],
  template: `
    <div class="solid-objects-layout">
      <aside class="solid-objects-sidebar">
        <h2>Solid Objects</h2>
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
        <section class="panel" *ngIf="scanData">
          <h3>Info</h3>
          <div class="stat">Clusters: {{ scanData.clusters.length }}</div>
          <div class="stat">Floor Z: {{ scanData.meta.floorZ }} m</div>
        </section>
        <section class="panel">
          <h3>Tracking</h3>
          <p class="tracking-note">{{ trackingPaths.length }} path(s) from API (P2BP-25_26-Hardware sample). Overlaid in scene.</p>
        </section>
        <section class="panel">
          <button (click)="scene?.resetView()">Reset View</button>
        </section>
      </aside>
      <app-solid-objects-scene
        #scene
        [scanData]="scanData"
        [trackingPaths]="trackingPaths"
        class="solid-objects-canvas">
      </app-solid-objects-scene>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; height: 100%; min-height: 0; }
    .solid-objects-layout {
      display: flex;
      height: 100%;
      width: 100%;
      min-height: 0;
      background: #0a0c10;
    }
    .solid-objects-sidebar {
      width: 220px;
      min-width: 220px;
      padding: 12px;
      background: #111318;
      border-right: 1px solid #1e2433;
      overflow-y: auto;
    }
    .solid-objects-sidebar h2 { margin: 0 0 12px 0; font-size: 1.1rem; color: #e2e8f0; }
    .solid-objects-sidebar h3 { margin: 8px 0 6px 0; font-size: 0.9rem; color: #94a3b8; }
    .panel { margin-bottom: 16px; }
    .panel label { display: block; margin-bottom: 4px; color: #94a3b8; font-size: 0.85rem; }
    .source-current, .source-empty { font-size: 0.85rem; color: #64748b; margin: 4px 0; }
    .select-label { display: block; margin-top: 8px; margin-bottom: 4px; }
    .solid-objects-sidebar select {
      width: 100%;
      padding: 6px 8px;
      background: #1e2433;
      border: 1px solid #334155;
      color: #e2e8f0;
      border-radius: 4px;
    }
    .solid-objects-sidebar button {
      margin-top: 6px;
      padding: 6px 12px;
      background: #2563eb;
      color: #fff;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: 0.9rem;
    }
    .solid-objects-sidebar button:hover { background: #1d4ed8; }
    .stat { font-size: 0.85rem; color: #94a3b8; margin: 4px 0; }
    .loading-msg { font-size: 0.85rem; color: #f59e0b; margin: 4px 0; }
    .tracking-note { font-size: 0.8rem; color: #64748b; margin: 4px 0; line-height: 1.35; }
    .solid-objects-canvas { flex: 1; min-width: 400px; min-height: 300px; }
  `]
})
export class SolidObjectsViewComponent implements OnInit {
  @ViewChild('scene') scene!: SolidObjectsSceneComponent;

  scanFiles: { filename: string; sizeBytes: number; modified: string }[] = [];
  scanData: RplidarScanData | null = null;
  showingCurrentPointCloud = false;
  loading = false;
  /** Tracking paths to overlay. API tracks (lidar cm → m) when available; else sample paths. */
  trackingPaths: SolidObjectsTrackingPath[] = [];

  constructor(
    private rplidarService: RplidarScanService,
    private trackingService: TrackingService
  ) {}

  ngOnInit(): void {
    this.rplidarService.listScans().subscribe(scans => {
      this.scanFiles = scans;
    });
    this.loadFromCurrentPointCloud();
    this.loadTrackingPaths();
  }

  /** Fetch tracks from API (sample data in Data/tracks) and convert to overlay format. */
  private loadTrackingPaths(): void {
    this.trackingService.getAllTracks().subscribe({
      next: (tracks) => {
        if (tracks?.length) {
          this.trackingPaths = tracks.map((t, i) => this.apiTrackToOverlay(t, i));
        } else {
          this.trackingPaths = [...SAMPLE_TRACKING_PATHS];
        }
      },
      error: () => {
        this.trackingPaths = [...SAMPLE_TRACKING_PATHS];
      }
    });
  }

  /** Convert API TrackingPath (position in lidar cm) to SolidObjectsTrackingPath (meters for scene). */
  private apiTrackToOverlay(track: TrackingPath, index: number): SolidObjectsTrackingPath {
    const colors = ['#22c55e', '#eab308', '#06b6d4'];
    const points = (track.points || [])
      .filter(p => p?.position != null && p.position.x != null && p.position.z != null)
      .map(p => ({
        x: (p.position.x ?? 0) / 100,
        y: ((p.position.y ?? 0) / 100) || 0,
        z: (p.position.z ?? 0) / 100
      }));
    return {
      id: track.id || `track-${track.globalId}`,
      color: colors[index % colors.length],
      points
    };
  }

  loadFromCurrentPointCloud(): void {
    this.loading = true;
    this.rplidarService.loadScanFromCurrentPointCloud().subscribe({
      next: (data) => {
        this.scanData = data;
        this.showingCurrentPointCloud = true;
        this.loading = false;
      },
      error: () => {
        this.loading = false;
        if (!this.scanData) this.showingCurrentPointCloud = false;
        // Keep UI usable: show file selector
      }
    });
  }

  onScanSelected(event: Event): void {
    const filename = (event.target as HTMLSelectElement).value;
    if (!filename) return;
    this.showingCurrentPointCloud = false;
    this.rplidarService.loadScan(filename).subscribe(data => {
      this.scanData = data;
    });
  }
}
