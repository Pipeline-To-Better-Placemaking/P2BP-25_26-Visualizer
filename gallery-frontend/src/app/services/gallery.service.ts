import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class GalleryService {
    private baseUrl = 'http://localhost:5067/api';

    constructor(private http: HttpClient) { }

    getRoom(): Observable<any> {
        return this.http.get<any>(`${this.baseUrl}/room`);
    }

    getLidar(): Observable<any[]> {
        return this.http.get<any[]>(`${this.baseUrl}/lidar`);
    }

    getLidar3D(): Observable<any[]> {
        // Add cache-busting parameter to prevent browser caching
        const timestamp = new Date().getTime();
        return this.http.get<any[]>(`${this.baseUrl}/lidar/3d?t=${timestamp}`, {
            headers: {
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Pragma': 'no-cache',
                'Expires': '0'
            }
        });
    }

    getChanges(): Observable<any[]> {
        return this.http.get<any[]>(`${this.baseUrl}/changes`);
    }

    getGeometry(): Observable<any> {
        return this.http.get<any>(`${this.baseUrl}/geometry/room`);
    }

    calculateGeometry(points: any[]): Observable<any> {
        return this.http.post<any>(`${this.baseUrl}/geometry/calculate`, points);
    }

    uploadObjFile(formData: FormData): Observable<any> {
        return this.http.post<any>(`${this.baseUrl}/upload/obj`, formData, {
            reportProgress: true,
            observe: 'body'
        });
    }

    getPaths(): Observable<any[]> {
        return this.http.get<any[]>(`${this.baseUrl}/paths`);
    }

    getPathTimeline(id: string): Observable<any> {
        return this.http.get<any>(`${this.baseUrl}/paths/${id}/timeline`);
    }

    recordPath(individualId: string, points: any[]): Observable<any> {
        return this.http.post<any>(`${this.baseUrl}/paths`, {
            individualId,
            points
        });
    }

    exportPointCloudForGrasshopper(): Observable<string> {
        return this.http.get(`${this.baseUrl}/grasshopper/pointcloud`, { responseType: 'text' });
    }

    exportGeometryForGrasshopper(): Observable<any> {
        return this.http.get<any>(`${this.baseUrl}/grasshopper/geometry`);
    }

    // Stanford Dataset methods
    getStanfordAreas(): Observable<string[]> {
        return this.http.get<string[]>(`${this.baseUrl}/stanford/areas`);
    }

    getStanfordRooms(area: string): Observable<string[]> {
        return this.http.get<string[]>(`${this.baseUrl}/stanford/rooms?area=${encodeURIComponent(area)}`);
    }

    loadStanfordRoom(area: string, room: string, downsample: number = 1, maxPoints: number = 500000): Observable<any> {
        return this.http.get<any>(`${this.baseUrl}/stanford/load?area=${encodeURIComponent(area)}&room=${encodeURIComponent(room)}&downsample=${downsample}&maxPoints=${maxPoints}`);
    }

    loadStanfordActive(area: string, room: string, downsample: number = 1, maxPoints: number = 500000): Observable<any> {
        // Parameters should be in POST body, not query string
        // For very large loads (maxPoints=0), increase timeout to 10 minutes
        const timeout = maxPoints === 0 ? 600000 : 300000; // 10 min for unlimited, 5 min for limited
        return this.http.post<any>(`${this.baseUrl}/stanford/load-active`, {
            area: area,
            room: room,
            downsample: downsample,
            maxPoints: maxPoints
        }, {
            timeout: timeout
        });
    }

    getCurrentRoom(): Observable<any> {
        return this.http.get<any>(`${this.baseUrl}/stanford/current-room`);
    }

    getStanfordAnnotations(area: string, room: string): Observable<string[]> {
        return this.http.get<string[]>(`${this.baseUrl}/stanford/annotations?area=${encodeURIComponent(area)}&room=${encodeURIComponent(room)}`);
    }

    getMesh(): Observable<string> {
        return this.http.post(`${this.baseUrl}/geometry/mesh`, null, { responseType: 'text' });
    }

    // Scanner/XYZ file upload methods
    uploadXyzFile(fileA: File, fileB?: File, options?: { sensorId?: string; units?: 'mm' | 'm' }): Observable<any> {
        const formData = new FormData();
        formData.append('fileA', fileA);
        if (fileB) {
            formData.append('fileB', fileB);
        }
        if (options?.sensorId) {
            formData.append('sensorId', options.sensorId);
        }
        if (options?.units) {
            formData.append('units', options.units);
        }
        return this.http.post<any>(`${this.baseUrl}/upload/xyz`, formData, {
            reportProgress: true,
            observe: 'body'
        });
    }

    uploadScannerData(points: any[], sensorId?: string): Observable<any> {
        return this.http.post<any>(`${this.baseUrl}/scanner/upload`, {
            Points: points,
            SensorId: sensorId || 'rplidar',
            ConvertFromMillimeters: true
        });
    }
}



