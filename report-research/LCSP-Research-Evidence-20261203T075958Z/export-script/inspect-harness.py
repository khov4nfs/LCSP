"""Read the canonical instruction loader and write static current composition evidence."""
import hashlib
import json
import sys
from pathlib import Path

repo, output = (Path(arg) for arg in sys.argv[1:])
sys.path.insert(0, str(repo / "deepagents"))
from runtime_instruction_bundle import _load_registered_instruction_assets, production_runtime_bundle, instruction_content_digest
from harness_optimization.components import UNIFIED_ROOT_COMPONENTS, UNIFIED_PREPARATION_COMPONENTS
from model_routes_config import parse_model_routes
from model_policy import _PROVIDERS

baseline, release = _load_registered_instruction_assets()
current = production_runtime_bundle(fresh=True)
def bundle(value):
    return {
        "bundleId": value.bundle_id,
        "instructionContentSha256": instruction_content_digest(value),
        "approvalRevision": value.approval_revision,
        "entries": {
            key: {"text": entry.english_runtime, "sha256": hashlib.sha256(entry.english_runtime.encode()).hexdigest()}
            for key, entry in sorted(value.entries.items())
        },
    }

def component_ids(items):
    return [str(x) for x in items]

payload = {"baseline": bundle(baseline), "current": bundle(current), "release": release,
           "rootComponents": component_ids(UNIFIED_ROOT_COMPONENTS),
           "preparationComponents": component_ids(UNIFIED_PREPARATION_COMPONENTS)}
route_path = repo / "deepagents/config/model_routes.yaml"
routes, roles, fallbacks = parse_model_routes(route_path.read_text(), tuple(_PROVIDERS))
payload["modelRouteSource"] = {
    "status": "CURRENT_CHECKOUT_STATIC_ONLY",
    "sha256": hashlib.sha256(route_path.read_bytes()).hexdigest(),
    "routeIds": sorted(routes),
    "roles": roles,
    "fallbacks": fallbacks,
}
output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
