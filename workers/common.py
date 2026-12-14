class JobError(Exception):
    """Ожидаемая ошибка задания. code и message попадут в platform.job.result."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message
