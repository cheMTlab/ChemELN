"""Query-parameter helpers shared by the inventory-area views."""

import uuid

from rest_framework.exceptions import ValidationError


def uuid_param(params, name: str) -> str | None:
    """The value of `?name=` checked to be a UUID; a bad id is a 400, not a 500."""
    value = params.get(name)
    if not value:
        return None
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise ValidationError({name: "Not a valid id."}) from None
