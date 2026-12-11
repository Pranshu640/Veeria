"""A tiny ACP agent for tests: one session, one turn that streams text, makes a
tool call, asks permission to edit a file, then ends."""
import json, sys

def send(m):
    sys.stdout.write(json.dumps(m) + "\n")
    sys.stdout.flush()

def read():
    line = sys.stdin.readline()
    return json.loads(line) if line else None

while True:
    m = read()
    if m is None:
        break
    method, mid = m.get("method"), m.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1, "agentCapabilities": {"mcpCapabilities": {"http": True}}}})
    elif method == "session/new":
        servers = m["params"]["mcpServers"]
        if not servers:
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "probe", "models": {"availableModels": [{"modelId": "fake-pro", "name": "Fake Pro"}], "currentModelId": "fake-pro"}}})
        else:
            assert servers[0]["name"] == "veeria" and servers[0]["type"] == "http"
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "s1"}})
    elif method == "session/prompt":
        text = m["params"]["prompt"][0]["text"]
        def upd(u):
            send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1", "update": u}})
        upd({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "instructions:%s " % ("veeria-instructions" in text)}})
        upd({"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "veeria_plan (veeria MCP Server)", "kind": "other", "status": "in_progress"})
        upd({"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed"})
        send({"jsonrpc": "2.0", "id": 99, "method": "session/request_permission", "params": {"sessionId": "s1", "toolCall": {"toolCallId": "t2", "title": "WriteFile a.py", "kind": "edit"}, "options": [{"optionId": "yes", "kind": "allow_once", "name": "Allow"}, {"optionId": "no", "kind": "reject_once", "name": "Reject"}]}})
        answer = read()
        upd({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "edit:%s" % answer["result"]["outcome"]["optionId"]}})
        send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
    elif method == "session/set_model":
        send({"jsonrpc": "2.0", "id": mid, "result": {}})
    elif mid is not None:
        send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "nope"}})
