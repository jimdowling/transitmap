import shutil
import tempfile
from pathlib import Path

ROOT = Path(__file__).parent
NAME = "transitmap"


def deploy(project):
    ds = project.get_dataset_api()
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / NAME
        src = ROOT / "app"
        if (
            not (src / "event_engine.so").is_file()
            or not (src / "static/vendor/leaflet.js").is_file()
        ):
            raise RuntimeError("Run build.sh first")
        folder.mkdir()
        for module in src.glob("*.py"):
            shutil.copy2(module, folder)
        shutil.copy2(src / "event_engine.so", folder)
        shutil.copytree(src / "static", folder / "static")
        ds.upload(str(folder), "Resources", overwrite=True)
    apps = project.get_app_api()
    app = apps.get_app(NAME)
    if app is None:
        app = apps.create_app(
            name=NAME,
            app_kind="CUSTOM",
            app_path="Resources/transitmap/main.py",
            environment=NAME,
            entrypoint_command="python main.py",
            app_port=8080,
            memory=8192,
            cores=4,
            db_access=True,
            idle_scale_to_zero=False,
            readiness_probe_path="/health",
        )
    if app.serving:
        app.redeploy()
    else:
        app.run()
    print(app.app_url)


if __name__ == "__main__":
    import hopsworks

    from register_whisper import register

    project = hopsworks.login()
    register(project)
    envs = project.get_environment_api()
    if envs.get_environment(NAME) is None:
        project.get_dataset_api().upload(
            str(ROOT / "app-requirements.txt"), "Resources", overwrite=True
        )
        env = envs.create_environment(NAME, base_environment_name="python-app-pipeline")
        env.install_requirements(
            "Resources/app-requirements.txt", await_installation=True
        )
    deploy(project)
