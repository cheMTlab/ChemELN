"""View outputs: POST one or more files, get back what they contain. Nothing is kept.

The upload is held in memory only (no temporary file on disk, unlike Django's default for large
uploads), parsed by outview.py and dropped with the request: no database rows, no media files.
"""

from __future__ import annotations

from functools import wraps

from django.core.files.uploadhandler import MemoryFileUploadHandler, StopUpload
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import outview

MAX_BYTES = 80 * 1024 * 1024  # one request; a large ORCA output is a few tens of MB


class InMemoryOnly(MemoryFileUploadHandler):
    """Every uploaded file in memory, whatever its size (up to MAX_BYTES for the request), so
    nothing is ever written to a temporary file."""

    def handle_raw_input(self, input_data, META, content_length, boundary, encoding=None):  # noqa: N803
        if content_length > MAX_BYTES:
            raise StopUpload(connection_reset=True)
        self.activated = True


def in_memory(view):
    """Install the in-memory handler before DRF reads the request body."""

    @wraps(view)  # keeps DRF's csrf_exempt and the rest of the view's attributes
    def wrapped(request, *args, **kwargs):
        request.upload_handlers = [InMemoryOnly(request)]
        return view(request, *args, **kwargs)

    return wrapped


@in_memory
@api_view(["POST"])
def view_outputs(request):
    """Files (multipart "files") → one result per file: what outview.read finds, or the
    reason it could not be read. Nothing is stored."""
    files = request.FILES.getlist("files")
    if not files:
        raise ValidationError({"files": "Drop or choose at least one file."})
    results = []
    for f in files:
        raw = f.read()
        text = raw.decode("utf-8", errors="replace")
        del raw
        try:
            results.append(outview.read(f.name, text))
        except outview.ViewError as e:
            results.append({"name": f.name, "error": str(e)})
        f.close()
    return Response({"results": results, "stored": False})
