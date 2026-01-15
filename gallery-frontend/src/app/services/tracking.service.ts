import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, interval, switchMap, startWith } from 'rxjs';

export interface TrackingPosition {
    globalId: number;
    cameraId: string;
    frameIdx: number;
    timestamp: string;
    xGround?: number;
    yGround?: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    confidence: number;
}

export interface PathPoint {
    position: {
        x: number;
        y: number;
        z: number;
    };
    timestamp: string;
}

export interface TrackingPath {
    globalId: number;
    cameraId: string;
    id: string;
    individualId: string;
    points: PathPoint[];
    startTime: string;
    endTime: string;
    firstSeenFrame: number;
    lastSeenFrame: number;
    numDetections: number;
}

export interface ActiveTrack {
    globalId: number;
    latestPosition: {
        xGround: number;
        yGround: number;
        timestamp: string;
    };
}

@Injectable({ providedIn: 'root' })
export class TrackingService {
    private baseUrl = 'http://localhost:5067/api';

    constructor(private http: HttpClient) { }

    getRecentPositions(limit: number = 1000): Observable<TrackingPosition[]> {
        return this.http.get<TrackingPosition[]>(`${this.baseUrl}/tracking/positions?limit=${limit}`);
    }

    getAllTracks(): Observable<TrackingPath[]> {
        return this.http.get<TrackingPath[]>(`${this.baseUrl}/tracking/tracks`);
    }

    getTrackByGlobalId(globalId: number): Observable<TrackingPath> {
        return this.http.get<TrackingPath>(`${this.baseUrl}/tracking/tracks/${globalId}`);
    }

    getActiveTracks(seconds: number = 30): Observable<ActiveTrack[]> {
        return this.http.get<ActiveTrack[]>(`${this.baseUrl}/tracking/active?seconds=${seconds}`);
    }

    pollActiveTracks(intervalMs: number, seconds: number = 30): Observable<ActiveTrack[]> {
        return interval(intervalMs).pipe(
            startWith(0),
            switchMap(() => this.getActiveTracks(seconds))
        );
    }

    pollPositions(intervalMs: number, limit: number = 1000): Observable<TrackingPosition[]> {
        return interval(intervalMs).pipe(
            startWith(0),
            switchMap(() => this.getRecentPositions(limit))
        );
    }
}
