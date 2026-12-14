import asyncio
import json
import time
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.llm import build_initial_history, stream_reply
from app.stt import DeepgramSTT, is_utterance_complete
from app.tts import extract_sentence, text_to_speech

app = FastAPI()
app.mount("/static", StaticFiles(directory="static"), name="static")

# Barge-in needs at least this many words, so a cough, a "hm" or a single
# noisy fragment does not cut the assistant off.
MIN_BARGE_IN_WORDS = 2


@app.get("/")
async def index():
    return FileResponse("static/index.html")


async def iter_nonblocking(sync_gen):
    """Pull tokens from a blocking generator without freezing FastAPI's event loop."""
    sentinel = object()
    while True:
        token = await asyncio.to_thread(next, sync_gen, sentinel)
        if token is sentinel:
            break
        yield token


async def speak_and_send(websocket: WebSocket, sentence: str) -> bool:
    """Synthesize one sentence and send its MP3 bytes. Returns True if audio was sent."""
    try:
        audio_bytes = await text_to_speech(sentence)
    except Exception as err:
        # Both TTS engines failed. The text reply still shows on screen,
        # so skip the audio instead of killing the whole turn.
        print(f"[tts] All TTS engines failed: {err}")
        return False
    if audio_bytes:
        await websocket.send_bytes(audio_bytes)
        return True
    return False


async def run_llm_turn(
    websocket: WebSocket,
    history: list[dict],
    user_text: str,
    t_start: float | None = None,
):
    """
    Stream LLM tokens and TTS audio, logging per-stage latency.
    Safe to cancel at any moment (barge-in).

    t_start: when the user stopped speaking (voice) or None (typed chat,
    where the clock starts now).
    """
    history.append({"role": "user", "content": user_text})
    origin = "speech end" if t_start is not None else "request"
    t_start = t_start if t_start is not None else time.perf_counter()

    full_reply = ""
    sentence_buffer = ""
    spoken: list[str] = []  # Sentences we actually sent to the browser
    completed = False
    logged_first_token = False
    logged_first_audio = False

    def ms_since_start() -> float:
        return (time.perf_counter() - t_start) * 1000

    try:
        await websocket.send_json({"type": "status", "status": "thinking"})

        async for token in iter_nonblocking(stream_reply(history)):
            if not logged_first_token:
                logged_first_token = True
                print(f"[timing] LLM first token: {ms_since_start():.0f} ms after {origin}")

            full_reply += token
            sentence_buffer += token
            await websocket.send_json({"type": "token", "text": token})

            # One chunk of tokens can complete more than one sentence
            while True:
                sentence, sentence_buffer = extract_sentence(sentence_buffer)
                if not sentence:
                    break
                sent = await speak_and_send(websocket, sentence)
                spoken.append(sentence)
                if sent and not logged_first_audio:
                    logged_first_audio = True
                    print(f"[timing] First audio sent: {ms_since_start():.0f} ms after {origin}")

        # Flush the final sentence (it has no trailing space, so the loop
        # above never released it)
        if sentence_buffer.strip():
            sent = await speak_and_send(websocket, sentence_buffer.strip())
            spoken.append(sentence_buffer.strip())
            if sent and not logged_first_audio:
                logged_first_audio = True
                print(f"[timing] First audio sent: {ms_since_start():.0f} ms after {origin}")

        await websocket.send_json({"type": "done"})
        completed = True
        print(f"[timing] Reply finished: {ms_since_start():.0f} ms after {origin}")

    except asyncio.CancelledError:
        # Barge-in happened: stop immediately without finishing the reply
        print("[barge-in] Cancelled in-flight LLM/TTS task")
        raise
    except Exception as err:
        # This runs as a background task, so log errors here, otherwise
        # Python only prints "Task exception was never retrieved".
        print(f"[reply] Error: {err}")
    finally:
        # History should reflect what the user actually HEARD. After an
        # interruption the LLM text is usually ahead of the spoken audio,
        # so we save only the sentences that were sent.
        saved = full_reply if completed else " ".join(spoken)
        if saved:
            history.append({"role": "assistant", "content": saved})
        else:
            # Nothing was said: remove the user message so history never
            # has two "user" messages in a row.
            history.pop()


async def cancel_active_reply(state: dict, websocket: WebSocket):
    """Cancel any in-flight reply and tell the browser to stop its audio."""
    task = state["reply_task"]
    state["reply_task"] = None

    if task and not task.done():
        task.cancel()
        # gather(return_exceptions=True) waits until the task has fully
        # stopped and swallows ITS CancelledError. If WE are cancelled
        # while waiting, that cancellation still propagates correctly.
        await asyncio.gather(task, return_exceptions=True)

        try:
            await websocket.send_json({"type": "interrupt"})
        except Exception:
            pass  # Client already gone


async def start_reply(
    state: dict,
    websocket: WebSocket,
    history: list[dict],
    user_text: str,
    t_start: float | None = None,
):
    """Cancel any previous reply first, then start the new one in the background."""
    await cancel_active_reply(state, websocket)
    state["reply_task"] = asyncio.create_task(
        run_llm_turn(websocket, history, user_text, t_start)
    )


async def listen_deepgram(
    websocket: WebSocket, stt: DeepgramSTT, history: list[dict], state: dict
):
    """Read live transcripts; interrupt the AI when the user talks over it."""
    accumulated: list[str] = []

    try:
        async for transcript, is_final, speech_final in stt.receive_events():
            # Barge-in: the user started speaking while the AI is replying
            if transcript and len(transcript.split()) >= MIN_BARGE_IN_WORDS:
                task = state["reply_task"]
                if task and not task.done():
                    await cancel_active_reply(state, websocket)

            if is_final and transcript:
                accumulated.append(transcript)

            live_text = " ".join(accumulated + ([] if is_final else [transcript])).strip()
            if live_text:
                await websocket.send_json({"type": "transcript", "text": live_text, "final": False})

            if is_utterance_complete(accumulated, is_final, speech_final):
                t_speech_end = time.perf_counter()  # Latency clock starts here
                final_utterance = " ".join(accumulated).strip()
                accumulated.clear()
                print(f'[timing] STT utterance finalized: "{final_utterance}"')
                await websocket.send_json({"type": "transcript", "text": final_utterance, "final": True})
                # Starts the reply in the background, so this loop keeps
                # listening while the AI talks. That is what makes barge-in possible.
                await start_reply(state, websocket, history, final_utterance, t_speech_end)
    except Exception as err:
        # CancelledError is not an Exception subclass, so a normal
        # mic_stop cancel passes through cleanly and ends the task.
        print(f"[stt] Error: {err}")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    history = build_initial_history()
    stt = DeepgramSTT()
    stt_task = None
    state = {"reply_task": None}
    print("[ws] Client connected")

    async def stop_mic():
        nonlocal stt_task
        if stt_task:
            stt_task.cancel()
            stt_task = None
        await stt.close()

    async def start_mic():
        nonlocal stt_task
        await stop_mic()  # Never leave an old connection or task running
        try:
            await stt.connect()
        except Exception as err:
            print(f"[stt] Could not connect: {err}")
            await websocket.send_json(
                {"type": "error", "text": "Can't reach the speech service. Check DEEPGRAM_API_KEY."}
            )
            return
        stt_task = asyncio.create_task(listen_deepgram(websocket, stt, history, state))

    try:
        while True:
            message = await websocket.receive()

            # receive() does NOT raise on disconnect; it returns a special message
            if message["type"] == "websocket.disconnect":
                break

            # Binary frame = raw audio chunk from the browser mic
            if message.get("bytes"):
                try:
                    await stt.send_audio(message["bytes"])
                except Exception as err:
                    print(f"[stt] Lost Deepgram connection: {err}")
                    await stop_mic()
                    await websocket.send_json(
                        {"type": "error", "text": "Speech service disconnected. Press the mic to restart."}
                    )
                continue

            # Text frame = control command or typed chat
            raw_text = (message.get("text") or "").strip()
            if not raw_text:
                continue

            cmd = None
            if raw_text.startswith("{"):
                try:
                    cmd = json.loads(raw_text).get("type")
                except (json.JSONDecodeError, AttributeError):
                    cmd = None  # Not a valid command (e.g. user typed "{hi"), treat as chat

            if cmd == "mic_start":
                await start_mic()
            elif cmd == "mic_stop":
                await stop_mic()
            elif cmd == "interrupt":
                # "Stop AI" button (used in speaker mode, where voice barge-in is off)
                await cancel_active_reply(state, websocket)
            else:
                await start_reply(state, websocket, history, raw_text)

    except WebSocketDisconnect:
        pass
    except Exception as err:
        print(f"[ws] Unexpected error: {err}")
    finally:
        print("[ws] Client disconnected")
        task = state["reply_task"]
        if task and not task.done():
            task.cancel()
        await stop_mic()