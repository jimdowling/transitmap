from pathlib import Path
from threading import Lock

import numpy as np
from faster_whisper import WhisperModel

lock = Lock()
model = None


def transcribe(project, pcm, language):
    global model
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    samples -= samples.mean()
    peak = float(np.abs(samples).max())
    if peak < 0.0005:
        return ""
    samples *= min(40, 0.9 / peak)
    with lock:
        if model is None:
            artifact = project.get_model_registry().get_model(
                "transitmap_whisper_small", version=1
            )
            path = Path(artifact.download())
            model = WhisperModel(
                str(path),
                device="cpu",
                compute_type="int8",
                cpu_threads=4,
                local_files_only=True,
            )
        segments, _info = model.transcribe(
            samples,
            # Detect the language on the same encoder pass as transcription.
            language=language or "sv",
            multilingual=language is None,
            hotwords="Stockholm SL Odenplan Radiohuset Gullmarsplan T-Centralen Kungsan Kungsträdgården T-bana tunnelbana pendeltåg buss båt färja metro train bus",
            beam_size=3,
            temperature=0.0,
            condition_on_previous_text=False,
            vad_filter=False,
        )
        return " ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.8)[
            :240
        ]
