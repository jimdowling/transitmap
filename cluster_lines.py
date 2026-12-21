"""Incrementally liquid-cluster the daily Delta materialization."""


def install(project):
    api = project.get_job_api()
    name = "sl_departures_cluster_lines"
    job = api.get_job(name)
    if job is None:
        config = api.get_configuration("PYSPARK")
        config["appPath"] = f"/Projects/{project.backing_name}/Resources/cluster_lines.py"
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
    for group in fs.get_feature_groups("sl_departures"):
        if not group.clustered_by:
            continue
        columns = group.get_clustering_columns()
        if columns != group.clustered_by:
            raise RuntimeError(
                f"Unexpected Delta clustering for v{group.version}: {columns}"
            )
        print(group.name, group.version, columns, group.optimize())


if __name__ == "__main__":
    optimize()
