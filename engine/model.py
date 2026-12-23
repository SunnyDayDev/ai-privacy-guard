"""Classify overlapping windows. Offsets from Tokenizers are character offsets."""
import numpy as np
from tokenizers import Tokenizer
import onnxruntime as ort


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
WINDOW, OVERLAP = 1024, 128


class Model:
    def __init__(self):
        self.model = session()
        self.tokenizer = Tokenizer.from_file("/model/tokenizer.json")
        list(self.spans("warmup"))

    def spans(self, text):
        encoded = self.tokenizer.encode(text, add_special_tokens=False)
        ids, offsets = encoded.ids, encoded.offsets
        if self.tokenizer.decode(ids, skip_special_tokens=False) != text:
            raise ValueError()
        for start in range(0, len(ids), WINDOW - OVERLAP):
            window = np.asarray([ids[start:start + WINDOW]], dtype=np.int64)
            scores, = self.model.run(None, {"input_ids": window, "attention_mask": np.ones_like(window)})
            if scores.shape != (*window.shape, 33) or not np.isfinite(scores).all():
                raise ValueError()
            labels = scores[0].argmax(axis=-1)
            pos = 0
            while pos < len(labels):
                if not labels[pos]:
                    pos += 1
                    continue
                group = (labels[pos] - 1) // 4
                first = pos
                pos += 1
                while pos < len(labels) and (labels[pos] - 1) // 4 == group:
                    pos += 1
                a, b = offsets[start + first][0], offsets[start + pos - 1][1]
                while a < b and text[a].isspace():
                    a += 1
                if a < b:
                    yield int(a), int(b), LABELS[group]
            if start + WINDOW >= len(ids):
                break
