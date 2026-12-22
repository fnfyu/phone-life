"""Shared Android input contracts and transport errors."""
from __future__ import annotations

import re
from typing import Any

PACKAGE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$")


SERIAL = re.compile(r"^[A-Za-z0-9_.:\[\]-]{1,256}$")


class ControllerError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def require_serial(value: Any) -> str:
    if not isinstance(value, str) or not SERIAL.fullmatch(value) or value.startswith("-"):
        error = ControllerError("INVALID_SERIAL", "An explicit valid device serial is required")
        error.dispatched = False
        raise error
    return value


def integer(value: Any, name: str, minimum: int = 0, maximum: int = 100000) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise ControllerError("INVALID_PARAMS", f"{name} must be an integer in {minimum}..{maximum}")
    return value


def package_name(value: Any) -> str:
    if not isinstance(value, str) or not PACKAGE.fullmatch(value):
        raise ControllerError("INVALID_PARAMS", "Invalid Android package name")
    return value

