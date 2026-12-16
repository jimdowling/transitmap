import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

from huggingface_hub import snapshot_download

MODEL = "transitmap_whisper_small"
REPOSITORY = "Systran/faster-whisper-small"
REVISION = "536b0662742c02347bc0e980a01041f333bce120"


def register(project):
    registry = project.get_model_registry()
    existing = registry.get_model(MODEL, version=1)
    if existing:
        return existing
    snapshot = snapshot_download(
        REPOSITORY,
        revision=REVISION,
        allow_patterns=["*.json", "*.txt", "model.bin"],
    )
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "whisper"
        shutil.copytree(snapshot, path)
        model = registry.python.create_model(
            name=MODEL,
            description=f"Multilingual Whisper small for transit requests, {REPOSITORY}@{REVISION}",
        )
        model.save(str(path))
        return model


if __name__ == "__main__":
    import hopsworks

    print(register(hopsworks.login()).version)
