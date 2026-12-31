FROM python:3.13-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY --chmod=444 categories.json adapters.py bridge.py detect.py model_api.py policy.json program.py protocol.py server.py worker.py ./
COPY --chmod=555 bridge.py /usr/local/bin/privacy-worker
RUN mkdir -p /models/privacy-guard-openai /models/privacy-guard-kordon && chown -R 65534:65534 /models
USER 65534:65534
CMD ["python", "worker.py"]
