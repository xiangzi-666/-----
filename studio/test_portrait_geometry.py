import json
import unittest

from portrait_geometry import (
    CANVAS_HEIGHT,
    CANVAS_WIDTH,
    CROP_X,
    OUTPUT_HEIGHT,
    OUTPUT_WIDTH,
    SCALE,
    build_filter,
    portrait_window,
    probe_payload,
    validate_source,
    verify_output,
)


class PortraitWindowTest(unittest.TestCase):
    def test_constants_are_frozen_baseline(self):
        self.assertEqual((CANVAS_WIDTH, CANVAS_HEIGHT), (320, 180))
        self.assertEqual(SCALE, 8)
        self.assertEqual(CROP_X, 875)
        self.assertEqual((OUTPUT_WIDTH, OUTPUT_HEIGHT), (810, 1440))
        self.assertIn("scale=2560:1440:flags=neighbor", build_filter())
        self.assertIn("crop=810:1440:875:0", build_filter())

    def test_window_matches_audit_derivation(self):
        window = portrait_window(320, 180)
        self.assertAlmostEqual(window["visible"]["left"], 109.375)
        self.assertAlmostEqual(window["visible"]["right"], 210.625)
        self.assertEqual(window["visible"]["top"], 0.0)
        self.assertEqual(window["visible"]["bottom"], 180.0)
        self.assertEqual(window["crop"]["x"], 875)

    def test_rejects_non_baseline_source(self):
        with self.assertRaises(ValueError):
            validate_source(810, 1440)
        with self.assertRaises(ValueError):
            portrait_window(1280, 720)


class ProbeTest(unittest.TestCase):
    def payload(self, **overrides):
        stream = {
            "codec_type": "video",
            "width": 810,
            "height": 1440,
            "avg_frame_rate": "30/1",
            "nb_frames": "540",
            "pix_fmt": "yuv420p",
            "sample_aspect_ratio": "1:1",
        }
        stream.update(overrides)
        return {"streams": [stream]}

    def test_parse_and_verify_good_output(self):
        info = probe_payload(self.payload())
        self.assertEqual((info["width"], info["height"]), (810, 1440))
        self.assertEqual(info["fps"], 30.0)
        self.assertEqual(info["frames"], 540)
        self.assertEqual(verify_output(self.payload(), 540)["frames"], 540)

    def test_verify_rejects_wrong_size_fps_or_frames(self):
        with self.assertRaises(ValueError):
            verify_output(self.payload(width=1080))
        with self.assertRaises(ValueError):
            verify_output(self.payload(avg_frame_rate="25/1"))
        with self.assertRaises(ValueError):
            verify_output(self.payload(), expected_frames=539)

    def test_rejects_missing_video_stream(self):
        with self.assertRaises(ValueError):
            probe_payload({"streams": []})


if __name__ == "__main__":
    unittest.main()
