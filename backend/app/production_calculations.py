"""Pure calculations used when completing a production order."""
from decimal import Decimal, InvalidOperation


def completion_amounts(transferred, consumed):
    """Return consumed and returned amounts without rounding stock quantities."""
    try:
        sent = Decimal(str(transferred))
        used = Decimal(str(consumed))
    except (InvalidOperation, ValueError, TypeError) as exc:
        raise ValueError("Invalid material quantity") from exc
    if not sent.is_finite() or not used.is_finite() or sent <= 0 or used < 0:
        raise ValueError("Material quantities must be finite and non-negative")
    if sent.as_tuple().exponent < -3 or used.as_tuple().exponent < -3:
        raise ValueError("Material quantities can have at most three decimal places")
    if used > sent:
        raise ValueError("Consumption exceeds the transferred amount")
    return used, sent - used
