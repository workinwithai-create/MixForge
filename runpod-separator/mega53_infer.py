"""Pinned Mega 53 inference and calibrated family assembly (candidate)."""
import argparse
import sys
from pathlib import Path
import numpy as np
import soundfile as sf

def projection(target, estimate):
    a = np.asarray(target, dtype=np.float64).ravel()
    b = np.asarray(estimate, dtype=np.float64).ravel()
    energy = np.dot(b, b)
    return float(np.dot(a, b) / energy) if energy > 1e-12 else 0.0

def correlation(a, b):
    a = np.asarray(a, dtype=np.float64).ravel()
    b = np.asarray(b, dtype=np.float64).ravel()
    return float(np.dot(a,b) / max(np.linalg.norm(a)*np.linalg.norm(b), 1e-12))

def assemble(raw, requested, mix, drum_reference=None):
    # Aggregate vocal is an independent model estimate, NOT ground truth.
    # Only attenuate a clearly over-scaled, strongly correlated child family.
    vocal_sum = raw["lead-vocal"] + raw["back-vocal"]
    factor = projection(raw["vocal"], vocal_sum)
    confidence = correlation(raw["vocal"], vocal_sum)
    gain = float(np.clip(factor, .25, 1.0)) if confidence >= .85 and .25 <= factor < .90 else 1.0
    keys = raw["keys"]
    synth = raw["synth"]
    # Keep synth content not already represented by the coarse keys head.
    # This is a candidate overlap guard, not proof of independent sources.
    duplicate = float(np.clip(projection(synth, keys), 0.0, 1.0)) if correlation(synth, keys) > .65 else 0.0
    keys_combined = keys + synth - duplicate * keys
    groups = {"vocals":raw["vocal"], "lead-vocal":raw["lead-vocal"]*gain,
              "back-vocal":raw["back-vocal"]*gain, "bass":raw["bass"],
              "guitar":raw["guitar"], "keys":keys_combined,
              "drums":drum_reference if drum_reference is not None else raw["drums"]}
    result = {k:np.asarray(groups[k], dtype=np.float32) for k in requested if k != "other"}
    for name, array in result.items():
        if array.shape != mix.shape or not np.isfinite(array).all():
            raise ValueError(f"Invalid or misaligned stem: {name}")
    if "other" in requested:
        result["other"] = (mix.astype(np.float64) - sum(x.astype(np.float64) for x in result.values())).astype(np.float32)
    return result, {"vocalGain":gain, "vocalAggregateCorrelation":confidence,
                    "keysSynthOverlapCoefficient":duplicate, "drumSource":"demucs" if drum_reference is not None else "mega53"}

def main():
    p=argparse.ArgumentParser()
    for name in ["root","config","checkpoint","source","output"]:
        p.add_argument("--"+name,required=True)
    p.add_argument("--stems",nargs="+",required=True)
    p.add_argument("--drums")
    args=p.parse_args()
    sys.path.insert(0,args.root)
    import json, torch
    from utils.settings import get_model_from_config
    from utils.model_utils import demix, strip_compile_prefix
    model, config=get_model_from_config("bs_roformer",args.config)
    checkpoint=torch.load(args.checkpoint,map_location="cpu",weights_only=False)
    for key in ("state","state_dict","model_state_dict"):
        if isinstance(checkpoint,dict) and key in checkpoint:
            checkpoint=checkpoint[key]
    model.load_state_dict(strip_compile_prefix(checkpoint))
    del checkpoint
    config.inference.chunk_size=441000
    config.training.use_amp=True
    device=torch.device("cuda")
    model.to(device).eval()
    mix,sr=sf.read(args.source,dtype="float32",always_2d=True)
    if sr != 44100 or mix.shape[1] != 2:
        raise ValueError("Expected 44.1kHz stereo input")
    drum=None
    if args.drums:
        drum,drum_sr=sf.read(args.drums,dtype="float32",always_2d=True)
        if drum_sr!=sr or drum.shape!=mix.shape:
            raise ValueError("Drum reference is not sample aligned")
    with torch.inference_mode():
        raw={k:v.T.astype(np.float32) for k,v in demix(config,model,mix.T,device,model_type="bs_roformer",pbar=False).items()}
    stems, diagnostics=assemble(raw,args.stems,mix,drum)
    output=Path(args.output); output.mkdir(parents=True,exist_ok=True)
    for name,a in stems.items():
        sf.write(output/(name+".wav"),a,sr,subtype="FLOAT")
    (output/"calibration.json").write_text(json.dumps(diagnostics,indent=2))
    print(json.dumps(diagnostics))

if __name__=="__main__":main()
