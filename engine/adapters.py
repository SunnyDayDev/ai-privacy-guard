"""Local inference port. Heavy dependencies belong to the selected adapter."""
from collections.abc import Iterable
from typing import Protocol


class ModelAdapter(Protocol):
    engine: str

    def spans(self, text: str, options: dict, *, profile: str) -> Iterable[tuple[int, int, str]]:
        """Yield half-open character offsets and a protocol category."""
        ...


def load_model(engine="openai") -> ModelAdapter:
    if engine == "openai":
        from model import OpenAI
        return OpenAI()
    if engine == "kordon":
        from kordon import Kordon
        return Kordon()
    raise ValueError()


def windows(tokenizer, text, size, overlap=128):
    encoded = tokenizer.encode(text, add_special_tokens=False)
    ids, offsets = encoded.ids, encoded.offsets
    if len(ids) != len(offsets) or tokenizer.decode(ids, skip_special_tokens=False) != text:
        raise ValueError()
    for start in range(0, len(ids), size - overlap):
        yield ids[start:start + size], offsets[start:start + size]
        if start + size >= len(ids):
            break
