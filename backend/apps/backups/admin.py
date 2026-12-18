from django.contrib import admin

from .models import BackupPolicy, BackupRun


@admin.register(BackupPolicy)
class BackupPolicyAdmin(admin.ModelAdmin):
    list_display = ("group", "enabled", "frequency", "destination", "encrypt", "next_run_at")
    exclude = ("passphrase_enc",)


@admin.register(BackupRun)
class BackupRunAdmin(admin.ModelAdmin):
    list_display = ("policy", "kind", "status", "trigger", "size", "created_at", "pruned")
    list_filter = ("kind", "status")
