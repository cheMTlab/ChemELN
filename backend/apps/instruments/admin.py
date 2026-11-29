from django.contrib import admin

from .models import InboxFile, Instrument


@admin.register(Instrument)
class InstrumentAdmin(admin.ModelAdmin):
    list_display = ["name", "kind", "group", "token_prefix", "is_active", "last_seen"]


@admin.register(InboxFile)
class InboxFileAdmin(admin.ModelAdmin):
    list_display = ["name", "instrument", "status", "experiment", "created_at"]
    list_filter = ["status", "instrument"]
