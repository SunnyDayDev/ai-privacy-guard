"""Kordon Probe with a frozen bidirectional text encoder and a BiGRU head."""
import json
from pathlib import Path

import numpy as np
from safetensors import safe_open
from tokenizers import Tokenizer
import torch
from torch import nn
from transformers.models.qwen3_5.configuration_qwen3_5 import Qwen3_5TextConfig
from transformers.models.qwen3_5.modeling_qwen3_5 import (
    Qwen3_5TextModel, Qwen3_5TextRotaryEmbedding,
)

from adapters import windows
from decoding import segments, sensitivity

# Pinned checkpoint order: O and 18 BIOES groups. Only SECRET is in scope.
TAGS = 73
SECRET_GROUP = 17


class Head(nn.Module):
    def __init__(self):
        super().__init__()
        self.in_norm = nn.LayerNorm(1024)
        self.gru = nn.GRU(1024, 384, 2, bidirectional=True, batch_first=True)
        self.out_norm = nn.LayerNorm(768)
        self.classifier = nn.Sequential(nn.Linear(768, 384), nn.GELU(),
                                        nn.Identity(), nn.Linear(384, TAGS))

    def forward(self, x):
        states, _ = self.gru(self.in_norm(x))
        return self.classifier(self.out_norm(states))


def decoder(biases):
    """Compile the six learned transition costs and legal BIOES paths."""
    def bias(key):
        value = float(biases["transition_bias_" + key])
        if not np.isfinite(value):
            raise ValueError()
        return value

    transitions = np.full((TAGS, TAGS), -np.inf, dtype=np.float32)
    starts = np.full(TAGS, -np.inf, dtype=np.float32)
    ends = starts.copy()
    starts[0] = ends[0] = 0
    transitions[0, 0] = bias("background_stay")
    for first in range(1, TAGS, 4):
        starts[[first, first + 3]] = 0
        ends[[first + 2, first + 3]] = 0
        transitions[first:first + 2, first + 1] = bias("inside_to_continue")
        transitions[first:first + 2, first + 2] = bias("inside_to_end")
    begin = np.flatnonzero(starts[1:] == 0) + 1
    closed = np.flatnonzero(ends[1:] == 0) + 1
    transitions[0, begin] = bias("background_to_start")
    transitions[closed, 0] = bias("end_to_background")
    transitions[np.ix_(closed, begin)] = bias("end_to_start")

    def decode(scores):
        best = starts + scores[0]
        pointers = []
        for row in scores[1:]:
            step = best[:, None] + transitions
            pointers.append(step.argmax(axis=0))
            best = step.max(axis=0) + row
        tags = [(best + ends).argmax()]
        for pointer in reversed(pointers):
            tags.append(pointer[tags[-1]])
        return tags[::-1]

    return decode


def encoder(root):
    config = json.loads((root / "config.json").read_bytes())["text_config"]
    if config["is_causal"] is not False:
        raise ValueError()
    cfg = Qwen3_5TextConfig.from_dict(config)
    cfg._attn_implementation = "eager"
    # Map only text weights. Avoid a second allocation during initialization.
    with torch.device("meta"):
        model = Qwen3_5TextModel(cfg)
    model.rotary_emb = Qwen3_5TextRotaryEmbedding(config=cfg)
    with safe_open(root / "model.safetensors", framework="pt", device="cpu") as data:
        weights = {k.removeprefix("language_model."): data.get_tensor(k)
                   for k in data.keys() if k.startswith("language_model.")}
    model.load_state_dict(weights, strict=True, assign=True)
    return model.eval()


class Kordon:
    engine = "privacy-guard-kordon"

    def __init__(self, root=Path("/model")):
        torch.set_num_threads(3)
        self.model = encoder(root)
        self.tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
        self.tokenizer.no_truncation()
        self.tokenizer.no_padding()
        self.head = Head()
        checkpoint = torch.load(root / "best.pt", map_location="cpu", weights_only=True)
        self.head.load_state_dict(checkpoint["model_state"], strict=True)
        self.head.eval()
        raw = checkpoint["crf_biases"]
        published = json.loads((root / "viterbi_calibration.json").read_bytes())["biases"]
        midpoint = {k: (float(raw[k]) + v) / 2 for k, v in published.items()}
        self.decoders = {"precise": decoder(raw), "balanced": decoder(midpoint),
                         "sensitive": decoder(published)}
        list(self.spans("warmup", {}, profile="context"))

    @torch.inference_mode()
    def scores(self, ids):
        # Single unpadded sequence with full bidirectional attention.
        result = self.model(input_ids=torch.tensor([ids]), use_cache=False,
                            attention_mask={"full_attention": None, "linear_attention": None})
        scores = self.head(result.last_hidden_state)[0].float().numpy()
        if scores.shape != (len(ids), TAGS) or not np.isfinite(scores).all():
            raise ValueError()
        return scores

    def spans(self, text, options, *, profile):
        if profile not in ("context", "git"):
            raise ValueError()
        decode = self.decoders[sensitivity(options, default="viterbi", allow_argmax=False)]
        for ids, offsets in windows(self.tokenizer, text, 512):
            for first, pos, group in segments(decode(self.scores(ids)), constrained=True):
                if group != SECRET_GROUP:
                    continue
                a, b = offsets[first][0], offsets[pos - 1][1]
                while a < b and text[a].isspace():
                    a += 1
                while a < b and text[b - 1].isspace():
                    b -= 1
                if a < b:
                    yield a, b, "SECRET"
