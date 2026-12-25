"""Which models exist, what they cover, and which one "auto" should use for a language."""

from __future__ import annotations

from dataclasses import dataclass

LANGUAGES: dict[str, str] = {
    "sk": "Slovak", "cs": "Czech", "en": "English", "de": "German", "fr": "French", "es": "Spanish",
    "it": "Italian", "pl": "Polish", "hu": "Hungarian", "uk": "Ukrainian", "ru": "Russian",
    "pt": "Portuguese", "nl": "Dutch", "ro": "Romanian", "bg": "Bulgarian", "hr": "Croatian",
    "sr": "Serbian", "sl": "Slovenian", "mk": "Macedonian", "bs": "Bosnian", "da": "Danish",
    "sv": "Swedish", "no": "Norwegian", "fi": "Finnish", "et": "Estonian", "lv": "Latvian",
    "lt": "Lithuanian", "el": "Greek", "mt": "Maltese", "tr": "Turkish", "ar": "Arabic", "he": "Hebrew",
    "fa": "Persian", "hi": "Hindi", "bn": "Bengali", "ta": "Tamil", "te": "Telugu", "ur": "Urdu",
    "zh": "Chinese", "ja": "Japanese", "ko": "Korean", "vi": "Vietnamese", "th": "Thai",
    "id": "Indonesian", "ms": "Malay", "tl": "Filipino", "ca": "Catalan", "gl": "Galician",
    "eu": "Basque", "cy": "Welsh", "is": "Icelandic", "sq": "Albanian", "hy": "Armenian",
    "ka": "Georgian", "az": "Azerbaijani", "kk": "Kazakh", "be": "Belarusian", "af": "Afrikaans",
    "sw": "Swahili",
}  # fmt: skip

COHERE_LANGUAGES = frozenset(["ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh"])
PARAKEET_LANGUAGES = frozenset(
    ["bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt", "mt", "pl", "pt", "ro", "sk", "sl", "es", "sv", "ru", "uk"]
)


@dataclass(frozen=True)
class Model:
    id: str
    family: str
    repo: str
    revision: str  # exact commit: the files that were tested, whatever happens to the repository later
    label: str
    blurb: str
    languages: frozenset[str]
    download_gb: float


MODELS: dict[str, Model] = {
    m.id: m
    for m in (
        Model(
            "cohere-transcribe-2", "cohere",
            "CohereLabs/cohere-transcribe-2.0", "e7a14c47621a0b2f905fe22e42f601ac0e218201",
            "Cohere Transcribe 2",
            "Most accurate for 14 major languages", COHERE_LANGUAGES, 4.1,
        ),
        Model(
            "parakeet-ultra", "parakeet",
            "moondream/parakeet-ultra", "73175eb7aeb0d82f1e2a6b53b3aabc10a90bcd0b",
            "Parakeet Ultra",
            "Best for Slovak, Czech and other European languages", PARAKEET_LANGUAGES, 1.3,
        ),
        Model(
            "whisper-large-v3-turbo", "whisper",
            "openai/whisper-large-v3-turbo", "41f01f3fe87f28c78e2fbf8b568835947dd65ed9",
            "Whisper large-v3 turbo",
            "Covers every language in the list", frozenset(LANGUAGES), 1.6,
        ),
    )
}  # fmt: skip


def enabled_models(setting: str) -> dict[str, Model]:
    names = [n.strip() for n in setting.split(",") if n.strip()]
    if not names or names == ["auto"]:
        return dict(MODELS)
    unknown = [n for n in names if n not in MODELS]
    if unknown:
        raise ValueError(f"Unknown STT_MODELS {unknown}; choose from {list(MODELS)}")
    return {n: MODELS[n] for n in names}


def choose_model(language: str, enabled: dict[str, Model]) -> Model | None:
    """MODELS is ordered best first, so take the first enabled one that covers the language."""
    return next((m for m in enabled.values() if language in m.languages), None)
