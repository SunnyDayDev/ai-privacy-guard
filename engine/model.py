"""Classify overlapping windows. Offsets from Tokenizers are character offsets."""
import numpy as np
from tokenizers import Tokenizer
import onnxruntime as ort

from adapters import windows
from decoding import segments, sensitivity, viterbi


def session():
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.add_session_config_entry("session.disable_prepacking", "1")
    return ort.InferenceSession("/model/model_quantized.onnx", options,
                                providers=["CPUExecutionProvider"])


LABELS = ("ACCOUNT_NUMBER", "ADDRESS", "PRIVATE_DATE", "EMAIL", "PERSON", "PHONE",
          "SECURE_URL", "SECRET")


class OpenAI:
    engine = "privacy-guard-openai"

    def __init__(self):
        self.model = session()
        self.tokenizer = Tokenizer.from_file("/model/tokenizer.json")
        list(self.spans("warmup", {}, profile="context"))

    def spans(self, text, options, *, profile):
        mode = sensitivity(options, default="argmax", allow_argmax=True)
        for ids, offsets in windows(self.tokenizer, text, 1024):
            window = np.asarray([ids], dtype=np.int64)
            scores, = self.model.run(None, {"input_ids": window, "attention_mask": np.ones_like(window)})
            if scores.shape != (*window.shape, 33) or not np.isfinite(scores).all():
                raise ValueError()
            if mode is None:
                labels = scores[0].argmax(axis=-1)
            else:
                labels = viterbi(scores[0].tolist(), mode)
            for first, pos, group in segments(labels, constrained=mode is not None):
                a, b = offsets[first][0], offsets[pos - 1][1]
                while a < b and text[a].isspace():
                    a += 1
                if a < b:
                    yield int(a), int(b), LABELS[group]
