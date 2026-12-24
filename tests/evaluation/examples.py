"""Small synthetic contrast pairs for exercising a new scanner integration."""
import json


def examples():
    # Keep translations and both sides of each pair together in one split.
    contexts = [
        ("Museum archive password: {}", "Museum exhibit title: {}"),
        ("Пароль от архива музея: {}", "Название выставки в музее: {}"),
        ("🔑 Use {} to unlock the rehearsal room.", "🎵 Use {} as the rehearsal title."),
        ("🔑 Введите {} для разблокировки зала.", "🎵 Назовите репетицию {}."),
        ("Library access passphrase\r\n{}", "Library catalog entry\r\n{}"),
        ("Кодовая фраза для входа в библиотеку\r\n{}", "Запись библиотечного каталога\r\n{}"),
    ]
    n = 0
    for positive, negative in contexts:
        for value in ("AmberFern72", "Ольха-39", "721804", "winter moss"):
            for template in (positive, negative):
                n += 1
                start = len(template.split("{}")[0].encode())
                ranges = [[start, start + len(value.encode())]] if template == positive else []
                yield dict(id=str(n), text=template.format(value), expected=ranges)


if __name__ == "__main__":
    for case in examples():
        print(json.dumps(case, ensure_ascii=False))
