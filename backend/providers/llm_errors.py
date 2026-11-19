"""Typed LLM failures so the pipeline can pause instead of crashing."""
from __future__ import annotations


class LLMError(RuntimeError):
    """A normalised provider failure.

    kind: auth | quota | rate_limit | model | network | empty | unknown
    retry_after: seconds requested by the provider (Retry-After header), if any.
    """

    def __init__(
        self,
        kind: str,
        message: str,
        *,
        retry_after: float | None = None,
        status: int | None = None,
    ) -> None:
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after
        self.status = status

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
        return LLMError("network", "Provider មានបញ្ហាបណ្តោះអាសន្ន។", status=status)
    return LLMError("unknown", f"Provider បរាជ័យ ({status})។", status=status)
