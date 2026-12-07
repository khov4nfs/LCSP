# Standalone provenance code has no AI invocation in this file.
from c2pa import Builder


def sign_manifest(manifest):
    return Builder(manifest)
