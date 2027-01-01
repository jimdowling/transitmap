import os
import shutil
import tempfile
from pathlib import Path

from cluster_lines import install
import download_landmateriet
from download_landmateriet import MANIFEST

ROOT = Path(__file__).resolve().parent
NAME = "transitmap"
# Resources/transitmap holds the repository; the app runs from its own folder.
APP_DIR = "transitmap-app"


def upload_imagery(ds, files):
    folder = "Resources/landmateriet"
    if not ds.exists(folder):
        ds.mkdir(folder)

    def complete(remote, size):
        attrs = ds.get(remote)["attributes"]
        return not attrs.get("underConstruction") and attrs["size"] == size

    for i, (path, (size, _)) in enumerate(files.items(), 1):
        remote = f"{folder}/{path.name}"
        if ds.exists(remote) and complete(remote, size):
            continue
        print(f"Uploading {i}/{len(files)}: {path.name}", flush=True)
        ds.upload(str(path), folder, overwrite=True)
        if not complete(remote, size):
            raise IOError(f"Incomplete Hopsworks upload: {remote}")
    ds.upload(str(MANIFEST), folder, overwrite=True)


def upload_city(ds):
    path = ROOT / "city3d/stockholm.zip"
    if not path.is_file():
        print("No city3d/stockholm.zip: see Build the 3D city in README.md.")
        return
    folder = "Resources"
    for part in ("transitmap", "city3d"):
        folder = f"{folder}/{part}"
        if not ds.exists(folder):
            ds.mkdir(folder)
    remote = f"{folder}/{path.name}"
    mount = os.getenv("HOPSFS_DIR_PATH")
    if mount and path == (Path(mount) / remote).resolve():
        return  # This checkout is Resources/transitmap: the archive is in place.
    ds.upload(str(path), folder, overwrite=True)
    size = ds.get(remote)["attributes"]["size"]
    if size != path.stat().st_size:
        raise IOError(f"Incomplete Hopsworks upload: {remote}")


def check_photos():
    # The app reads the photos in place from Resources/transitmap/landmateriet.
    # Sizes only: download_landmateriet.py checks SHA-256 when it fetches.
    for path, (size, _) in download_landmateriet.sheets().items():
        if not path.is_file() or path.stat().st_size != size:
            raise SystemExit(
                f"Missing or incomplete: {path}. Run python download_landmateriet.py first."
            )


def deploy(project):
    ds = project.get_dataset_api()
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / APP_DIR
        src = ROOT / "app"
        folder.mkdir()
        for module in src.glob("*.py"):
            shutil.copy2(module, folder)
        shutil.copy2(src / "event_engine.so", folder)
        shutil.copytree(src / "static", folder / "static")
        ds.upload(str(folder), "Resources", overwrite=True)
    apps = project.get_app_api()
    app = apps.get_app(NAME)
    if app is None or not app.sign_identity:
        app = apps.create_app(
            name=NAME,
            app_kind="CUSTOM",
            app_path=f"Resources/{APP_DIR}/main.py",
            environment=NAME,
            entrypoint_command="python main.py",
            app_port=8080,
            memory=4096,
            cores=2,
            db_access=True,
            sign_identity=True,
            overwrite=app is not None,
            idle_scale_to_zero=False,
            readiness_probe_path="/health",
        )
    # On Hopsworks where app.run() from a shared folder is refused (403, 130118),
    # deploy with the CLI instead:
    #   hops app deploy transitmap <app dir> --env <env> --replace --check api/stations
    if app.serving:
        app.redeploy()
    else:
        app.run()
    print(app.app_url)


def main():
    if (
        not (ROOT / "app/event_engine.so").is_file()
        or not (ROOT / "app/static/vendor/leaflet.js").is_file()
    ):
        raise SystemExit("Run bash build.sh first.")
    check_photos()
    import hopsworks

    from register_whisper import register

    project = hopsworks.login()
    project.get_dataset_api().upload(
        str(ROOT / "cluster_lines.py"), "Resources", overwrite=True
    )
    upload_city(project.get_dataset_api())
    install(project)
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


if __name__ == "__main__":
    main()
