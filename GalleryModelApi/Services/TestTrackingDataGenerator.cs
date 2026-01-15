using GalleryModelApi.Models;
using IOPath = System.IO.Path;
using System.Text.Json;

namespace GalleryModelApi.Services;

public class TestTrackingDataGenerator
{
    public void GenerateTestData(List<LidarPoint3D> pointCloud, string hardwareProjectPath)
    {
        if (pointCloud.Count == 0)
            return;

        // Calculate room bounds from point cloud
        var minX = pointCloud.Min(p => p.X);
        var maxX = pointCloud.Max(p => p.X);
        var minY = pointCloud.Min(p => p.Y);
        var maxY = pointCloud.Max(p => p.Y);

        var width = maxX - minX;
        var depth = maxY - minY;
        var centerX = (minX + maxX) / 2;
        var centerY = (minY + maxY) / 2;

        // Generate test positions CSV
        var positionsCsv = IOPath.Combine(hardwareProjectPath, "positions.csv");
        GeneratePositionsCsv(positionsCsv, centerX, centerY, width, depth);

        // Generate test tracks JSON
        var tracksDir = IOPath.Combine(hardwareProjectPath, "tracks");
        Directory.CreateDirectory(tracksDir);
        GenerateTestTracks(tracksDir, centerX, centerY, width, depth);
    }

    private void GeneratePositionsCsv(string filePath, double centerX, double centerY, double width, double depth)
    {
        var lines = new List<string>
        {
            "global_id,camera_id,frame_idx,timestamp_iso,x_ground,y_ground,x1,y1,x2,y2,confidence"
        };

        var random = new Random();
        var numPersons = 3;
        var numFrames = 100;

        for (int frame = 0; frame < numFrames; frame++)
        {
            for (int personId = 0; personId < numPersons; personId++)
            {
                // Generate realistic movement pattern
                var angle = (frame * 0.1) + (personId * Math.PI * 2 / numPersons);
                var radius = Math.Min(width, depth) * 0.3;
                var x = centerX + radius * Math.Cos(angle) + random.NextDouble() * 50 - 25;
                var y = centerY + radius * Math.Sin(angle) + random.NextDouble() * 50 - 25;

                var timestamp = DateTime.UtcNow.AddSeconds(-numFrames + frame);

                lines.Add($"{personId},camera_{personId % 4},{frame},{timestamp:O},{x},{y},100,100,200,200,0.95");
            }
        }

        File.WriteAllLines(filePath, lines);
    }

    private void GenerateTestTracks(string tracksDir, double centerX, double centerY, double width, double depth)
    {
        var random = new Random();
        var numPersons = 3;
        var numFrames = 100;

        for (int personId = 0; personId < numPersons; personId++)
        {
            var positions = new List<object[]>();

            for (int frame = 0; frame < numFrames; frame++)
            {
                // Generate realistic movement pattern
                var angle = (frame * 0.1) + (personId * Math.PI * 2 / numPersons);
                var radius = Math.Min(width, depth) * 0.3;
                var x = centerX + radius * Math.Cos(angle) + random.NextDouble() * 50 - 25;
                var y = centerY + radius * Math.Sin(angle) + random.NextDouble() * 50 - 25;

                var timestamp = DateTime.UtcNow.AddSeconds(-numFrames + frame);

                positions.Add(new object[]
                {
                    frame,
                    timestamp.ToString("O"),
                    150.0 + random.NextDouble() * 50,
                    150.0 + random.NextDouble() * 50,
                    x,
                    y
                });
            }

            var track = new
            {
                global_id = personId,
                local_cam = $"camera_{personId % 4}",
                first_seen_frame = 0,
                last_seen_frame = numFrames - 1,
                positions = positions
            };

            var json = JsonSerializer.Serialize(track, new JsonSerializerOptions { WriteIndented = true });
            var filePath = IOPath.Combine(tracksDir, $"track_{personId}.json");
            File.WriteAllText(filePath, json);
        }
    }
}
