from django.contrib import admin
from simple_history.admin import SimpleHistoryAdmin

from .models import ProjectMember, ProjectProfile


@admin.register(ProjectProfile)
class ProjectProfileAdmin(SimpleHistoryAdmin):
    list_display = ["project", "deadline", "progress_override"]


@admin.register(ProjectMember)
class ProjectMemberAdmin(SimpleHistoryAdmin):
    list_display = ["project", "user", "supervisor"]
    list_filter = ["project__group"]
