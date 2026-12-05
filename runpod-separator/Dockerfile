FROM runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04

WORKDIR /app

ARG PRELOAD_MELBAND=false
ARG PRELOAD_MEGA53=false
ARG BUILD_REVISION=unknown
ARG MEGA53_UPSTREAM_COMMIT=a939b38dcf606c6e444aadacd133ef741e4df507
ARG MEGA53_CHECKPOINT_SHA256=c62820893bbf86d4e734f966bd142d9157cfc8bb8e79e9d8f9ea553f3ff3519f
ARG MEGA53_CONFIG_SHA256=7e198062a251587088adb91215a4f44ab59e67bd62fcc805cf54d6e7dfc51103

ENV ENABLE_MELBAND=false \
    ENABLE_MEGA53=false \
    SEPARATION_ENGINE=demucs \
    DEMUCS_MODEL=htdemucs \
    MELBAND_MODEL=melband-roformer-kim-vocals \
    MELBAND_ROFORMER_MODELS_PATH=/opt/mixforge/models \
    MELBAND_CHECKPOINT_SHA256=87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e \
    MELBAND_PRELOADED=${PRELOAD_MELBAND} \
    MEGA53_PRELOADED=${PRELOAD_MEGA53} \
    MEGA53_ROOT=/opt/mega53 \
    MEGA53_ASSETS=/opt/mega53-assets \
    MEGA53_PYTHON=/opt/mega53-venv/bin/python \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True \
    MIXFORGE_SEPARATOR_REVISION=${BUILD_REVISION}

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 curl git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY runpod-separator/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --retries 8 --timeout 120 -r requirements.txt \
    && python -m demucs --help >/dev/null \
    && melband-roformer-infer --help >/dev/null \
    && melband-roformer-download --help >/dev/null

RUN mkdir -p "$MELBAND_ROFORMER_MODELS_PATH" \
    && if [ "$PRELOAD_MELBAND" = "true" ]; then \
         melband-roformer-download \
           --model "$MELBAND_MODEL" \
           --output-dir "$MELBAND_ROFORMER_MODELS_PATH"; \
         test "$(sha256sum "$MELBAND_ROFORMER_MODELS_PATH/$MELBAND_MODEL/MelBandRoformer.ckpt" | awk '{print $1}')" = "$MELBAND_CHECKPOINT_SHA256"; \
       fi

RUN if [ "$PRELOAD_MEGA53" = "true" ]; then \
      git clone https://github.com/ZFTurbo/Music-Source-Separation-Training.git "$MEGA53_ROOT" \
      && git -C "$MEGA53_ROOT" checkout "$MEGA53_UPSTREAM_COMMIT" \
      && python -m venv --system-site-packages /opt/mega53-venv \
      && "$MEGA53_PYTHON" -m pip install --no-cache-dir --retries 8 --timeout 120 \
           pyyaml==6.0.2 ml-collections==0.1.1 omegaconf==2.3.0 einops==0.8.0 \
           beartype==0.19.0 rotary-embedding-torch==0.8.6 soundfile==0.12.1 scipy==1.14.1 tqdm==4.67.1 librosa==0.10.2.post1 \
      && mkdir -p "$MEGA53_ASSETS" \
      && curl -fsSL --retry 5 --retry-delay 5 -o "$MEGA53_ASSETS/mvsep_mega_model_bs_roformer_53_stems.yaml" "https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.21/mvsep_mega_model_bs_roformer_53_stems.yaml" \
      && curl -fsSL --retry 5 --retry-delay 5 -o "$MEGA53_ASSETS/mvsep_mega_model_bs_roformer_53_stems_v1.ckpt" "https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.21/mvsep_mega_model_bs_roformer_53_stems_v1.ckpt" \
      && test "$(sha256sum "$MEGA53_ASSETS/mvsep_mega_model_bs_roformer_53_stems.yaml" | awk '{print $1}')" = "$MEGA53_CONFIG_SHA256" \
      && test "$(sha256sum "$MEGA53_ASSETS/mvsep_mega_model_bs_roformer_53_stems_v1.ckpt" | awk '{print $1}')" = "$MEGA53_CHECKPOINT_SHA256" \
      && PYTHONPATH="$MEGA53_ROOT" "$MEGA53_PYTHON" -c "from models.bs_roformer import BSRoformer; from utils.model_utils import demix; from utils.settings import get_model_from_config; print('Mega53 runtime import OK')"; \
    fi

COPY runpod-separator/handler.py ./handler.py
COPY runpod-separator/mega53.py ./mega53.py
COPY runpod-separator/mega53_infer.py ./mega53_infer.py

CMD ["python", "-u", "handler.py"]
