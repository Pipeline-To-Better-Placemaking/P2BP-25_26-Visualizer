import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class GalleryService {
  private baseUrl = 'http://localhost:5000/api';

  constructor(private http: HttpClient) { }

  getRoom(): Observable<any> {
    return this.http.get(`${this.baseUrl}/room`);
  }

  getLidar(): Observable<any[]> {
    return this.http.get<any[]>(`${this.baseUrl}/lidar`);
  }

  getChanges(): Observable<any[]> {
    return this.http.get<any[]>(`${this.baseUrl}/changes`);
  }
}

