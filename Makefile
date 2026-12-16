# RockLab — atalhos de desenvolvimento
PY := engine/.venv/bin
ENGINE := $(PY)/rocklab-engine

.PHONY: help engine-install engine-check process-one test

help:
	@echo "engine-install  cria o venv (Python 3.11) e instala engine + pesos usados"
	@echo "engine-check    versão do CLI + smoke (version)"
	@echo "process-one     roda o pipeline na música de teste (Metallica — One)"
	@echo "test            compila o engine e valida o tab.alphatex com o alphaTab/node"

engine-install:
	python3.11 -m venv engine/.venv
	$(PY)/pip install -U pip
	$(PY)/pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
	$(PY)/pip install audio-separator onnxruntime "numpy<2" muscriptor basic-pitch yt-dlp
	$(PY)/pip install -e engine

engine-check:
	$(ENGINE) version

process-one:
	$(ENGINE) process "https://youtu.be/WM8bTdBs-cw" --out data/WM8bTdBs-cw

test:
	$(PY)/python -m py_compile engine/rocklab_engine/*.py
	cd engine && .venv/bin/python -m pytest tests -q
