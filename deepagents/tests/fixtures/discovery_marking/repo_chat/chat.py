# The localized greeting is the disclosure associated with this invocation.
def chat(client, messages):
    reply = client.chat.completions.create(messages=messages)
    greeting = "Bạn đang trò chuyện với trợ lý AI"
    return greeting, reply
