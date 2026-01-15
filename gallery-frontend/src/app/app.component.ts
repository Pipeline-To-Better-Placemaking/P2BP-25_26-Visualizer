import { Component } from '@angular/core';
import { GalleryViewComponent } from './components/gallery-view/gallery-view.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [GalleryViewComponent],
  template: '<app-gallery-view></app-gallery-view>',
  styles: []
})
export class AppComponent {
  title = '3D Lidar Visualization';
}
