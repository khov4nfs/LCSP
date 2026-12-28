"""Synthetic PII and credential fixtures must be hidden by production native hooks."""
import json

import pytest
from langchain.agents.middleware import PIIMiddleware
from langchain_core.messages import HumanMessage

from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE


@pytest.mark.parametrize("field,value", [
    ("ho_ten", "Nguyễn Văn Mẫu"), ("dia_chi_nha", "25 Đường Ví Dụ, Hà Nội"),
    ("ngay_sinh", "1990-02-03"), ("so_cccd", "001090123456"),
    ("creditCardNumber", "4111111111111111"),
    ("customerName", "Nguyễn Văn Mẫu"), ("full_name", "Nguyễn Văn Mẫu"),
    ("homeAddress", "25 Đường Ví Dụ, Hà Nội"), ("date_of_birth", "1990-02-03"),
    ("cccd", "001090123456"), ("passportNumber", "B1234567"), ("bankAccountNumber", "123456789012"),
])
@pytest.mark.parametrize("wrapped", [False, True])
def test_named_personal_data_native_boundary(field, value, wrapped):
    source = f'{field} = "{value}"'
    text = json.dumps({"excerpt": source}, ensure_ascii=False) if wrapped else source
    state = {"messages": [HumanMessage(content=text)]}
    # Apply partial updates like the graph so scan metadata cannot replace message history.
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            state.update(guard.before_model(state, None) or {})
    safe = state["messages"][-1].content
    assert value not in safe
    if wrapped:
        assert field in json.loads(safe)["excerpt"]


@pytest.mark.parametrize("text,value", [
    ("Basic dXNlcjpleGFtcGxl", "dXNlcjpleGFtcGxl"),
    ("github_pat_" + "a" * 30, "github_pat_" + "a" * 30),
    ("https://example.test/file?X-Amz-Signature=synthetic_signature&part=1", "synthetic_signature"),
    ("https://example.test/file?sig=synthetic%2Bsignature&sv=2026", "synthetic%2Bsignature"),
    ("CCCD: 001090123456", "001090123456"),
    ("Hộ chiếu: B1234567", "B1234567"),
    ("Tài khoản ngân hàng: 123456789012", "123456789012"),
])
def test_additional_forms_native_boundary(text, value):
    state = {"messages": [HumanMessage(content=text)]}
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            state.update(guard.before_model(state, None) or {})
    assert value not in state["messages"][-1].content


def test_generic_source_metadata_survives_native_boundary():
    text = json.dumps({"name": "CustomerService", "address": "0x1234", "path": "src/customer.ts",
        "createdAt": "2026-12-12", "count": 123456789012, "sourceHash": "a" * 64, "snapshotToken": "snapshot_value_12345"})
    state = {"messages": [HumanMessage(content=text)]}
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            state.update(guard.before_model(state, None) or {})
    assert state["messages"][-1].content == text

def test_numeric_identifiers_block_before_disclosure_instead_of_breaking_json():
    from langchain.agents.middleware.pii import PIIDetectionError
    state = {"messages": [HumanMessage(content='{"cccd":1090123456,"count":1090123456}')]}
    with pytest.raises(PIIDetectionError):
        for guard in MODEL_GOVERNANCE_MIDDLEWARE:
            if isinstance(guard, PIIMiddleware):
                state.update(guard.before_model(state, None) or {})

def test_unicode_escaped_personal_source_literal_is_redacted():
    text = json.dumps({"excerpt": 'customerName = "Nguyễn Văn Mẫu"'})
    state = {"messages": [HumanMessage(content=text)]}
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            state.update(guard.before_model(state, None) or {})
    assert "Nguyễn Văn Mẫu" not in json.loads(state["messages"][-1].content)["excerpt"]

def test_basic_auth_description_is_not_a_credential():
    from middleware.additional_privacy import detect_additional_private_values
    assert detect_additional_private_values("Basic authentication is supported.") == []

@pytest.mark.asyncio
@pytest.mark.parametrize("surface", ["input", "tool", "output"])
@pytest.mark.parametrize("asynchronous", [False, True])
async def test_additional_privacy_sync_async_native_surfaces(surface, asynchronous):
    from langchain_core.messages import AIMessage, ToolMessage
    text = json.dumps({"excerpt": 'customerName = "Nguyễn Văn Mẫu"'}, ensure_ascii=False)
    if surface == "tool":
        messages = [AIMessage(content="", tool_calls=[{"id": "source", "name": "read_file", "args": {}}]),
                    ToolMessage(content=text, name="read_file", tool_call_id="source")]
    else:
        messages = [(AIMessage if surface == "output" else HumanMessage)(content=text)]
    state = {"messages": messages}
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            hook = (guard.aafter_model if surface == "output" else guard.abefore_model) if asynchronous else (
                guard.after_model if surface == "output" else guard.before_model)
            update = await hook(state, None) if asynchronous else hook(state, None)
            state.update(update or {})
    assert "Nguyễn Văn Mẫu" not in json.loads(state["messages"][-1].content)["excerpt"]


def test_native_agent_never_dispatches_numeric_personal_data():
    from langchain.agents import create_agent
    from langchain.agents.middleware.pii import PIIDetectionError
    from langchain_core.messages import AIMessage
    from test_assessment_root_agent import RootScriptedModel
    model = RootScriptedModel(responses=[AIMessage(content="not reached")])
    agent = create_agent(model=model, middleware=[
        item for item in MODEL_GOVERNANCE_MIDDLEWARE if isinstance(item, PIIMiddleware)])
    with pytest.raises(PIIDetectionError) as error:
        agent.invoke({"messages": [HumanMessage(content='{"identityNumber":1090123456}')]})
    assert model.prompts == []
    assert "1090123456" not in str(error.value)

def test_numeric_personal_guard_precedes_generic_card_redaction():
    from langchain.agents.middleware.pii import PIIDetectionError
    # A bank account can coincidentally pass Luhn; do not emit an unquoted JSON marker.
    state = {"messages": [HumanMessage(content='{"bankAccountNumber":4111111111111111}')]}
    with pytest.raises(PIIDetectionError):
        for guard in MODEL_GOVERNANCE_MIDDLEWARE:
            if isinstance(guard, PIIMiddleware):
                state.update(guard.before_model(state, None) or {})
