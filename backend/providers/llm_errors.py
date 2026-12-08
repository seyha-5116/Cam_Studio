"""Typed LLM failures so the pipeline can pause instead of crashing.

P1-P10 (P3): a job carries exactly ONE ``error_code`` at a time. The codes
below are the only values the API ever exposes in ``job_state.error_code``:

    MISSING_KEY      no API key is configured for the provider that was tried
    INVALID_KEY      a key is configured but the provider rejected it (401/403)
    RATE_LIMITED     429 with a Retry-After / per-minute signal (retryable,
                     carries ``cooldown_seconds`` + ``retry_at``)
    QUOTA_EXHAUSTED  429 without a retry signal, or a quota-exhausted body
    NETWORK_ERROR    transport failure / provider 5xx / timeout
    MODEL_ERROR      404 unknown model, or a malformed/empty model reply
                     that is not a transport problem
    UNKNOWN          anything else

``LLMError.kind`` (auth | quota | rate_limit | model | network | empty |
unknown) is kept for backwards compatibility; ``error_code`` is derived
from it plus whether a key was configured at call time. Never conflate
MISSING_KEY and RATE_LIMITED: a missing key is a configuration problem,
a rate limit is a cooldown problem, and they need different user actions.
"""
from __future__ import annotations

# The only error_code values the API exposes (P3 contract).
ERROR_CODES = frozenset(
    {
        "MISSING_KEY",
        "INVALID_KEY",
        "RATE_LIMITED",
        "QUOTA_EXHAUSTED",
        "NETWORK_ERROR",
        "MODEL_ERROR",
        "UNKNOWN",
    }
)

# Khmer message per error_code (shown to the user; never includes a key).
ERROR_MESSAGES_KM: dict[str, str] = {
    "MISSING_KEY": "មិនទាន់មាន API key សម្រាប់ AI provider នេះទេ។ សូមបញ្ចូល key ក្នុង Settings។",
    "INVALID_KEY": "API key មិនត្រឹមត្រូវ ឬផុតកំណត់។ សូមពិនិត្យ key ក្នុង Settings រួចសាកល្បងម្ដងទៀត។",
    "RATE_LIMITED": "Provider កំពុងកំណត់ចំនួនសំណើ។ សូមរង់ចាំឱ្យ cooldown ផុត រួចចុច បន្ត។",
    "QUOTA_EXHAUSTED": "Quota របស់ AI provider អស់ហើយ។ សូមរង់ចាំ ឬបង្កើន quota។",
    "NETWORK_ERROR": "មិនអាចភ្ជាប់ទៅ AI provider បានទេ។ សូមពិនិត្យអ៊ីនធឺណិត រួចព្យាយាមម្ដងទៀត។",
    "MODEL_ERROR": "រកមិនឃើញឈ្មោះ model នេះ ឬ provider ឆ្លើយតបមិនត្រឹមត្រូវ។ សូមពិនិត្យឈ្មោះ model ក្នុង Settings។",
    "UNKNOWN": "AI provider បរាជ័យដោយមូលហេតុមិនស្គាល់។ សូមព្យាយាមម្ដងទៀត។",
}

ERROR_MESSAGES_EN: dict[str, str] = {
    "MISSING_KEY": "No API key is configured for this AI provider. Add a key in Settings.",
    "INVALID_KEY": "The API key is invalid or expired. Check the key in Settings and try again.",
    "RATE_LIMITED": "The provider is rate-limiting requests. Wait for the cooldown to end, then press Continue.",
    "QUOTA_EXHAUSTED": "The AI provider quota is exhausted. Wait or raise the quota.",
    "NETWORK_ERROR": "Could not reach the AI provider. Check the internet connection and try again.",
    "MODEL_ERROR": "The model name was not found, or the provider returned an invalid reply. Check the model name in Settings.",
    "UNKNOWN": "The AI provider failed for an unknown reason. Please try again.",
}


class LLMError(RuntimeError):
    """A normalised provider failure.

    kind: auth | quota | rate_limit | model | network | empty | unknown
    retry_after: seconds requested by the provider (Retry-After header), if any.
    missing_key: True when the call failed because no key was configured at
        all (as opposed to a configured key being rejected). Lets callers
        classify MISSING_KEY vs INVALID_KEY without parsing messages.
    provider: name of the provider that raised, when known.
    """

    def __init__(
        self,
        kind: str,
        message: str,
        *,
        retry_after: float | None = None,
        status: int | None = None,
        missing_key: bool = False,
        provider: str | None = None,
    ) -> None:
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after
        self.status = status
        self.missing_key = missing_key
        self.provider = provider

    @property
    def paused_reason(self) -> str:
        if self.kind in {"quota", "rate_limit"}:
            return "LLM_QUOTA"
        if self.kind == "auth":
            return "LLM_AUTH"
        if self.kind == "model":
            return "LLM_MODEL"
        if self.kind == "network":
            return "LLM_NETWORK"
        return "LLM_ERROR"

    @property
    def error_code(self) -> str:
        """The single P3 error_code for this failure."""
        return classify_error(self, missing_key=self.missing_key)


def classify_error(exc: BaseException | None, *, missing_key: bool = False) -> str:
    """Map any failure to exactly one P3 error_code (never two at once)."""
    if exc is None:
        return "UNKNOWN"
    if isinstance(exc, LLMError):
        if exc.kind == "auth":
            return "MISSING_KEY" if (missing_key or exc.missing_key) else "INVALID_KEY"
        if exc.kind == "rate_limit":
            return "RATE_LIMITED"
        if exc.kind == "quota":
            return "QUOTA_EXHAUSTED"
        if exc.kind == "network":
            return "NETWORK_ERROR"
        if exc.kind in {"model", "empty"}:
            return "MODEL_ERROR"
        return "UNKNOWN"
    text = str(exc).lower()
    if "api key" in text or "unauthorized" in text or "401" in text or "403" in text:
        return "MISSING_KEY" if missing_key else "INVALID_KEY"
    if "rate limit" in text or "429" in text:
        return "RATE_LIMITED"
    if "quota" in text:
        return "QUOTA_EXHAUSTED"
    if "timed out" in text or "timeout" in text or "connection" in text:
        return "NETWORK_ERROR"
    return "UNKNOWN"


def cooldown_seconds_for(exc: LLMError | None) -> int:
    """Cooldown to persist for a rate-limit/quota failure (seconds)."""
    if exc is None:
        return 0
    if exc.kind == "rate_limit" and exc.retry_after:
        return max(1, int(exc.retry_after))
    if exc.kind == "rate_limit":
        return 60
    if exc.kind == "quota":
        return 300
    return 0


def from_status(status: int, body: str, retry_after: float | None = None) -> LLMError:
    text = (body or "").lower()
    if status == 429 or "resource_exhausted" in text or "rate limit" in text or "quota" in text:
        return LLMError(
            "quota" if status == 429 else "rate_limit",
            "ដល់កំណត់ quota/rate limit របស់ provider។",
            retry_after=retry_after,
            status=status,
        )
    if status in {401, 403} or "api key" in text or "permission" in text or "unauthorized" in text:
        return LLMError("auth", "API key មិនត្រឹមត្រូវ ឬគ្មានសិទ្ធិ។", status=status)
    if status == 404 or "model" in text and "not found" in text:
        return LLMError("model", "រកមិនឃើញឈ្មោះ model នេះទេ។", status=status)
    if status >= 500:
        return LLMError(
            "network",
            "Provider មានបញ្ហាបណ្តោះអាសន្ន។",
            status=status,
            retry_after=retry_after,
        )
    return LLMError("unknown", f"Provider បរាជ័យ ({status})។", status=status)
