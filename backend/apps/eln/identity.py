"""A user's initials: the code of their personal lab book and the prefix of their entries' codes
(ABU → ABU-001). Ported from abspace users/identity.py.

First letter of the name and the first two of the surname, taken from the email
name.surname@… (or, without a dot, from the full name). Unique among users and lab books.
"""

import re
import unicodedata
from collections.abc import Iterator


def _letters(value: str) -> str:
    """Only upper-case letters A-Z, accents stripped (Niccolò → NICCOLO)."""
    plain = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^A-Z]", "", plain.upper())


def name_and_surname(email: str, full_name: str) -> tuple[str, str]:
    """name.surname3@unibo.it → (NAME, SURNAME); without a dot, from the full name."""
    parts = [_letters(p) for p in email.partition("@")[0].split(".")]
    parts = [p for p in parts if p]
    if len(parts) < 2:
        parts = [p for p in (_letters(w) for w in full_name.split()) if p]
    if not parts:
        return "X", "X"
    return parts[0], "".join(parts[1:]) or parts[0]


def initials_candidates(name: str, surname: str) -> Iterator[str]:
    """The rule first (A + BU for Alessio Bussolari), then the alternatives when it is taken:
    A + B + another letter of the surname, AL + B, finally the rule with a number."""
    first, rest = name[0], surname[1:]
    seen = set()
    for candidate in (
        first + surname[:2],
        *(first + surname[0] + letter for letter in rest[1:]),
        name[:2] + surname[0],
        *(f"{first}{surname[:2]}{n}" for n in range(2, 100)),
    ):
        if len(candidate) >= 2 and candidate not in seen:
            seen.add(candidate)
            yield candidate


def initials_taken(candidate: str, user_id=None) -> bool:
    """Another user's initials, or the code of a lab book that is not this user's."""
    from apps.accounts.models import User

    from .models import Notebook

    candidate = candidate.upper()
    if User.objects.filter(initials__iexact=candidate).exclude(pk=user_id).exists():
        return True
    books = Notebook.objects.filter(prefix__iexact=candidate)
    if user_id is not None:
        books = books.exclude(owner_id=user_id)
    return books.exists()


def pick_initials(email: str, full_name: str, user_id=None) -> str:
    name, surname = name_and_surname(email, full_name)
    for candidate in initials_candidates(name, surname):
        if not initials_taken(candidate, user_id):
            return candidate
    raise RuntimeError(f"No free initials for {email}")


def ensure_initials(user) -> str:
    """The user's initials; when missing (users from before initials) picked and saved."""
    if not user.initials:
        user.initials = pick_initials(user.email, user.get_full_name(), user.id)
        user.save(update_fields=["initials"])
    return user.initials.upper()


def prefix_taken(prefix: str, owner_id) -> bool:
    """Lab-book codes are unique: is this one used by a lab book that is not `owner_id`'s, or by
    another user's initials?"""
    return initials_taken(prefix, owner_id)


def archive_own_notebooks(user) -> list[str]:
    """A user deactivated: their lab books not yet archived are archived (abspace identity.py).
    Their experiments stay readable. Returns the codes archived."""
    from django.utils import timezone

    from .models import Notebook

    books = Notebook.objects.filter(owner=user, archived_at__isnull=True)
    codes = sorted(books.values_list("prefix", flat=True))
    books.update(archived_at=timezone.now(), is_active=False)
    return codes
