class SDKError(RuntimeError):
    """A checked SDK failure. Branch on code, such as NOT_FOUND or STALE_REVISION. Use the
    message for context. A simulation deadline raises WaitTimeout separately.
    """

    code: str

    def __init__(self, message: str, *, code: str = "ERROR") -> None:
        super().__init__(message)
        self.code = code


class WaitTimeout(TimeoutError):
    """An experiment reached its wait limit without a match. The run remains usable at its
    latest settled sample. Inspect Simulation.sample before advancing again.
    """
