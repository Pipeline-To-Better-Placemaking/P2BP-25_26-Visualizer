#!/usr/bin/env python3
"""
Generate sample PLY and XYZ files matching the EXACT format from the RPLidar scanner.
These can be used for testing the upload endpoints.
"""

import math

def generate_sample_ply(filename="sample_scanner_output.ply", num_points=1000):
    """
    Generate a PLY file matching the EXACT format from the current scanner.
    
    Format:
    - Header declares: x y z nx ny nz (but data writes intensity 3 times)
    - Data: x y z intensity intensity intensity (millimeters)
    - ASCII format 1.0
    """
    with open(filename, 'w') as f:
        # Write PLY header (matching scanner format)
        f.write('ply\n')
        f.write('format ascii 1.0\n')
        f.write('comment Produced using a Raspberry Pi 3d scanner\n')
        f.write('comment In PLY format with 360 scans at 4500 mm maximum distance using 2 lidar rotations\n')
        f.write('element vertex %08d\n' % num_points)
        f.write('property float x\n')
        f.write('property float y\n')
        f.write('property float z\n')
        f.write('property float nx\n')  # Header says normals, but data is intensity
        f.write('property float ny\n')
        f.write('property float nz\n')
        f.write('element face 0\n')
        f.write('property list uchar float vertex_indices\n')
        f.write('end_header\n')
        
        # Generate sample 3D points (simulating a room scan)
        # Units: millimeters (will be converted to cm by parser)
        for i in range(num_points):
            # Simulate a room: 4m x 4m x 2.5m (4000mm x 4000mm x 2500mm)
            # Create points on walls, floor, and some obstacles
            angle = (i / num_points) * 2 * math.pi
            radius = 1500 + 500 * math.sin(angle * 3)  # Varying distance
            
            x = radius * math.cos(angle)  # mm
            y = radius * math.sin(angle)  # mm
            z = 100 + (i % 100) * 20  # Floor to ceiling, mm
            
            # Intensity values (150 is default from scanner)
            intensity = 150
            if i % 50 == 0:
                intensity = 200  # Some variation
            
            # Write data line: x y z intensity intensity intensity
            # Note: Header declares nx ny nz, but data writes intensity 3 times
            f.write(f'{x:.3f} {y:.3f} {z:.3f} {intensity} {intensity} {intensity}\r\n')
    
    print(f"Generated sample PLY file: {filename} ({num_points} points)")

def generate_sample_xyz(filename_prefix="sample_scanner_output", num_points=1000):
    """
    Generate XYZ files matching the EXACT format from the legacy scanner.
    
    Format:
    - No header, raw data
    - Data: x y z intensity intensity intensity (millimeters)
    - Two files: _points_a.xyz (front hemisphere) and _points_b.xyz (back hemisphere)
    """
    file_a = f"{filename_prefix}_points_a.xyz"
    file_b = f"{filename_prefix}_points_b.xyz"
    
    with open(file_a, 'w') as f_a, open(file_b, 'w') as f_b:
        for i in range(num_points):
            # Simulate a room scan
            angle = (i / num_points) * 2 * math.pi
            radius = 1500 + 500 * math.sin(angle * 3)
            
            x = radius * math.cos(angle)  # mm
            y = radius * math.sin(angle)  # mm
            z = 100 + (i % 100) * 20  # mm
            
            intensity = 150
            if i % 50 == 0:
                intensity = 200
            
            # Split into front (0-180°) and back (180-360°) hemispheres
            lidar_angle = angle % (2 * math.pi)
            if lidar_angle <= math.pi/2 or lidar_angle >= 3*math.pi/2:
                # Front hemisphere -> file A
                f_a.write(f'{x:.3f} {y:.3f} {z:.3f} {intensity} {intensity} {intensity}\n')
            else:
                # Back hemisphere -> file B
                f_b.write(f'{x:.3f} {y:.3f} {z:.3f} {intensity} {intensity} {intensity}\n')
    
    print(f"Generated sample XYZ files: {file_a} and {file_b}")

if __name__ == "__main__":
    print("Generating sample scanner output files...")
    print()
    generate_sample_ply("sample_scanner_output.ply", num_points=5000)
    print()
    generate_sample_xyz("sample_scanner_output", num_points=5000)
    print()
    print("✅ Sample files generated!")
    print("   - sample_scanner_output.ply (current scanner format)")
    print("   - sample_scanner_output_points_a.xyz (legacy scanner format)")
    print("   - sample_scanner_output_points_b.xyz (legacy scanner format)")
    print()
    print("You can test these with:")
    print("   curl -X POST -F 'file=@sample_scanner_output.ply' http://localhost:5067/api/upload/ply")
    print("   curl -X POST -F 'fileA=@sample_scanner_output_points_a.xyz' -F 'fileB=@sample_scanner_output_points_b.xyz' http://localhost:5067/api/upload/xyz")
