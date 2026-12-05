"""Opt-in Mega 53 candidate. No network downloads during customer inference."""
import hashlib
import os
import shutil
import subprocess
from pathlib import Path

CHECKPOINT = "mvsep_mega_model_bs_roformer_53_stems_v1.ckpt"
CONFIG = "mvsep_mega_model_bs_roformer_53_stems.yaml"
CHECKPOINT_SHA256 = "c62820893bbf86d4e734f966bd142d9157cfc8bb8e79e9d8f9ea553f3ff3519f"
CONFIG_SHA256 = "7e198062a251587088adb91215a4f44ab59e67bd62fcc805cf54d6e7dfc51103"
UPSTREAM_COMMIT = "a939b38dcf606c6e444aadacd133ef741e4df507"
# Upstream config calls the aggregate vocal head "vocal", not "vocals".
STEM_HEADS = {"vocals": "vocal", "bass": "bass", "drums": "drums",
              "guitar": "guitar", "keys": "keys", "lead-vocal": "lead-vocal",
              "back-vocal": "back-vocal"}
SUPPORTED = frozenset(STEM_HEADS) | {"other"}

def validate_requested(stems):
    if not stems or len(stems) != len(set(stems)) or not set(stems) <= SUPPORTED:
        raise ValueError("Unsupported or duplicate Mega 53 stem")
    if "vocals" in stems and {"lead-vocal", "back-vocal"} & set(stems):
        raise ValueError("Choose aggregate vocals OR lead/backing vocals, not both")
    if "other" in stems and not (
        {"bass", "drums"} <= set(stems)
        and ("vocals" in stems or {"lead-vocal", "back-vocal"} <= set(stems))
    ):
        raise ValueError("Residual requires bass, drums and complete vocal selection")
    return list(stems)

def verify_asset(path, expected):
    with path.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != expected:
        raise RuntimeError(f"Mega 53 asset checksum mismatch: {path.name}")

def residual(source, inputs, destination):
    # Float output avoids silently clipping a difference signal.
    command = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(source)]
    for path in inputs:
        command.extend(["-i", str(path)])
    # Explicit polarity inversion: amix may treat signed weights as magnitudes.
    filters = [f"[{i}:a]volume=-1[s{i}]" for i in range(1, len(inputs)+1)]
    mix_inputs = "[0:a]" + "".join(f"[s{i}]" for i in range(1, len(inputs)+1))
    filters.append(f"{mix_inputs}amix=inputs={len(inputs)+1}:normalize=0:duration=first[out]")
    command.extend(["-filter_complex", ";".join(filters), "-map", "[out]",
                    "-c:a", "pcm_f32le", str(destination)])
    subprocess.run(command, check=True, timeout=180)

def separate(source, output_dir, stems):
    stems = validate_requested(stems)
    root = Path(os.environ.get("MEGA53_ROOT", "/opt/mega53"))
    assets = Path(os.environ.get("MEGA53_ASSETS", "/opt/mega53-assets"))
    config, checkpoint = assets / CONFIG, assets / CHECKPOINT
    verify_asset(config, CONFIG_SHA256)
    verify_asset(checkpoint, CHECKPOINT_SHA256)
    input_dir = output_dir / "input"
    raw_dir = output_dir / "raw"
    input_dir.mkdir(parents=True)
    raw_dir.mkdir()
    staged = input_dir / "source.wav"
    shutil.copy2(source, staged)
    python = os.environ.get("MEGA53_PYTHON", "/opt/mega53-venv/bin/python")
    subprocess.run([python, str(root / "inference.py"),
                    "--model_type", "bs_roformer", "--config_path", str(config),
                    "--start_check_point", str(checkpoint), "--input_folder", str(input_dir),
                    "--store_dir", str(raw_dir), "--pcm_type", "FLOAT",
                    "--filename_template", "{instr}"], cwd=root, check=True, timeout=1800)
    outputs = {}
    for stem in stems:
        if stem == "other":
            continue
        path = raw_dir / (STEM_HEADS[stem] + ".wav")
        if not path.is_file() or path.stat().st_size <= 44:
            raise RuntimeError(f"Missing Mega 53 output: {stem}")
        outputs[stem] = path
    if "other" in stems:
        path = output_dir / "other.wav"
        residual(source, list(outputs.values()), path)
        outputs["other"] = path
    return outputs

