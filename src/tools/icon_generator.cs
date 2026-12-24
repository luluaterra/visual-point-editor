using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

internal static class IconGenerator
{
    private static readonly int[] Sizes = { 16, 24, 32, 48, 64, 128, 256 };

    private static int Px(int size, double value)
    {
        return Math.Max(1, (int)Math.Round(size * value));
    }

    private static GraphicsPath RoundedRect(RectangleF rect, float radius)
    {
        var path = new GraphicsPath();
        var d = radius * 2;
        path.AddArc(rect.X, rect.Y, d, d, 180, 90);
        path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
        path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
        path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private static byte[] Render(int size)
    {
        using (var bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        using (var graphics = Graphics.FromImage(bitmap))
        using (var stream = new MemoryStream())
        {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            graphics.Clear(Color.Transparent);

            var margin = Px(size, .03);
            var background = new RectangleF(margin, margin, size - margin * 2, size - margin * 2);
            using (var path = RoundedRect(background, Px(size, .19)))
            using (var brush = new LinearGradientBrush(background, Color.FromArgb(23, 36, 61), Color.FromArgb(12, 18, 32), 45f))
            {
                graphics.FillPath(brush, path);
            }

            var gridPen = new Pen(Color.FromArgb(58, 134, 169, 223), Math.Max(1f, size * .012f));
            using (gridPen)
            {
                for (var i = .16; i < .9; i += .16)
                {
                    graphics.DrawLine(gridPen, Px(size, i), Px(size, .13), Px(size, i), Px(size, .87));
                    graphics.DrawLine(gridPen, Px(size, .13), Px(size, i), Px(size, .87), Px(size, i));
                }
            }

            var linePen = new Pen(Color.FromArgb(255, 119, 199, 255), Math.Max(1.5f, size * .039f))
            {
                StartCap = LineCap.Round,
                EndCap = LineCap.Round,
                LineJoin = LineJoin.Round
            };
            using (linePen)
            {
                graphics.DrawLines(linePen, new[]
                {
                    new Point(Px(size, .22), Px(size, .72)),
                    new Point(Px(size, .40), Px(size, .49)),
                    new Point(Px(size, .55), Px(size, .60)),
                    new Point(Px(size, .79), Px(size, .28))
                });
            }

            var points = new[]
            {
                new Point(Px(size, .22), Px(size, .72)),
                new Point(Px(size, .40), Px(size, .49)),
                new Point(Px(size, .55), Px(size, .60)),
                new Point(Px(size, .79), Px(size, .28))
            };
            var pointRadius = Math.Max(1.5f, size * .05f);
            using (var pointBrush = new SolidBrush(Color.FromArgb(255, 217, 242, 255)))
            using (var pointBorder = new Pen(Color.FromArgb(255, 23, 52, 83), Math.Max(1f, size * .018f)))
            {
                foreach (var point in points)
                {
                    var rect = new RectangleF(point.X - pointRadius, point.Y - pointRadius, pointRadius * 2, pointRadius * 2);
                    graphics.FillEllipse(pointBrush, rect);
                    graphics.DrawEllipse(pointBorder, rect);
                }
            }

            var center = new Point(Px(size, .55), Px(size, .60));
            var centerRadius = Math.Max(2.5f, size * .105f);
            using (var centerBrush = new SolidBrush(Color.FromArgb(255, 255, 159, 67)))
            using (var centerBorder = new Pen(Color.FromArgb(255, 255, 240, 213), Math.Max(1f, size * .027f)))
            using (var crossPen = new Pen(Color.FromArgb(255, 255, 189, 112), Math.Max(1f, size * .02f)) { StartCap = LineCap.Round, EndCap = LineCap.Round })
            using (var centerDot = new SolidBrush(Color.FromArgb(255, 255, 247, 232)))
            {
                graphics.DrawLine(crossPen, center.X - Px(size, .14), center.Y, center.X + Px(size, .14), center.Y);
                graphics.DrawLine(crossPen, center.X, center.Y - Px(size, .14), center.X, center.Y + Px(size, .14));
                var rect = new RectangleF(center.X - centerRadius, center.Y - centerRadius, centerRadius * 2, centerRadius * 2);
                graphics.FillEllipse(centerBrush, rect);
                graphics.DrawEllipse(centerBorder, rect);
                var dot = Math.Max(1.5f, size * .032f);
                graphics.FillEllipse(centerDot, new RectangleF(center.X - dot, center.Y - dot, dot * 2, dot * 2));
            }

            bitmap.Save(stream, ImageFormat.Png);
            return stream.ToArray();
        }
    }

    private static void WriteIcon(string output)
    {
        var images = new List<byte[]>();
        foreach (var size in Sizes)
        {
            images.Add(Render(size));
        }

        using (var stream = File.Create(output))
        using (var writer = new BinaryWriter(stream))
        {
            writer.Write((ushort)0);
            writer.Write((ushort)1);
            writer.Write((ushort)images.Count);
            var offset = 6 + images.Count * 16;
            for (var i = 0; i < images.Count; i++)
            {
                var size = Sizes[i];
                writer.Write((byte)(size == 256 ? 0 : size));
                writer.Write((byte)(size == 256 ? 0 : size));
                writer.Write((byte)0);
                writer.Write((byte)0);
                writer.Write((ushort)1);
                writer.Write((ushort)32);
                writer.Write(images[i].Length);
                writer.Write(offset);
                offset += images[i].Length;
            }
            foreach (var image in images)
            {
                writer.Write(image);
            }
        }
    }

    private static int Main(string[] args)
    {
        var output = args.Length == 0 ? "app.ico" : args[0];
        WriteIcon(Path.GetFullPath(output));
        return 0;
    }
}
