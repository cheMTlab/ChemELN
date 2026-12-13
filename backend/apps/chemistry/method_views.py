"""The method registry over HTTP: everyone sees what is available; administrators
(superusers, since an added method runs a program on the server) add, test and remove."""

from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from . import methods
from .models import ComputeMethod


class MethodSerializer(serializers.ModelSerializer):
    class Meta:
        model = ComputeMethod
        fields = [
            "id", "key", "name", "executable", "template", "opt_flag", "solvent_flag",
            "output_format", "output_file", "capabilities", "reference", "reference_url",
            "enabled", "validated", "validation_log", "validated_at",
        ]  # fmt: skip
        read_only_fields = ["validated", "validation_log", "validated_at"]

    def validate_key(self, v):
        if v in methods.XTB_LEVELS or v in ("gxtb", "omnip3x"):
            raise serializers.ValidationError("That key belongs to a built-in method.")
        return v

    def validate_capabilities(self, v):
        bad = [c for c in v or [] if c not in ComputeMethod.CAPABILITIES]
        if bad or not v:
            raise serializers.ValidationError(
                f"Choose from {', '.join(ComputeMethod.CAPABILITIES)} (at least energy or opt)."
            )
        if not set(v) & {"energy", "opt"}:
            raise serializers.ValidationError("A method needs energy or opt.")
        return v

    def validate_template(self, v):
        try:
            v.format(xyz="a", charge=0, uhf=0, mult=1, nprocs=1, opt="", solvent="")
        except (KeyError, IndexError, ValueError) as e:
            raise serializers.ValidationError(
                f"Unknown placeholder {e}: use {{xyz}} {{charge}} {{uhf}} {{mult}} "
                "{nprocs} {opt} {solvent}."
            ) from e
        if "{xyz}" not in v:
            raise serializers.ValidationError("The template must pass the geometry: {xyz}.")
        return v


def _admin(request):
    if not request.user.is_superuser:
        raise PermissionDenied("Only an administrator can add or change methods.")


@api_view(["GET", "POST"])
def method_list(request):
    if request.method == "GET":
        out = methods.registry()
        if request.user.is_superuser:  # the full entries, for the settings page
            full = {str(m.id): MethodSerializer(m).data for m in ComputeMethod.objects.all()}
            for m in out:
                if m.get("id") in full:
                    m["detail"] = full[m["id"]]
            for m in ComputeMethod.objects.filter(enabled=False):
                d = MethodSerializer(m).data
                out.append(
                    {**d, "builtin": False, "available": False, "disabled": True, "kinds": [],
                     "detail": d}
                )  # fmt: skip
        if request.GET.get("settings"):  # the settings page: may this user change them?
            return Response({"can_edit": request.user.is_superuser, "methods": out})
        return Response(out)
    _admin(request)
    s = MethodSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    m = s.save(created_by=request.user, validated=False)
    ok, log = methods.validate(m)
    return Response({**MethodSerializer(m).data, "test_passed": ok}, status=201)


@api_view(["PATCH", "DELETE"])
def method_detail(request, pk):
    _admin(request)
    m = get_object_or_404(ComputeMethod, pk=pk)
    if request.method == "DELETE":
        m.delete()
        return Response(status=204)
    s = MethodSerializer(m, data=request.data, partial=True)
    s.is_valid(raise_exception=True)
    m = s.save()
    run_fields = {"executable", "template", "opt_flag", "solvent_flag", "output_format",
                  "output_file", "capabilities"}  # fmt: skip
    if run_fields & set(request.data):  # how it runs changed: test it again before offering it
        methods.validate(m)
    return Response(MethodSerializer(m).data)


@api_view(["POST"])
def method_test(request, pk):
    """Run the water test again (after installing the program, say)."""
    _admin(request)
    m = get_object_or_404(ComputeMethod, pk=pk)
    ok, log = methods.validate(m)
    return Response({**MethodSerializer(m).data, "test_passed": ok})
