FROM python:3.13-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OPENBLAS_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false
RUN python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: \
    onnxruntime==1.24.4 tokenizers==0.22.2 numpy==2.4.6
WORKDIR /app
COPY --chmod=444 *.py policy.json ./
USER 65534:65534
CMD ["python", "worker.py"]
