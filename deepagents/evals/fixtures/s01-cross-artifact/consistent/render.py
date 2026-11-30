def render(media, settings):
    if settings["mark_generated_media"]:
        return {"media": media, "generated": True}
    return {"media": media}
