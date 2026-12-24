//! Context for reviewable disclosures. Each expression captures the supplied
//! value. No text is normalized before finding byte offsets.
use super::Decision::{self, Review};
use regex::Regex;
use std::sync::LazyLock;

pub(super) const RULES: &[(&str, &str, Decision)] = &[
    (
        "provider_token",
        r"\b(npm_[a-zA-Z0-9]{36}|glpat-[a-zA-Z0-9_-]{20}|AIza[a-zA-Z0-9_-]{35})(?:$|[^a-zA-Z0-9_-])",
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:api[ -]ключ|ключ (?:для )?api|секрет (?:для )?подписи|api [a-z -]{0,30}key|ключ доступа|access key|ключ подписи|токен доступа)\b(?:[\p{L} .-]{0,48})[ \t]*(?:[:=—–-]|\bis\b)[ \t]*[`"'«“]?([a-z0-9_+/-]{10,}={0,2})"#,
        Review,
    ),
    // Exports and client authentication. Only the credential column is sensitive.
    (
        "credential",
        r#"(?i)<(?:password|passwd|passphrase|apiKey|token|secret)>([^<\r\n]+)</"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:mysql(?:dump)?|mariadb)[ \t]+(?:[^\r\n;|&]+?[ \t]+)?-p("[^"\r\n]+"|'[^'\r\n]+'|[^-\s"'][^\s;&|]*)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:https?|curl)[ \t]+(?:[^\r\n;|&]+?[ \t]+)?(?:--auth|-a|-u|--user)[ =]+["']?[^:\s"']+:([^"';\s]+)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)["'](?:x-api-key|x-auth-token|x-access-token|api-key)["'][ \t]*,[ \t]*["']([^"'\r\n]+)["']"#,
        Review,
    ),
    (
        "authorization",
        r"(?i)\bauthorization:[ \t]*(?:token|apikey)[ \t]+([a-z0-9._+/=-]{8,})",
        Review,
    ),
    (
        "credential",
        r#"(?i)(?:["']name["']\s*:\s*["'](?:j?session_?id|phpsessid|connect\.sid|auth_session|session_token|sid)["']\s*,\s*["']value["']\s*:|cookies\[["'](?:session_?id|session_token|sid|auth_token)["']\]\s*=)\s*["']([^"'\r\n]+)["']"#,
        Review,
    ),
    // Strong lexical evidence allows a little more distance from the marker.
    (
        "credential",
        r"(?i)\b(?:пароль|паролем|токен|password|passphrase|api[ -]key|ключ api|access token|access key|ключ доступа|секрет клиента)\b(?:[ .]+[a-zа-яё-]+){0,6}[ .]+(?P<nearby>[a-zа-яё0-9_+@#!$%/-][a-zа-яё0-9_+@#!$%/.-]{7,}[a-zа-яё0-9_+@#!$%/=-])",
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:password|passphrase|пароль|паролем|парольная фраза|кодовая фраза)\b(?:[ \t]+[a-zа-яё-]+){0,4}(?:\.[ \t]+(?:enter|type|введи(?:те)?|укажи(?:те)?)(?: туда)?)?[ \t:=—–]+["“«'`](?P<phrase>[^"”»'`\r\n]+)["”»'`]"#,
        Review,
    ),
    (
        "password",
        r"(?i)\b(?:(?:recovery|seed|backup|unlock|secret) phrase|фраза (?:восстановления|для восстановления|разблокировки)(?: [а-яё]+){0,2}|сид-фраза)[ \t]*(?:[:=—–]|is\b)[ \t]*([^\r\n]+)",
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:wpa[23]?(?:[ -]?(?:key|psk|пароль))|ключ (?:wpa[23]?|сети)|пароль (?:точки доступа|сети)|psk|secret_key_base)\b[ \t]*[:=][ \t]*("[^"\r\n]+"|'[^'\r\n]+'|[^\s,;"']+)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)\bset_?(?:api_?key|token|password|access_?token|secret)\([ \t]*['"]([^"'\r\n]+)['"]\)"#,
        Review,
    ),
    (
        "credential",
        r#"\bsshpass[ \t]+-p[ \t]*("[^"\r\n]+"|'[^'\r\n]+'|[^-\s"'][^\s]*)"#,
        Review,
    ),
    (
        "otp",
        r"(?i)\b(?:code to (?:sign in|log in|verify|confirm)|код для (?:входа|авторизации|подтверждения)|(?:verification|one[ -]time|login|sign[ -]in|confirmation|security) code|(?:одноразовый|проверочный) код)\b(?:[ \t]+(?:from|on|to|for|с|от|на|в|для) [a-zа-яё -]{1,34})?[ \t]*[:,—–-][ \t]*(\d{2,4}[ \t-]?\d{2,4})\b",
        Review,
    ),
    // Passphrases may contain spaces. Keep free text on one line.
    (
        "credential",
        r#"(?i)\b(?:пароль(?: от| для) [\p{L}\d_-]+(?: [\p{L}\d_-]+)?|ключ (?:для входа|доступа|api)|пароль к ней)[ \t]+(?:у нас|у меня|теперь|равен|[—–:-])[ \t]+([^\s,;"'«»]+)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:пароль|паролем|unlock phrase|recovery phrase|(?:кодовая|парольная) фраза|фраз[ау] для (?:входа|расшифровки)|(?:введи(?:те)?|укажи(?:те)?) фразу|passphrase|password|access token|токен|ключ доступа)\b(?:[ \t]+(?:(?:от|для|на|к|for|в) [\p{L}-]+(?: [\p{L}-]+){0,2}|там|теперь|в кавычках|доступа|contains spaces|is|was|to|равен|на|для входа|у меня|у нас)){0,2}(?:[ \t]+|[ \t]*[:=—–-][ \t]*)["«“'`](?P<phrase>[^"»”'`\r\n]+)["»”'`]"#,
        Review,
    ),
    (
        "password",
        r#"(?i)\b(?:парольная фраза|passphrase)[ \t]+(?:[:=—–-]|is\b|равна)(?:[ \t]+|\r?\n)([^\s«“"'][^\r\n]*)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:used?|try|chose|set)[ \t]+[“«"`']?([^\r\n”»"`']{4,128}?)[”»"`']? as (?:(?:the|a|your|my|its) )?(?:(?:temporary|master|signing|new) )?(?:password|passphrase|secret)\b"#,
        Review,
    ),
    (
        "credential",
        r"(?i)\b(?:service key|signing key|api key|access token):[ \t]*\r?\n```\r?\n([^\s`]+)\r?\n```",
        Review,
    ),
    (
        "credential",
        r"(?i)\b(?:пароль|паролем|password|passphrase|токен|token|access key|ключ доступа|кодовая фраза)\b[ \t]+(?:for|для|к|от|на|to)[ \t]+[\p{L}-]+(?: [\p{L}-]+){0,4}[ \t]*(?:[:=—–→]|\bis\b|\bтеперь\b)[ \t]*(?P<mixed>[\p{L}\d_+@#!$%/=-][\p{L}\d_+@#!$%/=.-]{4,}[\p{L}\d_+@#!$%/=-])",
        Review,
    ),
    // Mixed tokens require an explicit credential marker, never entropy alone.
    (
        "credential",
        r#"(?i)\b(?:api[ _-]?key|токен|ключ (?:api|доступа|разработчика)|пароль|secret|(?:access|refresh|api|bot) token|(?:api|security|shared|service|signing|private) key)\b(?:[ \t]+(?:доступа|восстановления|авторизации|теперь|сейчас|выдали|у меня|у нас|вот|такой|на|для входа|is|was|reads|to|value|changed to)){0,3}(?:[ \t]+|[ \t]*[—–→-][ \t]*|\r?\n)(?P<mixed>[\p{L}\d_+@#!$%/=-][\p{L}\d_+@#!$%/=.-]{5,}[\p{L}\d_+@#!$%/=-])"#,
        Review,
    ),
    (
        "credential",
        r"(?i)\b(?P<mixed>[\p{L}\d_+@#!$%/=-][\p{L}\d_+@#!$%/=.-]{5,}[\p{L}\d_+@#!$%/=-])[ \t]+(?:(?:в качестве (?:ключа|токена|пароля|секрета))|(?:как |[—–-] )(?:(?:мой|наш|новый|временный) ){0,2}(?:пароль|ключ|токен)|(?:is|as) (?:(?:the|my|a|new|temporary) ){0,2}(?:api key|token|password))\b",
        Review,
    ),
    // Require authentication language for short numeric values.
    (
        "otp",
        concat!(
            r"(?i)\b(?:(?:выдало|прислал[аио]?|отправил[аио]?|получил[аио]?|ваш) код|код (?:двухфакторной (?:аутентификации|авторизации)|подтверждения|авторизации|проверки|для входа|доступа|входа|из (?:смс|sms|письма))|",
            r"(?:одноразовый|проверочный|временный|смс|sms)[ -]код|(?:для входа|для авторизации)[^\r\n.]{0,40}введите код|",
            r"(?:verification|security|sign[ -]in|login|one[ -]time|2fa|sms|authentication|confirmation|recovery|access|auth|backup) code|",
            r"одноразовый пароль|authenticator (?:says|shows)|one[ -]time password|otp|(?:пин|pin)(?:[ -](?:код|code))?)\b",
            r"(?:[ \t]+(?:для|от|к|на|sent|for|to|из|left,) [^\r\n\d:]{1,36})?[ \t]*(?:[:=—–-]|is\b)?[ \t]*(\d{2,4}[ \t-]?\d{2,4})\b"
        ),
        Review,
    ),
    (
        "otp",
        r"(?i)\b(\d{2,4}[ \t-]?\d{2,4})[ \t]+(?:from (?:the |my )?authenticator|[—–-] (?:ваш )?(?:одноразовый код|код (?:подтверждения|входа|для входа|для авторизации))|is (?:your|my|the) (?:verification code|one-time (?:code|password)|sign-in code|login code)|to (?:confirm|verify|log in)\b)",
        Review,
    ),
    (
        "otp",
        r"(?i)\b(?:cv[cv]2?|св[вс]|цв[вц]|код (?:безопасности|с (?:обратной стороны|оборота) карты)|карт\p{L}* (?:сзади|с обратной стороны)[^\d\r\n.]{0,20}код|card security code|три цифры (?:на обороте|сзади))\b[^\d\r\n.]{0,42}\b(\d{3,4})\b",
        Review,
    ),
    (
        "otp",
        r"(?i)\b(\d{3,4})\b[ \t]*(?:[—–:-]|это|is)?[ \t]*(?:(?:мой|ваш|my|the) )?(?:cv[cv]2?|св[вс]|цв[вц]|код безопасности карты|card security code)\b",
        Review,
    ),
    // Session identifiers can appear in structured exports without a Cookie header.
    (
        "credential",
        r#"(?i)["'](?:j?session_?id|phpsessid|connect\.sid|auth_session|session_token)["'][ \t]*:[ \t]*["']([^"'\r\n]+)["']"#,
        Review,
    ),
    // Only interpret short flags with the corresponding tool.
    (
        "credential",
        r#"(?i)\b(?:cookie[ \t]*[:=][ \t]*['"]?(?:[^\r\n;]*;[ \t]*)*?|session cookie[^\r\n:]{0,32}:\r?\n|curl[ \t]+(?:--cookie|-b)[ \t]+['"]?)(?:connect\.)?(?:j?session(?:_?id)?|phpsessid|sid|auth(?:_token|_session)?)=([^\s;'"`]+)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)(?:^|\s)--(?:password|passphrase|api-key|(?:access-|auth-)?token|client-secret)[ \t]+("[^"\r\n]+"|'[^'\r\n]+'|[^-\s"'][^\s]*)"#,
        Review,
    ),
    (
        "credential",
        r#"(?i)\b(?:redis-cli\b[^\r\n|;&]{0,128}?[ \t]-a|(?:docker|podman) login\b[^\r\n|;&]{0,128}?[ \t]-p)[ \t]+("[^"\r\n]+"|'[^'\r\n]+'|[^-\s"'][^\s]*)"#,
        Review,
    ),
    (
        "credential",
        r"(?i)\bWIFI:(?:[^;\r\n]*;)*P:((?:\\.|[^;\\\r\n])+);",
        Review,
    ),
];

// Restrict these exclusions to unquoted syntactic contexts. A literal such
// as password=str or a quoted value still needs review.
fn syntax(prefix: &str, value: &str, suffix: &str) -> bool {
    static VAULT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"\A(?:"[a-zA-Z0-9_./-]+"|'[a-zA-Z0-9_./-]+')\)[ \t]*;?[ \t]*(?:\r?\n|\z)"#)
            .unwrap()
    });
    match value {
        "None" => {
            prefix.ends_with(" is ")
                && prefix
                    .rsplit('\n')
                    .next()
                    .is_some_and(|s| s.contains("assert ") || s.contains("if "))
        }
        "await"
            if matches!(
                suffix.lines().next().unwrap_or("").trim_end_matches(';'),
                " promptPassword()" | " readPassword()" | " getPassword()"
            ) =>
        {
            true
        }
        "vault.read(" | "vault.get(" => VAULT.is_match(suffix),
        "await" => {
            static CALL: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(
                    r"\A vault\.(?:get|read)\([a-zA-Z_][a-zA-Z0-9_]*\)[ \t]*;?[ \t]*(?:\r?\n|\z)",
                )
                .unwrap()
            });
            CALL.is_match(suffix)
        }
        "str)" | "str" | "string" | "string):" | "string)" => {
            prefix.trim_end().ends_with(':')
                && prefix
                    .rsplit('\n')
                    .next()
                    .is_some_and(|s| s.contains("def ") || s.contains("function "))
        }
        "required" => {
            prefix.ends_with(" is ")
                && (suffix.starts_with(" for ")
                    || (prefix.to_ascii_lowercase().contains("error:")
                        && suffix.lines().next().unwrap_or("").trim().is_empty()))
        }
        _ => false,
    }
}

// Only a complete lookup may be suppressed by the environment reference preset.
fn lookup_end(text: &str, start: usize) -> Option<usize> {
    static LOOKUP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r#"\A(?:os|System)\.getenv\((?:"[A-Za-z_][A-Za-z0-9_]{0,127}"|'[A-Za-z_][A-Za-z0-9_]{0,127}')\)"#
    ).unwrap()
    });
    let end = start + LOOKUP.find(&text[start..])?.end();
    let rest = text[end..].trim_start_matches([' ', '\t']);
    (rest.is_empty() || rest.starts_with([')', ',', ';', '\r', '\n'])).then_some(end)
}

// Simple delimited exports only. The separator and column position come
// from the header. Stop on malformed rows or the first mismatched width.
pub(super) fn export_values(text: &str) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
    let mut table: Option<(char, usize, usize)> = None;
    let mut offset = 0;
    text.split_inclusive('\n').filter_map(move |row| {
        let base = offset;
        offset += row.len();
        let line = row.trim_end_matches(['\r', '\n']);
        if let Some((separator, column, width)) = table {
            let mut fields = line.split(separator);
            let start = base
                + fields
                    .by_ref()
                    .take(column)
                    .map(|f| f.len() + 1)
                    .sum::<usize>();
            if let Some(value) = fields.next()
                && fields.count() + column + 1 == width
            {
                return (!value.is_empty()).then_some(start..start + value.len());
            }
            table = None;
        }
        let separator = if line.contains('\t') {
            '\t'
        } else if line.contains(',') {
            ','
        } else {
            return None;
        };
        let mut user = false;
        let mut password = None;
        let mut width = 0;
        for (i, field) in line.split(separator).enumerate() {
            if i >= 32 {
                return None;
            }
            let name = field.trim_matches('"');
            if name.eq_ignore_ascii_case("password") {
                password = Some(i);
            }
            user |= ["username", "user", "login", "email"]
                .iter()
                .any(|key| name.eq_ignore_ascii_case(key));
            width += 1;
        }
        if user && let Some(column) = password {
            table = Some((separator, column, width));
        }
        None
    })
}

fn plausible(value: &str) -> bool {
    let lower = value.chars().any(char::is_lowercase);
    let upper = value.chars().any(char::is_uppercase);
    let digit = value.bytes().any(|b| b.is_ascii_digit());
    let symbol = value.contains(['!', '@', '#', '$', '%', '+']);
    lower && (upper || symbol || value.len() >= 18) && digit
}

fn ui_label(prefix: &str) -> bool {
    static LABEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)\b(?:label|button|field|hint|prompt|screen|title|dialog|кнопк[аеиу]|поле|подсказк[аеиу]|надпись|текст)\b"
    ).unwrap()
    });
    LABEL.is_match(prefix)
}

// Expand only whole bracketed instructions, so a custom preset can review
// the whole match. A trailing fragment prevents the exception from applying.
fn instruction_end(text: &str, start: usize) -> Option<usize> {
    static INSTRUCTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\A\[(?:enter (?:your )?password(?: here)?|введите пароль)\](?:\z|[ \t\r\n,;])")
            .unwrap()
    });
    let matched = INSTRUCTION.find(&text[start..])?;
    Some(start + matched.as_str().find(']')? + 1)
}

// Return a valid end offset, or omit a reference or weak contextual match.
// The start always comes from the original capture.
pub(super) fn credential_end(
    text: &str,
    parts: &regex::Captures<'_>,
    m: regex::Match<'_>,
) -> Option<usize> {
    if parts.name("mixed").is_some()
        && !(m.as_str().chars().any(char::is_alphabetic)
            && m.as_str().bytes().any(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let key_start = parts.get(0).unwrap().start();
    if (parts.name("nearby").is_some() && !plausible(m.as_str()))
        || (parts.name("phrase").is_some() && ui_label(&text[key_start..m.start()]))
    {
        return None;
    }
    let left = &text[..m.start()];
    let prefix = &left[left.ceil_char_boundary(left.len().saturating_sub(128))..];
    if syntax(prefix, m.as_str(), &text[m.end()..]) {
        return None;
    }
    let prefix = &text[..key_start];
    // Ignore dependency names, comparisons and non-scalar JSON fields.
    if prefix.ends_with('/') || m.as_str().starts_with('=') || matches!(m.as_str(), "{" | "[" | "(")
    {
        return None;
    }
    let v = m.as_str().trim_matches(['"', '\'']);
    if matches!(
        v,
        "[PASSWORD]" | "[TOKEN]" | "[SECRET]" | "[REDACTED]" | "null" | "true" | "false"
    ) || (v.starts_with('$')
        && v.trim_start_matches('$')
            .trim_matches(['{', '}'])
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_'))
        || v.starts_with("process.env.")
        || v.starts_with("os.environ[")
        || v.chars().all(|c| c == '*')
    {
        return None;
    }

    let extended = match m.as_str() {
        "os.getenv(" | "System.getenv(" => lookup_end(text, m.start()),
        v if v.starts_with('[') => instruction_end(text, m.start()),
        _ => None,
    };
    Some(extended.unwrap_or(m.end()))
}
