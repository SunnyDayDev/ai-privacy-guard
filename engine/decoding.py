"""Constrained BIOES decoding for the pinned OPF label order (O, then B/I/E/S)."""

# Project presets in logit units. Balanced matches OPF's neutral transitions.
# Each pair gives (span entry, background token), including at position zero.
BIASES = {"precise": (-1.0, 2.5), "balanced": (0.0, 0.0), "sensitive": (1.0, -1.0)}
BEGIN = range(1, 33, 4)
CLOSED = (0, *(label for b in BEGIN for label in (b + 2, b + 3)))


def viterbi(rows, sensitivity):
    """Maximize total logits plus span entry and background scores."""
    if sensitivity not in BIASES:
        raise ValueError()
    bias, background = BIASES[sensitivity]
    # A virtual background token permits only O, B and S at the start.
    scores = [0.0] + [float("-inf")] * 32
    history = []
    for row in rows:
        # All new spans and O share the same legal predecessors (O/E/S).
        closed = max(CLOSED, key=scores.__getitem__)
        prev = bytearray(33)
        prev[0] = closed
        current = [scores[closed] + row[0] + background]
        entry = scores[closed] + bias
        for b in BEGIN:
            # I and E can follow only B or I of their own category.
            inside = b if scores[b] >= scores[b + 1] else b + 1
            prev[b] = prev[b + 3] = closed
            prev[b + 1] = prev[b + 2] = inside
            current.extend((entry + row[b], scores[inside] + row[b + 1],
                            scores[inside] + row[b + 2], entry + row[b + 3]))
        history.append(prev)
        scores = current

    label = max(CLOSED, key=scores.__getitem__)
    labels = [0] * len(history)
    for i in reversed(range(len(history))):
        labels[i] = label
        label = history[i][label]
    return labels


def segments(labels, *, constrained):
    """Yield token intervals. Legacy argmax groups adjacent labels by category."""
    pos = 0
    while pos < len(labels):
        if not labels[pos]:
            pos += 1
            continue
        group = (labels[pos] - 1) // 4
        first = pos
        pos += 1
        while pos < len(labels) and (labels[pos] - 1) // 4 == group:
            if constrained and (labels[pos] - 1) % 4 in (0, 3):  # B or S
                break
            pos += 1
        yield first, pos, group


def sensitivity(options, *, default, allow_argmax):
    if options.keys() - {"decoder", "sensitivity"}:
        raise ValueError()
    decoder = options.get("decoder", "viterbi" if "sensitivity" in options else default)
    if decoder == "argmax" and allow_argmax and "sensitivity" not in options:
        return None
    mode = options.get("sensitivity", "balanced")
    if decoder != "viterbi" or not isinstance(mode, str) or mode not in BIASES:
        raise ValueError()
    return mode
