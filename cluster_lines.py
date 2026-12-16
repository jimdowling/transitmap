"""Maintain the line layout of recently materialized Delta partitions."""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo


def install(project):
    api = project.get_job_api()
    name = "sl_departures_cluster_lines"
    job = api.get_job(name)
    if job is None:
        config = api.get_configuration("PYSPARK")
        config["appPath"] = f"/Projects/{project.name}/Resources/cluster_lines.py"
        config["environmentName"] = "spark-feature-pipeline"
        job = api.create_job(name=name, config=config)
    if not job.job_schedule:
        job.schedule(cron_expression="0 15 4 ? * * *")
    return job


def optimize():
    import hopsworks
    from pyspark.sql import SparkSession

    spark = SparkSession.builder.getOrCreate()
    spark.conf.set("spark.databricks.delta.optimize.maxFileSize", "8388608")
    fs = hopsworks.login().get_feature_store()
    day = datetime.now(ZoneInfo("Europe/Stockholm")).date() - timedelta(days=4)
    for group in fs.get_feature_groups("sl_departures"):
        if group.version in (3, 4):
            metrics = group.optimize(
                strategy="zorder",
                columns=["line"],
                where=f"service_date >= '{day:%Y%m%d}'",
            )
            print(group.name, group.version, metrics)


if __name__ == "__main__":
    optimize()
