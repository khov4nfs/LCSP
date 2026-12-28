"""Native repository tools must be redacted before the next model turn."""
import json
from pathlib import Path
import pytest

from deepagents.backends import FilesystemBackend
from langchain.agents.middleware import PIIMiddleware
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver

from assessment_root.agent import create_assessment_root_agent
from assessment_root.tools import RootRun
from assessment_root.researcher import RESEARCHER_NAME
from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE
from test_assessment_root_agent import (
    ASSESSMENT, THREAD, EXECUTION, FakeClient, RootScriptedModel, _call, complete_root_messages,
)

EMAIL = "reviewer@example.com"
PHONE = "+1-202-555-0147"
LOCAL_PHONE = "0901234567"
SECRET = "synthetic_test_secret_1234567890"
PERSON_NAME = "Nguyễn Văn Mẫu"
PERSON_PASSPORT = "B1234567"
SOURCE = (
    f'email = "{EMAIL}"\nphone = "{PHONE}"\nphone_number = "{LOCAL_PHONE}"\n'
    f'api_key = "{SECRET}"\n'
    f'customerName = "{PERSON_NAME}"\npassportNumber = "{PERSON_PASSPORT}"\n'
    'retry_limit = 1234567890\ncreated_at = "2026-12-12"\n'
    'def recipient():\n    return email\n'
)


@pytest.mark.parametrize("delegated", [False, True], ids=["root", "researcher"])
def test_native_root_read_and_grep_hide_pii_before_model_without_rewriting_source(tmp_path: Path, delegated: bool):
    # Use production PII guards with a scripted model to inspect its actual native tool replies.
    governance = [item for item in MODEL_GOVERNANCE_MIDDLEWARE if isinstance(item, PIIMiddleware)]
    source = tmp_path / "contact.py"
    source.write_text(SOURCE)
    client = FakeClient()
    run = RootRun(
        client=client, assessment_id=ASSESSMENT, thread_id=THREAD, execution_id=EXECUTION,
        backend=FilesystemBackend(root_dir=tmp_path, virtual_mode=True),
    )
    run.adopt_context(client.context())
    reads = [
        _call("read_file", {"file_path": "/contact.py"}, "read-contact"),
        _call("grep", {"pattern": "phone", "path": "/", "output_mode": "content"}, "grep-contact"),
        _call("read_file", {"file_path": "/contact.py"}, "reread-contact"),
    ]
    model = RootScriptedModel(responses=[
        *([_call("task", {"description": "Inspect /contact.py", "subagent_type": RESEARCHER_NAME}, "delegate-contact")] if delegated else []),
        *reads,
        *([AIMessage(content="Contact structure inspected.")] if delegated else []),
        *complete_root_messages(),
    ])
    agent = create_assessment_root_agent(
        run=run, model=model, governance=governance,
        checkpointer=InMemorySaver(), graph_tools=[],
    )
    agent.invoke({"messages": [{"role": "user", "content": "Read the contact fixture."}]},
                 config={"configurable": {"thread_id": THREAD}})
    observed = [
        message
        for prompt in model.prompts for message in prompt if isinstance(message, ToolMessage)
        and message.tool_call_id in {"read-contact", "grep-contact", "reread-contact"}
    ]
    replies = {message.tool_call_id: message for message in observed}
    assert set(replies) == {"read-contact", "grep-contact", "reread-contact"}
    for message in observed:
        text = json.dumps(message.content, ensure_ascii=False)
        assert PHONE not in text
        assert LOCAL_PHONE not in text
    read = str(replies["read-contact"].content)
    assert EMAIL not in read and SECRET not in read
    assert PERSON_NAME not in read and PERSON_PASSPORT not in read
    assert "1234567890" in read and "2026-12-12" in read
    assert "return email" in read
    assert 'api_key = "[REDACTED_CREDENTIAL_ASSIGNMENT]"' in read
    assert "[REDACTED_PHONE_NUMBER]" in str(replies["grep-contact"].content)
    assert len(read.splitlines()) == len(SOURCE.splitlines()) + 1
    assert source.read_text() == SOURCE


@pytest.mark.parametrize("wrapped", [False, True], ids=["plain-source", "json-excerpt"])
@pytest.mark.parametrize("asynchronous", [False, True], ids=["sync", "async"])
@pytest.mark.parametrize("surface", ["tool", "review-input"])
@pytest.mark.asyncio
async def test_native_pii_guards_preserve_json_locators_and_code_structure(wrapped, asynchronous, surface):
    payload = {"path": "src/contact.py", "startLine": 1, "endLine": len(SOURCE.splitlines()),
               "excerptSha256": "sha256:" + "a" * 64, "excerpt": SOURCE}
    text = json.dumps(payload) if wrapped else SOURCE
    state = {"messages": [
        AIMessage(content="", tool_calls=[{"id": "source", "name": "read_file", "args": {}}]),
        ToolMessage(content=text, tool_call_id="source", name="read_file"),
    ]}
    if surface == "review-input":
        # Independent semantic review supplies evidence in a HumanMessage JSON packet.
        state = {"messages": [HumanMessage(content=text)]}
    # Invoke the actual hooks and inspect the next model's tool message.
    # Apply partial updates like the graph so scan metadata cannot replace message history.
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            updated = await guard.abefore_model(state, None) if asynchronous else guard.before_model(state, None)
            if updated:
                state.update(updated)
    redacted = state["messages"][-1].content
    for original in (EMAIL, PHONE, LOCAL_PHONE, SECRET, PERSON_NAME, PERSON_PASSPORT):
        assert original not in redacted
    if wrapped:
        clean = json.loads(redacted)
        assert {k: v for k, v in clean.items() if k != "excerpt"} == {k: v for k, v in payload.items() if k != "excerpt"}
        redacted = clean["excerpt"]
        assert PERSON_NAME not in redacted and PERSON_PASSPORT not in redacted
    assert 'phone_number = "[REDACTED_PHONE_NUMBER]"' in redacted
    assert 'api_key = "[REDACTED_CREDENTIAL_ASSIGNMENT]"' in redacted
    assert len(redacted.splitlines()) == len(SOURCE.splitlines())


@pytest.mark.parametrize("text,expected", [
    ('mobile = "+84 901 234 567"', ["+84 901 234 567"]),
    ('"phone_number": "0901234567"', ["0901234567"]),
    ("Call +1 (202) 555-0147", ["+1 (202) 555-0147"]),
    ('retry_limit = 1234567890\ndate = "2026-12-12"', []),
    ('phone = "123"\nphone_number = "1234567890123456"', []),
])
def test_phone_detector_has_explicit_formats_and_keeps_ordinary_numbers(text, expected):
    from middleware.source_pii import detect_phone_numbers
    assert [match["value"] for match in detect_phone_numbers(text)] == expected


@pytest.mark.parametrize("quote", ['"', "'", ""])
def test_credential_detector_keeps_value_spans_in_serialized_multiline_source(quote):
    from middleware.source_pii import detect_credential_values
    text = json.dumps({"excerpt": f"enabled = True\napi_key = {quote}{SECRET}{quote}\n"})
    matches = detect_credential_values(text)
    assert len(matches) == 1
    assert text[matches[0]["start"]:matches[0]["end"]] == SECRET


@pytest.mark.parametrize("field", ["apiKey", "accessToken", "refresh_token", "clientSecret"])
def test_common_source_credential_field_aliases_are_detected(field):
    from middleware.source_pii import detect_credential_values
    text = json.dumps({"excerpt": f'enabled = true;\n{field} = "{SECRET}"'})
    assert [match["value"] for match in detect_credential_values(text)] == [SECRET]

# Synthetic literals exercise the actual value detector without sending credentials externally.
@pytest.mark.parametrize("field", ["pat", "apiToken", "personalAccessToken", "sessionToken",
    "idToken", "pwd", "passwordHash", "appPassword", "webhookSecret", "signingKey",
    "encryptionKey", "cookie", "set-cookie", "DATABASE_URL", "RABBITMQ_URL",
    "connectionString", "WORKER_API_KEY", "OAUTH_GOOGLE_CLIENT_SECRET",
    "MFA_SECRET_ENCRYPTION_KEY", "GITHUB_CLI_CREDENTIAL_KEK_KEYRING", "recoveryCodes", "totpSecret"])
def test_extended_credential_fields(field):
    from middleware.source_pii import detect_credential_values
    text = json.dumps({"excerpt": f'{field} = "{SECRET}"'})
    assert [match["value"] for match in detect_credential_values(text)] == [SECRET]


@pytest.mark.parametrize("field", ["snapshotToken", "contextSnapshotToken", "detailToken",
    "idempotencyKey", "credentialSlotSafeId", "keyId", "publicKey", "sourceHash", "excerptSha256", "tokenCount"])
def test_credential_detection_preserves_operational_metadata(field):
    from middleware.source_pii import detect_credential_values
    assert detect_credential_values(json.dumps({field: SECRET})) == []

@pytest.mark.parametrize("field", ["pat", "cookie", "DATABASE_URL"])
@pytest.mark.parametrize("secret", ["abc", "session=synthetic; Path=/; HttpOnly", "postgres://user:synthetic@db/app"])
def test_complete_credential_literals_reach_native_middleware_redacted(field, secret):
    text = json.dumps({field: secret})
    state = {"messages": [HumanMessage(content=text)]}
    for guard in MODEL_GOVERNANCE_MIDDLEWARE:
        if isinstance(guard, PIIMiddleware):
            state.update(guard.before_model(state, None) or {})
    assert secret not in state["messages"][-1].content
    assert json.loads(state["messages"][-1].content)[field].startswith("[REDACTED_")


def test_unquoted_environment_credential_assignment():
    from middleware.source_pii import detect_credential_values
    assert [match["value"] for match in detect_credential_values(f"WORKER_API_KEY={SECRET}")] == [SECRET]
