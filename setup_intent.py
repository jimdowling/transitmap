from pathlib import Path

import hopsworks
from hsml.resources import PredictorResources, Resources
from hsml.scaling_config import PredictorScalingConfig

NAME = "transitintent"
REVISION = "989aa7980e4cf806f80c7fef2b1adb7bc71aa306"


def setup(project):
    serving = project.get_model_serving()
    models = serving.get_llm_models()["models"]
    if any(m["id"] != NAME for m in models):
        raise RuntimeError("Select an existing gateway model in Hopsworks.")
    deployment = serving.get_deployment(NAME)
    if deployment is None:
        registry = project.get_model_registry()
        model = registry.get_model("Qwen2_5_1_5B_Instruct", version=1)
        if model is None:
            model = registry.hf_download(
                "Qwen/Qwen2.5-1.5B-Instruct",
                selected_formats=["safetensors"],
                revision=REVISION,
            )
        deployment = model.deploy(
            name=NAME,
            description="Transit question parsing",
            knative_mode=False,
            config_file=str(Path(__file__).with_name("intent.yaml")),
            resources=PredictorResources(
                requests=Resources(cores=6, memory=12288, gpus=0),
                limits=Resources(cores=8, memory=16384, gpus=0),
            ),
            scaling_configuration=PredictorScalingConfig(
                min_instances=1, max_instances=1
            ),
            env_vars={"OMP_NUM_THREADS": "6"},
        )
    if not any(
        m["id"] == NAME and m["status"] == "RUNNING"
        for m in serving.get_llm_models()["models"]
    ):
        deployment.start(await_running=600)
    serving.set_llm_default_model({"source": "PROJECT", "id": NAME})


if __name__ == "__main__":
    setup(hopsworks.login())
