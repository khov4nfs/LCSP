"""Admin-configured routing uses the server bundle and never resurrects env keys."""
from types import SimpleNamespace
import json
import pytest
import httpx
import model_policy


def bundle(model="configured-model", key="managed-key-secret"):
    return {"ok": True, "data": {"version": 1, "routes": {"version": 1, "routes": {"primary": {"provider": "anthropic", "protocol": "anthropic", "model": model, "options": {"max_output_tokens": 65536, "context_window_tokens": 1000000}}}, "roles": {"default": "primary"}}, "connections": [{"id": "provider", "protocol": "ANTHROPIC", "baseUrl": "https://api.example.com", "enabled": True, "apiKey": key}], "models": [{"id": "primary", "connectionId": "provider", "enabled": True}]}}


@pytest.fixture
def managed(monkeypatch):
    monkeypatch.setenv("AI_CONFIGURATION_SOURCE", "SERVER")
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:4000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "internal-worker-key")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "wrong-environment-key")
    return monkeypatch


def test_admin_role_effort_and_compaction_are_not_sdk_extras(managed):
    from middleware.working_context_policy import resolve_working_context_policy

    # Both roles share a connection. Resolving the child must not mutate the parent's options.
    payload = bundle("deepseek-flash")
    payload["data"]["connections"][0]["baseUrl"] = "https://api.deepseek.com/anthropic"
    payload["data"]["routes"]["routes"]["primary"]["options"].update(
        thinking={"type": "enabled"}, output_config={"effort": "high"}, streaming=True,
        role_efforts={"repository-researcher": "low"}, max_output_tokens=384000,
        compaction_trigger_tokens=500000,
    )
    managed.setattr(httpx, "get", lambda url, **kwargs: httpx.Response(
        200, json=payload, request=httpx.Request("GET", url)))
    routes = model_policy.load_model_routes()
    for role, effort in (("repository-researcher", "low"), ("assessment-root", "high")):
        config = routes.config("primary", role)
        assert config.options["output_config"] == {"effort": effort}
        kwargs = model_policy._init_kwargs(config)
        assert not {"compaction_trigger_tokens", "role_efforts"}.intersection(kwargs)
        client = model_policy.build_model(config)
        assert resolve_working_context_policy(role, client).trigger == ("tokens", 500000)


def test_managed_route_pins_endpoint_and_key_without_env_or_repr_leak(managed):
    calls=[]
    def get(url, **kwargs):
        assert url == "http://127.0.0.1:4000/internal/ai-configuration"
        assert kwargs["headers"]["X-Worker-Api-Key"] == "internal-worker-key"
        return httpx.Response(200, json=bundle(), request=httpx.Request("GET",url))
    managed.setattr(httpx, "get", get)
    managed.setattr(model_policy, "init_chat_model", lambda name,**kwargs: calls.append((name,kwargs)) or SimpleNamespace())
    config=model_policy.resolve_role("assessment-root")
    model_policy.build_model(config)
    assert calls[0][1]["api_key"] == "managed-key-secret"
    assert calls[0][1]["base_url"] == "https://api.example.com"
    assert "managed-key-secret" not in repr(config)
    assert "managed-key-secret" not in json.dumps(model_policy.config_snapshot(config,"assessment-root"))


def test_new_resolution_observes_new_model_old_config_keeps_old_key(managed):
    state=[bundle()]
    managed.setattr(httpx,"get",lambda url,**kwargs:httpx.Response(200,json=state[0],request=httpx.Request("GET",url)))
    old=model_policy.resolve_role("root")
    state[0]=bundle("new-model","new-managed-secret")
    new=model_policy.resolve_role("root")
    assert old.model == "configured-model"
    assert old.managed_transport["api_key"] == "managed-key-secret"
    assert new.model == "new-model"
    assert new.managed_transport["api_key"] == "new-managed-secret"


def test_server_failure_never_uses_yaml_or_env(managed):
    managed.setattr(httpx,"get",lambda *a,**kw: (_ for _ in ()).throw(RuntimeError("sensitive-server-response")))
    with pytest.raises(RuntimeError,match="Managed AI configuration is unavailable") as caught:
        model_policy.resolve_role("root")
    assert "sensitive-server-response" not in str(caught.value)


def test_managed_model_does_not_enter_environment_token_pool(managed):
    from middleware.token_fallback import TokenFallbackMiddleware
    import middleware.token_fallback as fallback
    managed.setattr(httpx,"get",lambda url,**kwargs:httpx.Response(200,json=bundle(),request=httpx.Request("GET",url)))
    model=SimpleNamespace()
    model_policy.attach_model_route(model,model_policy.resolve_role("root"))
    managed.setattr(fallback,"provider_token_source",lambda provider:pytest.fail("must not read env token pool"))
    assert TokenFallbackMiddleware().wrap_model_call(SimpleNamespace(model=model),lambda request:"ok") == "ok"


def test_preparation_policy_uses_managed_credential_instead_of_env_pool(managed):
    from rule_set_preparation.runner import _resolve_preparation_admission_policies
    import provider_credentials
    managed.setattr(httpx,"get",lambda url,**kwargs:httpx.Response(200,json=bundle(),request=httpx.Request("GET",url)))
    managed.setattr(provider_credentials,"provider_tokens",lambda provider:pytest.fail("preparation must not read env tokens"))
    policies=_resolve_preparation_admission_policies(None,"ab"*32,"test-run")
    assert len(policies) == 1
    assert policies[0].model == "configured-model"


def test_physical_request_refreshes_model_and_cap_before_admission(managed):
    import middleware.usage_metering as metering
    old_model=SimpleNamespace()
    new_model=SimpleNamespace()
    old_config=model_policy.ResolvedModelConfig(role="root",route_id="old",provider="anthropic",protocol="anthropic",model="old-model")
    model_policy.attach_model_route(old_model,old_config)
    managed.setattr(model_policy,"resolve_agent_model",lambda role:new_model)
    managed.setattr(metering,"check_agent_execution_active",lambda:None)
    managed.setattr(metering,"assert_model_identity",lambda model:None)
    managed.setattr(metering,"check_request_context",lambda request,model:SimpleNamespace(provider="anthropic",model="new-model",message_count=1,tool_result_count=0,estimated_input_tokens=1,estimated_input_bytes=1,provider_context_limit=1000))
    managed.setattr(metering,"model_protocol",lambda model:"anthropic")
    managed.setattr(metering,"_request_shape_diagnostic",lambda request,model:{})
    managed.setattr(metering,"output_cap_settings",lambda model:{"max_tokens":10})
    class Request:
        def __init__(self,model,model_settings=None):self.model=model;self.model_settings=model_settings or {"max_tokens":100}
        def override(self,**kwargs):return Request(kwargs.get("model",self.model),kwargs.get("model_settings",self.model_settings))
    original=Request(old_model)
    prepared,model=metering.UsageMeteringMiddleware()._prepare(original)
    assert model is new_model
    assert prepared.model is new_model
    assert prepared.model_settings["max_tokens"] == 10
    assert original.model is old_model


def test_managed_refresh_failure_aborts_before_admission_and_provider(managed):
    import middleware.usage_metering as metering
    managed.setattr(model_policy,"resolve_agent_model",lambda role:(_ for _ in ()).throw(RuntimeError("Configuration unavailable")))
    managed.setattr(metering,"check_agent_execution_active",lambda:None)
    middleware=metering.UsageMeteringMiddleware()
    managed.setattr(middleware,"_execute_server_admission",lambda *args:pytest.fail("must not admit without configuration"))
    request=SimpleNamespace(model=SimpleNamespace(),override=lambda **kwargs:None)
    with pytest.raises(RuntimeError,match="Configuration unavailable"):
        middleware.wrap_model_call(request,lambda request:pytest.fail("must not dispatch without configuration"))


def test_google_managed_endpoint_uses_installed_sdk_base_url_field(managed):
    payload=bundle()
    payload['data']['routes']['routes']['primary'].update(provider='google_genai',protocol='google_genai')
    payload['data']['connections'][0].update(protocol='GOOGLE_GENAI',baseUrl='https://generativelanguage.googleapis.com')
    managed.setattr(httpx,'get',lambda url,**kwargs:httpx.Response(200,json=payload,request=httpx.Request('GET',url)))
    calls=[]
    managed.setattr(model_policy,'init_chat_model',lambda name,**kwargs:calls.append(kwargs) or SimpleNamespace())
    model_policy.build_model(model_policy.resolve_role('root'))
    # Current langchain-google-genai exposes base_url, not the older client_options field.
    assert calls[0].get('base_url') == 'https://generativelanguage.googleapis.com'
    assert 'client_options' not in calls[0]
    assert calls[0]['max_retries'] == 1


@pytest.mark.parametrize("protocol,wire_protocol,base_url",[("anthropic","ANTHROPIC","https://api.example.com"),("openai","OPENAI","https://api.example.com/v1"),("google_genai","GOOGLE_GENAI","https://generativelanguage.googleapis.com")])
def test_managed_routes_construct_real_native_clients_with_trusted_identity(managed,protocol,wire_protocol,base_url):
    from middleware.paid_admission import request_identity
    payload=bundle()
    payload['data']['routes']['routes']['primary'].update(provider=protocol,protocol=protocol)
    payload['data']['connections'][0].update(protocol=wire_protocol,baseUrl=base_url)
    managed.setattr(httpx,'get',lambda url,**kwargs:httpx.Response(200,json=payload,request=httpx.Request('GET',url)))
    model=model_policy.build_model(model_policy.resolve_role('root'))
    identity=request_identity(model,'ab'*32)
    assert identity['provider'] == protocol
    assert identity['model'] == 'configured-model'


def test_management_provider_identity_does_not_change_native_inference_transport(managed):
    """Provider adapter metadata must not replace the explicitly configured inference protocol."""
    data = bundle()
    # Future management integrations can be unsupported while the existing OpenAI/Anthropic-compatible route stays usable.
    data["data"]["connections"][0]["providerType"] = "TEAMSOCLO"
    managed.setattr(httpx, "get", lambda url, **kwargs: httpx.Response(200, json=data, request=httpx.Request("GET", url)))
    calls = []
    managed.setattr(model_policy, "init_chat_model", lambda name, **kwargs: calls.append((name, kwargs)) or SimpleNamespace())
    config = model_policy.resolve_role("assessment-root")
    model_policy.build_model(config)
    assert config.provider == "anthropic"
    assert config.protocol == "anthropic"
    assert calls[0][1]["base_url"] == "https://api.example.com"
    assert calls[0][1]["api_key"] == "managed-key-secret"
