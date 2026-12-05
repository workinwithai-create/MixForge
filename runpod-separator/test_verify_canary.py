import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_canary  # noqa: E402


class TestVerifyCanary(unittest.TestCase):
    def test_verify_capabilities_passes_and_validates_stems(self):
        calls = []

        def fake_req(method, url, _key, payload=None, _timeout=30):
            calls.append((method, url, payload))
            if url.endswith("/health"):
                return {"workers": {"idle": 0, "ready": 0, "running": 0}}
            return {
                "output": {
                    "ok": True,
                    "separator": {
                        "imageRevision": "9d96e6d6a6c6f43c77dd8003bbed7e49bfe35be7",
                        "mega53Enabled": True,
                        "mega53SupportedStems": verify_canary.EXPECTED_STEMS,
                    },
                }
            }

        res = verify_canary.verify_capabilities("ep-canary", "rk_test", "9d96e6d", request_fn=fake_req)
        self.assertEqual(res["health"]["workers"]["idle"], 0)
        self.assertEqual(res["separator"]["imageRevision"][:7], "9d96e6d")
        self.assertEqual(len(calls), 2)

    def test_verify_capabilities_fails_when_mega53_disabled(self):
        def fake_req(_m, url, _k, _p=None, _t=30):
            if url.endswith("/health"):
                return {"workers": {"idle": 0}}
            return {"output": {"separator": {"imageRevision": "9d96e6d", "mega53Enabled": False}}}

        with self.assertRaises(AssertionError):
            verify_canary.verify_capabilities("ep-canary", "rk_test", "9d96e6d", request_fn=fake_req)

    def test_run_canary_job_verifies_demucs_drums_and_vocal_gain(self):
        statuses = iter([
            {"status": "IN_PROGRESS"},
            {
                "status": "COMPLETED",
                "output": {
                    "separator": {
                        "calibration": {"drumSource": "demucs", "vocalGain": 0.55455}
                    }
                },
            },
        ])

        def fake_req(_m, url, _k, _p=None, _t=30):
            if url.endswith("/run"):
                return {"id": "job-123"}
            if url.endswith("/health"):
                return {"workers": {"idle": 0, "running": 0}}
            return next(statuses)

        out = verify_canary.run_canary_job(
            "ep-canary",
            "rk_test",
            "https://example.test/mix.wav",
            {s: f"https://example.test/{s}.wav" for s in verify_canary.EXPECTED_STEMS},
            request_fn=fake_req,
            sleep_fn=lambda _s: None,
        )
        self.assertEqual(out["jobId"], "job-123")
        self.assertEqual(out["healthAfter"]["workers"]["idle"], 0)


if __name__ == "__main__":
    unittest.main()
