"""Contrato do engine: PROGRESS em stderr, JSON com elapsedSec em stdout."""
import io
import json

from rocklab_engine import contract


def test_progress_line(monkeypatch):
    err = io.StringIO()
    monkeypatch.setattr(contract.sys, "stderr", err)
    contract.progress(42.4, "quase lá")
    assert err.getvalue() == "PROGRESS 42 quase lá\n"


def test_progress_clamps(monkeypatch):
    err = io.StringIO()
    monkeypatch.setattr(contract.sys, "stderr", err)
    contract.progress(-5, "a")
    contract.progress(250, "b")
    assert err.getvalue().splitlines() == ["PROGRESS 0 a", "PROGRESS 100 b"]


def test_emit_injects_elapsed(monkeypatch):
    out = io.StringIO()
    monkeypatch.setattr(contract.sys, "stdout", out)
    contract.emit({"stage": "x", "value": 1})
    obj = json.loads(out.getvalue())
    assert obj["stage"] == "x" and obj["value"] == 1
    assert isinstance(obj["elapsedSec"], (int, float))
