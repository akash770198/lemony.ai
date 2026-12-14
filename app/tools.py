import inspect
import json
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import httpx


def get_weather(city: str) -> str:
    """Fetch current temperature and wind speed for a city via Open-Meteo."""
    with httpx.Client(timeout=8) as client:
        geo = client.get(
            "https://geocoding-api.open-meteo.com/v1/search",
            params={"name": city, "count": 1},
        )
        geo.raise_for_status()
        results = geo.json().get("results")
        if not results:
            return f"Could not find a city named '{city}'."

        place = results[0]
        weather = client.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": place["latitude"],
                "longitude": place["longitude"],
                "current": "temperature_2m,wind_speed_10m",
            },
        )
        weather.raise_for_status()
        cur = weather.json()["current"]
        return (
            f"{place['name']}, {place.get('country', '')}: "
            f"{cur['temperature_2m']}°C, wind {cur['wind_speed_10m']} km/h."
        )


def get_time(timezone_name: str = "Asia/Kolkata") -> str:
    """Return the current time and date in an IANA timezone, e.g. Asia/Kolkata."""
    try:
        now = datetime.now(ZoneInfo(timezone_name))
    except (ZoneInfoNotFoundError, ValueError, OSError):
        # Bad name from the LLM (e.g. "Delhi"), or the timezone database is
        # missing. On Windows run: pip install tzdata
        return (
            f"Unknown timezone '{timezone_name}'. Use an IANA name such as "
            f"'Asia/Kolkata', 'America/New_York' or 'Europe/London'."
        )
    return (
        f"Current time in {timezone_name} is {now.strftime('%I:%M %p')} "
        f"on {now.strftime('%A, %d %B %Y')}."
    )


# JSON schemas tell the LLM what tools exist and what arguments they expect.
TOOLS_SCHEMA = [
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "Get the current weather (temperature and wind) for a city.",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {"type": "string", "description": "City name, e.g. Delhi or London"}
                },
                "required": ["city"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_time",
            "description": (
                "Get the current time and date in a timezone. If the user does "
                "not name a place, call it without arguments to use India time."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "timezone_name": {
                        "type": "string",
                        "description": "IANA timezone name, e.g. Asia/Kolkata, America/New_York, Europe/London",
                    }
                },
                "required": [],
            },
        },
    },
]

TOOL_FUNCTIONS = {
    "get_weather": get_weather,
    "get_time": get_time,
}


def run_tool(name: str, args_json: str) -> str:
    """Execute a tool safely and return a string result (or error) to the LLM."""
    func = TOOL_FUNCTIONS.get(name)
    if not func:
        return f"Error: unknown tool '{name}'."
    try:
        args = json.loads(args_json) if args_json else {}
        if not isinstance(args, dict):
            return f"Tool '{name}' failed: arguments must be a JSON object."
        # LLMs sometimes invent extra arguments. Keep only the ones the
        # function really accepts, instead of crashing with a TypeError.
        allowed = inspect.signature(func).parameters
        args = {k: v for k, v in args.items() if k in allowed}
        return str(func(**args))
    except Exception as err:
        # Never raise into the LLM loop: return the error as text so the
        # model can explain it (sarcastically) to the user.
        return f"Tool '{name}' failed: {err}"