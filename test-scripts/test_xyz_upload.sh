#!/bin/bash
echo "Testing XYZ upload pipeline..."
echo ""
echo "1. Uploading test file..."
RESPONSE=$(curl -s -X POST http://localhost:5067/api/upload/xyz \
  -F "fileA=@rplidar-scanner/test_scan_sample.xyz" \
  -F "sensorId=test-scanner")
echo "$RESPONSE" | python3 -m json.tool
echo ""
echo "2. Verifying data is accessible..."
POINT_COUNT=$(curl -s http://localhost:5067/api/lidar/3d | python3 -c "import sys,json; print(len(json.load(sys.stdin)))")
echo "✅ API has $POINT_COUNT points ready for display"
echo ""
echo "3. Frontend should now show the point cloud!"
echo "   - Open http://localhost:4200"
echo "   - Click 'Refresh Point Cloud' if needed"
