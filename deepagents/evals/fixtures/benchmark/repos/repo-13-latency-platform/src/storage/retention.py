DEFAULT_RETENTION_DAYS = 365


def retention_days(settings, table_name):
    return settings.retention.get(table_name, DEFAULT_RETENTION_DAYS)
