import os
import re
import httpx
import edge_tts

# Aura voice. Default output is MP3, which every browser can decode.
DEEPGRAM_TTS_URL = "https://api.deepgram.com/v1/speak?model=aura-asteria-en&encoding=mp3"
EDGE_VOICE = "en-US-AriaNeural"

# A sentence ends at . ! or ? (plus optional closing quote/bracket)
# followed by whitespace. Requiring the whitespace means "3.5" or "e.g."
# in the middle of a word is not mistaken for a sentence end while tokens
# are still streaming in.
SENTENCE_END = re.compile(r'[.!?]+["\')\]]*\s+')

# Words that end with a period but do not end a sentence.
ABBREVIATIONS = {"mr", "mrs", "ms", "dr", "prof", "st", "vs", "etc", "e.g", "i.e"}

# Very short sentences ("Oh.") are merged with the next one. Each TTS call
# has overhead, so tiny clips sound choppy and waste requests.
MIN_SENTENCE_CHARS = 12


def extract_sentence(buffer: str) -> tuple[str | None, str]:
    """
    If `buffer` starts with a complete sentence, return (sentence, remaining).
    Otherwise return (None, buffer) and wait for more tokens.

    The last sentence of a reply has no trailing whitespace, so it is never
    returned here. The caller flushes it once the LLM stream ends.
    """
    for match in SENTENCE_END.finditer(buffer):
        before = buffer[: match.start()].split()
        last_word = before[-1].lower() if before else ""

        # "Dr. Smith" or "J. Smith" is not a sentence end
        if last_word in ABBREVIATIONS:
            continue
        if len(last_word) == 1 and last_word.isalpha():
            continue

        sentence = buffer[: match.end()].strip()
        if len(sentence) < MIN_SENTENCE_CHARS:
            continue  # Too short: keep looking, so it merges with the next one

        return sentence, buffer[match.end():]

    return None, buffer


async def synthesize_deepgram(text: str) -> bytes:
    """Convert text to MP3 audio bytes using Deepgram Aura."""
    api_key = os.getenv("DEEPGRAM_API_KEY")
    if not api_key:
        raise ValueError("Missing DEEPGRAM_API_KEY")

    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.post(
            DEEPGRAM_TTS_URL,
            headers={
                "Authorization": f"Token {api_key}",
                "Content-Type": "application/json",
            },
            json={"text": text},
        )
        resp.raise_for_status()
        return resp.content


async def synthesize_edge(text: str) -> bytes:
    """Free fallback TTS using Microsoft Edge voices (returns MP3 bytes)."""
    communicate = edge_tts.Communicate(text, voice=EDGE_VOICE)
    audio = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
    return bytes(audio)


# Once Deepgram says "bad key / no credits", stop trying it for every
# sentence (each failed attempt would add delay). Resets on server restart.
_deepgram_disabled = False


async def text_to_speech(text: str) -> bytes:
    """Try Deepgram Aura first; fall back to edge-tts if credits run out or it fails."""
    global _deepgram_disabled

    text = text.strip()
    if not text:
        return b""

    if not _deepgram_disabled:
        try:
            return await synthesize_deepgram(text)
        except httpx.HTTPStatusError as err:
            print(f"[tts] Deepgram failed ({err.response.status_code}), falling back to edge-tts")
            if err.response.status_code in (401, 402, 403):
                _deepgram_disabled = True  # Bad key or out of credits
        except Exception as err:
            print(f"[tts] Deepgram failed ({err}), falling back to edge-tts")

    return await synthesize_edge(text)