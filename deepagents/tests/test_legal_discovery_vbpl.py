"""VBPL adapter: read-only effect-status and content-hash checks against the recorded gateway document."""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path

import pytest

from tools.legal.discovery.adapters.vbpl import GATEWAY_DOC_URL, VbplAdapter
from tools.legal.discovery.http_client import SourceRejectedError

FIXTURE = json.loads((Path(__file__).resolve().parent / "fixtures" / "legal_discovery" / "vbpl_document.json").read_text(encoding="utf-8"))
GATEWAY_ID = "5469b4b0-e982-11f1-a8a2-ef59769cc750"
DOC_REF = f"https://vbpl.vn/van-ban/chi-tiet/thong-tu-quy-dinh-ve-quan-trac-va-canh-bao-phong-xa-moi-truong--{GATEWAY_ID}"
GATEWAY_URL = GATEWAY_DOC_URL.format(document_id=GATEWAY_ID)


class FakeClient:
    def __init__(self, payload: dict | Exception) -> None:
        self._payload = payload
        self.urls: list[str] = []

    def get(self, url: str, *, expected_content_types: tuple[str, ...]) -> bytes:
        self.urls.append(url)
        if isinstance(self._payload, Exception):
            raise self._payload
        return json.dumps(self._payload, ensure_ascii=False).encode("utf-8")


def test_check_update_returns_the_effect_status_from_the_gateway_document() -> None:
    client = FakeClient(FIXTURE)
    observation = VbplAdapter(client).check_update(DOC_REF)
    assert observation.effect_status == "Còn hiệu lực"
    assert client.urls == [GATEWAY_URL]


def test_check_update_content_hash_has_the_contract_shape() -> None:
    observation = VbplAdapter(FakeClient(FIXTURE)).check_update(DOC_REF)
    assert re.fullmatch(r"sha256:[a-f0-9]{64}", observation.content_sha256)


def test_check_update_hash_is_stable_for_the_same_document_fetched_twice() -> None:
    adapter = VbplAdapter(FakeClient(FIXTURE))
    assert adapter.check_update(DOC_REF).content_sha256 == adapter.check_update(DOC_REF).content_sha256


def test_check_update_hash_changes_when_the_document_text_changes() -> None:
    changed = copy.deepcopy(FIXTURE)
    changed["data"]["documentContent"]["content"] += "<p>Điều mới được bổ sung.</p>"
    before = VbplAdapter(FakeClient(FIXTURE)).check_update(DOC_REF)
    after = VbplAdapter(FakeClient(changed)).check_update(DOC_REF)
    assert before.content_sha256 != after.content_sha256


def test_check_update_ignores_markup_only_changes() -> None:
    reformatted = copy.deepcopy(FIXTURE)
    reformatted["data"]["documentContent"]["content"] = "<div>" + reformatted["data"]["documentContent"]["content"] + "</div>"
    before = VbplAdapter(FakeClient(FIXTURE)).check_update(DOC_REF)
    after = VbplAdapter(FakeClient(reformatted)).check_update(DOC_REF)
    assert before.content_sha256 == after.content_sha256


def test_check_update_reports_a_changed_effect_status() -> None:
    expired = copy.deepcopy(FIXTURE)
    expired["data"]["effStatus"] = {"id": "x", "name": "Hết hiệu lực toàn bộ", "code": "HHLTB"}
    assert VbplAdapter(FakeClient(expired)).check_update(DOC_REF).effect_status == "Hết hiệu lực toàn bộ"


def test_check_update_rejects_a_source_url_outside_vbpl() -> None:
    with pytest.raises(SourceRejectedError) as raised:
        VbplAdapter(FakeClient(FIXTURE)).check_update(f"https://evil.example/van-ban/chi-tiet/x--{GATEWAY_ID}")
    assert raised.value.code == "VBPL_REF_INVALID"


def test_check_update_rejects_a_reference_without_a_gateway_id() -> None:
    with pytest.raises(SourceRejectedError) as raised:
        VbplAdapter(FakeClient(FIXTURE)).check_update("https://vbpl.vn/van-ban/chi-tiet/thong-tu-khong-co-id")
    assert raised.value.code == "VBPL_REF_INVALID"


def test_check_update_rejects_a_document_without_an_effect_status() -> None:
    broken = copy.deepcopy(FIXTURE)
    del broken["data"]["effStatus"]
    with pytest.raises(SourceRejectedError) as raised:
        VbplAdapter(FakeClient(broken)).check_update(DOC_REF)
    assert raised.value.code == "VBPL_EFFECT_STATUS_MISSING"


def test_check_update_rejects_a_response_that_is_not_a_document() -> None:
    with pytest.raises(SourceRejectedError) as raised:
        VbplAdapter(FakeClient({"data": "nope"})).check_update(DOC_REF)
    assert raised.value.code == "VBPL_RESPONSE_INVALID"


def test_discover_is_unsupported_because_no_stable_listing_exists() -> None:
    with pytest.raises(SourceRejectedError) as raised:
        VbplAdapter(FakeClient(FIXTURE)).discover(None)
    assert raised.value.code == "VBPL_DISCOVERY_UNSUPPORTED"
