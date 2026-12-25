"""Local deterministic rules and model predictions. No logging of input."""
import math
import re
from collections import Counter
from adapters import ModelAdapter
from model_api import Remote, offsets as byte_offsets
from protocol import MANDATORY, OPTIONAL, render, validate, policy, VERSION

# Group 1 captures the value when the context should stay visible.
RULES = {
    "password_line": ("PASSWORD", r"""(?:парол[ьяю]|password|passphrase|passwd|pwd)\b[^:=\n\r]{0,48}[:=]\s*([^\r\n]+)"""),
    "key_value": ("TOKEN", r"""(?:\bkey|ключ(?: лицензии)?|ключ для доступа|api token|api key)\b["']?\s*(?:[:=]|is\b)\s*([^\s]+)"""),
    "birthday": ("PRIVATE_DATE", r"""(?:дат[аы] рождения|date of birth|birthday|dob)\b\s*[:=-]?\s*([^\r\n;]+)"""),
    "pem": ("TOKEN", r"-----BEGIN [^\n]{0,80}PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]{0,80}PRIVATE KEY-----|\Z)"),
    "url": ("SECURE_URL", r"""(?:[a-z][a-z0-9+.-]{1,24}://|www\.|mailto:|https?%3a%2f%2f)[^\s<>"']+"""),
    "bare_url": ("SECURE_URL", r"""(?<![\w@.-])(?:[\w-]+\.)+[a-z]{2,20}/[^\s<>"']*"""),
    "email": ("EMAIL", r"(?<![\w.+-])[\w.%+'-]+@[\w.-]+\.[\w-]+"),
    "credential": ("TOKEN", r"(?<!\w)(?:sk-[a-z0-9_-]{10,}|gh[pousr]_[a-z0-9_]{12,}|github_pat_\w+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|xox[baprs]-[\w-]+)"),
    "auth": ("TOKEN", r"\b(?:bearer|basic)\s+([^\s,;]+)"),
    "password": ("PASSWORD", r"""(?:парол[ьяю]|password|passphrase|passwd|pwd)\b["']?\s*(?:(?:is|равен|от[ \t]+wi-?fi[ \t]+у[ \t]+(?:нас|меня))\s+|[:=]\s*|[-–—]\s+)?("[^\r\n"]+"|'[^'\r\n]+'|[^\s,;]+)"""),
    "token": ("TOKEN", r"""(?:токен|token|secret|api[-_ ]?key|private[-_ ]?key|access[-_ ]?key|ключ(?:\s+api)?)\b["']?\s*(?:[:=]\s*|is\s+)([^\s,;]+)"""),
    "license": ("LICENSE_KEY", r"""(?:лицензионный ключ|ключ активации|лицензия|licen[cs]e(?: key)?|activation key|serial number)\s*(?:[:=]|is)?\s*([a-z0-9_+./=-]{4,}(?:[ ]+[a-z0-9]{4,8})*)"""),
    "serial": ("LICENSE_KEY", r"\b[a-z0-9]{4,6}(?:-[a-z0-9]{4,6}){3,8}\b"),
    "code": ("OTP", r"""(?:\b(?:код(?:а|ом)?|code|pin|otp|cvv|cvc|2fa|mfa)\b)[^\d\r\n]{0,45}?((?:\d[ \t-]?){3,9}\d)(?!\d)"""),
    "code_alpha": ("OTP", r"""(?:\bкод\b|\bcode\b|\botp\b|\bpin\b)[^:\r\n=]{0,45}?(?:[:=]|\bis\b)\s*([a-zа-яё0-9-]{4,20})\b"""),
    "reverse": ("OTP", r"\b(\d{4,10})\b[^\r\n.;!?\d]{0,40}?(?:\bкод\b|\b(?:code|otp|pin)\b)"),
    "document": ("DOCUMENT_ID", r"(?:инн|снилс|паспорт\w*|passport|ssn)\s*[:№#-]?\s*([\d -]{6,24}\d)"),
    "account": ("ACCOUNT_NUMBER", r"(?<!\d)(?:\d[ -]?){12,19}\d(?!\d)"),
    "phone": ("PHONE", r"(?<!\d)(?:\+\d{1,3}|8)[ (.-]*(?:\d[ ().-]*){9}\d(?!\d)"),
    "address": ("ADDRESS", r"(?:адрес(?: доставки| проживания| регистрации)?|shipping address|home address)\s*:\s*([^\r\n;]+)"),
}
PATTERNS = [(name, cat, re.compile(pattern, re.I)) for name, (cat, pattern) in RULES.items()]
RANDOM = re.compile(r"[A-Za-z0-9_+/=-]{20,}")
ORDER = re.compile(r"(?:заказ\w*|order)(?:\s*(?:№|No\.?|number|#|N))?\s*[:#-]?\s*(\d{3,12})\b", re.I)
PRIVATE = re.compile(r"рождени|birthday|birth date|date of birth|dob\b", re.I)
INVISIBLE = re.compile("[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")


def rules(text):
    for name, cat, pattern in PATTERNS:
        for match in pattern.finditer(text):
            yield *match.span(1 if pattern.groups else 0), cat, name
    for hit in RANDOM.finditer(text):
        value = hit[0]
        if len(value) < 24 and not re.search(r"\d", value):
            continue
        freq = [n / len(value) for n in Counter(value).values()]
        if -sum(p * math.log2(p) for p in freq) >= 3.65:
            yield *hit.span(), "TOKEN", "entropy"


def detect(text, model: ModelAdapter, options, model_options, profile):
    offsets = byte_offsets(text)
    hits = set()

    def add(a, b, label, rule, source):
        if options.get(label, True):
            hits.add((offsets[a], offsets[b], label, rule, source))

    for a, b, label, name in rules(text):
        add(a, b, label, name, "rule")
    if INVISIBLE.search(text):
        index = [i for i, c in enumerate(text) if not INVISIBLE.match(c)]
        for a, b, label, name in rules("".join(text[i] for i in index)):
            add(index[a], index[b-1]+1, label, name, "rule")
    # All selected models support context inference. Masking keeps every
    # prediction even when scan heuristics would suppress a date or order.
    masking = profile == "mask"
    inference = "context" if masking else profile
    orders = [] if masking else [m.span() for m in ORDER.finditer(text)]
    expanded = None
    prefix = "opf" if model.engine == "privacy-guard-openai" else model.engine
    for a, b, label in model.spans(text, model_options, profile=inference):
        if (type(a) is not int or type(b) is not int or not 0 <= a < b <= len(text)
                or label not in MANDATORY | OPTIONAL):
            raise ValueError()
        if label == "ACCOUNT_NUMBER" and any(l <= a and b <= r for l, r in orders):
            continue
        # OPF also marks ordinary schedules and amounts as private dates in Russian.
        if not masking and label == "PRIVATE_DATE" and not PRIVATE.search(text[max(0, a-60):b+40]):
            continue
        if label == "SECRET":
            # Avoid leaking fragments if the classifier marks only part of a token.
            if expanded and expanded[0] <= a and b <= expanded[1]:
                continue
            while a and not text[a-1].isspace():
                a -= 1
            while b < len(text) and not text[b].isspace():
                b += 1
            expanded = (a, b)
        add(a, b, label, prefix + "." + label.lower(), "model")
    if len(hits) > 16000:
        raise OverflowError()
    return [dict(start=a, end=b, category=cat, rule_id=name, source=source)
            for a, b, cat, name, source in sorted(hits)]


def process(req, model: ModelAdapter | None = None):
    validate(req)
    options = req.get("options", {}).copy()
    name = options.pop("model", model.engine if model else "privacy-guard-openai")
    if model is None:
        model = Remote(name)
    if name != model.engine:
        raise ValueError()
    settings, revision = policy()
    profile = req["profile"]
    enabled = {} if profile == "mask" else settings[profile]
    output = []
    for item in req["items"]:
        text = item["text"]
        hits = detect(text, model, enabled, options, profile)
        row = dict(id=item["id"], status="complete", findings=hits)
        if req["mode"] == "redact":
            row["redacted_text"] = render(text, hits, profile=profile)
        output.append(row)
    answer = dict(version=1, engine_version=VERSION, policy_version=revision, status="complete", items=output)
    if "options" in req:
        answer["options"] = req["options"]
    return answer
