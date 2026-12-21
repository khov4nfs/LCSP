"""Regression fixtures for Graphify's exported call graph contract."""
import pytest

from tools.common.capabilities.platform.graphify_trace import trace_static_calls

ROOT = "/workspace/repositories"


def node(key, file, label):
    return {"id": key, "source_file": file, "label": label}


def edge(source, target, relation="calls", **kwargs):
    return {"source": source, "target": target, "relation": relation, **kwargs}


def graph():
    return {"nodes": [node("a", "api/main.py", "run()"), node("b", "model/service.py", "predict()"),
                      node("c", "model/sdk.py", "invoke()"), node("d", "api/types.py", "Type"),
                      node("e", "another/service.py", "predict()")],
            "links": [edge("b", "a", _src="a", _tgt="b"), edge("b", "c", "indirect_call"),
                      edge("b", "d", "method"), edge("c", "b"), edge("e", "d", "imports")]}


def trace(raw, **kwargs):
    return trace_static_calls(raw, root=ROOT, source_path="model/service.py", symbol="predict", **kwargs)


def test_pinned_path_and_original_direction():
    result = trace(graph())
    assert result == {"status": "CANDIDATES", "callers": ["api/main.py:run", "model/sdk.py:invoke"],
                      "callees": ["model/sdk.py:invoke"], "truncated": False}


def test_absolute_source_path_normalizes_only_inside_root():
    raw = graph()
    raw["nodes"][1]["source_file"] = ROOT + "/model/service.py"
    assert trace(raw)["status"] == "CANDIDATES"
    raw["nodes"][1]["source_file"] = "/etc/model/service.py"
    assert trace(raw)["status"] == "NO_MATCH"


def test_same_path_duplicate_symbol_is_ambiguous():
    raw = graph()
    raw["nodes"].append(node("dup", "model/service.py", "predict()"))
    assert trace(raw)["status"] == "AMBIGUOUS"


def test_outside_source_and_runtime_paths_not_returned():
    raw = graph()
    raw["nodes"].extend([node("x", "../secret.py", "read"), node("y", "api/.lcsp/agent/state.py", "state")])
    raw["links"].extend([edge("b", "x"), edge("b", "y")])
    result = trace(raw)
    assert result["callees"] == ["model/sdk.py:invoke"]
    assert result["truncated"]


def test_limit_reports_partial_coverage():
    raw = graph()
    raw["nodes"].append(node("extra", "api/extra.py", "call"))
    raw["links"].append(edge("b", "extra"))
    result = trace(raw, limit=1)
    assert len(result["callees"]) == 1
    assert result["truncated"]


def test_depth_reports_unvisited_edges():
    raw = graph()
    raw["nodes"].append(node("extra", "api/extra.py", "call"))
    raw["links"].append(edge("c", "extra"))
    assert trace(raw, depth=1)["truncated"]
    assert "api/extra.py:call" in trace(raw, depth=2)["callees"]


@pytest.mark.parametrize("path", ["../x.py", "/etc/x.py", "api/.lcsp/x.py"])
def test_invalid_target_rejected(path):
    with pytest.raises(ValueError):
        trace_static_calls(graph(), root=ROOT, source_path=path, symbol="predict")


def test_class_method_dot_labels_and_scoped_external_truncation():
    raw = {
        "nodes": [
            {"id": "api_ds_list", "label": "DatasetListApi", "source_file": "api/ds.py"},
            {"id": "api_ds_list_get", "label": ".get()", "source_file": "api/ds.py"},
            {"id": "api_ds_item", "label": "DatasetApi", "source_file": "api/ds.py"},
            {"id": "api_ds_item_get", "label": ".get()", "source_file": "api/ds.py"},
            {"id": "svc_get", "label": "get_datasets()", "source_file": "api/svc.py"},
            {"id": "other_fn", "label": "helper()", "source_file": "api/other.py"},
        ],
        "links": [
            {"source": "api_ds_list_get", "target": "svc_get", "relation": "calls"},
            # External stdlib call on an unrelated node must not poison DatasetListApi.get trace.
            {"source": "other_fn", "target": "stdlib_len", "relation": "calls"},
        ],
    }
    res = trace_static_calls(raw, root=ROOT, source_path="api/ds.py", symbol="DatasetListApi.get")
    assert res["status"] == "CANDIDATES"
    assert res["callees"] == ["api/svc.py:get_datasets"]
    assert res["truncated"] is False
    # Bare "get" remains ambiguous across DatasetListApi.get and DatasetApi.get.
    amb = trace_static_calls(raw, root=ROOT, source_path="api/ds.py", symbol="get")
    assert amb["status"] == "AMBIGUOUS"
