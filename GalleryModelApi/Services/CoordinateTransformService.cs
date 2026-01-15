using GalleryModelApi.Models;
using Microsoft.Extensions.Configuration;

namespace GalleryModelApi.Services;

public class CoordinateTransformService
{
    private readonly IConfiguration _configuration;

    public CoordinateTransformService(IConfiguration configuration)
    {
        _configuration = configuration;
    }

    public Point3D TransformCameraToLidar(double xGround, double yGround)
    {
        var offsetX = _configuration.GetValue<double>("Tracking:OffsetX");
        var offsetY = _configuration.GetValue<double>("Tracking:OffsetY");
        var offsetZ = _configuration.GetValue<double>("Tracking:OffsetZ");
        var rotationAngle = _configuration.GetValue<double>("Tracking:RotationAngle");
        var scaleX = _configuration.GetValue<double>("Tracking:ScaleX");
        var scaleZ = _configuration.GetValue<double>("Tracking:ScaleZ");

        // Apply scaling
        var scaledX = xGround * scaleX;
        var scaledZ = yGround * scaleZ;

        // Apply rotation (around Y-axis, in degrees)
        var angleRad = rotationAngle * Math.PI / 180.0;
        var cos = Math.Cos(angleRad);
        var sin = Math.Sin(angleRad);
        var rotatedX = scaledX * cos - scaledZ * sin;
        var rotatedZ = scaledX * sin + scaledZ * cos;

        // Apply offset
        return new Point3D
        {
            X = rotatedX + offsetX,
            Y = offsetY, // Height offset
            Z = rotatedZ + offsetZ
        };
    }

    public object GetConfiguration()
    {
        return new
        {
            OffsetX = _configuration.GetValue<double>("Tracking:OffsetX"),
            OffsetY = _configuration.GetValue<double>("Tracking:OffsetY"),
            OffsetZ = _configuration.GetValue<double>("Tracking:OffsetZ"),
            RotationAngle = _configuration.GetValue<double>("Tracking:RotationAngle"),
            ScaleX = _configuration.GetValue<double>("Tracking:ScaleX"),
            ScaleZ = _configuration.GetValue<double>("Tracking:ScaleZ")
        };
    }

    public object TestTransformation(double x, double y)
    {
        var result = TransformCameraToLidar(x, y);
        return new
        {
            Input = new { X = x, Y = y },
            Output = result,
            Config = GetConfiguration()
        };
    }
}
