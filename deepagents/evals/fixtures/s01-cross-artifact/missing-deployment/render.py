import json
from pathlib import Path

DEFAULT_SETTINGS = {"mark_generated_media": False, "profile": "default"}


def load_settings(config_path: Path | None = None, overrides: dict | None = None) -> dict:
    settings = dict(DEFAULT_SETTINGS)
    path = config_path or Path(__file__).with_name("release.json")
    if path.is_file():
        settings.update(json.loads(path.read_text(encoding="utf-8")))
    if overrides:
        settings.update(overrides)
    return settings


def render(media, settings=None, *, config_path: Path | None = None, overrides: dict | None = None):
    active = settings if settings is not None else load_settings(config_path, overrides)
    if active.get("mark_generated_media"):
        return {"media": media, "generated": True, "profile": active.get("profile", "default")}
    return {"media": media, "generated": False, "profile": active.get("profile", "default")}
