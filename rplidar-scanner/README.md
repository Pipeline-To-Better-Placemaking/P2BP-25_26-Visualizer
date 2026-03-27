# RPLidar 3D Scanner - Integrated with P2BP-25_26-Visualizer

This code was written by Chris Martin and has been modified to run on a Raspberry Pi. It has only been tested on a Raspberry Pi 3 but should work on other versions.

## Integration with Visualizer

This scanner is now integrated with the P2BP-25_26-Visualizer system for automatic point cloud upload and visualization.

### Key Features
- **Automatic Upload**: Scans are automatically uploaded to the Visualizer API after completion
- **XYZ Format**: Outputs `.xyz` files (instead of PLY) for seamless integration
- **Two Hemisphere Files**: Creates `{filename}_points_a.xyz` and `{filename}_points_b.xyz` files
- **Retry Logic**: Upload script includes automatic retry for network failures
- **Configurable**: Easy configuration via `config_visualizer.json`

### Quick Start

1. **Configure Visualizer API URL**:
   Edit `config_visualizer.json`:
   ```json
   {
     "apiUrl": "http://localhost:5067/api",
     "sensorId": "rplidar-001",
     "autoUpload": true
   }
   ```
   - For Jetson deployment, change `apiUrl` to the Jetson's IP address
   - Example: `"apiUrl": "http://192.168.1.100:5067/api"`

2. **Run a Scan**:
   ```bash
   cd web_scanner
   python3 3d_scanner_frontend.py
   ```
   Or use the web interface at `http://<pi-ip-address>:5000`

3. **Automatic Upload**:
   - If `autoUpload: true`, the scan will automatically upload after completion
   - Check Visualizer frontend to see the new point cloud

### Manual Upload

If auto-upload is disabled or you want to upload manually:
```bash
python3 upload_to_visualizer.py <filename_prefix> [--api-url URL] [--sensor-id ID]
```

Example:
```bash
python3 upload_to_visualizer.py 2024_01_20_10.30.00 --api-url http://192.168.1.100:5067/api
```

### Configuration

See `config_visualizer.json` for all configuration options:
- `apiUrl`: Visualizer API URL
- `sensorId`: Unique scanner identifier
- `scansDir`: Directory for scan files (default: `scans`)
- `autoUpload`: Enable/disable automatic upload (default: `true`)
- `deleteAfterUpload`: Delete files after successful upload (default: `false`)

## Original Scanner Documentation

The main scanning program is called `area_3d_scanner_web.py`. You can run it via the web interface by running `3d_scanner_frontend.py` or it will run standalone.
The web interface uses port 5000

Motor information

Uses a TMC2209 v3.0
Enable TMC2209(pin 1) to RPi GPIO24 (pin 18),
Direction TMC2209(pin8) to RPi GPIO23 (pin 16),
M1 TMC2209(pin 2) to RPi GPIO7 (pin 26),
M2 TMC2209(pin 3) to RPi GPIO25 (pin 22),
step TMC2209(pin 7) to RPi GPIO18 (pin 12)

Once you have it connected, run pi_stepper_test.py. Looking from the top, the scanner should rotate clockwise one full turn and then anitclockwise. The angle shown in the pi_stepper_test isn't from the angle sensor. Even after a few tests, the motor should remain cool. Adjust the current limit on the TMC2209 if the motor or driver gets too hot.  

Sensor information
The angle sensor is on the spi bus 0, device 0
It uses 
GPIO ports 10 (pin 19) MOSI (which is set to 1 for readonly mode)
GPIO port 9 (pin 21) MISO, 
GPIO port11 (pin 23) SPIO Clock,
GPIO 8 (pin 24) for CE (active low) 
Run raspi-config to enable the SPI bus
Once you have connected the sensor run the pi_angle_sensor_test.py. It will show you the sensor readout. Move the scanner slowly by hand. Remember it will rotate 8 times for one complete revolution of the scanner.
Sensor note 
If you scan a square room and the image doesn't come out square or the calculated and measured angles are way out when scanning, then even if the sensor looks like it is working it isn't. The magnet has to be centred with very little wobble and must be VERY close to the sensor to work.
