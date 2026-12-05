"""Controlled RunPod Mega 53 hybrid canary verification script."""
import argparse
import json
import os
import time
import urllib.request

EXPECTED_STEMS = ["lead-vocal", "back-vocal", "bass", "drums", "guitar", "keys", "other"]


def api_request(method: str, url: str, api_key: str, payload=None, timeout: int = 30):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def verify_capabilities(endpoint_id: str, api_key: str, expected_rev: str, request_fn=api_request):
    base = f"https://api.runpod.ai/v2/{endpoint_id}"
    health = request_fn("GET", f"{base}/health", api_key, None, 15)
    cap_resp = request_fn(
        "POST",
        f"{base}/runsync",
        api_key,
        {"input": {"action": "capabilities"}},
        60,
    )
    output = cap_resp.get("output") or cap_resp
    sep = output.get("separator") or {}
    rev = str(sep.get("imageRevision") or "")
    if expected_rev and not rev.startswith(expected_rev):
        raise AssertionError(f"Expected imageRevision starting with {expected_rev}, got {rev}")
    if not sep.get("mega53Enabled"):
        raise AssertionError("Canary worker reports ENABLE_MEGA53=false")
    supported = set(sep.get("mega53SupportedStems") or [])
    missing = [s for s in EXPECTED_STEMS if s not in supported]
    if missing:
        raise AssertionError(f"Canary missing Mega 53 stems: {missing}")
    return {"health": health, "separator": sep}


def run_canary_job(
    endpoint_id: str,
    api_key: str,
    input_url: str,
    upload_urls: dict,
    poll_timeout_s: int = 420,
    request_fn=api_request,
    sleep_fn=time.sleep,
):
    base = f"https://api.runpod.ai/v2/{endpoint_id}"
    queued = request_fn(
        "POST",
        f"{base}/run",
        api_key,
        {
            "input": {
                "inputUrl": input_url,
                "stems": EXPECTED_STEMS,
                "uploadUrls": upload_urls,
                "engine": "mega53",
                "mode": "quality",
            }
        },
        30,
    )
    job_id = queued["id"]
    deadline = time.time() + poll_timeout_s
    while True:
        status_resp = request_fn("GET", f"{base}/status/{job_id}", api_key, None, 20)
        status = str(status_resp.get("status", "")).upper()
        if status == "COMPLETED":
            out = status_resp.get("output") or {}
            sep = out.get("separator") or {}
            calibration = sep.get("calibration") or {}
            if calibration.get("drumSource") != "demucs":
                raise AssertionError(f"Expected drumSource='demucs', got {calibration.get('drumSource')}")
            if not calibration.get("vocalGain"):
                raise AssertionError("Expected calibrated vocalGain telemetry")
            health_after = request_fn("GET", f"{base}/health", api_key, None, 15)
            return {"jobId": job_id, "output": out, "healthAfter": health_after}
        if status in ("FAILED", "CANCELLED"):
            raise RuntimeError(f"Canary job {job_id} ended with {status}: {status_resp.get('error')}")
        if time.time() >= deadline:
            raise TimeoutError(f"Canary job {job_id} timed out after {poll_timeout_s}s")
        sleep_fn(4)


def main():
    parser = argparse.ArgumentParser(description="Verify MixForge RunPod Mega 53 canary endpoint.")
    parser.add_argument("--endpoint-id", default=os.getenv("RUNPOD_CANARY_ENDPOINT_ID", ""))
    parser.add_argument("--expected-revision", default="9d96e6d")
    parser.add_argument("--input-url", default="")
    parser.add_argument("--upload-urls-json", default="")
    args = parser.parse_args()

    api_key = os.getenv("RUNPOD_CANARY_API_KEY") or os.getenv("RUNPOD_API_KEY", "")
    if not args.endpoint_id or not api_key:
        raise SystemExit("Set RUNPOD_CANARY_ENDPOINT_ID and RUNPOD_API_KEY before running.")

    summary = verify_capabilities(args.endpoint_id, api_key, args.expected_revision)
    if args.input_url and args.upload_urls_json:
        with open(args.upload_urls_json, "r", encoding="utf-8") as fh:
            upload_urls = json.load(fh)
        summary["job"] = run_canary_job(args.endpoint_id, api_key, args.input_url, upload_urls)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
