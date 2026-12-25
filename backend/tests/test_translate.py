import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app.config import Settings
from app.jobs import UserError
from app.translate import check_server, parse_reply, translate_cues


@pytest.fixture
def llm(settings_env):
    """A small OpenAI-compatible server whose replies each test controls."""

    class Handler(BaseHTTPRequestHandler):
        reply, status, calls = None, 200, []

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            asked = json.loads(body["messages"][1]["content"])
            Handler.calls.append(asked)
            content = Handler.reply(asked) if Handler.status == 200 else ""
            data = json.dumps(
                {"id": "x", "object": "chat.completion", "created": 0, "model": "m",
                 "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": content}}]}
            ).encode()  # fmt: skip
            self.send_response(Handler.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            data = json.dumps({"object": "list", "data": [{"id": "small", "object": "model"}]}).encode()
            self.send_response(Handler.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    Handler.calls = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    Handler.settings = Settings(openai_base_url=f"http://127.0.0.1:{server.server_port}/v1", openai_api_key="test")
    yield Handler
    server.shutdown()


def upper(asked, skip=()):
    return json.dumps({"lines": [{"n": i["n"], "text": i["text"].upper()} for i in asked["translate"] if i["n"] not in skip]})


async def run(llm, texts):
    got = {}
    failed = await translate_cues(texts, "Slovak", llm.settings, got.update)
    return got, failed


async def test_every_line_keeps_its_place(llm):
    llm.reply = upper
    texts = [f"line {i}\nsecond row" for i in range(60)]
    got, failed = await run(llm, texts)
    assert failed == [] and len(got) == 60
    assert got[59].split() == "LINE 59 SECOND ROW".split()


async def test_neighbours_are_sent_as_context(llm):
    llm.reply = upper
    await run(llm, [f"t{i}" for i in range(30)])
    second = next(c for c in llm.calls if c["translate"][0]["n"] == 26)
    assert second["before"] == ["t22", "t23", "t24"]


async def test_skipped_lines_are_retried(llm):
    llm.reply = lambda asked: upper(asked, skip={3} if len(asked["translate"]) > 1 else ())
    got, failed = await run(llm, ["a", "b", "c", "d"])
    assert failed == [] and got[2] == "C"


async def test_useless_replies_are_reported_without_endless_calls(llm):
    llm.reply = lambda asked: "I'm sorry, I can't do that."
    got, failed = await run(llm, ["x"] * 25)
    assert got == {} and failed == list(range(25))
    assert len(llm.calls) == 6


async def test_bad_key_gives_a_clear_error(llm):
    llm.status = 401
    with pytest.raises(UserError, match="API key"):
        await run(llm, ["a"])


async def test_unreachable_server_gives_a_clear_error(settings_env):
    settings = Settings(openai_base_url="http://127.0.0.1:9/v1", openai_api_key="test")
    with pytest.raises(UserError, match="could not be reached"):
        await translate_cues(["a"], "Slovak", settings, lambda _: None)


@pytest.mark.parametrize(
    "reply",
    [
        '{"lines": [{"n": 1, "text": "Ahoj"}]}',
        '```json\n{"lines": [{"n": "1", "text": "Ahoj"}]}\n```',
        '<think>maybe {"lines": []}</think>Here you go: [{"n": 1, "text": "Ahoj"}]',
        '{"lines": [{"n": 1, "text": "Ahoj"}, {"n": 99, "text": "invented"}, {"n": 2}]}',
    ],
)
def test_parse_reply_tolerates_common_formats(reply):
    assert parse_reply(reply, {1, 2}) == {1: "Ahoj"}


async def test_batch_size_can_be_set(llm):
    llm.reply = upper
    llm.settings = llm.settings.model_copy(update={"translate_batch_size": 4})
    got, failed = await run(llm, [f"line {i}" for i in range(10)])
    assert failed == [] and len(got) == 10
    assert max(len(c["translate"]) for c in llm.calls) == 4


@pytest.mark.parametrize(
    ("status", "model", "says"),
    [(200, "small", "is ready with small"), (200, "big", "It offers: small"), (401, "small", "Check OPENAI_API_KEY")],
)
async def test_startup_check_says_what_is_wrong(llm, caplog, status, model, says):
    llm.status = status
    with caplog.at_level("INFO"):
        await check_server(llm.settings.model_copy(update={"openai_model": model}))
    assert says in caplog.text


async def test_startup_check_survives_an_unreachable_server(settings_env, caplog):
    await check_server(Settings(openai_base_url="http://127.0.0.1:9/v1", openai_api_key="test"))
    assert "Translation may not work" in caplog.text
