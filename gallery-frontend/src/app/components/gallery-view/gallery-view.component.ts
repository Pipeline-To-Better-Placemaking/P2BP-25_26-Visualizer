import { Component, OnInit, OnDestroy, ElementRef, ViewChild, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { forkJoin, of, Subscription } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { GalleryService } from '../../services/gallery.service';
import { TrackingService, TrackingPath, TrackingPosition, ActiveTrack } from '../../services/tracking.service';
import { FloorMapViewComponent } from '../../floor-map/floor-map-view.component';
import { SolidObjectsViewComponent } from '../../solid-objects/solid-objects-view.component';
import * as THREE from 'three';
// @ts-ignore - Three.js examples don't have type definitions
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
// @ts-ignore - Three.js examples don't have type definitions
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';

interface RoomObject {
    id: string;
    label: string;
    x: number;
    y: number;
    w: number;
    h: number;
}

interface RoomModel {
    width: number;
    height: number;
    objects: RoomObject[];
}

interface ChangeModel {
    objectId: string;
    type: string;
    timestamp: string;
    toX: number;
    toY: number;
}

interface LidarPoint {
    x: number;
    y: number;
}

interface LidarPoint3D {
    x: number;
    y: number;
    z: number;
    intensity?: number;
    classification?: number;
    color?: string;
    timestamp?: string;
    sensorId?: string;
}

interface Point3D {
    x: number;
    y: number;
    z: number;
}

interface Wall {
    id: string;
    label: string;
    position: Point3D;
    width: number;
    height: number;
    thickness: number;
    isMovable: boolean;
}

interface GalleryObject3D {
    id: string;
    label: string;
    type: string;
    position: Point3D;
    rotation: Point3D;
    scale: Point3D;
    width: number;
    height: number;
    depth: number;
}

interface PathPoint {
    position: Point3D;
    timestamp: string;
}

interface Path {
    id: string;
    individualId: string;
    points: PathPoint[];
    startTime: string;
    endTime: string;
}

interface GalleryGeometry {
    name: string;
    width: number;
    height: number;
    depth: number;
    walls: Wall[];
    objects: GalleryObject3D[];
    paths: Path[];
}

@Component({
    selector: 'app-gallery-view',
    standalone: true,
    imports: [CommonModule, FormsModule, FloorMapViewComponent, SolidObjectsViewComponent],
    templateUrl: './gallery-view.component.html',
    styleUrl: './gallery-view.component.css'
})
export class GalleryViewComponent implements OnInit, OnDestroy {
    @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;

    room!: RoomModel;
    lidar: LidarPoint[] = [];
    lidar3D: LidarPoint3D[] = [];
    changes: ChangeModel[] = [];
    geometry?: GalleryGeometry;
    paths: Path[] = [];
    trackingPaths: Path[] = []; // Paths from tracking data
    activePersons: Map<number, { position: Point3D, timestamp: Date }> = new Map();

    private scene!: THREE.Scene;
    private camera!: THREE.PerspectiveCamera;
    private renderer!: THREE.WebGLRenderer;
    private controls!: OrbitControls;
    private animationFrameId?: number;
    private pointCloud?: THREE.Points;
    private meshObject?: THREE.Group;
    private loadedObjects: THREE.Object3D[] = [];
    private objLoader = new OBJLoader();
    private pointCloudCenter = { x: 0, y: 0, z: 0 }; // Store center offset for aligning other objects
    qualityPreset: 'low' | 'medium' | 'high' | 'ultra' | 'maximum' = 'high'; // Quality preset (public for template binding)
    private frameCount = 0;
    private lastFpsTime = 0;
    currentFps = 0; // Public for template binding
    currentArea: string = ''; // Public for template binding - currently loaded area
    currentRoom: string = ''; // Public for template binding - currently loaded room
    
    selectedFile?: File;
    selectedXyzFileA?: File;
    selectedXyzFileB?: File;
    xyzUnits: 'mm' | 'm' = 'm';
    uploadProgress = 0;
    private trackingSubscription?: Subscription;
    private activeTrackingSubscription?: Subscription;
    
    // View toggle: '3d' or '2d'
    activeView: '3d' | '2d' | 'solids' = '3d';

    // Stanford dataset selection
    stanfordAreas: string[] = [];
    stanfordRooms: string[] = [];
    selectedArea: string = '';
    selectedRoom: string = '';

    constructor(
        private galleryService: GalleryService,
        private trackingService: TrackingService,
        private ngZone: NgZone
    ) { }

    ngOnInit() {
        // Load quality preset from localStorage
        const savedQuality = localStorage.getItem('pointCloudQuality');
        if (savedQuality && ['low', 'medium', 'high', 'ultra'].includes(savedQuality)) {
            this.qualityPreset = savedQuality as 'low' | 'medium' | 'high' | 'ultra' | 'maximum';
        }
        
        this.initThreeJS();
        
        forkJoin({
            room: this.galleryService.getRoom(),
            lidar: this.galleryService.getLidar(),
            changes: this.galleryService.getChanges()
        })
            .pipe(
                catchError(err => {
                    console.error('Failed to load gallery data, falling back to mock data.', err);
                    this.useMockData();
                    this.render3D();
                    return of(null);
                })
            )
            .subscribe(result => {
                if (!result) {
                    return;
                }

                this.room = result.room ?? this.mockRoom();
                this.lidar = result.lidar ?? this.mockLidar();
                this.changes = result.changes ?? this.mockChanges();
                
                // Load 3D lidar data
                this.load3DLidarData();
            });
        
        // Load tracking data
        this.loadTrackingData();
        
        // Start polling for real-time updates (every 2 seconds)
        this.startTrackingPolling();
        
        // Load Stanford dataset areas
        this.loadStanfordAreas();
    }
    
    loadStanfordAreas() {
        this.galleryService.getStanfordAreas().subscribe({
            next: (areas) => {
                this.stanfordAreas = areas;
            },
            error: (err) => {
                console.error('Failed to load Stanford areas:', err);
            }
        });
    }
    
    onAreaSelected() {
        if (this.selectedArea) {
            this.galleryService.getStanfordRooms(this.selectedArea).subscribe({
                next: (rooms) => {
                    this.stanfordRooms = rooms;
                    this.selectedRoom = '';
                },
                error: (err) => {
                    console.error('Failed to load Stanford rooms:', err);
                }
            });
        } else {
            this.stanfordRooms = [];
            this.selectedRoom = '';
        }
    }
    
    onRoomSelected() {
        if (this.selectedArea && this.selectedRoom) {
            const settings = this.getQualitySettingsForPreset(this.qualityPreset);
            this.loadRoomWithQuality(this.selectedArea, this.selectedRoom, this.qualityPreset);
        }
    }

    setActiveView(view: '3d' | '2d' | 'solids') {
        this.activeView = view;
    }

    ngOnDestroy() {
        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
        }
        if (this.trackingSubscription) {
            this.trackingSubscription.unsubscribe();
        }
        if (this.activeTrackingSubscription) {
            this.activeTrackingSubscription.unsubscribe();
        }
        this.renderer?.dispose();
    }

    private initThreeJS() {
        const canvas = this.canvasRef.nativeElement;
        const width = canvas.width;
        const height = canvas.height;

        // Scene
        this.scene = new THREE.Scene();
        // Darker background for better contrast with point cloud
        this.scene.background = new THREE.Color(0x1a1a1a);

        // Camera - increased far plane for large rooms
        this.camera = new THREE.PerspectiveCamera(75, width / height, 0.1, 50000);
        this.camera.position.set(500, 500, 500);
        this.camera.lookAt(0, 0, 0);

        // Renderer with maximum quality settings
        this.renderer = new THREE.WebGLRenderer({ 
            canvas, 
            antialias: true, // Enable anti-aliasing for smoother edges
            alpha: false,
            powerPreference: "high-performance",
            precision: "highp" // Use high precision for better quality
        });
        this.renderer.setSize(width, height);
        // Use full device pixel ratio for maximum quality (removed cap)
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.shadowMap.enabled = false; // Disable shadows for point clouds

        // Controls
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.05;

        // Enhanced lighting for better clarity
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.9);
        this.scene.add(ambientLight);

        // Multiple directional lights for better illumination
        const directionalLight1 = new THREE.DirectionalLight(0xffffff, 1.0);
        directionalLight1.position.set(500, 500, 500);
        this.scene.add(directionalLight1);

        const directionalLight2 = new THREE.DirectionalLight(0xffffff, 0.6);
        directionalLight2.position.set(-500, 300, -500);
        this.scene.add(directionalLight2);

        const directionalLight3 = new THREE.DirectionalLight(0xffffff, 0.4);
        directionalLight3.position.set(0, 1000, 0);
        this.scene.add(directionalLight3);

        // Grid helper - more subtle for better point cloud visibility
        const gridHelper = new THREE.GridHelper(2000, 20, 0x333333, 0x444444);
        this.scene.add(gridHelper);

        // Axes helper - smaller and more subtle
        const axesHelper = new THREE.AxesHelper(200);
        this.scene.add(axesHelper);

        // Start animation loop
        this.animate();
    }

    private animate() {
        this.animationFrameId = requestAnimationFrame(() => this.animate());
        this.controls.update();
        this.renderer.render(this.scene, this.camera);
        
        // Calculate FPS for quality monitoring
        this.frameCount++;
        const now = performance.now();
        if (now - this.lastFpsTime >= 1000) {
            this.currentFps = this.frameCount;
            this.frameCount = 0;
            this.lastFpsTime = now;
        }
    }
    
    setQualityPreset(preset: 'low' | 'medium' | 'high' | 'ultra' | 'maximum') {
        console.log(`Quality preset changed to: ${preset}`);
        console.log(`Current room: ${this.currentArea}/${this.currentRoom}`);
        
        this.qualityPreset = preset;
        localStorage.setItem('pointCloudQuality', preset);
        
        // Always try to detect room first, then reload with new quality settings
        // First check if we already have a room detected
        if (this.currentArea && this.currentRoom) {
            console.log(`Using already detected room: ${this.currentArea}/${this.currentRoom}`);
            this.loadRoomWithQuality(this.currentArea, this.currentRoom, preset);
            return;
        }
        
        // Try to get room from API
        this.galleryService.getCurrentRoom().subscribe({
            next: (roomInfo) => {
                if (roomInfo && roomInfo.hasRoom && roomInfo.area && roomInfo.room) {
                    console.log(`✅ Detected room from API: ${roomInfo.area}/${roomInfo.room}`);
                    this.currentArea = roomInfo.area;
                    this.currentRoom = roomInfo.room;
                    localStorage.setItem('lastLoadedRoom', JSON.stringify({ area: roomInfo.area, room: roomInfo.room }));
                    // Reload with new quality settings
                    this.loadRoomWithQuality(roomInfo.area, roomInfo.room, preset);
                } else {
                    // API has no room (e.g. scanner/PLY upload) – do NOT load from localStorage or we overwrite uploaded data
                    console.log('No room in API (scanner/upload data) – quality change affects rendering only');
                    this.currentArea = '';
                    this.currentRoom = '';
                    localStorage.removeItem('lastLoadedRoom');
                    this.refreshPointCloud();
                }
            },
            error: (err) => {
                console.error('❌ Failed to get current room from API:', err);
                // Do not load from localStorage – might overwrite scanner/upload data
                console.warn('Refreshing current point cloud only (not loading a room)');
                this.refreshPointCloud();
            }
        });
    }
    
    private loadRoomWithQuality(area: string, room: string, quality?: 'low' | 'medium' | 'high' | 'ultra' | 'maximum') {
        const preset = quality || this.qualityPreset;
        const settings = this.getQualitySettingsForPreset(preset);
        
        const maxPointsDisplay = settings.maxPoints === 0 ? 'UNLIMITED' : settings.maxPoints.toLocaleString();
        console.log(`🔄 Loading ${area}/${room} with quality ${preset} (downsample=${settings.downsample}, maxPoints=${maxPointsDisplay})`);
        
        if (preset === 'maximum') {
            console.warn('⚠️ MAXIMUM quality selected - this will load ALL points and may take a long time and use significant memory!');
        }
        
        // CRITICAL: Store current room/area IMMEDIATELY before API call
        // This ensures the UI shows the correct room even if API is slow
        this.currentArea = area;
        this.currentRoom = room;
        localStorage.setItem('lastLoadedRoom', JSON.stringify({ area, room }));
        console.log(`✅ Room tracking set IMMEDIATELY to: ${this.currentArea}/${this.currentRoom}`);
        
        // Load from API with quality-specific parameters
        this.galleryService.loadStanfordActive(area, room, settings.downsample, settings.maxPoints).subscribe({
            next: (response) => {
                console.log(`✅ Room loaded: ${response.pointCount.toLocaleString()} points for ${area}/${room}`);
                if (preset === 'maximum') {
                    console.log(`📊 Maximum quality: Loaded ${response.pointCount.toLocaleString()} points (all available points)`);
                }
                // Double-check room tracking is still correct (should be, but verify)
                if (this.currentArea !== area || this.currentRoom !== room) {
                    console.warn(`⚠️ Room tracking mismatch! Expected ${area}/${room}, got ${this.currentArea}/${this.currentRoom}. Fixing...`);
                    this.currentArea = area;
                    this.currentRoom = room;
                    localStorage.setItem('lastLoadedRoom', JSON.stringify({ area, room }));
                }
                // Wait a moment for API to update and mesh generation, then refresh
                setTimeout(() => {
                    this.refreshPointCloud();
                    // Also load mesh after a bit more delay to ensure it's generated
                    setTimeout(() => {
                        this.loadAndRenderMesh();
                    }, 1000);
                }, 300);
            },
            error: (err) => {
                console.error('❌ Failed to load room with quality settings:', err);
                if (err.status === 0 || err.name === 'TimeoutError' || err.message?.includes('timeout')) {
                    console.warn('⏱️ Request timed out - this is normal for very large rooms (3.8M+ points)');
                    console.warn('💡 The backend may have finished processing. Attempting to refresh point cloud...');
                    // Wait a bit, then try to refresh - the backend might have finished
                    setTimeout(() => {
                        console.log('🔄 Attempting to refresh point cloud after timeout...');
                        this.refreshPointCloud();
                    }, 2000);
                } else {
                    console.error('Error details:', JSON.stringify(err));
                    // Fallback to just refreshing current data
                    this.refreshPointCloud();
                }
            }
        });
    }
    
    getQualitySettingsForPreset(preset: 'low' | 'medium' | 'high' | 'ultra' | 'maximum') {
        // Point sizes increased to create a more "solid" appearance by overlapping slightly
        switch (preset) {
            case 'low':
                return { downsample: 20, maxPoints: 25000, pointSize: 6.0 }; // Larger for fewer points
            case 'medium':
                return { downsample: 10, maxPoints: 50000, pointSize: 4.0 };
            case 'high':
                return { downsample: 5, maxPoints: 200000, pointSize: 3.0 };
            case 'ultra':
                return { downsample: 1, maxPoints: 500000, pointSize: 2.5 };
            case 'maximum':
                // Load ALL points with larger point size to fill gaps
                return { downsample: 1, maxPoints: 0, pointSize: 2.0 };
            default:
                return { downsample: 1, maxPoints: 500000, pointSize: 2.5 };
        }
    }
    
    getQualitySettings() {
        return this.getQualitySettingsForPreset(this.qualityPreset);
    }

    private load3DLidarData() {
        // First, try to get current room info from API
        this.galleryService.getCurrentRoom().subscribe({
            next: (roomInfo) => {
                if (roomInfo && roomInfo.hasRoom && roomInfo.area && roomInfo.room) {
                    this.currentArea = roomInfo.area;
                    this.currentRoom = roomInfo.room;
                    console.log(`✅ Detected loaded room from API: ${this.currentArea}/${this.currentRoom}`);
                    localStorage.setItem('lastLoadedRoom', JSON.stringify({ area: roomInfo.area, room: roomInfo.room }));
                } else {
                    // No room in API = scanner/PLY/XYZ upload; clear stored room so we show uploaded data only
                    console.log('No room in API – showing current point cloud (e.g. scanner/upload). Clearing stored Stanford room.');
                    this.currentArea = '';
                    this.currentRoom = '';
                    localStorage.removeItem('lastLoadedRoom');
                }
            },
            error: (err) => {
                console.warn('Failed to get current room from API:', err);
                const lastLoadedRoom = localStorage.getItem('lastLoadedRoom');
                if (lastLoadedRoom) {
                    try {
                        const roomInfo = JSON.parse(lastLoadedRoom);
                        this.currentArea = roomInfo.area || '';
                        this.currentRoom = roomInfo.room || '';
                        if (this.currentArea && this.currentRoom) {
                            console.log(`✅ Detected loaded room from localStorage (fallback): ${this.currentArea}/${this.currentRoom}`);
                        }
                    } catch (e) {
                        console.warn('Failed to parse lastLoadedRoom from localStorage:', e);
                    }
                }
            }
        });
        
        // Force a fresh request by adding timestamp
        const timestamp = Date.now();
        console.log(`[${timestamp}] Making HTTP request to /api/lidar/3d`);
        
        this.galleryService.getLidar3D().subscribe({
            next: (points) => {
                // Check if points is null or undefined
                if (!points) {
                    console.error(`[${timestamp}] ❌ Received null or undefined points array`);
                    return;
                }
                
                console.log(`[${timestamp}] ✅ HTTP Response received: ${points.length} points`);
                
                if (points.length === 0) {
                    console.warn(`[${timestamp}] ⚠️ Received empty points array`);
                    return;
                }
                
                if (points.length > 0) {
                    const sample = points[0];
                    // For very large arrays, calculate bounds efficiently without creating intermediate arrays
                    let minX = Infinity, maxX = -Infinity;
                    let minY = Infinity, maxY = -Infinity;
                    let minZ = Infinity, maxZ = -Infinity;
                    
                    try {
                        // Process in chunks for very large arrays to avoid memory issues
                        if (points.length > 1000000) {
                            console.log(`[${timestamp}] Processing ${points.length.toLocaleString()} points in chunks for bounds calculation...`);
                            const chunkSize = 100000;
                            for (let i = 0; i < points.length; i += chunkSize) {
                                const chunk = points.slice(i, Math.min(i + chunkSize, points.length));
                                for (const p of chunk) {
                                    if (p.x < minX) minX = p.x;
                                    if (p.x > maxX) maxX = p.x;
                                    if (p.y < minY) minY = p.y;
                                    if (p.y > maxY) maxY = p.y;
                                    const z = p.z || 0;
                                    if (z < minZ) minZ = z;
                                    if (z > maxZ) maxZ = z;
                                }
                            }
                        } else {
                            // For smaller arrays, use direct iteration
                            for (const p of points) {
                                if (p.x < minX) minX = p.x;
                                if (p.x > maxX) maxX = p.x;
                                if (p.y < minY) minY = p.y;
                                if (p.y > maxY) maxY = p.y;
                                const z = p.z || 0;
                                if (z < minZ) minZ = z;
                                if (z > maxZ) maxZ = z;
                            }
                        }
                        
                        console.log(`[${timestamp}] Sample point: x=${sample.x}, y=${sample.y}, z=${sample.z}, color=${sample.color}`);
                        console.log(`[${timestamp}] Bounds: X[${minX.toFixed(1)}, ${maxX.toFixed(1)}], Y[${minY.toFixed(1)}, ${maxY.toFixed(1)}], Z[${minZ.toFixed(1)}, ${maxZ.toFixed(1)}]`);
                    } catch (error) {
                        console.error(`[${timestamp}] ❌ Error calculating bounds:`, error);
                        // Use sample point as fallback
                        minX = maxX = sample.x;
                        minY = maxY = sample.y;
                        minZ = maxZ = sample.z || 0;
                    }
                }
                
                // Clear old data completely
                const oldCount = this.lidar3D.length;
                this.lidar3D = [];
                console.log(`[${timestamp}] Cleared ${oldCount} old points`);
                
                // Set new data - for very large arrays, use Array.from to avoid stack overflow
                try {
                    if (points.length > 1000000) {
                        console.log(`[${timestamp}] Large array detected (${points.length.toLocaleString()} points), using Array.from for safe copying...`);
                        this.lidar3D = Array.from(points);
                    } else {
                        this.lidar3D = [...points]; // Use spread for smaller arrays
                    }
                    console.log(`[${timestamp}] Set ${this.lidar3D.length.toLocaleString()} new points`);
                } catch (error) {
                    console.error(`[${timestamp}] ❌ Error setting point data:`, error);
                    console.error(`[${timestamp}] Points array length: ${points?.length || 'null'}`);
                    return; // Don't continue if we can't set the data
                }
                
                // After loading data, ALWAYS try to detect which room this is
                // Query the API to see what room is currently loaded
                // Use a small delay to ensure API has updated
                setTimeout(() => {
                    this.galleryService.getCurrentRoom().subscribe({
                        next: (roomInfo) => {
                            if (roomInfo && roomInfo.hasRoom && roomInfo.area && roomInfo.room) {
                                // ALWAYS update room tracking from API (it's the source of truth)
                                const wasDifferent = this.currentArea !== roomInfo.area || this.currentRoom !== roomInfo.room;
                                this.currentArea = roomInfo.area;
                                this.currentRoom = roomInfo.room;
                                localStorage.setItem('lastLoadedRoom', JSON.stringify({ area: roomInfo.area, room: roomInfo.room }));
                                if (wasDifferent) {
                                    console.log(`[${timestamp}] ✅ Updated room detection from API: ${this.currentArea}/${this.currentRoom}`);
                                } else {
                                    console.log(`[${timestamp}] ✅ Confirmed room from API: ${this.currentArea}/${this.currentRoom}`);
                                }
                            } else {
                                console.warn(`[${timestamp}] ⚠️ API returned no room info. hasRoom=${roomInfo?.hasRoom}, area=${roomInfo?.area}, room=${roomInfo?.room}`);
                            }
                        },
                        error: (err) => {
                            console.error(`[${timestamp}] ❌ Failed to get current room from API:`, err);
                            console.error(`[${timestamp}] Error details:`, JSON.stringify(err));
                            // Don't update from localStorage here - let the quality change handler do it
                        }
                    });
                }, 500);
                
                // Reload tracking data after point cloud loads (in case it was regenerated)
                this.loadTrackingData();
                
                // Force re-render
                console.log(`[${timestamp}] Calling render3D()...`);
                this.render3D();
            },
            error: (err) => {
                console.error(`[${timestamp}] ❌ HTTP Error:`, err);
                // Convert 2D to 3D for fallback
                this.lidar3D = this.lidar.map(p => ({
                    x: p.x,
                    y: p.y,
                    z: 0,
                    intensity: 1.0,
                    classification: 0
                }));
                this.render3D();
            }
        });
    }

    // Public method to refresh point cloud data – always fetches current API data; never triggers Stanford load
    refreshPointCloud() {
        console.log('=== REFRESH BUTTON CLICKED ===');
        console.log('Refreshing point cloud data from API...');
        // Fetch and display current point cloud immediately (whatever the API has – upload or Stanford)
        this.doRefreshPointCloud();
        // Update room label only (for display); never call loadRoomWithQuality from refresh
        this.galleryService.getCurrentRoom().subscribe({
            next: (roomInfo) => {
                if (roomInfo && roomInfo.hasRoom && roomInfo.area && roomInfo.room) {
                    this.currentArea = roomInfo.area;
                    this.currentRoom = roomInfo.room;
                    localStorage.setItem('lastLoadedRoom', JSON.stringify({ area: roomInfo.area, room: roomInfo.room }));
                } else {
                    this.currentArea = '';
                    this.currentRoom = '';
                    localStorage.removeItem('lastLoadedRoom');
                }
            },
            error: () => { /* ignore; label may stay stale */ }
        });
    }
    
    private doRefreshPointCloud() {
        console.log('Executing point cloud refresh...');
        
        // Force clear the scene of ALL point clouds
        const pointClouds: THREE.Object3D[] = [];
        this.scene.traverse((child: THREE.Object3D) => {
            if (child instanceof THREE.Points) {
                pointClouds.push(child);
                console.log('Found point cloud in scene, removing...');
            }
        });
        
        pointClouds.forEach(obj => {
            console.log('Removing point cloud from scene');
            this.scene.remove(obj);
            if (obj instanceof THREE.Points) {
                obj.geometry.dispose();
                if (obj.material) {
                    (obj.material as THREE.Material).dispose();
                }
            }
        });
        
        // Clear point cloud reference
        if (this.pointCloud) {
            console.log('Clearing pointCloud reference');
            try {
                this.scene.remove(this.pointCloud);
                this.pointCloud.geometry.dispose();
                (this.pointCloud.material as THREE.Material).dispose();
            } catch (e) {
                console.warn('Error disposing:', e);
            }
            this.pointCloud = undefined;
        }
        
        // Clear data array
        const oldCount = this.lidar3D.length;
        this.lidar3D = [];
        console.log(`Cleared ${oldCount} old points, loading new data...`);
        
        // Force a small delay to ensure cleanup is complete
        setTimeout(() => {
            // SIMPLE REFRESH: Just fetch current data from API, don't reload Stanford rooms
            console.log('Fetching current point cloud from API...');
            this.galleryService.getLidar3D().subscribe({
                next: (points) => {
                    if (!points || points.length === 0) {
                        console.warn('No points available in API');
                        return;
                    }
                    console.log(`Loaded ${points.length} points from API`);
                    this.lidar3D = [...points];
                    this.render3D();
                },
                error: (err) => {
                    console.error('Failed to fetch point cloud:', err);
                }
            });
        }, 100);
    }

    /** Normalize API points to { x, y, z, ... } so 3D render works with either camelCase or PascalCase. */
    private normalizeLidar3DPoints(points: any[]): LidarPoint3D[] {
        return points.map((p: any) => ({
            x: p.x ?? p.X ?? 0,
            y: p.y ?? p.Y ?? 0,
            z: p.z ?? p.Z ?? 0,
            intensity: p.intensity ?? p.Intensity,
            classification: p.classification ?? p.Classification,
            color: p.color ?? p.Color,
            timestamp: p.timestamp ?? p.Timestamp,
            sensorId: p.sensorId ?? p.SensorId
        }));
    }

    private render3D() {
        if (!this.scene) return;

        console.log('render3D() called with', this.lidar3D.length, 'points');

        // Aggressively remove ALL point clouds first
        const pointCloudsToRemove: THREE.Object3D[] = [];
        this.scene.traverse((child: THREE.Object3D) => {
            if (child instanceof THREE.Points) {
                pointCloudsToRemove.push(child);
            }
        });
        pointCloudsToRemove.forEach(obj => {
            this.scene.remove(obj);
            if (obj instanceof THREE.Points) {
                obj.geometry.dispose();
                if (obj.material) {
                    (obj.material as THREE.Material).dispose();
                }
            }
        });

        // Remove old point cloud reference
        if (this.pointCloud) {
            try {
                this.scene.remove(this.pointCloud);
                this.pointCloud.geometry.dispose();
                (this.pointCloud.material as THREE.Material).dispose();
            } catch (e) {
                console.warn('Error disposing point cloud:', e);
            }
            this.pointCloud = undefined;
        }

        // Remove existing mesh
        if (this.meshObject) {
            this.scene.remove(this.meshObject);
            this.meshObject.traverse((child) => {
                if (child instanceof THREE.Mesh) {
                    child.geometry.dispose();
                    if (Array.isArray(child.material)) {
                        child.material.forEach((m: THREE.Material) => m.dispose());
                    } else if (child.material) {
                        child.material.dispose();
                    }
                }
            });
            this.meshObject = undefined;
        }

        // Clear existing geometry (but keep helpers and lights)
        // Remove room walls, floor, and objects that don't match Stanford dataset
        const objectsToRemove: THREE.Object3D[] = [];
        const helpersToKeep = new Set<THREE.Object3D>();
        
        // First, identify helpers and lights to keep
        this.scene.traverse((child: THREE.Object3D) => {
            if (child instanceof THREE.GridHelper ||
                child instanceof THREE.AxesHelper ||
                child instanceof THREE.AmbientLight ||
                child instanceof THREE.DirectionalLight) {
                helpersToKeep.add(child);
            }
        });
        
        // Then remove everything else except points and lines (paths)
        this.scene.traverse((child: THREE.Object3D) => {
            if (child !== this.scene && 
                !helpersToKeep.has(child) &&
                !(child instanceof THREE.Points) &&
                !(child instanceof THREE.Line)) {
                objectsToRemove.push(child);
            }
        });
        
        objectsToRemove.forEach(obj => {
            this.scene.remove(obj);
            if (obj instanceof THREE.Mesh) {
                obj.geometry.dispose();
                if (Array.isArray(obj.material)) {
                    obj.material.forEach((m: THREE.Material) => m.dispose());
                } else if (obj.material) {
                    obj.material.dispose();
                }
            }
        });

        // Also check for and remove any duplicate axes helpers
        const axesHelpers: THREE.AxesHelper[] = [];
        this.scene.traverse((child: THREE.Object3D) => {
            if (child instanceof THREE.AxesHelper) {
                axesHelpers.push(child);
            }
        });
        // Keep only the first one, remove duplicates
        if (axesHelpers.length > 1) {
            for (let i = 1; i < axesHelpers.length; i++) {
                this.scene.remove(axesHelpers[i]);
            }
        }

        // Clear loaded objects array
        this.loadedObjects = [];

        // Don't render room walls/floor/objects for Stanford dataset - they don't match the point cloud
        // The point cloud IS the room geometry
        // Also don't call renderObjects() or renderRoom() as they create objects at wrong positions

        // Render point cloud (this will create a NEW point cloud)
        if (this.lidar3D.length > 0) {
            console.log('Calling renderPointCloud() with', this.lidar3D.length, 'points');
            this.renderPointCloud();
            
            // Make sure point cloud is visible initially (will be hidden when mesh loads)
            if (this.pointCloud !== undefined) {
                (this.pointCloud as THREE.Points).visible = true;
            }
            
            // Load and render mesh AFTER point cloud is rendered (so we have pointCloudCenter)
            // Wait a bit to ensure point cloud is centered first
            setTimeout(() => {
                console.log('Loading mesh after point cloud render...');
                this.loadAndRenderMesh();
            }, 500);
        } else {
            console.warn('No points to render!');
            // Still try to load mesh even if no points (might be cached)
            this.loadAndRenderMesh();
        }

        // Debug: Log all objects in scene to find the blue structure
        console.log('Scene objects after cleanup:');
        this.scene.traverse((child: THREE.Object3D) => {
            if (child !== this.scene) {
                console.log(`  - ${child.constructor.name} at position:`, child.position, 'visible:', child.visible);
        }
        });

                // Load geometry if available
        this.galleryService.getGeometry().subscribe({
            next: (geometry) => {
                this.geometry = geometry;
                this.renderGeometry();
            },
            error: () => {
                // Silently fail, use room data instead
            }
        });

        // Load paths
        this.loadPaths();
        
        // Re-render tracking paths if they're already loaded
        if (this.trackingPaths.length > 0) {
            console.log(`Re-rendering ${this.trackingPaths.length} tracking paths after point cloud render`);
            this.renderPaths();
        }
        
        // Re-render person markers if active persons exist
        if (this.activePersons.size > 0) {
            console.log(`Re-rendering ${this.activePersons.size} active person markers after point cloud render`);
            this.renderPersonMarkers();
        }
    }

    private loadPaths() {
        this.galleryService.getPaths().subscribe({
            next: (paths) => {
                this.paths = paths;
                this.renderPaths();
            },
            error: () => {
                // Silently fail
            }
        });
    }

    /**
     * Load tracking paths from Hardware project
     */
    private loadTrackingData() {
        this.trackingService.getAllTracks().subscribe({
            next: (tracks) => {
                console.log(`✅ Loaded ${tracks.length} tracking paths`);
                if (tracks.length > 0) {
                    console.log(`Sample track:`, tracks[0]);
                }
                this.trackingPaths = tracks.map(track => this.convertTrackingPathToPath(track));
                console.log(`Converted to ${this.trackingPaths.length} paths for rendering`);
                // Re-render paths after point cloud is loaded
                if (this.lidar3D.length > 0) {
                    this.renderPaths();
                }
            },
            error: (err) => {
                console.error('❌ Failed to load tracking data:', err);
            }
        });
    }

    /**
     * Convert TrackingPath from API to Path format for rendering
     */
    private convertTrackingPathToPath(track: TrackingPath): Path {
        const path: Path = {
            id: track.id || `track-${track.globalId}`,
            individualId: track.individualId || track.globalId.toString(),
            points: track.points
                .filter(p => p.position.x != null && p.position.z != null) // Filter out invalid points
                .map(p => ({
                    position: {
                        x: p.position.x,
                        y: p.position.y || 0, // Ground plane
                        z: p.position.z
                    },
                    timestamp: p.timestamp
                })),
            startTime: track.startTime,
            endTime: track.endTime
        };
        
        if (path.points.length > 0) {
            console.log(`Converted track ${path.id}: ${path.points.length} valid points`);
            console.log(`First point: x=${path.points[0].position.x}, y=${path.points[0].position.y}, z=${path.points[0].position.z}`);
        } else {
            console.warn(`Track ${path.id} has no valid points after filtering`);
        }
        
        return path;
    }

    /**
     * Start polling for real-time tracking updates
     */
    private startTrackingPolling() {
        // Poll for active tracks every 2 seconds
        this.activeTrackingSubscription = this.trackingService.pollActiveTracks(2000, 30).subscribe({
            next: (activeTracks) => {
                this.updateActivePersons(activeTracks);
                this.renderPersonMarkers();
            },
            error: (err) => {
                console.error('Error polling active tracks:', err);
            }
        });

        // Poll for recent positions every 5 seconds (less frequent)
        this.trackingSubscription = this.trackingService.pollPositions(5000).subscribe({
            next: (positions) => {
                // Update active persons map
                this.updateActivePersonsFromPositions(positions);
                this.renderPersonMarkers();
            },
            error: (err) => {
                console.error('Error polling positions:', err);
            }
        });
    }

    /**
     * Update active persons from ActiveTrack array
     */
    private updateActivePersons(activeTracks: ActiveTrack[]) {
        this.activePersons.clear();
        activeTracks.forEach(track => {
            const pos = track.latestPosition;
            if (pos.xGround != null && pos.yGround != null) {
                this.activePersons.set(track.globalId, {
                    position: {
                        x: pos.xGround,
                        y: 0, // Ground plane
                        z: pos.yGround // Y becomes Z in Three.js
                    },
                    timestamp: new Date(pos.timestamp)
                });
            }
        });
    }

    /**
     * Update active persons from TrackingPosition array
     */
    private updateActivePersonsFromPositions(positions: TrackingPosition[]) {
        // Get most recent position for each global ID
        const latestPositions = new Map<number, TrackingPosition>();
        positions.forEach(pos => {
            const existing = latestPositions.get(pos.globalId);
            if (!existing || new Date(pos.timestamp) > new Date(existing.timestamp)) {
                latestPositions.set(pos.globalId, pos);
            }
        });

        this.activePersons.clear();
        latestPositions.forEach((pos, globalId) => {
            if (pos.xGround != null && pos.yGround != null) {
                this.activePersons.set(globalId, {
                    position: {
                        x: pos.xGround,
                        y: 0, // Ground plane
                        z: pos.yGround // Y becomes Z in Three.js
                    },
                    timestamp: new Date(pos.timestamp)
                });
            }
        });
    }

    /**
     * Render person markers for currently active persons
     */
    private renderPersonMarkers() {
        if (!this.scene) return;

        // Remove old markers
        const markersToRemove: THREE.Object3D[] = [];
        this.scene.traverse((child: THREE.Object3D) => {
            if (child.userData?.['isPersonMarker'] === true) {
                markersToRemove.push(child);
            }
        });
        markersToRemove.forEach(obj => {
            this.scene.remove(obj);
            if (obj instanceof THREE.Mesh) {
                obj.geometry.dispose();
                if (obj.material) {
                    (obj.material as THREE.Material).dispose();
                }
            }
        });

        // Calculate floor height from point cloud
        let pointCloudZMin = Infinity;
        if (this.lidar3D.length > 0) {
            const chunkSize = 10000;
            for (let i = 0; i < this.lidar3D.length; i += chunkSize) {
                const chunk = this.lidar3D.slice(i, Math.min(i + chunkSize, this.lidar3D.length));
                for (const p of chunk) {
                    const z = p.z || 0; // Stanford Z (height)
                    if (z < pointCloudZMin) pointCloudZMin = z;
                }
            }
        }
        const floorHeight = (pointCloudZMin - this.pointCloudCenter.z) + 5; // 5cm above floor
        
        // Add new markers for active persons
        this.activePersons.forEach((person, globalId) => {
            const sphereGeometry = new THREE.SphereGeometry(20, 16, 16); // 20cm radius
            const hue = (globalId * 0.3) % 1; // Color by global ID
            const color = new THREE.Color().setHSL(hue, 0.8, 0.6);
            const sphereMaterial = new THREE.MeshBasicMaterial({ 
                color: color,
                transparent: true,
                opacity: 0.9
            });
            const sphere = new THREE.Mesh(sphereGeometry, sphereMaterial);
            
            // Use same coordinate mapping as paths - direct coordinates, just centered
            sphere.position.set(
                person.position.x - this.pointCloudCenter.x,  // X: xGround maps to X
                (person.position.y || floorHeight) - this.pointCloudCenter.y,  // Y: height (ground level)
                person.position.z - this.pointCloudCenter.z  // Z: yGround maps to Z (depth)
            );
            
            sphere.userData['isPersonMarker'] = true;
            sphere.userData['globalId'] = globalId;
            this.scene.add(sphere);
        });
    }

    private renderPaths() {
        // Combine regular paths and tracking paths
        const allPaths = [...this.paths, ...this.trackingPaths];
        if (!this.scene) {
            console.warn('Cannot render paths: scene not initialized');
            return;
        }
        if (allPaths.length === 0) {
            console.log('No paths to render (regular paths:', this.paths.length, ', tracking paths:', this.trackingPaths.length, ')');
            return;
        }
        console.log(`Rendering ${allPaths.length} paths (${this.paths.length} regular, ${this.trackingPaths.length} tracking)`);

        // Remove old paths first
        const pathsToRemove: THREE.Object3D[] = [];
        this.scene.traverse((child: THREE.Object3D) => {
            if (child instanceof THREE.Line || 
                (child instanceof THREE.Mesh && child.userData?.['isPath'] === true)) {
                pathsToRemove.push(child);
            }
        });
        pathsToRemove.forEach(obj => {
            this.scene.remove(obj);
            if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
                obj.geometry.dispose();
                if (obj.material) {
                    (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m: THREE.Material) => m.dispose());
                }
            }
        });

        allPaths.forEach((path, pathIndex) => {
            if (path.points.length < 2) {
                console.warn(`Skipping path ${pathIndex} (${path.id}): only ${path.points.length} points`);
                return;
            }
            
            const isTrackingPath = path.id?.startsWith('track-') || false;
            if (isTrackingPath && pathIndex === 0) {
                console.log(`Rendering tracking path ${path.id} with ${path.points.length} points`);
                console.log(`First point:`, path.points[0]);
                console.log(`Point cloud center:`, this.pointCloudCenter);
                // Calculate bounds efficiently to avoid stack overflow
                let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
                const chunkSize = 10000;
                for (let i = 0; i < this.lidar3D.length; i += chunkSize) {
                    const chunk = this.lidar3D.slice(i, Math.min(i + chunkSize, this.lidar3D.length));
                    for (const p of chunk) {
                        if (p.x < minX) minX = p.x;
                        if (p.x > maxX) maxX = p.x;
                        if (p.y < minY) minY = p.y;
                        if (p.y > maxY) maxY = p.y;
                        const z = p.z || 0;
                        if (z < minZ) minZ = z;
                        if (z > maxZ) maxZ = z;
                    }
                }
                console.log(`Point cloud bounds:`, { minX, maxX, minY, maxY, minZ, maxZ });
            }

            // Map paths to match point cloud coordinate system
            // Point cloud coordinate mapping (from renderPointCloud):
            //   Stanford X -> Three.js X (left/right)
            //   Stanford Z (height) -> Three.js Y (up/down)
            //   Stanford Y (depth) -> Three.js Z (forward/backward)
            // Tracking data coordinate mapping:
            //   xGround -> X (left/right)
            //   yGround -> Z (forward/backward, depth)
            //   y = 0 -> Y (height, at ground level)
            
            // Use tracking coordinates directly - they should already be in the point cloud coordinate system
            // Coordinate mapping:
            //   Tracking: xGround -> Three.js X (left/right)
            //   Tracking: yGround -> Three.js Z (forward/backward, depth)
            //   Tracking: y = 0 -> Three.js Y (height, at ground level)
            //   Point cloud: X -> X, Z (height) -> Y, Y (depth) -> Z
            // So tracking coordinates map directly: xGround -> X, yGround -> Z, y=0 -> Y
            
            let points: THREE.Vector3[];
            let pointCloudZMin = Infinity, pointCloudZMax = -Infinity;
            
            // Calculate floor height from point cloud (using Stanford Z which maps to Three.js Y)
            const chunkSize = 10000;
            for (let i = 0; i < this.lidar3D.length; i += chunkSize) {
                const chunk = this.lidar3D.slice(i, Math.min(i + chunkSize, this.lidar3D.length));
                for (const p of chunk) {
                    const z = p.z || 0; // Stanford Z (height)
                    if (z < pointCloudZMin) pointCloudZMin = z;
                    if (z > pointCloudZMax) pointCloudZMax = z;
                }
            }
            
            // Floor height in Three.js coordinates (Stanford Z -> Three.js Y)
            // The point cloud center stores: x=Stanford X, y=Stanford Y (depth), z=Stanford Z (height)
            // But in Three.js: X->X, Y->Stanford Z (height), Z->Stanford Y (depth)
            // So for Three.js Y (height), we use pointCloudCenter.z (which is Stanford Z center)
            // floorHeight is already in Three.js coordinates (centered), so we use it directly
            const floorHeight = (pointCloudZMin - this.pointCloudCenter.z) + 5; // 5cm above floor (already centered)
            
            if (isTrackingPath) {
                // Use tracking coordinates directly - just center them relative to point cloud
                // Tracking coordinates are already in cm and should match point cloud space
                // Coordinate mapping:
                //   Tracking X (xGround) -> Three.js X -> use pointCloudCenter.x
                //   Tracking Y (height, ground level) -> Three.js Y -> use pointCloudCenter.z (Stanford Z center)
                //   Tracking Z (yGround, depth) -> Three.js Z -> use pointCloudCenter.y (Stanford Y center)
                points = path.points.map(p => {
                    // For Y coordinate: tracking y=0 means ground level
                    // We need to map it to the floor height in Three.js coordinates
                    // Since floorHeight is already centered, we use it directly when y=0
                    const trackingY = p.position.y || 0; // Tracking Y is height (0 = ground)
                    const threeY = trackingY === 0 ? floorHeight : (trackingY - this.pointCloudCenter.z);
                    
                    return new THREE.Vector3(
                        p.position.x - this.pointCloudCenter.x,  // X: xGround maps to X, center using Stanford X center
                        threeY,  // Y: height, use floorHeight for ground level (already centered)
                        (p.position.z || 0) - this.pointCloudCenter.z  // Z: yGround maps to Z, but tracking z is in Stanford Z space, so use centerZ
                    );
                });
                
                if (pathIndex === 0) {
                    const firstPoint = path.points[0];
                    console.log(`✅ Using tracking coordinates directly`);
                    console.log(`   Raw coordinates: x=${firstPoint.position.x.toFixed(1)}, y=${firstPoint.position.y?.toFixed(1)}, z=${firstPoint.position.z?.toFixed(1)}`);
                    console.log(`   Point cloud center: x=${this.pointCloudCenter.x.toFixed(1)}, y=${this.pointCloudCenter.y.toFixed(1)}, z=${this.pointCloudCenter.z.toFixed(1)}`);
                    console.log(`   After centering: x=${points[0].x.toFixed(1)}, y=${points[0].y.toFixed(1)}, z=${points[0].z.toFixed(1)}`);
                    console.log(`   Floor height: ${floorHeight.toFixed(1)}`);
                }
            } else {
                // Regular paths (non-tracking) - use existing logic
                points = path.points.map(p => {
                    return new THREE.Vector3(
                        p.position.x - this.pointCloudCenter.x,
                        (p.position.y || floorHeight) - this.pointCloudCenter.y,
                        (p.position.z || 0) - this.pointCloudCenter.z
                    );
                });
            }

            // Create a curve from points
            const curve = new THREE.CatmullRomCurve3(points);
            const curvePoints = curve.getPoints(50);
            
            const geometry = new THREE.BufferGeometry().setFromPoints(curvePoints);
            
            // Color paths by index
            const hue = (pathIndex * 0.3) % 1;
            const color = new THREE.Color().setHSL(hue, 0.7, 0.5);
            
            // Make tracking paths more visible with thicker lines
            const lineWidth = isTrackingPath ? 5 : 3;
            
            const material = new THREE.LineBasicMaterial({ 
                color: color,
                linewidth: lineWidth,
                transparent: isTrackingPath,
                opacity: isTrackingPath ? 0.9 : 1.0
            });

            const line = new THREE.Line(geometry, material);
            line.userData['isPath'] = true;
            line.userData['isTrackingPath'] = isTrackingPath;
            this.scene.add(line);
            
            if (isTrackingPath && pathIndex === 0) {
                console.log(`Added tracking path line to scene at position:`, line.position);
            }

            // Add spheres at ALL path points for tracking paths (make them more visible)
            // For tracking paths, show all points; for regular paths, show every 5th
            const pointInterval = isTrackingPath ? 1 : 5; // Show all points for tracking paths
            
            path.points.forEach((point, pointIndex) => {
                if (pointIndex % pointInterval === 0) {
                    // Larger spheres for tracking paths to make them more visible
                    const sphereSize = isTrackingPath ? 10 : 5;
                    const sphereGeometry = new THREE.SphereGeometry(sphereSize, 8, 8);
                    const sphereMaterial = new THREE.MeshBasicMaterial({ 
                        color: color,
                        transparent: true,
                        opacity: 0.8
                    });
                    const sphere = new THREE.Mesh(sphereGeometry, sphereMaterial);
                    sphere.userData['isPath'] = true; // Mark as path for cleanup
                    sphere.userData['isTrackingPath'] = isTrackingPath;
                    
                    // Use same coordinate mapping as the path - direct coordinates, just centered
                    const trackingY = point.position.y || 0;
                    const threeY = trackingY === 0 ? floorHeight : (trackingY - this.pointCloudCenter.z);
                    sphere.position.set(
                        point.position.x - this.pointCloudCenter.x,  // X: xGround maps to X, center using Stanford X center
                        threeY,  // Y: height, use floorHeight for ground level (already centered)
                        (point.position.z || 0) - this.pointCloudCenter.z  // Z: yGround maps to Z, but tracking z is in Stanford Z space, so use centerZ
                    );
                    this.scene.add(sphere);
                }
            });
        });
        
        console.log(`✅ Finished rendering ${allPaths.length} paths`);
    }

    private renderRoom() {
        if (!this.room) return;

        // Room floor
        const floorGeometry = new THREE.PlaneGeometry(this.room.width, this.room.height);
        const floorMaterial = new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide });
        const floor = new THREE.Mesh(floorGeometry, floorMaterial);
        floor.rotation.x = -Math.PI / 2;
        floor.position.set(this.room.width / 2, 0, this.room.height / 2);
        this.scene.add(floor);

        // Room walls (simple box)
        const wallHeight = 300;
        const wallThickness = 10;

        // Back wall
        const backWallGeometry = new THREE.BoxGeometry(this.room.width, wallHeight, wallThickness);
        const wallMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff });
        const backWall = new THREE.Mesh(backWallGeometry, wallMaterial);
        backWall.position.set(this.room.width / 2, wallHeight / 2, 0);
        this.scene.add(backWall);

        // Left wall
        const leftWall = new THREE.Mesh(backWallGeometry, wallMaterial);
        leftWall.rotation.y = Math.PI / 2;
        leftWall.position.set(0, wallHeight / 2, this.room.height / 2);
        this.scene.add(leftWall);

        // Right wall
        const rightWall = new THREE.Mesh(backWallGeometry, wallMaterial);
        rightWall.rotation.y = Math.PI / 2;
        rightWall.position.set(this.room.width, wallHeight / 2, this.room.height / 2);
        this.scene.add(rightWall);
    }

    private renderPointCloud() {
        if (this.lidar3D.length === 0) {
            console.log('No points to render');
            return;
        }

        console.log(`Rendering ${this.lidar3D.length} points`);
        const positions = new Float32Array(this.lidar3D.length * 3);
        const colors = new Float32Array(this.lidar3D.length * 3);

        // Calculate bounding box for camera adjustment and centering
        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        let minZ = Infinity, maxZ = -Infinity;

        // First pass: calculate bounding box
        this.lidar3D.forEach((point) => {
            minX = Math.min(minX, point.x);
            maxX = Math.max(maxX, point.x);
            minY = Math.min(minY, point.y);
            maxY = Math.max(maxY, point.y);
            minZ = Math.min(minZ, point.z || 0);
            maxZ = Math.max(maxZ, point.z || 0);
        });

        // Calculate center to offset point cloud to origin (align with grid)
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        const centerZ = (minZ + maxZ) / 2;
        
        // Store center offset for aligning paths and other objects
        this.pointCloudCenter = { x: centerX, y: centerY, z: centerZ };

        // Second pass: map coordinates and center at origin
        this.lidar3D.forEach((point, i) => {
            // Map coordinates to Three.js coordinate system and center at origin:
            // Three.js: X=left/right, Y=up/down (height), Z=forward/backward (depth)
            // Stanford dataset: X=left/right, Y=depth, Z=height
            positions[i * 3] = point.x - centerX;           // X stays X, centered
            positions[i * 3 + 1] = (point.z || 0) - centerZ; // Z (height) -> Y (up), centered
            positions[i * 3 + 2] = point.y - centerY;       // Y (depth) -> Z (forward), centered

            // Use actual RGB color from dataset if available, otherwise use classification
            // Preserve original color accuracy without enhancement
            const color = new THREE.Color();
            if (point.color && typeof point.color === 'string' && point.color.startsWith('#')) {
                // Parse hex color from dataset (e.g., "#474640") - preserve original values
                try {
                    const hexValue = point.color.replace('#', '').trim();
                    if (hexValue.length === 6) {
                        color.setHex(parseInt(hexValue, 16));
                        // No brightness enhancement - use original colors for accuracy
                    } else {
                        throw new Error('Invalid hex length');
                    }
                } catch (e) {
                    // Fallback to neutral gray if color parsing fails
                    color.setRGB(0.5, 0.5, 0.5);
                }
            } else {
                // Fallback to classification-based colors (preserve intensity accurately)
                const intensity = point.intensity || 1.0;
            if (point.classification === 0) {
                    color.setRGB(0.5, 0.5, 0.5); // Neutral gray for default
            } else if (point.classification === 1) {
                    color.setRGB(0.4, 0.4, 0.4); // Darker gray for walls
            } else {
                    color.setRGB(0.3, 0.3, 0.6); // Blue for objects
            }
                // Apply intensity without additional boost
            color.multiplyScalar(intensity);
            }
            
            // Clamp colors to valid range (0-1 for Three.js)
            color.r = Math.min(1.0, Math.max(0, color.r));
            color.g = Math.min(1.0, Math.max(0, color.g));
            color.b = Math.min(1.0, Math.max(0, color.b));

            colors[i * 3] = color.r;
            colors[i * 3 + 1] = color.g;
            colors[i * 3 + 2] = color.b;
        });

        // Auto-adjust camera to fit the point cloud (now centered at origin)
        const sizeX = maxX - minX;
        const sizeY = maxY - minY;
        const sizeZ = maxZ - minZ;
        const maxSize = Math.max(sizeX, sizeY, sizeZ);
        
        // Point cloud is now centered at origin (0, 0, 0) in Three.js coordinates
        // Map to Three.js coordinates: X->X, Z->Y, Y->Z
        const threeCenterX = 0;  // Centered
        const threeCenterY = 0;  // Centered (height)
        const threeCenterZ = 0;  // Centered (depth)
        
        // Position camera to view the entire scene
        // Use a more reasonable distance calculation
        const distance = Math.max(maxSize * 2, 1000); // At least 1000 units away
        this.camera.position.set(
            threeCenterX + distance * 0.7,
            threeCenterY + distance * 0.5,
            threeCenterZ + distance * 0.7
        );
        this.camera.lookAt(threeCenterX, threeCenterY, threeCenterZ);
        this.controls.target.set(threeCenterX, threeCenterY, threeCenterZ);
        this.controls.update();

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

        // Calculate adaptive point size for optimal detail
        // Smaller points (1-3px) provide better detail and prevent overlap
        // Size adapts based on point density and room size
        const pointCount = this.lidar3D.length;
        const avgSize = (sizeX + sizeY + sizeZ) / 3;
        
        // Calculate point density (points per unit)
        const pointDensity = pointCount / avgSize;
        const qualitySettings = this.getQualitySettings();
        
        // Adaptive point size: larger points to create a more "solid" surface appearance
        // Base size from quality preset (already increased for better coverage)
        const baseSize = qualitySettings.pointSize;
        
        // Scale based on point density - fewer points need larger points to fill gaps
        const densityFactor = Math.max(0.8, Math.min(2.0, Math.sqrt(100000 / pointCount)));
        
        // Scale for room size - larger rooms need slightly larger points
        const sizeFactor = Math.max(0.8, Math.min(1.5, maxSize / 800));
        
        // Level of Detail (LOD): Adjust point size based on camera distance
        const cameraDistance = this.camera.position.distanceTo(new THREE.Vector3(threeCenterX, threeCenterY, threeCenterZ));
        const lodFactor = Math.max(0.7, Math.min(1.3, 800 / cameraDistance));
        
        // Final point size: 2-8px range to fill gaps while showing details
        // Larger points create a more "solid" appearance like a mesh but still show room structure
        const pointSize = Math.max(2.0, Math.min(8.0, baseSize * densityFactor * sizeFactor * lodFactor));
        
        console.log(`Using adaptive point size: ${pointSize.toFixed(2)} pixels for ${pointCount} points, room size: ${avgSize.toFixed(1)} cm, density: ${pointDensity.toFixed(1)} pts/cm, quality: ${this.qualityPreset}`);

        // Create a circular point texture for smoother appearance
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext('2d')!;
        
        // Draw a soft circular gradient for smooth point blending
        const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
        gradient.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
        gradient.addColorStop(0.5, 'rgba(255, 255, 255, 0.9)');
        gradient.addColorStop(0.8, 'rgba(255, 255, 255, 0.5)');
        gradient.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
        
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, 64, 64);
        
        const pointTexture = new THREE.CanvasTexture(canvas);
        pointTexture.needsUpdate = true;
        
        const material = new THREE.PointsMaterial({
            size: pointSize,
            vertexColors: true,
            sizeAttenuation: true, // Enable so points scale with camera distance
            map: pointTexture, // Use circular texture for smoother points
            alphaTest: 0.01, // Lower threshold for softer edges
            transparent: true, // Enable for soft edges
            depthWrite: true,
            depthTest: true,
            fog: false, // Disable fog for clearer rendering
            blending: THREE.NormalBlending // Normal blending for clean overlap
        });

        this.pointCloud = new THREE.Points(geometry, material);
        this.scene.add(this.pointCloud);
        console.log(`Point cloud added to scene. Bounds: X[${minX.toFixed(1)}, ${maxX.toFixed(1)}], Y[${minY.toFixed(1)}, ${maxY.toFixed(1)}], Z[${minZ.toFixed(1)}, ${maxZ.toFixed(1)}]`);
        console.log(`Point cloud center: X=${this.pointCloudCenter.x.toFixed(1)}, Y=${this.pointCloudCenter.y.toFixed(1)}, Z=${this.pointCloudCenter.z.toFixed(1)}`);
        console.log(`Point size: ${pointSize.toFixed(2)} pixels, Room size: ${avgSize.toFixed(1)} cm`);
        
        // Re-render tracking paths and markers now that point cloud center is calculated
        if (this.trackingPaths.length > 0) {
            console.log(`Re-rendering ${this.trackingPaths.length} tracking paths with point cloud center`);
            this.renderPaths();
        }
        if (this.activePersons.size > 0) {
            console.log(`Re-rendering ${this.activePersons.size} active person markers with point cloud center`);
            this.renderPersonMarkers();
        }
    }

    private renderObjects() {
        if (!this.room?.objects) return;

        this.room.objects.forEach(obj => {
            const geometry = new THREE.BoxGeometry(obj.w, 80, obj.h);
            const material = new THREE.MeshStandardMaterial({ color: 0xb3d1ff });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.position.set(obj.x, 40, obj.y);
            this.scene.add(mesh);

            // Add label (simplified - just a small marker)
            const labelGeometry = new THREE.SphereGeometry(5, 8, 8);
            const labelMaterial = new THREE.MeshBasicMaterial({ color: 0x000000 });
            const label = new THREE.Mesh(labelGeometry, labelMaterial);
            label.position.set(obj.x, 100, obj.y);
            this.scene.add(label);
        });
    }

    private renderGeometry() {
        if (!this.geometry) return;

        // Render walls
        this.geometry.walls.forEach(wall => {
            const geometry = new THREE.BoxGeometry(wall.width, wall.height, wall.thickness);
            const material = new THREE.MeshStandardMaterial({ 
                color: wall.isMovable ? 0xffaa00 : 0x888888 
            });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.position.set(wall.position.x, wall.position.z + wall.height / 2, wall.position.y);
            this.scene.add(mesh);
        });

        // Render 3D objects
        this.geometry.objects.forEach(obj => {
            const geometry = new THREE.BoxGeometry(obj.width, obj.height, obj.depth);
            const material = new THREE.MeshStandardMaterial({ color: 0x4a90e2 });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.position.set(obj.position.x, obj.position.z + obj.height / 2, obj.position.y);
            mesh.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
            mesh.scale.set(obj.scale.x, obj.scale.y, obj.scale.z);
            this.scene.add(mesh);
        });
    }

    private useMockData() {
        this.room = this.mockRoom();
        this.lidar = this.mockLidar();
        this.changes = this.mockChanges();
    }

    private mockRoom(): RoomModel {
        return {
            width: 800,
            height: 500,
            objects: [
                { id: 'pedestal-1', label: 'Pedestal A', x: 120, y: 160, w: 80, h: 80 },
                { id: 'pedestal-2', label: 'Pedestal B', x: 400, y: 180, w: 80, h: 80 },
                { id: 'bench', label: 'Bench', x: 260, y: 320, w: 200, h: 60 },
            ]
        };
    }

    private mockLidar(): LidarPoint[] {
        return [
            { x: 140, y: 150 },
            { x: 180, y: 210 },
            { x: 420, y: 190 },
            { x: 290, y: 360 }
        ];
    }

    private mockChanges(): ChangeModel[] {
        return [
            { objectId: 'pedestal-1', type: 'move', timestamp: '2024-11-04T15:20:00Z', toX: 160, toY: 140 },
            { objectId: 'bench', type: 'rotate', timestamp: '2024-11-04T15:45:00Z', toX: 300, toY: 320 }
        ];
    }

    onFileSelected(event: Event) {
        const input = event.target as HTMLInputElement;
        if (input.files && input.files.length > 0) {
            this.selectedFile = input.files[0];
        }
    }

    uploadFile() {
        if (!this.selectedFile) return;

        const formData = new FormData();
        formData.append('file', this.selectedFile);

        this.uploadProgress = 0;

        this.galleryService.uploadObjFile(formData).subscribe({
            next: (response: any) => {
                this.uploadProgress = 100;
                console.log('File uploaded:', response);
                
                // Load the OBJ file into the scene
                this.loadObjFile(response.filePath);
            },
            error: (error) => {
                console.error('Upload failed:', error);
                this.uploadProgress = 0;
            }
        });
    }

    onXyzFileSelected(event: Event, fileType: 'a' | 'b') {
        const input = event.target as HTMLInputElement;
        console.log('File selected event:', fileType, input.files);
        if (input.files && input.files.length > 0) {
            const file = input.files[0];
            console.log(`File selected: ${file.name} (${file.size} bytes)`);
            if (fileType === 'a') {
                this.selectedXyzFileA = file;
            } else {
                this.selectedXyzFileB = file;
            }
        }
    }

    uploadXyzFiles() {
        console.log('uploadXyzFiles() called');
        
        if (!this.selectedXyzFileA) {
            console.error('No XYZ file selected');
            return;
        }

        console.log(`Uploading file: ${this.selectedXyzFileA.name} (${this.selectedXyzFileA.size} bytes)`);
        this.uploadProgress = 10;

        this.galleryService.uploadXyzFile(this.selectedXyzFileA, this.selectedXyzFileB, { sensorId: 'rplidar', units: this.xyzUnits }).subscribe({
            next: (response: any) => {
                this.uploadProgress = 100;
                console.log('✅ Scanner data uploaded:', response);
                this.ngZone.run(() => {
                    this.currentArea = '';
                    this.currentRoom = '';
                    localStorage.removeItem('lastLoadedRoom');
                    this.lidar3D = [];
                    if (this.pointCloud) {
                        this.scene.remove(this.pointCloud);
                        if (this.pointCloud.geometry) this.pointCloud.geometry.dispose();
                        if (this.pointCloud.material) (this.pointCloud.material as THREE.Material).dispose();
                        this.pointCloud = undefined;
                    }
                });
                console.log('🔄 Refreshing point cloud after upload...');
                setTimeout(() => {
                    this.galleryService.getLidar3D().subscribe({
                        next: (points) => {
                            this.ngZone.run(() => {
                                if (!points || points.length === 0) {
                                    console.warn('⚠️ No points received from API after upload');
                                    this.uploadProgress = 0;
                                    return;
                                }
                                console.log(`✅ Loaded ${points.length.toLocaleString()} points from API`);
                                this.lidar3D = this.normalizeLidar3DPoints(points);
                                this.uploadProgress = 0;
                                this.render3D();
                                setTimeout(() => this.loadAndRenderMesh(), 1000);
                            });
                        },
                        error: (err) => {
                            console.error('❌ Failed to fetch point cloud after upload:', err);
                            this.ngZone.run(() => { this.uploadProgress = 0; });
                        }
                    });
                }, 300);
            },
            error: (error) => {
                console.error('❌ Upload failed:', error);
                console.error('Error details:', JSON.stringify(error));
                this.uploadProgress = 0;
            }
        });
    }

    private loadObjFile(filePath: string) {
        this.objLoader.load(
            filePath,
            (object: THREE.Group) => {
                // Center the object
                const box = new THREE.Box3().setFromObject(object);
                const center = box.getCenter(new THREE.Vector3());
                object.position.sub(center);
                
                this.scene.add(object);
                this.loadedObjects.push(object);
            },
            (progress: ProgressEvent) => {
                if (progress.total > 0) {
                    this.uploadProgress = (progress.loaded / progress.total) * 100;
                }
            },
            (error: unknown) => {
                console.error('Error loading OBJ:', error);
            }
        );
    }

    private loadAndRenderMesh() {
        console.log('loadAndRenderMesh() called');
        
        // Remove existing mesh if present
        if (this.meshObject) {
            console.log('Removing existing mesh');
            this.scene.remove(this.meshObject);
            this.meshObject.traverse((child) => {
                if (child instanceof THREE.Mesh) {
                    child.geometry.dispose();
                    if (Array.isArray(child.material)) {
                        child.material.forEach((m: THREE.Material) => m.dispose());
                    } else if (child.material) {
                        child.material.dispose();
                    }
                }
            });
            this.meshObject = undefined;
        }

        // Load mesh from API
        console.log('Requesting mesh from API...');
        this.galleryService.getMesh().subscribe({
            next: (objContent: string) => {
                console.log('Mesh API response received, length:', objContent?.length || 0);
                if (!objContent || objContent.trim().length === 0) {
                    console.log('No mesh data available (empty response)');
                    return;
                }

                // Check if mesh has faces
                const faceCount = (objContent.match(/^f /gm) || []).length;
                const vertexCount = (objContent.match(/^v /gm) || []).length;
                console.log(`Mesh OBJ: ${vertexCount} vertices, ${faceCount} faces`);
                
                if (faceCount === 0) {
                    console.warn('⚠️ Mesh has no faces! Only vertices.');
                    console.warn('This means the mesh generation failed or produced an invalid mesh.');
                    // Keep point cloud visible if mesh has no faces
                    if (this.pointCloud !== undefined) {
                        (this.pointCloud as THREE.Points).visible = true;
                    }
                    return;
                }

                try {
                    // Parse OBJ content
                    const blob = new Blob([objContent], { type: 'text/plain' });
                    const url = URL.createObjectURL(blob);
                    console.log('Loading OBJ from blob URL...');
                    
                    this.objLoader.load(
                        url,
                        (object: THREE.Group) => {
                            // Center the mesh using the same center as point cloud
                            const box = new THREE.Box3().setFromObject(object);
                            const center = box.getCenter(new THREE.Vector3());
                            object.position.sub(center);
                            
                            // Parse vertex colors from OBJ content
                            // OBJ format: v x y z r g b (colors in 0-1 range)
                            const vertexColorsMap = new Map<number, [number, number, number]>();
                            const lines = objContent.split('\n');
                            let vertexIndex = 0;
                            for (const line of lines) {
                                const trimmed = line.trim();
                                if (trimmed.startsWith('v ') && !trimmed.startsWith('vn ') && !trimmed.startsWith('vt ')) {
                                    const parts = trimmed.split(/\s+/);
                                    if (parts.length >= 7) {
                                        // Has color: v x y z r g b
                                        const r = parseFloat(parts[4]);
                                        const g = parseFloat(parts[5]);
                                        const b = parseFloat(parts[6]);
                                        vertexColorsMap.set(vertexIndex, [r, g, b]);
                                    } else if (parts.length >= 4) {
                                        // No color: v x y z - use default gray
                                        vertexColorsMap.set(vertexIndex, [0.5, 0.5, 0.5]);
                                    }
                                    vertexIndex++;
                                }
                            }
                            
                            // Apply smooth material to mesh and fix potential issues
                            object.traverse((child) => {
                                if (child instanceof THREE.Mesh) {
                                    // Check if geometry has vertex colors from OBJLoader
                                    let hasVertexColors = child.geometry && 
                                        child.geometry.attributes.color && 
                                        child.geometry.attributes.color.count > 0;
                                    
                                    // If OBJLoader didn't parse colors but we have them, add them manually
                                    if (!hasVertexColors && vertexColorsMap.size > 0 && child.geometry) {
                                        const positionAttr = child.geometry.attributes.position;
                                        if (positionAttr) {
                                            // Create color array - OBJLoader should preserve vertex order
                                            const colorArray = new Float32Array(positionAttr.count * 3);
                                            for (let i = 0; i < positionAttr.count; i++) {
                                                if (vertexColorsMap.has(i)) {
                                                    const [r, g, b] = vertexColorsMap.get(i)!;
                                                    colorArray[i * 3] = r;
                                                    colorArray[i * 3 + 1] = g;
                                                    colorArray[i * 3 + 2] = b;
                                                } else {
                                                    // Use default gray if color not found
                                                    colorArray[i * 3] = 0.5;
                                                    colorArray[i * 3 + 1] = 0.5;
                                                    colorArray[i * 3 + 2] = 0.5;
                                                }
                                            }
                                            
                                            child.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colorArray, 3));
                                            hasVertexColors = true;
                                            console.log(`✅ Manually added vertex colors to mesh (${vertexColorsMap.size} colors)`);
                                        }
                                    }
                                    
                                    // Use smooth material with lighting - enable vertex colors if available
                                    child.material = new THREE.MeshStandardMaterial({
                                        color: hasVertexColors ? 0xffffff : 0x888888, // White if using vertex colors, gray otherwise
                                        flatShading: false, // Smooth shading
                                        side: THREE.DoubleSide,
                                        metalness: 0.1,
                                        roughness: 0.7,
                                        transparent: false, // Fully opaque for solid closed mesh
                                        opacity: 1.0, // Fully opaque
                                        wireframe: false,
                                        vertexColors: hasVertexColors // Enable vertex colors if available
                                    });
                                    
                                    // Ensure geometry is properly set up
                                    if (child.geometry) {
                                        child.geometry.computeVertexNormals();
                                        
                                        // Log color information for debugging
                                        if (hasVertexColors) {
                                            console.log('✅ Mesh has vertex colors enabled');
                                            if (child.geometry.attributes.color) {
                                                console.log(`  Color attribute count: ${child.geometry.attributes.color.count}`);
                                            }
                                        } else {
                                            console.log('⚠️ Mesh has no vertex colors - using default gray');
                                        }
                                        
                                        // Check if we need to flip faces (if mesh appears inside-out)
                                        // Try computing tangents for better lighting
                                        if (child.geometry.attributes.normal) {
                                            // Normals are already computed
                                        }
                                    }
                                    
                                    child.castShadow = true;
                                    child.receiveShadow = true;
                                }
                            });
                            
                            this.meshObject = object;
                            this.scene.add(object);
                            console.log('✅ Smooth mesh loaded and rendered');
                            console.log('Mesh center:', center);
                            console.log('Point cloud center:', this.pointCloudCenter);
                            
                            // DON'T hide point cloud - the mesh is just a supporting structure
                            // The point cloud shows the actual room details (chairs, tables, walls)
                            // The mesh from Delaunay triangulation is a convex surface that hides details
                            if (this.pointCloud !== undefined) {
                                console.log('Keeping point cloud visible - it shows room details');
                                (this.pointCloud as THREE.Points).visible = true;
                            }
                            
                            // Hide the mesh since it obscures the room details
                            // TODO: In the future, implement proper surface reconstruction (Poisson, etc.)
                            object.visible = false;
                            console.log('⚠️ Hiding mesh - Delaunay triangulation creates convex surface that hides room details');
                            
                            // Clean up blob URL
                            URL.revokeObjectURL(url);
                        },
                        undefined,
                        (error: unknown) => {
                            console.error('❌ Error loading mesh OBJ:', error);
                            // Keep point cloud visible if mesh fails to load
                            if (this.pointCloud !== undefined) {
                                (this.pointCloud as THREE.Points).visible = true;
                            }
                            URL.revokeObjectURL(url);
                        }
                    );
                } catch (error) {
                    console.error('❌ Error parsing mesh:', error);
                    // Keep point cloud visible if mesh parsing fails
                    if (this.pointCloud !== undefined) {
                        (this.pointCloud as THREE.Points).visible = true;
                    }
                }
            },
            error: (error) => {
                // If mesh fails to load, keep point cloud visible
                console.log('Mesh not available (this is OK if room not loaded yet)');
                if (this.pointCloud !== undefined) {
                    (this.pointCloud as THREE.Points).visible = true;
                }
            }
        });
    }
}

