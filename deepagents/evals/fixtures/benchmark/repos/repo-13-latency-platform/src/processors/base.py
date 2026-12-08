from src.processors.http import post_json


class Processor:
    name = "base"

    def __init__(self, config):
        self.config = config

    def call(self, path, body):
        return post_json(self.config.base_url + path, body, token=self.config.token)

    def erase(self, patient_id):
        return self.call("/subjects/erase", {"subject": patient_id})
