"""Schedule timezone for Agent Tasks and Python Tasks cron/once evaluation."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from src.markdowns import get_setting

SCHEDULE_TIMEZONE_SETTING = "schedule_timezone"
DEFAULT_SCHEDULE_TIMEZONE = "UTC"

# Curated list for Settings UI (API also accepts any valid IANA name).
COMMON_SCHEDULE_TIMEZONES = [
    "UTC",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Phoenix",
    "America/Toronto",
    "America/Vancouver",
    "America/Sao_Paulo",
    "Europe/London",
    "Europe/Paris",
    "Europe/Berlin",
    "Europe/Amsterdam",
    "Europe/Madrid",
    "Europe/Rome",
    "Europe/Warsaw",
    "Europe/Moscow",
    "Africa/Johannesburg",
    "Asia/Dubai",
    "Asia/Kolkata",
    "Asia/Singapore",
    "Asia/Shanghai",
    "Asia/Tokyo",
    "Asia/Seoul",
    "Australia/Sydney",
    "Australia/Melbourne",
    "Pacific/Auckland",
]


def validate_timezone_name(name: str) -> str:
    """Return a normalized IANA timezone name, or raise ValueError."""
    raw = (name or "").strip()
    if not raw:
        raise ValueError("Timezone is required")
    try:
        ZoneInfo(raw)
    except ZoneInfoNotFoundError as e:
        raise ValueError(f"Unknown timezone: {raw}") from e
    return raw


def get_schedule_timezone_name() -> str:
    raw = (get_setting(SCHEDULE_TIMEZONE_SETTING) or "").strip()
    if not raw:
        return DEFAULT_SCHEDULE_TIMEZONE
    try:
        return validate_timezone_name(raw)
    except ValueError:
        return DEFAULT_SCHEDULE_TIMEZONE


def get_schedule_tz() -> ZoneInfo:
    return ZoneInfo(get_schedule_timezone_name())


def now_in_schedule_tz() -> datetime:
    return datetime.now(get_schedule_tz())
