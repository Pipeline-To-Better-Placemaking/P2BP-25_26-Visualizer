import {
  Component, ElementRef, ViewChild, AfterViewInit, OnDestroy,
  Input, Output, EventEmitter, OnChanges, SimpleChanges, NgZone
} from '@angular/core';
import * as THREE from 'three';
import { RplidarScanData, ObstacleCluster } from './rplidar-scan.service';

/**
 * Tracking path input — matches the format from TrackingDataService.
 * Coordinates are in the lidar reference frame (meters, origin at scanner).
 * Use CoordinateTransformService to convert camera tracking coords before passing in.
 */
export interface TrackingPathInput {
  id: string;
  points: { x: number; y: number }[];
  color?: string;
  label?: string;
}

@Component({
  selector: 'app-floor-map',
  standalone: true,
  template: `
    <div class="floor-map-viewport" #viewport>
      <canvas #floorMapCanvas></canvas>
      <div class="floor-map-hud">
        <span class="coord-readout">{{ cursorCoord }}</span>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; height: 100%; }
    .floor-map-viewport {
      position: relative;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #0a0c10;
    }
    canvas { display: block; width: 100%; height: 100%; }
    .floor-map-hud {
      position: absolute;
      top: 8px;
      left: 8px;
      pointer-events: none;
    }
    .coord-readout {
      font-family: 'JetBrains Mono', monospace;
      font-size: 11px;
      color: #6b7280;
      background: rgba(10,12,16,0.85);
      padding: 4px 8px;
      border-radius: 4px;
    }
  `]
})
export class FloorMapComponent implements AfterViewInit, OnDestroy, OnChanges {
  @ViewChild('viewport') viewportRef!: ElementRef<HTMLDivElement>;
  @ViewChild('floorMapCanvas') canvasRef!: ElementRef<HTMLCanvasElement>;

  /** Full classified scan data from RplidarScanService */
  @Input() scanData: RplidarScanData | null = null;

  /** Tracking paths to overlay (already transformed to lidar coords) */
  @Input() trackingPaths: TrackingPathInput[] = [];

  /** Layer visibility toggles */
  @Input() showFloor = true;
  @Input() showObstacles = true;
  @Input() showCeiling = false;
  @Input() showBoundingBoxes = true;
  @Input() showGrid = true;

  /** Emits when user clicks an obstacle cluster */
  @Output() clusterClicked = new EventEmitter<ObstacleCluster>();

  cursorCoord = '0.00, 0.00 m';

  // ─── Three.js objects ───
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.OrthographicCamera;

  private floorPoints!: THREE.Points;
  private wallPoints?: THREE.Points;            // boundary-adjacent, any Z — full room outline
  private obstacleContextPoints!: THREE.Points;  // all obstacle-band (walls, structure) — dim
  private obstaclePoints!: THREE.Points;         // cluster points only — bright highlight
  private ceilingPoints!: THREE.Points;
  private bboxGroup!: THREE.Group;
  private gridHelper!: THREE.GridHelper;
  private trackingGroup!: THREE.Group;
  private scannerMarker!: THREE.Group;

  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2();

  // View state
  private viewCenterX = 0;
  private viewCenterY = 0;
  private zoom = 8; // world-units visible vertically
  private isDragging = false;
  private lastPointer = { x: 0, y: 0 };

  private resizeObserver!: ResizeObserver;
  private animFrameId = 0;
  private disposed = false;

  constructor(private ngZone: NgZone) {}

  // ─── Lifecycle ───

  ngAfterViewInit(): void {
    this.initThree();
    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.viewportRef.nativeElement);
    this.onResize();

    if (this.scanData) {
      this.buildScene();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.renderer) return;

    if (changes['scanData'] && this.scanData) {
      this.buildScene();
    }
    if (changes['trackingPaths']) {
      this.rebuildTracking();
    }
    if (changes['showFloor'] || changes['showObstacles'] || changes['showCeiling'] ||
        changes['showBoundingBoxes'] || changes['showGrid']) {
      this.updateVisibility();
    }
  }

  ngOnDestroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.animFrameId);
    this.resizeObserver?.disconnect();
    this.renderer?.dispose();
  }

  // ─── Three.js Setup ───

  private initThree(): void {
    const canvas = this.canvasRef.nativeElement;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x0a0c10);

    this.scene = new THREE.Scene();

    // Orthographic camera for true top-down 2D view
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.camera.position.set(0, 50, 0); // look straight down
    this.camera.up.set(0, 0, -1);       // Z-up in lidar → Y-up in Three
    this.camera.lookAt(0, 0, 0);

    // Grid (1m spacing)
    this.gridHelper = new THREE.GridHelper(40, 40, 0x1a1f2e, 0x12161f);
    this.gridHelper.rotation.x = 0; // lies in XZ plane = our XY floor
    this.scene.add(this.gridHelper);

    // Scanner origin marker
    this.scannerMarker = new THREE.Group();
    const ringGeo = new THREE.RingGeometry(0.08, 0.12, 32);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    this.scannerMarker.add(ring);
    this.scene.add(this.scannerMarker);

    // Groups
    this.bboxGroup = new THREE.Group();
    this.scene.add(this.bboxGroup);
    this.trackingGroup = new THREE.Group();
    this.scene.add(this.trackingGroup);
  }

  // ─── Build Scene from Scan Data ───

  private buildScene(): void {
    if (!this.scanData) return;

    // Remove old point clouds
    if (this.floorPoints) this.scene.remove(this.floorPoints);
    if (this.wallPoints) this.scene.remove(this.wallPoints);
    if (this.obstacleContextPoints) this.scene.remove(this.obstacleContextPoints);
    if (this.obstaclePoints) this.scene.remove(this.obstaclePoints);
    if (this.ceilingPoints) this.scene.remove(this.ceilingPoints);

    // Floor points — flat on the ground plane
    this.floorPoints = this.createPointCloud(
      this.scanData.floor.map(([x, y]) => [x, 0, y]),
      0x152540, 2
    );
    this.scene.add(this.floorPoints);

    // Wall points — boundary-adjacent, any Z, full room outline (medium gray)
    const wallList = this.scanData.wallPoints ?? [];
    if (wallList.length > 0) {
      this.wallPoints = this.createPointCloud(
        wallList.map(([x, y]) => [x, 0.005, y]),
        0x4a5568, 2.0
      );
      this.scene.add(this.wallPoints);
    } else {
      this.wallPoints = undefined;
    }

    // Context: all obstacle-band points (walls, structure) — dim blue-gray
    const contextList = this.scanData.obstacles ?? [];
    this.obstacleContextPoints = this.createPointCloud(
      contextList.map(([x, , y]) => [x, 0.01, y]),
      0x2a3040, 1.5
    );
    this.scene.add(this.obstacleContextPoints);

    // Highlighted obstacles: only cluster points — bright pink/red by height
    const clusterList = this.scanData.clusterPoints ?? [];
    const obsPositions: number[] = [];
    const obsColors: number[] = [];
    const range = this.scanData.meta.ceilingThreshold - this.scanData.meta.floorThreshold;
    for (const [x, y, z] of clusterList) {
      obsPositions.push(x, 0.05, y);
      const hNorm = Math.min(1, Math.max(0, (z - this.scanData.meta.floorThreshold) / range));
      obsColors.push(1.0, (80 - hNorm * 50) / 255, (50 + hNorm * 20) / 255);
    }
    this.obstaclePoints = this.createColoredPointCloud(obsPositions, obsColors, 3);
    this.scene.add(this.obstaclePoints);

    // Ceiling points
    this.ceilingPoints = this.createPointCloud(
      this.scanData.ceiling.map(([x, y]) => [x, 0, y]),
      0x1d2845, 1.5
    );
    this.scene.add(this.ceilingPoints);

    // Bounding boxes
    this.rebuildBboxes();

    // Tracking
    this.rebuildTracking();

    // Fit view
    this.updateVisibility();
    this.fitView();
    this.render();
  }

  private createPointCloud(points: number[][], color: number, size: number): THREE.Points {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(points.length * 3);
    for (let i = 0; i < points.length; i++) {
      positions[i * 3] = points[i][0];
      positions[i * 3 + 1] = points[i][1];
      positions[i * 3 + 2] = points[i][2];
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({ color, size, sizeAttenuation: false });
    return new THREE.Points(geometry, material);
  }

  private createColoredPointCloud(positions: number[], colors: number[], size: number): THREE.Points {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
    const material = new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true });
    return new THREE.Points(geometry, material);
  }

  private rebuildBboxes(): void {
    while (this.bboxGroup.children.length) {
      this.bboxGroup.remove(this.bboxGroup.children[0]);
    }

    if (!this.scanData) return;

    for (const c of this.scanData.clusters) {
      if (c.pointCount < 10) continue;

      const color = c.type === 'low_obstacle' ? 0xffaa00 : 0xff4444;

      if (c.orientedBbox && c.orientedBbox.length === 4) {
        // Oriented bounding box: outline + fill
        const points = c.orientedBbox.map(([x, y]) => new THREE.Vector3(x, 0.02, y));
        points.push(points[0].clone());
        const lineGeo = new THREE.BufferGeometry().setFromPoints(points);
        const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.5 });
        const lineLoop = new THREE.LineLoop(lineGeo, lineMat);
        lineLoop.userData = { cluster: c };
        this.bboxGroup.add(lineLoop);

        // Semi-transparent fill for oriented bbox
        // Build geometry directly in world XZ space (Y=up in Three.js)
        const fillGeo = new THREE.BufferGeometry();
        const corners = c.orientedBbox;
        const vertices = new Float32Array([
          corners[0][0], 0.015, corners[0][1],
          corners[1][0], 0.015, corners[1][1],
          corners[2][0], 0.015, corners[2][1],
          corners[0][0], 0.015, corners[0][1],
          corners[2][0], 0.015, corners[2][1],
          corners[3][0], 0.015, corners[3][1],
        ]);
        fillGeo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
        const fillMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.15,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const fillMesh = new THREE.Mesh(fillGeo, fillMat);
        fillMesh.userData = { cluster: c };
        this.bboxGroup.add(fillMesh);
      } else {
        // Axis-aligned fallback
        const w = c.maxX - c.minX;
        const d = c.maxY - c.minY;
        const cx = (c.minX + c.maxX) / 2;
        const cy = (c.minY + c.maxY) / 2;
        const boxGeo = new THREE.PlaneGeometry(w, d);
        const boxMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.08,
          side: THREE.DoubleSide
        });
        const boxMesh = new THREE.Mesh(boxGeo, boxMat);
        boxMesh.rotation.x = -Math.PI / 2;
        boxMesh.position.set(cx, 0.02, cy);
        boxMesh.userData = { cluster: c };
        this.bboxGroup.add(boxMesh);
        const edgesGeo = new THREE.EdgesGeometry(boxGeo);
        const edgesMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.5 });
        const edges = new THREE.LineSegments(edgesGeo, edgesMat);
        edges.rotation.x = -Math.PI / 2;
        edges.position.set(cx, 0.02, cy);
        this.bboxGroup.add(edges);
      }
    }
  }

  private rebuildTracking(): void {
    while (this.trackingGroup.children.length) {
      this.trackingGroup.remove(this.trackingGroup.children[0]);
    }

    for (const track of this.trackingPaths) {
      if (track.points.length < 2) continue;

      const color = new THREE.Color(track.color || '#76ff03');
      const linePoints = track.points.map(p => new THREE.Vector3(p.x, 0.1, p.y));
      const lineGeo = new THREE.BufferGeometry().setFromPoints(linePoints);
      const lineMat = new THREE.LineBasicMaterial({ color });
      const line = new THREE.Line(lineGeo, lineMat);
      this.trackingGroup.add(line);

      // Endpoint dot
      const last = track.points[track.points.length - 1];
      const dotGeo = new THREE.CircleGeometry(0.1, 16);
      const dotMat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(last.x, 0.11, last.y);
      this.trackingGroup.add(dot);
    }
  }

  private updateVisibility(): void {
    if (this.floorPoints) this.floorPoints.visible = this.showFloor;
    if (this.wallPoints) this.wallPoints.visible = this.showFloor;
    if (this.obstacleContextPoints) this.obstacleContextPoints.visible = this.showObstacles;
    if (this.obstaclePoints) this.obstaclePoints.visible = this.showObstacles;
    if (this.ceilingPoints) this.ceilingPoints.visible = this.showCeiling;
    if (this.bboxGroup) this.bboxGroup.visible = this.showBoundingBoxes;
    if (this.gridHelper) this.gridHelper.visible = this.showGrid;
    this.render();
  }

  private fitView(): void {
    if (!this.scanData) return;
    const r = this.scanData.meta.scanRadius * 1.2;
    this.viewCenterX = 0;
    this.viewCenterY = 0;
    this.zoom = r * 2;
    this.updateCamera();
  }

  // ─── Camera ───

  private updateCamera(): void {
    const el = this.viewportRef.nativeElement;
    const aspect = el.clientWidth / el.clientHeight;
    const halfH = this.zoom / 2;
    const halfW = halfH * aspect;

    this.camera.left = this.viewCenterX - halfW;
    this.camera.right = this.viewCenterX + halfW;
    this.camera.top = this.viewCenterY + halfH;    // maps to -Z in Three
    this.camera.bottom = this.viewCenterY - halfH;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  private render(): void {
    if (this.disposed) return;
    this.renderer.render(this.scene, this.camera);
  }

  // ─── Events ───

  private bindEvents(): void {
    const el = this.canvasRef.nativeElement;

    el.addEventListener('pointerdown', (e: PointerEvent) => {
      this.isDragging = true;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e: PointerEvent) => {
      // Cursor readout
      const rect = el.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      const worldX = this.camera.left + (ndcX + 1) / 2 * (this.camera.right - this.camera.left);
      const worldY = this.camera.bottom + (ndcY + 1) / 2 * (this.camera.top - this.camera.bottom);
      this.cursorCoord = `${worldX.toFixed(2)}, ${worldY.toFixed(2)} m`;

      if (this.isDragging) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        const viewportEl = this.viewportRef.nativeElement;
        const pxPerUnit = viewportEl.clientHeight / this.zoom;
        this.viewCenterX -= dx / pxPerUnit;
        this.viewCenterY += dy / pxPerUnit;
        this.lastPointer = { x: e.clientX, y: e.clientY };
        this.updateCamera();
      }
    });

    el.addEventListener('pointerup', () => { this.isDragging = false; });

    el.addEventListener('wheel', (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
      this.zoom = Math.max(1, Math.min(80, this.zoom * factor));
      this.updateCamera();
    }, { passive: false });

    el.addEventListener('click', (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.mouse, this.camera);
      const hits = this.raycaster.intersectObjects(this.bboxGroup.children, false);
      for (const hit of hits) {
        if (hit.object.userData['cluster']) {
          this.ngZone.run(() => {
            this.clusterClicked.emit(hit.object.userData['cluster'] as ObstacleCluster);
          });
          break;
        }
      }
    });
  }

  private onResize(): void {
    const el = this.viewportRef.nativeElement;
    const w = el.clientWidth;
    const h = el.clientHeight;
    this.renderer.setSize(w, h);
    this.updateCamera();
  }

  // ─── Public API for parent components ───

  /** Programmatically pan to a cluster */
  focusCluster(cluster: ObstacleCluster): void {
    this.viewCenterX = cluster.centerX;
    this.viewCenterY = cluster.centerY;
    this.zoom = Math.max(cluster.width, cluster.depth) * 4;
    this.updateCamera();
  }

  /** Reset to default view */
  resetView(): void {
    this.fitView();
  }
}
