# Sarcastic Voice AI Assistant

A real-time, agentic voice assistant with a playful, sarcastic personality. Speak into your mic and it transcribes your speech, thinks (or calls live tools like weather and time), and talks back while it is still generating the reply. You can interrupt it mid-sentence (barge-in).

> **Demo video:** _add your link here_
> **Screenshot:** _add `docs/screenshot.png` here_

## Features

- **Streaming speech-to-text** with Deepgram Nova-3 and automatic end-of-speech detection
- **Streaming LLM replies** through LiteLLM, with automatic fallback to a second model
- **Sentence-by-sentence text-to-speech**: the assistant starts talking after the first sentence, not after the full reply
- **Barge-in**: talk over the assistant and it stops and listens
- **Echo handling**: speaker mode mutes the mic while the AI talks; headphones mode allows voice interruptions
- **Agentic tool calling**: live weather (Open-Meteo, no API key) and time, with a spoken filler line while a tool runs
- **Resilient by design**: model fallbacks, TTS fallback, clean WebSocket disconnect handling, per-stage latency logs
- **Free to run**: uses free-tier LLMs, free signup credits for Deepgram, and a free TTS fallback

## Architecture

```text
Browser (Mic / Web Audio API)
   │  250 ms WebM/Opus audio chunks over WebSocket
   ▼
FastAPI  (/ws)
   ├─► Deepgram Nova-3   streaming speech-to-text + end-of-speech detection
   ├─► LiteLLM           Groq gpt-oss-20b -> Gemini fallback, with tool calling
   │      └─► Tools      get_weather (Open-Meteo), get_time (zoneinfo)
   └─► Deepgram Aura     text-to-speech per sentence -> edge-tts fallback
   │
   ▼  one MP3 clip per sentence over the same WebSocket
Browser audio queue (plays clips in order, stops instantly on interrupt)
```

**One-line flow:** speak -> transcribe -> roast -> speak back.

### How a voice turn works

1. The browser records the mic and streams small audio chunks to the server over one WebSocket.
2. The server forwards the audio to Deepgram. Deepgram returns interim words, then a final transcript when it detects a short pause (endpointing).
3. The final transcript goes to the LLM together with the chat history and the sarcastic persona prompt. Tokens stream back.
4. As soon as the first full sentence is ready, it is sent to TTS while the LLM keeps generating the rest.
5. Each sentence arrives in the browser as an MP3 clip and is played from a queue.
6. If the user speaks during playback (headphones mode) or presses Stop AI, the server cancels the LLM and TTS tasks and the browser clears its audio queue.

## Tech stack

| Part | Choice | Fallback |
|---|---|---|
| Backend | Python, FastAPI, WebSockets, asyncio | |
| Speech-to-text | Deepgram Nova-3 (streaming) | |
| LLM | LiteLLM -> Groq `gpt-oss-20b` | Gemini Flash-Lite |
| Text-to-speech | Deepgram Aura | `edge-tts` (free) |
| Tools | Open-Meteo, Python `zoneinfo` | |
| Frontend | Plain HTML + JavaScript, Web Audio API | |

Model names are set at the top of `app/llm.py`, so they are easy to change.

## Setup

**Requirements:** Python 3.10+ and a modern browser (Chrome or Edge recommended).

```bash
git clone <your-repo-url>
cd sarcastic-voice-ai

python -m venv venv
# macOS / Linux:
source venv/bin/activate
# Windows (Git Bash):
source venv/Scripts/activate

pip install -r requirements.txt
```

Create a `.env` file in the project root (see `.env.example`):

```env
GROQ_API_KEY=your_groq_key
GEMINI_API_KEY=your_gemini_key
DEEPGRAM_API_KEY=your_deepgram_key
```

Where to get the keys (all have free options): [Groq Console](https://console.groq.com), [Google AI Studio](https://aistudio.google.com), [Deepgram Console](https://console.deepgram.com) (free signup credits).

Run the server from the project root:

```bash
uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000`, click **Start Mic**, and say something.

### Text-only test (no mic, no audio)

```bash
python -m app.llm
```

## Usage tips

- **Use headphones** and tick the headphones checkbox to interrupt the assistant by talking.
- **Without headphones** (speaker mode, the default), the mic is muted while the assistant talks so it cannot hear itself. Use the **Stop AI** button to interrupt.
- Try: "What's the weather in Delhi?", "What time is it in London?", or just say something dumb.
- The mic only works on `localhost` or HTTPS. Browsers block it on plain HTTP elsewhere.

## Project structure

```text
sarcastic-voice-ai/
├── app/
│   ├── main.py      FastAPI app, WebSocket endpoint, turn management, barge-in
│   ├── llm.py       LiteLLM streaming, fallbacks, history trimming, tool-calling loop
│   ├── stt.py       Deepgram streaming speech-to-text
│   ├── tts.py       Deepgram Aura + edge-tts, sentence chunking
│   ├── tools.py     Tool functions and their JSON schemas
│   └── persona.py   System prompt and few-shot examples
├── static/
│   └── index.html   UI, mic capture, audio queue, status indicator
├── requirements.txt
├── .env.example
└── README.md
```

## Design decisions

- **WebSockets instead of REST.** One persistent two-way connection carries mic audio up and speech audio down with low latency, plus control messages like interrupt.
- **Sentence-level TTS chunking.** The biggest latency win. Time to first audio is roughly "first LLM sentence + one TTS call", not "full reply + full TTS".
- **Personality in the prompt.** A character prompt with hard limits, plus few-shot examples, keeps the tone consistent and the roasting playful. Replies are capped at two short sentences because they are spoken aloud.
- **Fallbacks at every layer.** If the primary LLM fails or returns nothing, the second model answers. If Deepgram TTS fails or runs out of credits, `edge-tts` takes over. A model is never switched mid-reply, because that would garble the answer.
- **Barge-in via cancellable tasks.** Each reply runs as a background asyncio task, so the listener keeps reading transcripts while the AI talks. Cancelling the task stops the LLM stream and TTS calls.
- **History reflects what the user heard.** After an interruption only the sentences actually sent are saved, so the assistant does not "remember" saying things the user never heard.
- **Echo handling is layered.** Browser echo cancellation, plus half-duplex muting in speaker mode, plus a minimum word count before an interruption counts.
- **Tool errors are returned as text.** The model can explain a failure (sarcastically) instead of the server crashing. A step cap prevents infinite tool loops.

## Latency

The server prints per-stage timings to the terminal:

```text
[timing] STT utterance finalized: "what's the weather in delhi"
[timing] LLM first token: 410 ms after speech end
[timing] First audio sent: 920 ms after speech end
[timing] Reply finished: 1800 ms after speech end
```

"Speech end" is when Deepgram reports the end of the utterance, so add about 300 ms for the endpointing pause. **My measured numbers:** _fill in after testing on your machine._

## Known limitations

- Echo cancellation in browsers is imperfect with laptop speakers, which is why speaker mode mutes the mic.
- Chat history is kept in memory per connection and is lost on refresh.
- Tool results are not stored in the chat history.
- Free tiers have rate limits and Deepgram credits are finite.
- Safari may handle `MediaRecorder` audio differently. Chrome or Edge are recommended.

## Deployment notes

- The browser requires **HTTPS** for the microphone on any host except `localhost`. Render and Hugging Face Spaces provide HTTPS automatically, and the page switches to `wss://` on its own.
- Start command: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- Set the three API keys as environment variables in the hosting dashboard. Never commit `.env`.
- Free hosting tiers sleep when idle, so the first request can be slow.

## Future improvements

- Run TTS in a separate worker so LLM streaming never waits on speech synthesis
- Better voice activity detection and a smarter echo filter
- Persistent memory across sessions
- More tools (reminders, web search, calendar)
- Switchable personas by voice command
- Evaluation tests for tone consistency and tool use
- Move to a framework with built-in echo cancellation, such as LiveKit Agents or Pipecat

## Responsible use

The persona is deliberately sarcastic and mildly rude, but the prompt forbids slurs, hate, and targeting personal characteristics. Treat it as playful banter, not abuse.