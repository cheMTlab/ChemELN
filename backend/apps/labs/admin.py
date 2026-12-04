from django.contrib import admin

from .models import LabMap, MapItem, Seat

admin.site.register(LabMap)
admin.site.register(MapItem)
admin.site.register(Seat)
