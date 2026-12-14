import os
from typing import Iterator
from dotenv import load_dotenv
from litellm import completion, stream_chunk_builder
from app.persona import SYSTEM_PROMPT, FEW_SHOT_EXAMPLES
from app.tools import TOOLS_SCHEMA, run_tool

load_dotenv()

PRIMARY_MODEL = "groq/openai/gpt-oss-20b"
FALLBACK_MODEL = "gemini/gemini-3.5-flash-lite"
REQUEST_TIMEOUT = 10  # Seconds before giving up on a slow API response
ERROR_REPLY = "Even my brain is tired of you. Try again."

MAX_TOOL_STEPS = 3  # Prevent infinite tool-calling loops

# Spoken immediately when the model decides to call a tool, so the user
# is not sitting in silence while the tool runs.
FILLER_LINE = "Hold on, I'm not your personal assistant, but fine. "

# Hidden "thinking" tokens count toward max_tokens, so this is only a
# safety ceiling. Reply SHORTNESS comes from the system prompt.
MAX_TOKENS = 500

# Extra settings per model. gpt-oss is a reasoning model, so we ask it to
# think as little as possible to keep voice latency low.
MODEL_OPTIONS = {
    PRIMARY_MODEL: {"reasoning_effort": "low"},
    FALLBACK_MODEL: {},
}

# Messages that must never be trimmed: system prompt + few-shot examples
PROTECTED_COUNT = 1 + len(FEW_SHOT_EXAMPLES)


def build_initial_history() -> list[dict]:
    """Start every conversation with the persona rules and examples."""
    return [{"role": "system", "content": SYSTEM_PROMPT.strip()}] + FEW_SHOT_EXAMPLES


def trim_history(history: list[dict], max_messages: int = 10) -> list[dict]:
    """
    Keep the system prompt and few-shot examples (the personality),
    plus only the last `max_messages` real conversation messages.
    """
    protected = history[:PROTECTED_COUNT]
    conversation = history[PROTECTED_COUNT:]

    if len(conversation) <= max_messages:
        return history  # Nothing to trim yet

    conversation = conversation[-max_messages:]

    # Never start the conversation on an assistant message
    while conversation and conversation[0]["role"] != "user":
        conversation = conversation[1:]

    return protected + conversation


def stream_reply(history: list[dict]) -> Iterator[str]:
    """
    Stream reply text, with tool calling (the agent loop):

        ask the model -> it may request a tool -> we run it ->
        send the result back -> repeat until it answers in plain text.

    Falls back to the second model if the first fails before saying anything.
    """
    messages = trim_history(history)

    for model in (PRIMARY_MODEL, FALLBACK_MODEL):
        started = False   # Did we send ANYTHING to the user (text or filler)?
        had_text = False  # Did the model itself produce spoken text?
        # Tool messages live only in this local copy. The caller's `history`
        # stays a clean user/assistant conversation.
        working_messages = list(messages)

        try:
            # One extra round at the end so the model can always give a final
            # text answer after the last tool result.
            for step in range(MAX_TOOL_STEPS + 1):
                is_last_step = step == MAX_TOOL_STEPS

                response = completion(
                    model=model,
                    messages=working_messages,
                    tools=TOOLS_SCHEMA,
                    # On the last round, forbid tools so we get words, not another loop
                    tool_choice="none" if is_last_step else "auto",
                    temperature=0.8,
                    max_tokens=MAX_TOKENS,
                    stream=True,
                    timeout=REQUEST_TIMEOUT,
                    **MODEL_OPTIONS.get(model, {}),
                )

                chunks = []
                finish_reason = None
                for chunk in response:
                    chunks.append(chunk)
                    if not chunk.choices:
                        continue
                    choice = chunk.choices[0]
                    if choice.finish_reason:
                        finish_reason = choice.finish_reason
                    delta = choice.delta

                    if delta.content:
                        started = True
                        had_text = True
                        yield delta.content

                    # The model just started asking for a tool: speak a filler
                    # line NOW, while the arguments stream and the tool runs.
                    if getattr(delta, "tool_calls", None) and not started:
                        started = True
                        yield FILLER_LINE

                # LiteLLM reassembles the streamed pieces into one complete
                # message (tool names, JSON arguments, provider extras).
                rebuilt = stream_chunk_builder(chunks, messages=working_messages)
                if rebuilt is None:
                    raise ValueError(f"{model} returned no data")
                assistant_msg = rebuilt.choices[0].message
                tool_calls = getattr(assistant_msg, "tool_calls", None)

                # No tool requested: this was the final answer
                if not tool_calls:
                    if had_text:
                        return
                    if started:  # Only the filler was spoken
                        yield "I forgot what I was going to say. Ask me again."
                        return
                    raise ValueError(
                        f"{model} returned an empty reply (finish_reason={finish_reason})"
                    )

                # Run each requested tool and feed the results back
                working_messages.append(assistant_msg)
                for tc in tool_calls:
                    name = tc.function.name
                    args = tc.function.arguments
                    print(f"[tool] Calling {name}({args})")
                    result = run_tool(name, args)
                    print(f"[tool] Result: {result}")
                    working_messages.append(
                        {"role": "tool", "tool_call_id": tc.id, "content": result}
                    )

            # Only reached if the model asked for tools even on the last round
            yield "I got tangled up in my own tools. Ask me again."
            return

        except Exception as err:
            print(f"\n[warn] {model} failed: {err}")
            if started:
                # Part of a reply was already sent. Switching models now would
                # garble the answer, so close it off in character.
                yield " Never mind, my brain glitched."
                return

    # Both models failed before producing anything
    yield ERROR_REPLY


def main():
    if not os.getenv("GROQ_API_KEY") and not os.getenv("GEMINI_API_KEY"):
        print("Missing API keys in .env")
        return

    history = build_initial_history()
    print("Sarcastic AI ready (streaming). Type 'quit' to exit.\n")

    while True:
        user_text = input("You: ").strip()
        if not user_text:
            continue
        if user_text.lower() in {"quit", "exit"}:
            break

        history.append({"role": "user", "content": user_text})

        print("AI: ", end="", flush=True)
        full_reply = ""
        for token in stream_reply(history):
            print(token, end="", flush=True)
            full_reply += token
        print("\n")

        history.append({"role": "assistant", "content": full_reply})


if __name__ == "__main__":
    main()