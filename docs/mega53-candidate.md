# Mega 53 candidate — MixForge replacement track

Founder reported three stems with audible bleed. The current forensic code selects at most three categories; the worker and Edge API collapse guitar and keys into other. Do not promote this branch as a production replacement yet.

## Source and licensing
Official release: https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/tag/v1.0.21
Checkpoint and YAML SHA-256 are pinned in mega53.py, matching the GitHub release asset digests.
Inference source commit: a939b38dcf606c6e444aadacd133ef741e4df507. Compatibility must be tested before building an image.
Author's MIT weight declaration (with training-data warranty disclaimer): https://github.com/ZFTurbo/Music-Source-Separation-Training/issues/245
Upstream output categories overlap. The model is an experimental broad detector, not 53 mutually exclusive tracks; use specialist models where they win the listening test. See https://sg.mvsep.com/algorithms/135 (hosted model differs from public checkpoint).

## Candidate interface
Set ENABLE_MEGA53=true only on a candidate worker with separately installed, compatible inference environment and verified model assets. Explicit engine=mega53 opts into the candidate. Existing default stays unchanged until a benchmark wins.
Requested outputs: vocals OR lead-vocal/back-vocal; bass; drums; guitar; keys; other. Residual is input minus selected estimates, not full instrumental; it is not proof of low leakage. No aggregate and child vocals in same reconstruction.
The actual worker image, Edge API and browser routing are still pending. Never silently fall back to Demucs when the explicit candidate fails.

## Next executable gates
1. Build a pinned GPU candidate image using an inference-only upstream dependency set; no unreviewed training/GUI packages. 16–24 GB GPU initially, scale-to-zero; no new paid endpoint without cost verification. ASUS has 12 GB VRAM and limited free disk; check actual inference memory.
2. Compare same songs against current separator. Obtain true source tracks or licensed benchmark mixtures; don't call prior separated stems ground truth. Compare isolation, musical detail, artifacts, time alignment, residual energy, runtime and cost. Provide playable WAV/FLAC A/B. 
3. Expand Edge/API/UI stem taxonomy, job ownership, cost limits and storage handling; preserve canonical legacy jobs. Model returns 53 overlapping estimates; only upload requested mutually exclusive groups and retain residual. Avoid quota accounting bypass.
4. Extend existing app-timeline-analysis.js, app-targeted-repair.js and API listening pass to each isolated track; align actual audio excerpts with timestamped measurements. Use confidence and evidence, audition non-destructive local repair, re-measure; avoid changing intentional musical choices. Clipping already baked in cannot be guaranteed repaired. Wrong pitch/timing needs reference notes/beat and artist review.
5. Deploy to existing RunPod endpoint only after image, worker, Edge, UI and audio-quality verification, with immutable previous image rollback. Keep min workers 0 and don't depend on founder ASUS for customers.

