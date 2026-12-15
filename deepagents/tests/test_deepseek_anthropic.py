"""Official DeepSeek Anthropic wire compatibility, with no credentials or network."""
import json
import httpx
from anthropic import Anthropic
from langchain_anthropic import ChatAnthropic
from langchain_core.messages import HumanMessage, ToolMessage
from middleware.usage_metering import extract_provider_usage
from test_managed_ai_configuration import bundle
from managed_ai_configuration import load_managed_model_routes
import model_policy


def test_managed_deepseek_controls_reach_the_native_client(monkeypatch):
    payload=bundle()
    payload['data']['connections'][0]['baseUrl']='https://api.deepseek.com/anthropic'
    payload['data']['routes']['routes']['primary']['options'].update(thinking={'type':'enabled'},output_config={'effort':'low'})
    monkeypatch.setenv('AI_CONFIGURATION_SOURCE','SERVER')
    monkeypatch.setenv('LCSP_API_BASE_URL','http://127.0.0.1:4000')
    monkeypatch.setenv('LCSP_WORKER_API_KEY','offline-worker-fixture')
    monkeypatch.setattr(httpx,'get',lambda url,**kw:httpx.Response(200,json=payload,request=httpx.Request('GET',url)))
    routes=load_managed_model_routes(tuple(model_policy._PROVIDERS))
    config=routes.config('primary','root')
    seen={}
    def construct(spec,**kwargs):
        seen.update(kwargs)
        return type('Client',(),{})()
    monkeypatch.setattr(model_policy,'init_chat_model',construct)
    model_policy.build_model(config)
    assert seen['base_url']=='https://api.deepseek.com/anthropic'
    assert seen['thinking']=={'type':'enabled'}
    assert seen['output_config']=={'effort':'low'}


def test_thinking_tool_history_and_usage_are_preserved_without_double_counting():
    requests=[]
    def respond(request):
        body=json.loads(request.content);requests.append(body)
        content=([{'type':'thinking','thinking':'private-fixture-do-not-log','signature':'fixture-signature'}, {'type':'tool_use','id':'call-1','name':'lookup','input':{'query':'policy'}}] if len(requests)==1 else [{'type':'text','text':'Checked.'}])
        return httpx.Response(200,json={'id':f'msg-{len(requests)}','type':'message','role':'assistant','model':'deepseek-flash','content':content,'stop_reason':'tool_use' if len(requests)==1 else 'end_turn','stop_sequence':None,'usage':{'input_tokens':100,'cache_read_input_tokens':50,'cache_creation_input_tokens':0,'output_tokens':20,'output_tokens_details':{'thinking_tokens':12}}})
    sdk=Anthropic(api_key='offline-deepseek-fixture',base_url='https://api.deepseek.com/anthropic',http_client=httpx.Client(transport=httpx.MockTransport(respond)))
    model=ChatAnthropic(model='deepseek-flash',client=sdk,api_key='offline-deepseek-fixture',max_tokens=128,thinking={'type':'enabled'},output_config={'effort':'low'})
    bound=model.bind_tools([{'name':'lookup','description':'Read a policy','input_schema':{'type':'object','properties':{'query':{'type':'string'}},'required':['query']}}],tool_choice='auto')
    # The installed SDK removes forced tool choice when explicit thinking is enabled.
    forced=model.bind_tools([{'name':'lookup','description':'Read a policy','input_schema':{'type':'object','properties':{}}}],tool_choice='any')
    assert 'tool_choice' not in forced.kwargs
    first=bound.invoke([HumanMessage(content='Check policy')])
    result=bound.invoke([HumanMessage(content='Check policy'),first,ToolMessage(content='Policy found',tool_call_id='call-1')])
    assert requests[0]['thinking']=={'type':'enabled'}
    assert requests[0]['output_config']=={'effort':'low'}
    assert requests[1]['messages'][1]['content'][0]['type']=='thinking'
    assert requests[1]['messages'][2]['content'][0]['tool_use_id']=='call-1'
    usage=extract_provider_usage(result,model)
    assert usage['inputTokens']=='100'
    assert usage['cachedInputTokens']=='50'
    assert usage['inputTokensIncludingCache']=='150'
    assert usage['outputTokens']=='20'
    assert usage['reasoningTokens']=='12'
    assert usage['totalTokens']=='170'
