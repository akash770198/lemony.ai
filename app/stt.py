import json
import os
from typing import AsyncIterator
import websockets

DEEPGRAM_URL = (
    "wss://api.deepgram.com/v1/listen"
    "?model=nova-3"
    "&language=en-US"
    "&smart_format=true"
    "&interim_results=true"
    "&endpointing=300"
)


def is_utterance_complete(accumulated: list[str], is_final: bool, speech_final: bool) -> bool:
    """
    Decide when the user has finished speaking, so we can send the
    accumulated transcript to the LLM.

    - `is_final`     = Deepgram locked in one segment of words (the user may
                       still be talking; this happens many times per sentence).
    - `speech_final` = Deepgram heard a 300 ms pause (endpointing), which is
                       our signal that the user has stopped talking.

    We answer True ONLY when the user paused AND we actually collected some
    text. Pauses with no words (background noise, silence) must not trigger
    an LLM call, or the assistant would reply to nothing.

    NOTE for the caller: add the current event's transcript to `accumulated`
    BEFORE calling this, because the final words often arrive in the very
    same event that carries speech_final=True.
    """
    return speech_final and len(accumulated) > 0


class DeepgramSTT:
    """Thin async wrapper around Deepgram's live streaming WebSocket."""

    def __init__(self):
        self.api_key = os.getenv("DEEPGRAM_API_KEY")
        self.ws = None

    async def connect(self):
        if not self.api_key:
            raise ValueError("Missing DEEPGRAM_API_KEY in .env")
        self.ws = await websockets.connect(
            DEEPGRAM_URL,
            additional_headers={"Authorization": f"Token {self.api_key}"},
        )

    async def send_audio(self, chunk: bytes):
        if self.ws:
            await self.ws.send(chunk)

    async def receive_events(self) -> AsyncIterator[tuple[str, bool, bool]]:
        """Yield (transcript, is_final, speech_final) tuples from Deepgram."""
        if not self.ws:
            return
        async for raw_msg in self.ws:
            data = json.loads(raw_msg)
            if data.get("type") != "Results":
                continue

            alt = data.get("channel", {}).get("alternatives", [{}])[0]
            transcript = alt.get("transcript", "").strip()
            is_final = data.get("is_final", False)
            speech_final = data.get("speech_final", False)

            if transcript or speech_final:
                yield transcript, is_final, speech_final

    async def close(self):
        if self.ws:
            try:
                await self.ws.send(json.dumps({"type": "CloseStream"}))
                await self.ws.close()
            except Exception:
                pass
            self.ws = None