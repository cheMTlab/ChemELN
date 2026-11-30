import hashlib
import secrets

from django.db import models

from apps.core.models import BaseModel


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Partner(BaseModel):
    """Another CheMTlab instance we exchange inventory availability with.

    * inbound token: what the partner sends to us (we store only its hash);
    * outbound token: what we send to them (issued by the partner's admin).
    """

    name = models.CharField(max_length=200)
    url = models.URLField(
        help_text="Base URL of the partner instance, e.g. https://chemtlab.uni-x.edu"
    )
    contact_email = models.EmailField(blank=True)
    inbound_token_hash = models.CharField(max_length=64, unique=True, editable=False)
    inbound_prefix = models.CharField(max_length=8, editable=False)
    outbound_token = models.CharField(
        max_length=200, blank=True, help_text="Token issued to us by the partner"
    )
    is_active = models.BooleanField(default=True)
    last_contact = models.DateTimeField(null=True, blank=True, editable=False)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name

    def new_inbound_token(self) -> str:
        token = "ctp_" + secrets.token_urlsafe(32)
        self.inbound_token_hash = _hash(token)
        self.inbound_prefix = token[:8]
        return token

    @classmethod
    def by_token(cls, token: str):
        return cls.objects.filter(inbound_token_hash=_hash(token), is_active=True).first()
