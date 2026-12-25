"""Translate cues with any OpenAI-compatible chat endpoint."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Callable

from .config import Settings
from .jobs import UserError
from .stt.segment import CueStyle, break_lines

log = logging.getLogger("subtitles.translate")

BATCH = 25
CONTEXT = 3
PARALLEL = 3

PROMPT = """You translate film and video subtitles into {target}.

The user sends JSON with "translate" (numbered lines) and "before"/"after" (context only).
Reply with JSON only, in this shape: {{"lines": [{{"n": 1, "text": "..."}}]}}

- Return exactly one entry for each line in "translate", with the same n. Never merge, split or skip lines.
- A sentence may run over several lines. Translate so that the lines read naturally in order.
- Write natural, concise spoken {target}. Keep names, numbers, tone and markup such as <i>.
- Do not translate or return the context lines."""


def _flat(text: str) -> str:
    return " ".join(text.split())


def parse_reply(reply: str, expected: set[int]) -> dict[int, str]:
    """Read the model's JSON, tolerating reasoning blocks, code fences and text around it."""
    reply = re.sub(r"<think>.*?</think>", "", reply or "", flags=re.S)
    decoder = json.JSONDecoder()
    for match in re.finditer(r"[{\[]", reply):
        try:
            data, _ = decoder.raw_decode(reply[match.start() :])
        except ValueError:
            continue
        lines = data.get("lines") if isinstance(data, dict) else data
        if not isinstance(lines, list):
            continue
        found = {}
        for line in lines:
            if not isinstance(line, dict) or not isinstance(line.get("text"), str):
                continue
            try:
                n = int(line.get("n"))
            except (TypeError, ValueError):
                continue
            if n in expected and line["text"].strip():
                found[n] = line["text"].strip()
        if found:
            return found
    return {}


async def translate_cues(
    texts: list[str],
    target: str,
    settings: Settings,
    on_batch: Callable[[dict[int, str]], None],
) -> list[int]:
    """Translate texts, calling on_batch({index: translation}). Returns the indexes that failed."""
    from openai import APIConnectionError, APIStatusError, APITimeoutError, AsyncOpenAI

    client = AsyncOpenAI(
        base_url=settings.openai_base_url, api_key=settings.openai_api_key, timeout=120, max_retries=2
    )
    gate = asyncio.Semaphore(PARALLEL)
    style = CueStyle()

    async def ask(indexes: list[int]) -> dict[int, str]:
        first, last = indexes[0], indexes[-1]
        payload = {
            "before": [_flat(t) for t in texts[max(0, first - CONTEXT) : first]],
            "translate": [{"n": i + 1, "text": _flat(texts[i])} for i in indexes],
            "after": [_flat(t) for t in texts[last + 1 : last + 1 + CONTEXT]],
        }
        response = await client.chat.completions.create(
            model=settings.openai_model,
            temperature=0.2,
            messages=[
                {"role": "system", "content": PROMPT.format(target=target)},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
        )
        content = response.choices[0].message.content if response.choices else ""
        found = parse_reply(content, {i + 1 for i in indexes})
        return {n - 1: break_lines(text, style) for n, text in found.items()}

    translated: set[int] = set()

    async def batch(indexes: list[int]) -> list[int]:
        """Translate one batch, then retry only the missing lines in smaller pieces."""
        async with gate:
            missing = indexes
            for size in (BATCH, 5, 1):
                if size == 1 and len(missing) > 5:
                    break  # the model is not following the format; more calls would not help
                for piece in [missing[i : i + size] for i in range(0, len(missing), size)]:
                    done = await ask(piece)
                    translated.update(done)
                    if done:
                        on_batch(done)
                missing = [m for m in missing if m not in translated]
                if not missing:
                    break
            return missing

    wanted = [i for i, t in enumerate(texts) if t.strip()]
    batches = [wanted[i : i + BATCH] for i in range(0, len(wanted), BATCH)]
    try:
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(batch(b)) for b in batches]
    except* (APIConnectionError, APITimeoutError) as errors:
        log.warning("Translation server unreachable: %r", errors.exceptions[0])
        raise UserError("The translation server could not be reached. Check OPENAI_BASE_URL.") from None
    except* APIStatusError as errors:
        status = errors.exceptions[0].status_code
        log.warning("Translation server answered %s", status)
        problem = {
            401: "The translation server rejected this server's API key. Check OPENAI_API_KEY.",
            403: "The translation server refused access. Check OPENAI_API_KEY.",
            404: "The translation server does not know this model or address. Check OPENAI_MODEL and OPENAI_BASE_URL.",
            429: "The translation server is receiving too many requests. Try again later.",
        }.get(status, f"The translation server answered with error {status}.")
        raise UserError(problem) from None
    finally:
        await client.close()
    return sorted(i for t in tasks for i in t.result())
