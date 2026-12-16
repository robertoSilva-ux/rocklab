"""Contrato de saída do engine: linhas PROGRESS em stderr, JSON final em stdout."""
from __future__ import annotations

import json
import sys
import time

PROCESS_START = time.time()


class EngineError(Exception):
    def __init__(self, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}


def progress(pct: float, msg: str) -> None:
    """Linha de progresso lida pelo servidor: `PROGRESS <0-100> <mensagem>`."""
    p = int(max(0, min(100, round(pct))))
    print(f"PROGRESS {p} {msg}", file=sys.stderr, flush=True)


def emit(obj: dict) -> None:
    """Resultado final (uma única linha JSON em stdout). Ganha elapsedSec do processo."""
    if isinstance(obj, dict):
        obj.setdefault("elapsedSec", round(time.time() - PROCESS_START, 1))
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def emit_error(err: EngineError) -> None:
    print(json.dumps({"error": {"code": err.code, "message": err.message, "details": err.details}},
                     ensure_ascii=False), flush=True)
