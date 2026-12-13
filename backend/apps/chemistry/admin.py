from django.contrib import admin
from simple_history.admin import SimpleHistoryAdmin

from .models import Compound, ComputeMethod, SafetyDataSheet


class SdsInline(admin.TabularInline):
    model = SafetyDataSheet
    extra = 0


@admin.register(Compound)
class CompoundAdmin(SimpleHistoryAdmin):
    list_display = ["name", "cas", "formula", "signal_word", "storage_class"]
    list_filter = ["storage_class", "signal_word", "is_peroxide_former", "is_controlled"]
    search_fields = ["name", "cas", "inchikey", "formula"]
    readonly_fields = ["smiles", "inchi", "inchikey", "formula", "mw", "exact_mass"]
    inlines = [SdsInline]


@admin.register(ComputeMethod)
class ComputeMethodAdmin(admin.ModelAdmin):
    list_display = ("name", "key", "output_format", "enabled", "validated", "validated_at")
    readonly_fields = ("validated", "validation_log", "validated_at")
    actions = ["test_on_water"]

    @admin.action(description="Test on water (offers the method if it passes)")
    def test_on_water(self, request, queryset):
        from . import methods

        for m in queryset:
            ok, _ = methods.validate(m)
            self.message_user(request, f"{m.name}: {'passed' if ok else 'failed'}")
